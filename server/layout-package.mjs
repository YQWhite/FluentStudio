import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { Readable } from 'node:stream';
import openZip from 'unzipper/lib/Open/directory.js';
import { validateLayoutLibrary, upgradeLegacyLayout, upgradeLayoutConfiguration } from '../shared/layout-library.mjs';
import { defaults } from '../shared/model.mjs';
import { inspectAudio } from './audio-upload.mjs';

const MAX = 256 * 1024 * 1024, MAX_FILE = 32 * 1024 * 1024;
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
async function readEntry(entry, limit) { const pieces = []; let size = 0; for await (const chunk of entry.stream()) { size += chunk.length; if (size > limit) throw new Error('布局包解压内容超过声明大小'); pieces.push(chunk); } return Buffer.concat(pieces); }
function crc32(bytes) { let crc = -1; for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); } return (crc ^ -1) >>> 0; }
function zip(files) {
  const body = [], records = []; let offset = 0;
  for (const [filename, bytes] of files) {
    const name = Buffer.from(filename), compressed = deflateRawSync(bytes), crc = crc32(bytes), local = Buffer.alloc(30), record = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6); local.writeUInt16LE(8, 8); local.writeUInt32LE(crc, 14); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(bytes.length, 22); local.writeUInt16LE(name.length, 26);
    record.writeUInt32LE(0x02014b50); record.writeUInt16LE(0x314, 4); record.writeUInt16LE(20, 6); record.writeUInt16LE(0x800, 8); record.writeUInt16LE(8, 10); record.writeUInt32LE(crc, 16); record.writeUInt32LE(compressed.length, 20); record.writeUInt32LE(bytes.length, 24); record.writeUInt16LE(name.length, 28); record.writeUInt32LE((0o100644 << 16) >>> 0, 38); record.writeUInt32LE(offset, 42);
    body.push(local, name, compressed); records.push(record, name); offset += local.length + name.length + compressed.length;
  }
  const table = Buffer.concat(records), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.size, 8); end.writeUInt16LE(files.size, 10); end.writeUInt32LE(table.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...body, table, end]);
}
const assetTokens = () => /https?:\/\/[^\s"'()<>]+|\/\/[^\s"'()<>]+|\/(?:uploads|assets)\/[A-Za-z0-9_%./-]+/gi;
const localToken = value => /^\/(?:uploads|assets)\//.test(value);
const references = value => typeof value === 'string' ? (value.match(assetTokens()) || []).filter(localToken) : Array.isArray(value) ? value.flatMap(references) : value && typeof value === 'object' ? Object.values(value).flatMap(references) : [];
function safeReference(value) {
  const decoded = decodeURIComponent(value);
  if (!/^\/(uploads|assets)\/[A-Za-z0-9_./-]+$/.test(decoded) || decoded.split('/').some(part => part === '.' || part === '..')) throw new Error('布局素材路径无效');
  return decoded;
}
function safeSvg(bytes) {
  const source = bytes.toString('utf8');
  if (!/<svg[\s>]/i.test(source) || /<\s*(script|foreignObject|iframe|object|embed)\b|\bon[a-z]+\s*=|<!\s*(?:ENTITY|DOCTYPE)|@import|expression\s*\(/i.test(source)) return false;
  // Packaged SVGs are self contained; only internal fragment references are allowed.
  for (const match of source.matchAll(/(?:\b|:)(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    if (!/^#[A-Za-z0-9_.:-]+$/.test((match[1] ?? match[2] ?? match[3]).trim())) return false;
  }
  for (const match of source.matchAll(/url\s*\(([^)]*)\)/gi)) if (!/^["']?#[A-Za-z0-9_.:-]+["']?$/.test(match[1].trim())) return false;
  return true;
}
function safeMedia(reference, bytes) {
  const extension = path.extname(reference).toLowerCase();
  if (['.wav','.mp3','.ogg','.flac','.m4a'].includes(extension)) { inspectAudio(bytes, path.basename(reference)); return extension; }
  if (!['.png', '.jpg', '.jpeg', '.webp', '.svg', '.ttf', '.otf', '.woff', '.woff2'].includes(extension) || bytes.length < 4 || bytes.length > MAX_FILE) throw new Error('布局素材格式或大小无效');
  const magic = bytes.toString('ascii', 0, 4);
  const valid = extension === '.png' ? bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) : ['.jpg','.jpeg'].includes(extension) ? bytes[0] === 255 && bytes[1] === 216 : extension === '.webp' ? magic === 'RIFF' && bytes.toString('ascii',8,12) === 'WEBP' : extension === '.ttf' ? bytes.readUInt32BE(0) === 0x00010000 || magic === 'true' : extension === '.otf' ? magic === 'OTTO' : extension === '.woff' ? magic === 'wOFF' : extension === '.woff2' ? magic === 'wOF2' : safeSvg(bytes);
  if (!valid) throw new Error('布局素材内容与格式不符'); return extension;
}
// 只打包方案引用的本地素材，按内容去重，清单仍保留每条原始引用。
export async function exportLayoutPackage({ layouts, readAsset }) {
  const files = new Map(), assets = []; let total = 0;
  for (const original of new Set(layouts.flatMap(item => references(item.configuration)))) {
    const reference = safeReference(original), bytes = await readAsset(reference);
    if (!bytes) throw new Error(`找不到布局素材：${reference}`);
    const extension = safeMedia(reference, bytes), sha256 = digest(bytes), entry = `assets/${sha256}${extension}`;
    if (!files.has(entry)) { files.set(entry, bytes); total += bytes.length; }
    if (total > MAX || files.size > 3000) throw new Error('布局包素材过多，请拆分导出');
    assets.push({ path: original, entry, sha256, size: bytes.length });
  }
  files.set('manifest.json', Buffer.from(JSON.stringify({ format: 'fluent-studio-layouts', version: 3, layouts, assets })));
  return zip(files);
}
// 把包内引用改写为本机按摘要命名的上传路径，校验改写后的布局再写素材。版本 1 需要借助当前设置迁移。
export async function importLayoutPackage(buffer, { validateConfiguration, uploadDir, baseSettings = defaults }) {
  if (!Buffer.isBuffer(buffer) || buffer.length > MAX || buffer.length < 22) throw new Error('布局包无效或超过 256 MB');
  const archive = await openZip({ size: async () => buffer.length, stream: (start, length) => Readable.from([buffer.subarray(start, length ? start + length : undefined)]) }); if (archive.files.length > 3001) throw new Error('布局包文件过多');
  const entries = new Map(); let total = 0;
  for (const entry of archive.files) {
    const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
    if (entry.type !== 'File' || (mode && mode !== 0x8000) || !/^(manifest\.json|assets\/[a-f0-9]{64}\.(png|jpe?g|webp|svg|ttf|otf|woff2?|wav|mp3|ogg|flac|m4a))$/.test(entry.path) || entries.has(entry.path.toLowerCase()) || entry.uncompressedSize > (entry.path === 'manifest.json' ? 16 * 1024 * 1024 : MAX_FILE)) throw new Error('布局包包含非法路径、重复文件或过大文件');
    total += entry.uncompressedSize; if (total > MAX) throw new Error('布局包解压后过大'); entries.set(entry.path.toLowerCase(), entry);
  }
  const manifestEntry = entries.get('manifest.json'); if (!manifestEntry) throw new Error('布局包缺少清单');
  const manifest = JSON.parse((await readEntry(manifestEntry, 16 * 1024 * 1024)).toString('utf8'));
  if (manifest.format !== 'fluent-studio-layouts' || ![1,2,3].includes(manifest.version) || !Array.isArray(manifest.layouts) || !manifest.layouts.length || !Array.isArray(manifest.assets) || manifest.assets.length > 6000) throw new Error('UI 方案包版本或清单无效');
  const libraryVersion=manifest.version===1?1:2;
  const layouts = validateLayoutLibrary({ version: libraryVersion, activeId: manifest.layouts[0]?.id, items: manifest.layouts }, validateConfiguration).items;
  const mapping = new Map(), materialized = new Map(), content = new Map();
  for (const asset of manifest.assets) {
    safeReference(asset.path); const entry = entries.get(asset.entry);
    if (!entry || !/^assets\/[a-f0-9]{64}\./.test(asset.entry) || !/^[a-f0-9]{64}$/.test(asset.sha256) || !Number.isSafeInteger(asset.size) || asset.size < 4 || asset.size > MAX_FILE || mapping.has(asset.path)) throw new Error('布局素材清单无效');
    const bytes = content.get(asset.entry) || await readEntry(entry, asset.size); content.set(asset.entry, bytes); if (bytes.length !== asset.size || digest(bytes) !== asset.sha256) throw new Error('布局素材完整性校验失败');
    const extension = safeMedia(asset.path, bytes), name = `${asset.sha256}${extension}`;
    mapping.set(asset.path, `/uploads/${name}`); materialized.set(name, bytes);
  }
  for (const reference of layouts.flatMap(item => references(item.configuration))) if (!mapping.has(reference)) throw new Error(`布局包缺少素材：${reference}`);
  const rewrite = value => typeof value === 'string' ? value.replace(assetTokens(), reference => localToken(reference) ? mapping.get(reference) || reference : reference) : Array.isArray(value) ? value.map(rewrite) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key,entry]) => [key,rewrite(entry)])) : value;
  const rewritten = layouts.map(item => ({ ...item, configuration: rewrite(item.configuration) }));
  validateLayoutLibrary({ version: libraryVersion, activeId: rewritten[0].id, items: rewritten }, validateConfiguration);
  fs.mkdirSync(uploadDir, { recursive: true });
  if (fs.lstatSync(uploadDir).isSymbolicLink()) throw new Error('素材目录不能是符号链接');
  for (const [name, bytes] of materialized) { const target = path.join(uploadDir, name); if (fs.existsSync(target)) { if (fs.lstatSync(target).isSymbolicLink() || digest(fs.readFileSync(target)) !== digest(bytes)) throw new Error('现有素材与导入素材冲突'); } else fs.writeFileSync(target, bytes, { flag: 'wx' }); }
  return manifest.version === 1 ? rewritten.map(item => upgradeLegacyLayout(item, baseSettings)) : rewritten.map(item=>({...item,configuration:upgradeLayoutConfiguration(item.configuration)}));
}
