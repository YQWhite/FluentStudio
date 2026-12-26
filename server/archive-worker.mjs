import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { parentPort, workerData } from 'node:worker_threads';
import { PACKAGE_LIMITS, inspectPackageMedia, assertPackageBudget } from './package-media.mjs';

const limits=PACKAGE_LIMITS[workerData.format],records=[],names=new Set();
let fd=null,offset=0,total=0;
const table=Uint32Array.from({length:256},(_,index)=>{let value=index;for(let bit=0;bit<8;bit++)value=value&1?0xedb88320^(value>>>1):value>>>1;return value>>>0;});
function crc32(bytes){let crc=-1;for(const byte of bytes)crc=table[(crc^byte)&255]^(crc>>>8);return(crc^-1)>>>0;}
function sourceBytes(source,max,reference){
  if(source?.filename){
    const before=fs.lstatSync(source.filename);if(!before.isFile()||before.isSymbolicLink())throw new Error(`素材不是常规文件：${reference}`);
    if(before.size>max)throw new Error(`素材 ${reference} 超过单文件 ${max/1024/1024} MiB 上限。拆分后再备份；本地使用不受影响。`);
    const input=fs.openSync(source.filename,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
    try{
      const opened=fs.fstatSync(input);
      if(!opened.isFile()||opened.size!==before.size||opened.ino!==before.ino||opened.dev!==before.dev)throw new Error(`打包期间素材文件变动：${reference}`);
      // A concurrently growing file cannot make readFileSync allocate past the cap.
      const bytes=Buffer.allocUnsafe(before.size);let position=0;
      while(position<bytes.length){const count=fs.readSync(input,bytes,position,bytes.length-position);if(!count)throw new Error(`打包期间素材文件变动：${reference}`);position+=count;}
      const after=fs.lstatSync(source.filename),end=fs.fstatSync(input),extra=Buffer.alloc(1);
      if(fs.readSync(input,extra,0,1)||after.isSymbolicLink()||before.mtimeMs!==end.mtimeMs||before.ctimeMs!==end.ctimeMs||before.ino!==after.ino||before.dev!==after.dev)throw new Error(`打包期间素材文件变动：${reference}`);
      return bytes;
    }finally{fs.closeSync(input);}
  }
  const bytes=Buffer.from(source);
  if(bytes.length>max)throw new Error(`素材 ${reference} 超过包单文件 ${max/1024/1024} MiB 上限；请拆分或更换素材后导出`);
  return bytes;
}
function write(bytes){assertPackageBudget(workerData.format,{archiveBytes:offset+bytes.length});if(fd===null)fd=fs.openSync(workerData.filename,'wx',0o600);let at=0;while(at<bytes.length)at+=fs.writeSync(fd,bytes,at,bytes.length-at);offset+=bytes.length;}
function add(filename,bytes){
  if(names.has(filename))return;
  assertPackageBudget(workerData.format,{entries:names.size+1,uncompressedBytes:total+bytes.length});
  const name=Buffer.from(filename),compressed=deflateRawSync(bytes),crc=crc32(bytes),local=Buffer.alloc(30),record=Buffer.alloc(46),start=offset;
  local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt16LE(0x800,6);local.writeUInt16LE(8,8);local.writeUInt32LE(crc,14);local.writeUInt32LE(compressed.length,18);local.writeUInt32LE(bytes.length,22);local.writeUInt16LE(name.length,26);
  record.writeUInt32LE(0x02014b50);record.writeUInt16LE(0x314,4);record.writeUInt16LE(20,6);record.writeUInt16LE(0x800,8);record.writeUInt16LE(8,10);record.writeUInt32LE(crc,16);record.writeUInt32LE(compressed.length,20);record.writeUInt32LE(bytes.length,24);record.writeUInt16LE(name.length,28);record.writeUInt32LE((0o100644<<16)>>>0,38);record.writeUInt32LE(start,42);
  write(local);write(name);write(compressed);records.push(record,name);names.add(filename);total+=bytes.length;
}
parentPort.on('message',({id,action,...input})=>{
  try{
    let result;
    if(action==='asset'||action==='inspect'){
      const bytes=sourceBytes(input.source,limits.fileBytes,input.reference),extension=inspectPackageMedia(input.reference,bytes,workerData.format),sha256=crypto.createHash('sha256').update(bytes).digest('hex'),entry=`assets/${sha256}${extension}`;
      if(action==='asset')add(entry,bytes);
      result={entry,sha256,size:bytes.length,extension};
    }else if(action==='entry'){
      const max=input.filename==='manifest.json'?limits.manifestBytes:limits.settingsBytes;
      if(!max||!['manifest.json','settings.json'].includes(input.filename))throw new Error('压缩包元数据路径无效');
      const bytes=sourceBytes(input.source,max,input.filename);add(input.filename,bytes);result={size:bytes.length};
    }else if(action==='finish'){
      const start=offset,directory=Buffer.concat(records),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(names.size,8);end.writeUInt16LE(names.size,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(start,16);write(directory);write(end);fs.closeSync(fd);fd=null;result={size:offset,uncompressedBytes:total,entries:names.size};
    }else throw new Error('未知压缩任务');
    parentPort.postMessage({id,result});
  }catch(error){parentPort.postMessage({id,error:{message:error.message,name:error.name}});}
});
