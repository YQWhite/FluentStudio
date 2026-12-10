import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { releaseStorage } from './release-storage.mjs';

export const PROMO_MAX_BYTES = 1024 * 1024 * 1024;
const MP4_BRANDS = new Set(['isom','iso2','iso3','iso4','iso5','iso6','mp41','mp42','avc1','M4V ']);
const failure = (message,status=400) => Object.assign(new Error(message),{status});
const manifestPath = cfg => path.join(cfg.dataDir,'public-media','promo.json');

export function promoStorageOrigin(endpoint = process.env.FLUENT_S3_ENDPOINT || 'https://cn-nb2.rains3.com') {
  const url = new URL(endpoint);
  if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw failure('宣传片存储需要有效的 HTTPS 源');
  return url.origin;
}
function validateManifest(input) {
  if(!input||input.version!==1||!/^[a-f0-9]{64}$/.test(input.sha256)||input.objectKey!==`website/promo/${input.sha256}.mp4`||!Number.isSafeInteger(input.size)||input.size<40||input.size>PROMO_MAX_BYTES||input.mime!=='video/mp4'||!Number.isFinite(input.duration)||input.duration<=0||input.duration>7200||!Number.isSafeInteger(input.publishedAt)||input.publishedAt<=0)throw failure('宣传片清单无效',503);
  for(const key of ['width','height'])if(input[key]!==undefined&&(!Number.isSafeInteger(input[key])||input[key]<16||input[key]>16384))throw failure('宣传片尺寸无效',503);
  return {version:1,objectKey:input.objectKey,sha256:input.sha256,size:input.size,mime:'video/mp4',duration:input.duration,publishedAt:input.publishedAt,...(input.width===undefined?{}:{width:input.width}),...(input.height===undefined?{}:{height:input.height})};
}
export function readPromoManifest(cfg) {
  const filename=manifestPath(cfg);
  try {
    const info=fs.lstatSync(filename);
    if(!info.isFile()||info.isSymbolicLink()||info.size>8192)throw failure('宣传片清单无效',503);
    return validateManifest(JSON.parse(fs.readFileSync(filename,'utf8')));
  }catch(error){if(error.code==='ENOENT')return null;throw failure('宣传片清单暂时不可用',503);}
}

// Read box headers/metadata in bounded chunks; mdat is never buffered in RAM.
export async function inspectPromoVideo(filename) {
  const info=await fsp.lstat(filename);
  if(!info.isFile()||info.isSymbolicLink()||path.extname(filename).toLowerCase()!=='.mp4'||info.size<40||info.size>PROMO_MAX_BYTES)throw failure('宣传片需要小于等于 1 GiB 的 MP4 文件');
  const file=await fsp.open(filename,'r');let boxes=0,ftyp=false,media=false,movie=false,video=false,duration=null;
  async function read(position,size) { const bytes=Buffer.alloc(size);const result=await file.read(bytes,0,size,position);if(result.bytesRead!==size)throw failure('宣传片文件不完整');return bytes; }
  async function scan(start,end,depth=0) {
    if(depth>8)throw failure('MP4 嵌套过深');
    for(let offset=start;offset<end;){
      if(++boxes>100000||offset+8>end)throw failure('MP4 容器结构无效');
      const header=await read(offset,Math.min(16,end-offset));let size=header.readUInt32BE(0),headerSize=8;const type=header.toString('ascii',4,8);
      if(size===1){if(header.length<16)throw failure('MP4 头部无效');size=Number(header.readBigUInt64BE(8));headerSize=16;}
      if(size===0)size=end-offset;
      if(!Number.isSafeInteger(size)||size<headerSize||offset+size>end)throw failure('MP4 数据边界无效');
      const payload=offset+headerSize,length=size-headerSize;
      if(type==='ftyp'&&depth===0){if(length<8||length>4096)throw failure('MP4 品牌声明无效');const brands=await read(payload,length);for(let index=0;index+4<=brands.length;index+=4)if(index!==4&&MP4_BRANDS.has(brands.toString('ascii',index,index+4)))ftyp=true;}
      if(type==='mdat'&&depth===0&&length>0)media=true;
      if(type==='moov'&&depth===0)movie=true;
      if(type==='hdlr'&&length>=12){const bytes=await read(payload,12);if(bytes.toString('ascii',8,12)==='vide')video=true;}
      if(type==='mvhd'&&length>=20){const bytes=await read(payload,Math.min(length,40)),version=bytes[0],scale=version===0?bytes.readUInt32BE(12):version===1&&bytes.length>=32?bytes.readUInt32BE(20):0;const ticks=version===0?bytes.readUInt32BE(16):version===1&&bytes.length>=32?Number(bytes.readBigUInt64BE(24)):0;if(scale>0&&Number.isSafeInteger(ticks)&&ticks>0)duration=ticks/scale;}
      if(['moov','trak','mdia'].includes(type))await scan(payload,offset+size,depth+1);
      offset+=size;
    }
  }
  try{await scan(0,info.size);}finally{await file.close();}
  if(!ftyp||!media||!movie||!video||!Number.isFinite(duration)||duration<=0||duration>7200)throw failure('宣传片缺少有效 MP4 视频轨、时长或媒体数据');
  const hash=crypto.createHash('sha256');let size=0;
  for await(const chunk of fs.createReadStream(filename)){size+=chunk.length;if(size>info.size)throw failure('宣传片在读取时改变');hash.update(chunk);}
  const after=await fsp.lstat(filename);if(size!==info.size||after.size!==info.size||after.mtimeMs!==info.mtimeMs||after.ino!==info.ino)throw failure('宣传片在读取时改变');
  return {size,sha256:hash.digest('hex'),duration};
}

