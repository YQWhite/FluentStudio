import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { Readable } from 'node:stream';
import openZip from 'unzipper/lib/Open/directory.js';
import { inspectAudio } from './audio-upload.mjs';
import { canvasCssAssetReferences } from '../shared/canvas-node-css.mjs';
import { portableSettings, sanitize } from '../shared/portable-configuration.mjs';

const MAX_ARCHIVE = 256 * 1024 * 1024;
const MAX_TOTAL = 512 * 1024 * 1024;
const MAX_FILE = 64 * 1024 * 1024;
const MAX_FILES = 5000;
const MAX_SETTINGS = 16 * 1024 * 1024;
const MAX_MANIFEST = 4 * 1024 * 1024;
const EXTENSIONS = /\.(png|jpe?g|webp|gif|avif|bmp|svg|ico|ttf|otf|woff2?|wav|mp3|ogg|flac|m4a)$/i;
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

export function validateReplaySettings(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    Object.keys(value).some(key => !['gotvDelay', 'pre', 'post', 'retentionRounds'].includes(key)) ||
    ('retentionRounds' in value && (!Number.isInteger(value.retentionRounds) || value.retentionRounds < 1 || value.retentionRounds > 20)) ||
    !Number.isFinite(value.gotvDelay) || value.gotvDelay < 0 || value.gotvDelay > 180 ||
    !Number.isFinite(value.pre) || value.pre < 1 || value.pre > 10 ||
    !Number.isFinite(value.post) || value.post < 1 || value.post > 8)
    throw new Error('回放时长配置无效');
  return { gotvDelay: value.gotvDelay, pre: value.pre, post: value.post,
    ...('retentionRounds' in value && { retentionRounds: value.retentionRounds }) };
}

function crc32(bytes) {
  let crc = -1;
  for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); }
  return (crc ^ -1) >>> 0;
}

function zip(files) {
  const body = [], records = [];
  let offset = 0;
  for (const [filename, bytes] of files) {
    const name = Buffer.from(filename), compressed = deflateRawSync(bytes), crc = crc32(bytes);
    const local = Buffer.alloc(30), record = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(bytes.length, 22); local.writeUInt16LE(name.length, 26);
    record.writeUInt32LE(0x02014b50); record.writeUInt16LE(0x314, 4); record.writeUInt16LE(20, 6); record.writeUInt16LE(0x800, 8); record.writeUInt16LE(8, 10);
    record.writeUInt32LE(crc, 16); record.writeUInt32LE(compressed.length, 20); record.writeUInt32LE(bytes.length, 24); record.writeUInt16LE(name.length, 28);
    record.writeUInt32LE((0o100644 << 16) >>> 0, 38); record.writeUInt32LE(offset, 42);
    body.push(local, name, compressed); records.push(record, name); offset += local.length + name.length + compressed.length;
  }
  const directory = Buffer.concat(records), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.size, 8); end.writeUInt16LE(files.size, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...body, directory, end]);
}

