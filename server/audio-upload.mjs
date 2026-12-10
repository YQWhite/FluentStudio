import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
export const AUDIO_MAX_BYTES = 32 * 1024 * 1024;
export const AUDIO_TYPES = Object.freeze({ wav: 'audio/wav', mp3: 'audio/mpeg', ogg: 'audio/ogg', flac: 'audio/flac', m4a: 'audio/mp4' });
const invalid = () => { throw new Error('音频内容无效或已损坏，仅支持 WAV、MP3、OGG、FLAC、M4A'); };
const ascii = (bytes, start, length) => bytes.toString('ascii', start, start + length);
// WAV 格式块和数据块可能隔着其他块，遍历时还需跳过奇数长度块的填充字节。
function wav(bytes) {
  if (bytes.length < 44 || ascii(bytes, 8, 4) !== 'WAVE' || bytes.readUInt32LE(4) + 8 !== bytes.length) invalid();
  let format = false, audio = false;
  for (let offset = 12; offset < bytes.length;) {
    if (offset + 8 > bytes.length) invalid();
    const type = ascii(bytes, offset, 4), size = bytes.readUInt32LE(offset + 4), start = offset + 8;
    if (start + size > bytes.length) invalid();
    if (type === 'fmt ') {
      if (size < 16 || ![1,3,0xfffe].includes(bytes.readUInt16LE(start)) || bytes.readUInt16LE(start + 2) < 1 || bytes.readUInt16LE(start + 2) > 8 || bytes.readUInt32LE(start + 4) < 8000 || bytes.readUInt32LE(start + 4) > 384000 || !bytes.readUInt16LE(start + 12)) invalid();
      format = true;
    }
    if (type === 'data' && size > 0) audio = true;
    offset = start + size + size % 2;
  }
  if (!format || !audio) invalid();
}
// 首帧前可能有 ID3 标签，按标签长度跳过后，在有限范围内查找完整的音频帧。
function mp3(bytes) {
  let start = 0;
  if (ascii(bytes,0,3) === 'ID3') {
    if (bytes.length < 10 || ![2,3,4].includes(bytes[3]) || bytes.subarray(6,10).some(byte => byte & 128)) invalid();
    start = 10 + ((bytes[6] << 21) | (bytes[7] << 14) | (bytes[8] << 7) | bytes[9]) + (bytes[3] === 4 && bytes[5] & 16 ? 10 : 0);
  }
  for (let offset = start; offset + 4 <= Math.min(start + 4096, bytes.length); offset++) {
    if (bytes[offset] !== 255 || (bytes[offset+1] & 224) !== 224) continue;
    const version = (bytes[offset+1] >> 3) & 3, layer = (bytes[offset+1] >> 1) & 3, rateIndex = bytes[offset+2] >> 4, sampleIndex = (bytes[offset+2] >> 2) & 3;
    if (version === 1 || layer !== 1 || !rateIndex || rateIndex === 15 || sampleIndex === 3) continue;
    const bitrate = (version === 3 ? [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320] : [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160])[rateIndex];
    const sample = [44100,48000,32000][sampleIndex] / (version === 3 ? 1 : version === 2 ? 2 : 4);
    const length = Math.floor((version === 3 ? 144000 : 72000) * bitrate / sample) + ((bytes[offset+2] >> 1) & 1);
    if (length >= 24 && offset + length <= bytes.length) return;
  }
  invalid();
}
function ogg(bytes) {
  let first = true;
  for (let offset = 0; offset < bytes.length;) {
    if (offset + 27 > bytes.length || ascii(bytes,offset,4) !== 'OggS' || bytes[offset+4] !== 0) invalid();
    const segments = bytes[offset+26], start = offset + 27 + segments;
    if (start > bytes.length) invalid();
    const length = bytes.subarray(offset+27,start).reduce((total,value) => total + value, 0);
    if (start + length > bytes.length) invalid();
    if (first && (!(bytes[offset+5] & 2) || !(ascii(bytes,start,8) === 'OpusHead' && length >= 19 || bytes[start] === 1 && ascii(bytes,start+1,6) === 'vorbis' && length >= 30))) invalid();
    first = false; offset = start + length;
  }
  if (first) invalid();
}
function flac(bytes) {
  if (bytes.length < 44 || (bytes[4] & 127) !== 0 || bytes.readUIntBE(5,3) !== 34) invalid();
  let offset = 4, last = false;
  while (!last) {
    if (offset + 4 > bytes.length) invalid();
    last = !!(bytes[offset] & 128); const size = bytes.readUIntBE(offset+1,3); offset += 4 + size;
    if (offset > bytes.length) invalid();
  }
  if (offset + 2 > bytes.length || bytes[offset] !== 255 || (bytes[offset+1] & 252) !== 248) invalid();
}
// M4A 与 MP4 共用容器结构，遍历轨道确认文件含音频和媒体数据，并拒绝视频轨道。
function m4a(bytes) {
  let boxes = 0, audio = false, video = false, media = false, fileType = false;
  function walk(start, end, depth) {
    if (depth > 8) invalid();
    for (let offset = start; offset < end;) {
      if (++boxes > 10000 || offset + 8 > end) invalid();
      let size = bytes.readUInt32BE(offset), header = 8; const type = ascii(bytes,offset+4,4);
      if (size === 1) { if (offset+16 > end) invalid(); size = Number(bytes.readBigUInt64BE(offset+8)); header = 16; }
      if (size === 0) size = end - offset;
      if (!Number.isSafeInteger(size) || size < header || offset + size > end) invalid();
      const payload = offset + header;
      if (type === 'ftyp' && size >= header + 8) fileType = true;
      if (type === 'mdat' && size > header) media = true;
      if (type === 'hdlr' && size >= header + 12) { audio ||= ascii(bytes,payload+8,4) === 'soun'; video ||= ascii(bytes,payload+8,4) === 'vide'; }
      if (['moov','trak','mdia','minf','stbl'].includes(type)) walk(payload,offset+size,depth+1);
      offset += size;
    }
  }
  walk(0,bytes.length,0); if (!fileType || !audio || video || !media) invalid();
}
export function inspectAudio(bytes, name = '') {
  if (!Buffer.isBuffer(bytes) || bytes.length < 24 || bytes.length > AUDIO_MAX_BYTES) throw new Error('请选择小于等于 32 MiB 的音频文件');
  if (typeof name !== 'string' || name.length > 200 || /[\\/\x00-\x1f\x7f]/.test(name)) throw new Error('音频文件名无效');
  const magic = ascii(bytes,0,4);
  const extension = magic === 'RIFF' ? 'wav' : magic === 'OggS' ? 'ogg' : magic === 'fLaC' ? 'flac' : ascii(bytes,4,4) === 'ftyp' ? 'm4a' : ascii(bytes,0,3) === 'ID3' || bytes[0] === 255 && (bytes[1] & 224) === 224 ? 'mp3' : null;
  if (!extension) invalid();
  ({ wav, mp3, ogg, flac, m4a })[extension](bytes);
  if (name && path.extname(name).toLowerCase() !== '.' + extension) throw new Error('音频文件内容与扩展名不一致');
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  return { extension, mime: AUDIO_TYPES[extension], sha256, size: bytes.length, name: `${sha256}.${extension}` };
}
// 以内容摘要命名，允许复用已有的相同音频。新文件先写临时路径，再移动到对外引用的位置。
export function storeAudioUpload(bytes, uploadDir, filename = '') {
  const audio = inspectAudio(bytes,filename);
  fs.mkdirSync(uploadDir,{recursive:true});
  if (fs.lstatSync(uploadDir).isSymbolicLink() || !fs.statSync(uploadDir).isDirectory()) throw new Error('音频素材目录无效');
  const target = path.join(uploadDir,audio.name);
  if (fs.existsSync(target)) {
    if (fs.lstatSync(target).isSymbolicLink() || crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex') !== audio.sha256) throw new Error('现有音频素材冲突');
  } else {
    const temporary = path.join(uploadDir,'.audio-'+crypto.randomUUID());
    try { fs.writeFileSync(temporary,bytes,{flag:'wx'}); fs.renameSync(temporary,target); } finally { fs.rmSync(temporary,{force:true}); }
  }
  return { path: '/uploads/'+audio.name, size: audio.size, mime: audio.mime, sha256: audio.sha256 };
}
