import path from 'node:path';
import { inspectAudio } from './audio-upload.mjs';

const MiB = 1024 * 1024;
export const PACKAGE_LIMITS = Object.freeze({
  layout: Object.freeze({ archiveBytes:256*MiB, totalBytes:256*MiB, fileBytes:32*MiB, manifestBytes:16*MiB, entries:3001, assets:6000 }),
  configuration: Object.freeze({ archiveBytes:256*MiB, totalBytes:512*MiB, fileBytes:64*MiB, manifestBytes:4*MiB, settingsBytes:16*MiB, entries:5002, assets:5000 }),
});
export function assertPackageBudget(format,values) {
  const limits=PACKAGE_LIMITS[format],keys={archiveBytes:'archiveBytes',uncompressedBytes:'totalBytes',expandedBytes:'totalBytes',entries:'entries',assets:'assets',manifestBytes:'manifestBytes',settingsBytes:'settingsBytes'};
  if(!limits)throw new Error('归档格式无效');
  for(const [key,value]of Object.entries(values))if(!Object.hasOwn(keys,key)||!Number.isSafeInteger(value)||value<0||value>limits[keys[key]])throw new Error(`归档 ${key} 超过容量限制，请拆分导出`);
}
function safeSvg(bytes) {
  const source=bytes.toString('utf8');
  if(!/<svg[\s>]/i.test(source)||/<\s*(script|foreignObject|iframe|object|embed)\b|\bon[a-z]+\s*=|<!\s*(?:ENTITY|DOCTYPE)|@import|expression\s*\(/i.test(source))return false;
  for(const match of source.matchAll(/(?:\b|:)(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi))if(!/^#[A-Za-z0-9_.:-]+$/.test((match[1]??match[2]??match[3]).trim()))return false;
  for(const match of source.matchAll(/url\s*\(([^)]*)\)/gi))if(!/^["']?#[A-Za-z0-9_.:-]+["']?$/.test(match[1].trim()))return false;
  return true;
}
export function inspectPackageMedia(filename,bytes,format) {
  const limits=PACKAGE_LIMITS[format],extension=path.extname(filename).toLowerCase();
  if(!limits||!Buffer.isBuffer(bytes)||bytes.length<4||bytes.length>limits.fileBytes)throw new Error(`素材 ${filename} 超过此${format==='layout'?'布局':'完整配置'}包单文件 ${limits?.fileBytes/MiB} MiB 上限；本地素材仍可使用，请拆分或更换素材后导出`);
  if(['.wav','.mp3','.ogg','.flac','.m4a'].includes(extension)){inspectAudio(bytes,path.basename(filename));return extension;}
  const allowed=format==='layout'?['.png','.jpg','.jpeg','.webp','.svg','.ttf','.otf','.woff','.woff2']:['.png','.jpg','.jpeg','.webp','.gif','.avif','.bmp','.svg','.ico','.ttf','.otf','.woff','.woff2'];
  if(!allowed.includes(extension))throw new Error(`不支持的包内素材格式：${filename}`);
  const magic=bytes.toString('ascii',0,4);
  const valid=extension==='.png'?bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
    :['.jpg','.jpeg'].includes(extension)?bytes[0]===255&&bytes[1]===216
    :extension==='.webp'?magic==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'
    :extension==='.avif'?/avif|avis/.test(bytes.toString('ascii',4,16))
    :extension==='.gif'?['GIF87a','GIF89a'].includes(bytes.toString('ascii',0,6))
    :extension==='.bmp'?bytes.toString('ascii',0,2)==='BM'
    :extension==='.ico'?bytes.readUInt32LE(0)===0x10000
    :extension==='.ttf'?bytes.readUInt32BE(0)===0x00010000||magic==='true'
    :extension==='.otf'?magic==='OTTO':extension==='.woff'?magic==='wOFF':extension==='.woff2'?magic==='wOF2':safeSvg(bytes);
  if(!valid)throw new Error(`素材内容与格式不符：${filename}`);
  return extension;
}