// 配置包保留素材原有相对路径，路径段须兼容 Windows 文件名规则。
function safeRelative(value) {
  if (typeof value !== 'string' || value.length > 240 || value.includes('\\') || /[:\x00-\x1f\x7f]/.test(value)) throw new Error('配置素材路径无效');
  const parts = value.split('/');
  if (parts[0] !== 'uploads' || parts.length < 2 || parts.length > 6 || parts.some(part => !/^[A-Za-z0-9][A-Za-z0-9._ -]{0,127}$/.test(part) || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw new Error('配置素材路径无效');
  return value;
}

function safeMedia(filename, bytes) {
  const extension = path.extname(filename).toLowerCase();
  if (['.wav', '.mp3', '.ogg', '.flac', '.m4a'].includes(extension)) { inspectAudio(bytes, path.basename(filename)); return; }
  if (bytes.length < 4 || bytes.length > MAX_FILE) throw new Error('配置素材大小无效');
  const magic = bytes.toString('ascii', 0, 4);
  const valid = extension === '.png' ? bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
    : ['.jpg', '.jpeg'].includes(extension) ? bytes[0] === 255 && bytes[1] === 216
      : extension === '.webp' ? magic === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
        : extension === '.avif' ? /avif|avis/.test(bytes.toString('ascii', 4, 16))
        : extension === '.gif' ? ['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))
          : extension === '.bmp' ? bytes.toString('ascii',0,2) === 'BM'
            : extension === '.ico' ? bytes.readUInt32LE(0) === 0x10000
            : extension === '.ttf' ? bytes.readUInt32BE(0) === 0x00010000 || magic === 'true'
              : extension === '.otf' ? magic === 'OTTO'
                : extension === '.woff' ? magic === 'wOFF'
                  : extension === '.woff2' ? magic === 'wOF2'
                    : extension === '.svg' ? safeSvg(bytes) : false;
  if (!valid) throw new Error('配置素材内容与扩展名不一致');
}

function safeSvg(bytes) {
  const source = bytes.toString('utf8');
  if (!/<svg[\s>]/i.test(source) || /<\s*(script|foreignObject|iframe|object|embed)\b|\bon[a-z]+\s*=|<!\s*(?:ENTITY|DOCTYPE)|@import|expression\s*\(/i.test(source)) return false;
  for (const match of source.matchAll(/(?:\b|:)(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) if (!/^#[A-Za-z0-9_.:-]+$/.test((match[1] ?? match[2] ?? match[3]).trim())) return false;
  for (const match of source.matchAll(/url\s*\(([^)]*)\)/gi)) if (!/^["']?#[A-Za-z0-9_.:-]+["']?$/.test(match[1].trim())) return false;
  return true;
}

// 遍历普通素材字段，也提取画布节点 CSS 内嵌的素材引用。
function uploadReferences(value, output = new Set(), depth = 0, inCanvasNode = false) {
  if (depth > 80) throw new Error('配置嵌套过深');
  if (typeof value === 'string') {
    if (value.startsWith('/uploads/') && EXTENSIONS.test(value))
      output.add(safeRelative(decodeURIComponent(value).slice(1)));
  } else if (Array.isArray(value)) value.forEach(item => uploadReferences(item, output, depth + 1));
  else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (key === 'canvas') {
        for (const node of Object.values(item?.nodes || {})) uploadReferences(node, output, depth + 1, true);
        uploadReferences(item?.elements, output, depth + 1);
      } else if (inCanvasNode && key === 'css' && typeof item === 'string') {
        for (const url of canvasCssAssetReferences(item)) uploadReferences(url, output, depth + 1);
      } else uploadReferences(item, output, depth + 1);
    }
  }
  return output;
}

async function readEntry(entry, limit) {
  const chunks = []; let size = 0;
  for await (const chunk of entry.stream()) { size += chunk.length; if (size > limit) throw new Error('配置包解压内容超过限制'); chunks.push(chunk); }
  return Buffer.concat(chunks);
}

async function scanUploads(uploadDir) {
  const files = new Map(), paths = new Set(); let total = 0;
  async function scan(directory, relative = 'uploads') {
    let entries;
    try {
      if ((await fsp.lstat(directory)).isSymbolicLink()) throw new Error('上传素材目录不能是符号链接');
      entries = await fsp.readdir(directory, { withFileTypes: true });
    } catch (error) { if (error.code === 'ENOENT') return; throw error; }
    for (const entry of entries) {
      const filename = path.join(directory, entry.name), rel = relative + '/' + entry.name;
      if (entry.isSymbolicLink()) throw new Error('上传素材中含有符号链接');
      if (entry.isDirectory()) { await scan(filename, rel); continue; }
      if (!entry.isFile() || !EXTENSIONS.test(entry.name)) continue;
      safeRelative(rel);
      if (paths.has(rel.toLowerCase())) throw new Error('配置素材存在仅大小写不同的重复路径');
      paths.add(rel.toLowerCase());
      if ((await fsp.stat(filename)).size > MAX_FILE) throw new Error('单个配置素材超过 64 MiB');
      const bytes = await fsp.readFile(filename);
      if (bytes.length > MAX_FILE) throw new Error('单个配置素材超过 64 MiB');
      safeMedia(filename, bytes);
      total += bytes.length; if (total > MAX_TOTAL || files.size >= MAX_FILES) throw new Error('配置素材总量或文件数量超出限制');
      files.set(rel, bytes);
    }
  }
  await scan(uploadDir);
  return files;
}

function ensureNoLinks(directory) {
  let entries;
  try {
    const root = fs.lstatSync(directory);
    if (root.isSymbolicLink()) throw new Error('当前素材目录不能是符号链接');
    if (!root.isDirectory()) throw new Error('当前素材路径不是目录');
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch (error) { if (error.code === 'ENOENT') return; throw error; }
  for (const entry of entries) {
    const filename = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error('当前素材目录中含有符号链接，已阻止导入');
    if (entry.isDirectory()) ensureNoLinks(filename);
  }
}

// 完整包包含上传目录中符合格式的素材。相同内容只存一份，清单保留各自的原始路径。
export async function exportConfigurationPackage({ settings, uploadDir, validateConfiguration, replaySettings }) {
  const clean = portableSettings(sanitize(settings));
  const valid = validateConfiguration ? validateConfiguration(clean) : clean;
  const settingsBytes = Buffer.from(JSON.stringify(valid, null, 2) + '\n');
  if (settingsBytes.length > MAX_SETTINGS) throw new Error('配置 JSON 超过 16 MiB');
  const uploads = await scanUploads(uploadDir), references = uploadReferences(valid);
  for (const reference of references) if (!uploads.has(reference)) throw new Error(`配置引用的上传素材不存在：/${reference}`);
  const archiveFiles = new Map([['settings.json', settingsBytes]]), assets = [];
  for (const [relative, bytes] of uploads) {
    const digest = sha256(bytes), extension = path.extname(relative).toLowerCase(), entry = `assets/${digest}${extension}`;
    if (!archiveFiles.has(entry)) archiveFiles.set(entry, bytes);
    assets.push({ path: relative, entry, size: bytes.length, sha256: digest });
  }
  const manifestBytes = Buffer.from(JSON.stringify({
    format: 'fluent-studio-complete-config', version: 1, settingsSha256: sha256(settingsBytes), assets,
    ...(replaySettings !== undefined ? { replay: validateReplaySettings(replaySettings) } : {}),
  }));
  if (manifestBytes.length > MAX_MANIFEST || settingsBytes.length + manifestBytes.length + assets.reduce((size, asset) => size + asset.size, 0) > MAX_TOTAL)
    throw new Error('完整配置包解压后超过容量限制');
  archiveFiles.set('manifest.json', manifestBytes);
  const output = zip(archiveFiles);
  if (output.length > MAX_ARCHIVE) throw new Error('完整配置包超过 256 MiB');
  return output;
}

// 先校验清单、配置和素材，再备份并替换目标数据。应用失败时按实际完成的步骤回滚。
export async function importConfigurationPackage(buffer, {
  uploadDir, dataDir, validateConfiguration, applySettings, readSettings, readReplaySettings, applyReplaySettings,
}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22 || buffer.length > MAX_ARCHIVE) throw new Error('完整配置包无效或超过 256 MiB');
  const archive = await openZip({ size: async () => buffer.length, stream: (start, length) => Readable.from([buffer.subarray(start, length ? start + length : undefined)]) });
  if (!Array.isArray(archive.files) || archive.files.length < 2 || archive.files.length > MAX_FILES + 2) throw new Error('完整配置包文件数量无效');
  const entries = new Map(); let total = 0;
  for (const entry of archive.files) {
    const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
    const pathName = entry.path;
    if (entry.type !== 'File' || (mode && mode !== 0x8000) || typeof pathName !== 'string' || pathName.startsWith('/') || pathName.includes('\\') || pathName.split('/').some(part => part === '.' || part === '..') || entries.has(pathName.toLowerCase())) throw new Error('完整配置包含非法路径、重复文件或链接');
    const allowed = pathName === 'manifest.json' || pathName === 'settings.json' || /^assets\/[a-f0-9]{64}\.(png|jpe?g|webp|gif|avif|bmp|svg|ico|ttf|otf|woff2?|wav|mp3|ogg|flac|m4a)$/i.test(pathName);
    const max = pathName === 'manifest.json' ? MAX_MANIFEST : pathName === 'settings.json' ? MAX_SETTINGS : MAX_FILE;
    if (!allowed || !Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0 || entry.uncompressedSize > max) throw new Error('完整配置包包含不支持或过大的文件');
    total += entry.uncompressedSize; if (total > MAX_TOTAL) throw new Error('完整配置包解压后超过 512 MiB');
    entries.set(pathName.toLowerCase(), entry);
  }
  const manifestEntry = entries.get('manifest.json'), settingsEntry = entries.get('settings.json');
  if (!manifestEntry || !settingsEntry) throw new Error('完整配置包缺少清单或程序配置');
  const manifestBytes = await readEntry(manifestEntry, MAX_MANIFEST), manifest = JSON.parse(manifestBytes.toString('utf8'));
  if (manifest?.format !== 'fluent-studio-complete-config' || manifest.version !== 1 || !Array.isArray(manifest.assets) || manifest.assets.length > MAX_FILES || !/^[a-f0-9]{64}$/.test(manifest.settingsSha256)) throw new Error('完整配置包版本或清单无效');
  const replay = manifest.replay === undefined ? undefined : validateReplaySettings(manifest.replay);
  const settingsBytes = await readEntry(settingsEntry, MAX_SETTINGS);
  if (sha256(settingsBytes) !== manifest.settingsSha256) throw new Error('程序配置 SHA-256 校验失败');
  const inputSettings = JSON.parse(settingsBytes.toString('utf8'));
  if (!inputSettings || typeof inputSettings !== 'object' || Array.isArray(inputSettings)) throw new Error('程序配置必须为对象');
  if (JSON.stringify(sanitize(inputSettings)) !== JSON.stringify(inputSettings)) throw new Error('完整配置包不能包含账号或密钥字段');
  const portable = portableSettings(inputSettings);
  const settings = validateConfiguration ? validateConfiguration(portable) : portable;
  const materialized = new Map(), declaredEntries = new Set(['manifest.json', 'settings.json']), declaredPaths = new Map();
  let expandedSize = settingsBytes.length + manifestBytes.length;
  for (const asset of manifest.assets) {
    const relative = safeRelative(asset?.path), entryName = asset.entry, digest = asset.sha256;
    if (declaredPaths.has(relative.toLowerCase()) || !/^[a-f0-9]{64}$/.test(digest) || !Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > MAX_FILE || entryName !== `assets/${digest}${path.extname(relative).toLowerCase()}`) throw new Error('配置素材清单无效');
    declaredPaths.set(relative.toLowerCase(), relative);
    expandedSize += asset.size;
    if (expandedSize > MAX_TOTAL) throw new Error('完整配置包恢复素材后超过 512 MiB');
    const entry = entries.get(entryName.toLowerCase());
    if (!entry) throw new Error('完整配置包缺少素材文件');
    if (materialized.has(entryName)) {
      if (materialized.get(entryName).length !== asset.size) throw new Error('配置素材大小不一致');
    } else {
      const bytes = await readEntry(entry, asset.size);
      if (bytes.length !== asset.size || sha256(bytes) !== digest) throw new Error('配置素材 SHA-256 校验失败');
      safeMedia(relative, bytes);
      materialized.set(entryName, bytes);
      declaredEntries.add(entryName.toLowerCase());
    }
  }
  if (entries.size !== declaredEntries.size || [...entries.keys()].some(name => !declaredEntries.has(name))) throw new Error('完整配置包含有清单未声明的文件');
  const references = uploadReferences(settings);
  for (const reference of references) {
    const assetPath = declaredPaths.get(reference.toLowerCase());
    if (assetPath !== reference && !(process.platform === 'win32' && assetPath))
      throw new Error(`配置引用的素材不在包内：/${reference}`);
  }
  const temporary = path.join(dataDir, `.config-package-${crypto.randomUUID()}`), stagedUploads = path.join(temporary, 'uploads');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-') + '-' + crypto.randomBytes(4).toString('hex');
  const backup = path.join(dataDir, 'config-package-backups', stamp);
  const oldUploads = path.join(backup, 'uploads');
  let currentSettings, currentReplay;
  await fsp.mkdir(stagedUploads, { recursive: true });
  let movedOld = false, installedNew = false, settingsAttempted = false, replayApplied = false;
  try {
    for (const asset of manifest.assets) {
      const destination = path.join(stagedUploads, ...asset.path.slice('uploads/'.length).split('/'));
      const resolved = path.resolve(destination);
      if (!resolved.startsWith(path.resolve(stagedUploads) + path.sep)) throw new Error('配置素材目标路径无效');
      await fsp.mkdir(path.dirname(destination), { recursive: true });
      await fsp.writeFile(destination, materialized.get(asset.entry), { flag: 'wx' });
    }
    // Snapshot the target after staging. Move the old upload tree directly into its backup.
    currentSettings = await readSettings();
    const targetReplay = replay === undefined ? undefined : await readReplaySettings?.();
    if (targetReplay !== undefined && applyReplaySettings) currentReplay = validateReplaySettings(targetReplay);
    fs.mkdirSync(backup, { recursive: true });
    if (currentReplay !== undefined) {
      fs.writeFileSync(path.join(backup, 'replay-settings.json'), JSON.stringify(currentReplay, null, 2) + '\n', { flag: 'wx' });
    }
    const settingsPath = path.join(dataDir, 'settings.json');
    if (currentSettings?.configurationExtras) {
      fs.writeFileSync(path.join(backup, 'settings.json'), JSON.stringify(currentSettings, null, 2) + '\n', { flag: 'wx' });
    } else if (fs.existsSync(settingsPath)) {
      fs.copyFileSync(settingsPath, path.join(backup, 'settings.json'), fs.constants.COPYFILE_EXCL);
    }
    if (fs.existsSync(uploadDir)) {
      ensureNoLinks(uploadDir);
      fs.renameSync(uploadDir, oldUploads);
      movedOld = true;
    }
    fs.renameSync(stagedUploads, uploadDir);
    installedNew = true;
    if (currentReplay !== undefined) {
      await applyReplaySettings(replay);
      replayApplied = true;
    }
    const destinationSettings = settings.output && currentSettings?.output
      ? { ...settings, output: { ...settings.output, displayId: currentSettings.output.displayId ?? '' } }
      : settings;
    settingsAttempted = true;
    await applySettings(destinationSettings);
    return { ok: true, backupName: path.relative(dataDir, backup).split(path.sep).join('/'), settings: destinationSettings };
  } catch (error) {
    // 先恢复素材目录，再应用旧配置，让恢复中的配置引用指向旧素材。
    const rollback = async () => {
      if (installedNew) fs.renameSync(uploadDir, stagedUploads);
      if (movedOld) fs.cpSync(oldUploads, uploadDir, { recursive: true, errorOnExist: true, force: false });
      try {
        if (settingsAttempted) await applySettings(currentSettings);
      } finally {
        if (replayApplied) await applyReplaySettings(currentReplay);
      }
    };
    try { await rollback(); }
    catch (issue) {
      const backupName = path.relative(dataDir, backup).split(path.sep).join('/');
      throw new Error(`配置未能完整恢复。原配置备份：${backupName}。${issue.message}`, { cause: error });
    }
    throw error;
  } finally {
    await fsp.rm(temporary, { recursive: true, force: true }).catch(() => {});
  }
}
