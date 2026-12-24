import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import openZip from 'unzipper/lib/Open/directory.js';
import { validateLayoutLibrary, upgradeLegacyLayout, upgradeLayoutConfiguration } from '../shared/layout-library.mjs';
import { defaults, validateSettings } from '../shared/model.mjs';
import { PACKAGE_LIMITS, assertPackageBudget } from './package-media.mjs';
import { createArchive, readArchiveEntry as readEntry, extractArchiveEntry } from './archive.mjs';
import fsp from 'node:fs/promises';

const MAX = PACKAGE_LIMITS.layout.archiveBytes, MAX_FILE = PACKAGE_LIMITS.layout.fileBytes;
const assetTokens = () => /https?:\/\/[^\s"'()<>]+|\/\/[^\s"'()<>]+|\/(?:uploads|assets)\/[A-Za-z0-9_%./-]+/gi;
const localToken = value => /^\/(?:uploads|assets)\//.test(value);
const references = value => typeof value === 'string' ? (value.match(assetTokens()) || []).filter(localToken) : Array.isArray(value) ? value.flatMap(references) : value && typeof value === 'object' ? Object.values(value).flatMap(references) : [];
function safeReference(value) {
  const decoded = decodeURIComponent(value);
  if (!/^\/(uploads|assets)\/[A-Za-z0-9_./-]+$/.test(decoded) || decoded.split('/').some(part => part === '.' || part === '..')) throw new Error('布局素材路径无效');
  return decoded;
}
// 只打包方案引用的本地素材，按内容去重，清单仍保留每条原始引用。
export async function exportLayoutPackage({ layouts, readAsset, fileOutput=false, signal, temporaryDirectory, validateConfiguration=validateSettings }) {
  if(!Array.isArray(layouts)||!layouts.length)throw new Error('请选择至少一套布局');
  layouts=validateLayoutLibrary({version:2,activeId:layouts[0]?.id,items:layouts},validateConfiguration).items;
  const archive=await createArchive({format:'layout',signal,directory:temporaryDirectory}),assets=[];
  try {
    for(const original of new Set(layouts.flatMap(item=>references(item.configuration)))) {
      signal?.throwIfAborted();const reference=safeReference(original),source=await readAsset(reference);
      if(!source)throw new Error(`找不到布局素材：${reference}`);
      const {entry,sha256,size}=await archive.asset(reference,source);
      assets.push({path:original,entry,sha256,size});
      assertPackageBudget('layout',{assets:assets.length});
    }
    await archive.entry('manifest.json',Buffer.from(JSON.stringify({format:'fluent-studio-layouts',version:3,layouts,assets})));
    return await archive.finish({fileOutput});
  } catch(error) {await archive.dispose();throw error;}
}
// 把包内引用改写为本机按摘要命名的上传路径，校验改写后的布局再写素材。版本 1 需要借助当前设置迁移。
export async function importLayoutPackage(buffer, { validateConfiguration, uploadDir, baseSettings = defaults, signal }) {
  signal?.throwIfAborted();
  if (!Buffer.isBuffer(buffer) || buffer.length > MAX || buffer.length < 22) throw new Error('布局包无效或超过 256 MB');
  const archive = await openZip({ size: async () => buffer.length, stream: (start, length) => Readable.from([buffer.subarray(start, length ? start + length : undefined)]) });
  assertPackageBudget('layout',{archiveBytes:buffer.length,entries:archive.files.length});
  const entries = new Map(); let total = 0;
  for (const entry of archive.files) {
    const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
    if (entry.type !== 'File' || (mode && mode !== 0x8000) || !/^(manifest\.json|assets\/[a-f0-9]{64}\.(png|jpe?g|webp|svg|ttf|otf|woff2?|wav|mp3|ogg|flac|m4a))$/.test(entry.path) || entries.has(entry.path.toLowerCase()) || !Number.isSafeInteger(entry.uncompressedSize)||entry.uncompressedSize<0||entry.uncompressedSize > (entry.path === 'manifest.json' ? PACKAGE_LIMITS.layout.manifestBytes : MAX_FILE)) throw new Error('布局包包含非法路径、重复文件或过大文件');
    total += entry.uncompressedSize;assertPackageBudget('layout',{uncompressedBytes:total});entries.set(entry.path.toLowerCase(), entry);
  }
  const manifestEntry = entries.get('manifest.json'); if (!manifestEntry) throw new Error('布局包缺少清单');
  const manifest = JSON.parse((await readEntry(manifestEntry, PACKAGE_LIMITS.layout.manifestBytes,{signal})).toString('utf8'));
  if (manifest.format !== 'fluent-studio-layouts' || ![1,2,3].includes(manifest.version) || !Array.isArray(manifest.layouts) || !manifest.layouts.length || !Array.isArray(manifest.assets)) throw new Error('UI 方案包版本或清单无效');
  assertPackageBudget('layout',{assets:manifest.assets.length});
  const libraryVersion=manifest.version===1?1:2;
  const layouts = validateLayoutLibrary({ version: libraryVersion, activeId: manifest.layouts[0]?.id, items: manifest.layouts }, validateConfiguration).items;
  const validation=await createArchive({format:'layout',signal}),created=[];
  try {
  const mapping=new Map(),materialized=new Map(),declaredEntries=new Set(['manifest.json']);
  for(const asset of manifest.assets){
    safeReference(asset.path);const entry=entries.get(asset.entry);
    if(!entry||!/^assets\/[a-f0-9]{64}\./.test(asset.entry)||!/^[a-f0-9]{64}$/.test(asset.sha256)||!Number.isSafeInteger(asset.size)||asset.size<4||asset.size>MAX_FILE||mapping.has(asset.path))throw new Error('布局素材清单无效');
    const extension=path.extname(asset.path).toLowerCase(),name=`${asset.sha256}${extension}`;
    if(asset.entry!==`assets/${name}`)throw new Error('布局素材清单与内容摘要路径不符');
    if(!materialized.has(name)){
      const filename=path.join(validation.temporary,crypto.randomUUID());
      await extractArchiveEntry(entry,filename,asset.size,{signal});
      const inspected=await validation.inspect(asset.path,{filename});
      if(inspected.size!==asset.size||inspected.sha256!==asset.sha256)throw new Error('布局素材完整性校验失败');
      materialized.set(name,{filename,size:inspected.size});
    }else if(materialized.get(name).size!==asset.size)throw new Error('布局素材大小不一致');
    declaredEntries.add(asset.entry);mapping.set(asset.path,`/uploads/${name}`);
  }
  if(entries.size!==declaredEntries.size||[...entries.keys()].some(name=>!declaredEntries.has(name)))throw new Error('布局包含清单未声明的文件');
  for (const reference of layouts.flatMap(item => references(item.configuration))) if (!mapping.has(reference)) throw new Error(`布局包缺少素材：${reference}`);
  const rewrite = value => typeof value === 'string' ? value.replace(assetTokens(), reference => localToken(reference) ? mapping.get(reference) || reference : reference) : Array.isArray(value) ? value.map(rewrite) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key,entry]) => [key,rewrite(entry)])) : value;
  const rewritten = layouts.map(item => ({ ...item, configuration: rewrite(item.configuration) }));
  validateLayoutLibrary({ version: libraryVersion, activeId: rewritten[0].id, items: rewritten }, validateConfiguration);
  fs.mkdirSync(uploadDir, { recursive: true });
  if (fs.lstatSync(uploadDir).isSymbolicLink()) throw new Error('素材目录不能是符号链接');
  // Preflight every conflict before creating any files in the user's upload tree.
  for(const [name,file] of materialized){const target=path.join(uploadDir,name);if(fs.existsSync(target)){if(fs.lstatSync(target).isSymbolicLink())throw new Error('现有素材与导入素材冲突');const current=await validation.inspect(name,{filename:target});if(current.sha256!==name.split('.')[0]||current.size!==file.size)throw new Error('现有素材与导入素材冲突');}}
  for(const [name,file] of materialized){signal?.throwIfAborted();const target=path.join(uploadDir,name);if(!fs.existsSync(target)){await fsp.copyFile(file.filename,target,fs.constants.COPYFILE_EXCL);created.push(target);}}
  signal?.throwIfAborted();
  return manifest.version === 1 ? rewritten.map(item => upgradeLegacyLayout(item, baseSettings)) : rewritten.map(item=>({...item,configuration:upgradeLayoutConfiguration(item.configuration)}));
  }catch(error){for(const filename of created)await fsp.rm(filename,{force:true}).catch(()=>{});throw error;}
  finally{await validation.dispose();}
}