// 上传后回读校验对象，再用临时文件替换站点清单，避免页面拿到未就绪的视频地址。
export async function publishPromoVideo({cfg,filename,duration,width,height,storage=releaseStorage(),now=Date.now()}) {
  if(!storage.configured)throw failure('宣传片 S3 存储尚未配置',503);
  const inspected=await inspectPromoVideo(filename);
  if(duration!==undefined&&(!Number.isFinite(duration)||duration<=0||duration>7200||Math.abs(duration-inspected.duration)>Math.max(.5,inspected.duration*.02)))throw failure('提供的宣传片时长与 MP4 容器不一致');
  const manifest=validateManifest({version:1,objectKey:`website/promo/${inspected.sha256}.mp4`,...inspected,mime:'video/mp4',publishedAt:now,...(width===undefined?{}:{width}),...(height===undefined?{}:{height})});
  await storage.putFile({key:manifest.objectKey,filename,size:manifest.size,sha256:manifest.sha256,contentType:'video/mp4'});
  await storage.verify(manifest.objectKey,{size:manifest.size,sha256:manifest.sha256});
  const directory=path.dirname(manifestPath(cfg));await fsp.mkdir(directory,{recursive:true,mode:0o700});
  if((await fsp.lstat(directory)).isSymbolicLink())throw failure('宣传片清单目录无效');
  const temporary=path.join(directory,'.promo-'+crypto.randomUUID()+'.json');
  try{const handle=await fsp.open(temporary,'wx',0o600);try{await handle.writeFile(JSON.stringify(manifest,null,2)+'\n');await handle.sync();}finally{await handle.close();}await fsp.rename(temporary,manifestPath(cfg));}finally{await fsp.rm(temporary,{force:true});}
  return manifest;
}

// 仅在清单缺失时回退到站点自带视频，已配置的宣传片使用与 GET 或 HEAD 请求方法一致的签名链接。
export async function promoVideoRedirect({cfg,storage,endpoint,bucket=process.env.FLUENT_S3_BUCKET||'fluentstudio',method='GET'}) {
  const manifest=readPromoManifest(cfg);
  if(!manifest)return{url:'/assets/product-film.mp4',fallback:true};
  if(!storage.configured)throw failure('宣传片存储暂时不可用',503);
  const url=new URL(await storage.presignedGet(manifest.objectKey,{filename:'FluentStudio-Promo.mp4',contentType:'video/mp4',expiresIn:300,disposition:'inline',method}));
  const origin=promoStorageOrigin(endpoint);
  if(!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)||url.origin!==origin||url.username||url.password||url.hash||url.pathname!==`/${bucket}/${manifest.objectKey}`)throw failure('宣传片存储链接无效',503);
  return{url:url.href,fallback:false};
}
