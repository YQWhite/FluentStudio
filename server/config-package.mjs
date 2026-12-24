import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import openZip from 'unzipper/lib/Open/directory.js';
import { PACKAGE_LIMITS, assertPackageBudget } from './package-media.mjs';
import { createArchive, readArchiveEntry as readEntry, extractArchiveEntry } from './archive.mjs';
import { canvasCssAssetReferences } from '../shared/canvas-node-css.mjs';
import { portableSettings, sanitize } from '../shared/portable-configuration.mjs';

const {archiveBytes:MAX_ARCHIVE,totalBytes:MAX_TOTAL,fileBytes:MAX_FILE,assets:MAX_FILES,settingsBytes:MAX_SETTINGS,manifestBytes:MAX_MANIFEST}=PACKAGE_LIMITS.configuration;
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

// 配置包保留素材原有相对路径，路径段须兼容 Windows 文件名规则。
function safeRelative(value) {
  if (typeof value !== 'string' || value.length > 240 || value.includes('\\') || /[:\x00-\x1f\x7f]/.test(value)) throw new Error('配置素材路径无效');
  const parts = value.split('/');
  if (parts[0] !== 'uploads' || parts.length < 2 || parts.length > 6 || parts.some(part => !/^[A-Za-z0-9][A-Za-z0-9._ -]{0,127}$/.test(part) || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw new Error('配置素材路径无效');
  return value;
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

async function scanUploads(uploadDir,{signal}={}) {
  const files = new Map(), paths = new Set(); let total = 0;
  async function scan(directory, relative = 'uploads') {
    let entries;
    try {
      if ((await fsp.lstat(directory)).isSymbolicLink()) throw new Error('上传素材目录不能是符号链接');
      entries = await fsp.readdir(directory, { withFileTypes: true });
    } catch (error) { if (error.code === 'ENOENT') return; throw error; }
    for (const entry of entries) {
      signal?.throwIfAborted();
      const filename = path.join(directory, entry.name), rel = relative + '/' + entry.name;
      if (entry.isSymbolicLink()) throw new Error('上传素材中含有符号链接');
      if (entry.isDirectory()) { await scan(filename, rel); continue; }
      if (!entry.isFile() || !EXTENSIONS.test(entry.name)) continue;
      safeRelative(rel);
      if (paths.has(rel.toLowerCase())) throw new Error('配置素材存在仅大小写不同的重复路径');
      paths.add(rel.toLowerCase());
      const stat=await fsp.stat(filename);
      if(stat.size>MAX_FILE)throw new Error(`素材 /${rel} 超过完整配置包单文件 64 MiB 上限；本地仍可使用，请拆分或更换素材后备份`);
      total+=stat.size;if(total>MAX_TOTAL||files.size>=MAX_FILES)throw new Error('配置素材总量或文件数量超出限制，请拆分备份');
      files.set(rel,{filename,size:stat.size});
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
export async function exportConfigurationPackage({ settings, uploadDir, validateConfiguration, replaySettings, fileOutput=false, signal, temporaryDirectory }) {
  signal?.throwIfAborted();
  const clean=portableSettings(sanitize(settings)),valid=validateConfiguration?validateConfiguration(clean):clean;
  const settingsBytes=Buffer.from(JSON.stringify(valid,null,2)+'\n');
  if(settingsBytes.length>MAX_SETTINGS)throw new Error('配置 JSON 超过 16 MiB');
  const uploads=await scanUploads(uploadDir,{signal}),references=uploadReferences(valid);
  for(const reference of references)if(!uploads.has(reference))throw new Error(`配置引用的上传素材不存在：/${reference}`);
  const archive=await createArchive({format:'configuration',signal,directory:temporaryDirectory}),assets=[];
  try {
    await archive.entry('settings.json',settingsBytes);
    let expanded=settingsBytes.length;
    for(const [relative,source] of uploads){
      const {entry,sha256:digest,size}=await archive.asset(relative,{filename:source.filename});
      expanded+=size;assertPackageBudget('configuration',{expandedBytes:expanded});
      assets.push({path:relative,entry,size,sha256:digest});
    }
    const manifestBytes=Buffer.from(JSON.stringify({format:'fluent-studio-complete-config',version:1,settingsSha256:sha256(settingsBytes),assets,...(replaySettings!==undefined?{replay:validateReplaySettings(replaySettings)}:{})}));
    assertPackageBudget('configuration',{manifestBytes:manifestBytes.length,expandedBytes:expanded+manifestBytes.length});
    await archive.entry('manifest.json',manifestBytes);return await archive.finish({fileOutput});
  }catch(error){await archive.dispose();throw error;}
}

// 先校验清单、配置和素材，再备份并替换目标数据。应用失败时按实际完成的步骤回滚。
export async function importConfigurationPackage(buffer, {
  uploadDir, dataDir, validateConfiguration, applySettings, readSettings, readReplaySettings, applyReplaySettings, signal,
}) {
  signal?.throwIfAborted();
  if (!Buffer.isBuffer(buffer) || buffer.length < 22 || buffer.length > MAX_ARCHIVE) throw new Error('完整配置包无效或超过 256 MiB');
  assertPackageBudget('configuration',{archiveBytes:buffer.length});
  const archive = await openZip({ size: async () => buffer.length, stream: (start, length) => Readable.from([buffer.subarray(start, length ? start + length : undefined)]) });
  if (!Array.isArray(archive.files) || archive.files.length < 2) throw new Error('完整配置包文件数量无效');
  assertPackageBudget('configuration',{entries:archive.files.length});
  const entries = new Map(); let total = 0;
  for (const entry of archive.files) {
    const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
    const pathName = entry.path;
    if (entry.type !== 'File' || (mode && mode !== 0x8000) || typeof pathName !== 'string' || pathName.startsWith('/') || pathName.includes('\\') || pathName.split('/').some(part => part === '.' || part === '..') || entries.has(pathName.toLowerCase())) throw new Error('完整配置包含非法路径、重复文件或链接');
    const allowed = pathName === 'manifest.json' || pathName === 'settings.json' || /^assets\/[a-f0-9]{64}\.(png|jpe?g|webp|gif|avif|bmp|svg|ico|ttf|otf|woff2?|wav|mp3|ogg|flac|m4a)$/i.test(pathName);
    const max = pathName === 'manifest.json' ? MAX_MANIFEST : pathName === 'settings.json' ? MAX_SETTINGS : MAX_FILE;
    if (!allowed || !Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0 || entry.uncompressedSize > max) throw new Error('完整配置包包含不支持或过大的文件');
    total += entry.uncompressedSize;assertPackageBudget('configuration',{uncompressedBytes:total});
    entries.set(pathName.toLowerCase(), entry);
  }
  const manifestEntry = entries.get('manifest.json'), settingsEntry = entries.get('settings.json');
  if (!manifestEntry || !settingsEntry) throw new Error('完整配置包缺少清单或程序配置');
  const manifestBytes = await readEntry(manifestEntry, MAX_MANIFEST,{signal}), manifest = JSON.parse(manifestBytes.toString('utf8'));
  if (manifest?.format !== 'fluent-studio-complete-config' || manifest.version !== 1 || !Array.isArray(manifest.assets) || manifest.assets.length > MAX_FILES || !/^[a-f0-9]{64}$/.test(manifest.settingsSha256)) throw new Error('完整配置包版本或清单无效');
  const replay = manifest.replay === undefined ? undefined : validateReplaySettings(manifest.replay);
  const settingsBytes = await readEntry(settingsEntry, MAX_SETTINGS,{signal});
  if (sha256(settingsBytes) !== manifest.settingsSha256) throw new Error('程序配置 SHA-256 校验失败');
  const inputSettings = JSON.parse(settingsBytes.toString('utf8'));
  if (!inputSettings || typeof inputSettings !== 'object' || Array.isArray(inputSettings)) throw new Error('程序配置必须为对象');
  if (JSON.stringify(sanitize(inputSettings)) !== JSON.stringify(inputSettings)) throw new Error('完整配置包不能包含账号或密钥字段');
  const portable = portableSettings(inputSettings);
  const settings = validateConfiguration ? validateConfiguration(portable) : portable;
  const validation=await createArchive({format:'configuration',signal});
  const stagingParent=path.resolve(dataDir),temporary=path.join(stagingParent,`.config-package-${crypto.randomUUID()}`),materializedDir=path.join(temporary,'materialized');
  try {
  await fsp.mkdir(materializedDir,{recursive:true});
  const materialized = new Map(), declaredEntries = new Set(['manifest.json', 'settings.json']), declaredPaths = new Map();
  let expandedSize = settingsBytes.length + manifestBytes.length;
  for (const asset of manifest.assets) {
    const relative = safeRelative(asset?.path), entryName = asset.entry, digest = asset.sha256;
    if (declaredPaths.has(relative.toLowerCase()) || !/^[a-f0-9]{64}$/.test(digest) || !Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > MAX_FILE || entryName !== `assets/${digest}${path.extname(relative).toLowerCase()}`) throw new Error('配置素材清单无效');
    declaredPaths.set(relative.toLowerCase(), relative);
    expandedSize += asset.size;
    assertPackageBudget('configuration',{expandedBytes:expandedSize});
    const entry = entries.get(entryName.toLowerCase());
    if (!entry) throw new Error('完整配置包缺少素材文件');
    if (materialized.has(entryName)) {
      if (materialized.get(entryName).size !== asset.size) throw new Error('配置素材大小不一致');
    } else {
      const filename=path.join(materializedDir,crypto.randomUUID());
      await extractArchiveEntry(entry,filename,asset.size,{signal});
      const inspected=await validation.inspect(relative,{filename});
      if(inspected.size!==asset.size||inspected.sha256!==digest)throw new Error('配置素材 SHA-256 校验失败');
      materialized.set(entryName,{filename,size:inspected.size});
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
  const stagedUploads = path.join(temporary, 'uploads');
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
      signal?.throwIfAborted();await fsp.copyFile(materialized.get(asset.entry).filename,destination,fs.constants.COPYFILE_EXCL);
    }
    // Snapshot the target after staging. Move the old upload tree directly into its backup.
    signal?.throwIfAborted();currentSettings = await readSettings();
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
    signal?.throwIfAborted();settingsAttempted = true;
    await applySettings(destinationSettings);signal?.throwIfAborted();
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
  }
  } finally {
    try{await validation.dispose();}
    finally{
      if(path.dirname(temporary)!==stagingParent||!path.basename(temporary).startsWith('.config-package-'))throw new Error('配置暂存路径无效');
      await fsp.rm(temporary,{recursive:true,force:true,maxRetries:10,retryDelay:50});
    }
  }
}
