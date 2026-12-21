import path from 'node:path';
import { AUDIO_TYPES } from './audio-upload.mjs';

// Validate containers through bounded reads; a long pause track need not fit in RAM.
export async function inspectAudioFile({ size, read }, name = '') {
  const invalid = () => { throw new Error('音频内容无效或已损坏，仅支持 WAV、MP3、OGG、FLAC、M4A'); };
  if (size < 24) invalid();
  if (typeof name !== 'string' || name.length > 200 || /[\\/\x00-\x1f\x7f]/.test(name)) throw new Error('音频文件名无效');
  const head = await read(0, Math.min(size, 44)), magic = head.toString('ascii',0,4);
  const extension = magic === 'RIFF' ? 'wav' : magic === 'OggS' ? 'ogg' : magic === 'fLaC' ? 'flac'
    : head.toString('ascii',4,8) === 'ftyp' ? 'm4a' : head.toString('ascii',0,3) === 'ID3' || head[0] === 255 && (head[1] & 224) === 224 ? 'mp3' : null;
  if (!extension) invalid();
  if (extension === 'wav') {
    if (size < 44 || head.toString('ascii',8,12) !== 'WAVE' || head.readUInt32LE(4) + 8 !== size) invalid();
    let format = false, audio = false;
    for (let offset = 12; offset < size;) {
      const chunk = await read(offset,8), type = chunk.toString('ascii',0,4), length = chunk.readUInt32LE(4), start = offset + 8;
      if (start + length > size) invalid();
      if (type === 'fmt ') {
        if (length < 16) invalid(); const fmt = await read(start,16);
        if (![1,3,0xfffe].includes(fmt.readUInt16LE(0)) || fmt.readUInt16LE(2) < 1 || fmt.readUInt16LE(2) > 8 || fmt.readUInt32LE(4) < 8000 || fmt.readUInt32LE(4) > 384000 || !fmt.readUInt16LE(12)) invalid();
        format = true;
      }
      if (type === 'data' && length > 0) audio = true;
      offset = start + length + length % 2;
    }
    if (!format || !audio) invalid();
  } else if (extension === 'mp3') {
    let start = 0, found = false;
    if (head.toString('ascii',0,3) === 'ID3') {
      if (![2,3,4].includes(head[3]) || head.subarray(6,10).some(byte => byte & 128)) invalid();
      start = 10 + ((head[6] << 21) | (head[7] << 14) | (head[8] << 7) | head[9]) + (head[3] === 4 && head[5] & 16 ? 10 : 0);
    }
    const bytes = await read(start,Math.min(4100,size-start));
    for (let offset=0;offset+4<=Math.min(4096,bytes.length);offset++) {
      if (bytes[offset] !== 255 || (bytes[offset+1]&224) !== 224) continue;
      const version=(bytes[offset+1]>>3)&3,layer=(bytes[offset+1]>>1)&3,rateIndex=bytes[offset+2]>>4,sampleIndex=(bytes[offset+2]>>2)&3;
      if(version===1||layer!==1||!rateIndex||rateIndex===15||sampleIndex===3)continue;
      const bitrate=(version===3?[0,32,40,48,56,64,80,96,112,128,160,192,224,256,320]:[0,8,16,24,32,40,48,56,64,80,96,112,128,144,160])[rateIndex];
      const sample=[44100,48000,32000][sampleIndex]/(version===3?1:version===2?2:4);
      const length=Math.floor((version===3?144000:72000)*bitrate/sample)+((bytes[offset+2]>>1)&1);
      if(length>=24&&start+offset+length<=size){found=true;break;}
    }
    if(!found)invalid();
  } else if (extension === 'ogg') {
    let first = true;
    for(let offset=0;offset<size;) {
      const page=await read(offset,27);if(page.toString('ascii',0,4)!=='OggS'||page[4]!==0)invalid();
      const segments=await read(offset+27,page[26]),length=segments.reduce((total,v)=>total+v,0),start=offset+27+page[26];
      if(start+length>size)invalid();
      if(first){const packet=await read(start,Math.min(length,30));if(!(page[5]&2)||!(packet.toString('ascii',0,8)==='OpusHead'&&length>=19||packet[0]===1&&packet.toString('ascii',1,7)==='vorbis'&&length>=30))invalid();}
      first=false;offset=start+length;
    }
  } else if (extension === 'flac') {
    if(size<44||(head[4]&127)!==0||head.readUIntBE(5,3)!==34)invalid();
    let offset=4,last=false;
    while(!last){const block=await read(offset,4);last=!!(block[0]&128);offset+=4+block.readUIntBE(1,3);if(offset>size)invalid();}
    const frame=await read(offset,2);if(frame[0]!==255||(frame[1]&252)!==248)invalid();
  } else {
    let boxes=0,audio=false,video=false,media=false,fileType=false;
    async function walk(start,end,depth){
      if(depth>8)invalid();
      for(let offset=start;offset<end;){
        if(++boxes>10000||offset+8>end)invalid();const box=await read(offset,8);let length=box.readUInt32BE(0),header=8;const type=box.toString('ascii',4,8);
        if(length===1){if(offset+16>end)invalid();length=Number((await read(offset+8,8)).readBigUInt64BE(0));header=16;}
        if(length===0)length=end-offset;
        if(!Number.isSafeInteger(length)||length<header||offset+length>end)invalid();const payload=offset+header;
        if(type==='ftyp'&&length>=header+8)fileType=true;
        if(type==='mdat'&&length>header)media=true;
        if(type==='hdlr'&&length>=header+12){const kind=(await read(payload+8,4)).toString('ascii');audio||=kind==='soun';video||=kind==='vide';}
        if(['moov','trak','mdia','minf','stbl'].includes(type))await walk(payload,offset+length,depth+1);
        offset+=length;
      }
    }
    await walk(0,size,0);if(!fileType||!audio||video||!media)invalid();
  }
  if(name&&path.extname(name).toLowerCase()!=='.'+extension)throw new Error('音频文件内容与扩展名不一致');
  return { extension, mime:AUDIO_TYPES[extension] };
}
