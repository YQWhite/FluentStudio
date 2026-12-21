import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { inspectAudio } from '../server/audio-upload.mjs';
import { inspectAudioFile } from '../server/audio-file.mjs';
import { startServer } from '../server/index.mjs';
import { createMediaLease } from '../server/media-lease.mjs';
import { defaults, validateSettings } from '../shared/model.mjs';
import { captureLayout } from '../shared/layout-library.mjs';
import { exportLayoutPackage, importLayoutPackage } from '../server/layout-package.mjs';
const { safeFile }=createRequire(import.meta.url)('../electron/cloud-sync.cjs');
export function wavFixture(dataSize=64){const bytes=Buffer.alloc(44+dataSize);bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);bytes.writeUInt32LE(8000,24);bytes.writeUInt32LE(16000,28);bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34);bytes.write('data',36);bytes.writeUInt32LE(dataSize,40);return bytes;}
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
test('audio inspection validates WAV/MP3/OGG/FLAC/M4A containers and rejects extension substitution and truncated data',async()=>{
  const mp3=Buffer.alloc(834);mp3.set([255,251,144,0]);mp3.set([255,251,144,0],417);
  const head=Buffer.alloc(19);head.write('OpusHead');head[8]=1;head[9]=1;const ogg=Buffer.alloc(28+head.length);ogg.write('OggS');ogg[5]=2;ogg[26]=1;ogg[27]=head.length;head.copy(ogg,28);
  const flac=Buffer.alloc(48);flac.write('fLaC');flac[4]=128;flac.writeUIntBE(34,5,3);flac[42]=255;flac[43]=248;
  const box=(type,body)=>{const bytes=Buffer.alloc(8+body.length);bytes.writeUInt32BE(bytes.length);bytes.write(type,4);body.copy(bytes,8);return bytes;};
  const handler=Buffer.alloc(12);handler.write('soun',8);const m4a=Buffer.concat([box('ftyp',Buffer.from('M4A \0\0\0\0')),box('moov',box('trak',box('mdia',box('hdlr',handler)))),box('mdat',Buffer.from([1,2,3,4]))]);
  for(const [extension,bytes]of Object.entries({wav:wavFixture(),mp3,ogg,flac,m4a})){const result=inspectAudio(bytes,'音轨.'+extension);assert.equal(result.extension,extension);assert.equal(result.sha256,hash(bytes));assert.equal(result.size,bytes.length);assert.throws(()=>inspectAudio(bytes,'fake.exe'));assert.throws(()=>inspectAudio(bytes,'../track.'+extension));const file={size:bytes.length,read:async(offset,length)=>{assert.ok(offset>=0&&length>=0&&offset+length<=bytes.length);return bytes.subarray(offset,offset+length);}};assert.deepEqual(await inspectAudioFile(file,'音轨.'+extension),{extension,mime:result.mime});await assert.rejects(()=>inspectAudioFile(file,'fake.exe'));}
  const corrupt=wavFixture();corrupt.writeUInt32LE(0xffffff,40);for(const bytes of [Buffer.from('<script>alert(1)</script>'),corrupt,wavFixture().subarray(0,46)])assert.throws(()=>inspectAudio(bytes));
  const video=Buffer.from(m4a);video.write('vide',video.indexOf('soun'));assert.throws(()=>inspectAudio(video,'clip.m4a'));
});

test('OBS can take the program audio lease while the separate system monitor keeps playing', () => {
  const lease = createMediaLease();
  const native = crypto.randomUUID(), browser = crypto.randomUUID(), obs = crypto.randomUUID(), system = crypto.randomUUID();
  assert.equal(lease.claim(native, 'fallback').owner, true);
  assert.equal(lease.claim(system, 'system').owner, true);
  assert.equal(lease.claim(browser, 'main').owner, true);
  assert.equal(lease.claim(obs, 'obs').owner, true);
  assert.equal(lease.claim(native, 'fallback').owner, false);
  assert.equal(lease.claim(browser, 'main').owner, false);
  assert.equal(lease.claim(system, 'system').owner, true);
  lease.release(system);
  assert.equal(lease.claim(obs, 'obs').owner, true);
  assert.throws(() => lease.claim(browser, '__proto__'));
});
test('raw audio upload bypasses the JSON limit and stores a hashed immutable asset; malformed uploads write nothing',async()=>{
  const directory=await fsp.mkdtemp(path.join(os.tmpdir(),'fluent-audio-upload-'));let service;
  try{service=await startServer({port:0,dataDir:directory,distDir:path.join(directory,'dist')});const origin=`http://127.0.0.1:${service.port}`,bytes=wavFixture(3*1024*1024);
    const upload=()=>fetch(origin+'/api/audio?name=track.wav',{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:bytes});
    const response=await upload();assert.equal(response.status,200);const result=await response.json();assert.equal(result.path,'/uploads/'+hash(bytes)+'.wav');assert.equal(result.mime,'audio/wav');assert.equal(result.size,bytes.length);
    const asset=await fetch(origin+result.path);assert.equal(asset.status,200);assert.equal(hash(Buffer.from(await asset.arrayBuffer())),hash(bytes));assert.equal((await upload()).status,200);assert.equal(fs.readdirSync(path.join(directory,'uploads')).length,1);
    const bad=await fetch(origin+'/api/audio?name=wrong.mp3',{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:bytes});assert.equal(bad.status,400);assert.equal(fs.readdirSync(path.join(directory,'uploads')).length,1);
    const large=wavFixture(40*1024*1024),largeResponse=await fetch(origin+'/api/audio?name=large.wav',{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:large});assert.equal(largeResponse.status,200);assert.equal((await largeResponse.json()).size,large.length);assert.equal(fs.readdirSync(path.join(directory,'uploads')).length,2);
    const forbidden=await fetch(origin+'/api/audio?name=track.wav',{method:'POST',headers:{'Content-Type':'application/octet-stream',Origin:'https://untrusted.invalid'},body:bytes});assert.equal(forbidden.status,403);
  }finally{await service?.close();await fsp.rm(directory,{recursive:true,force:true});}
});
test('audio is bundled, integrity-checked, rewritten and accepted by native/cloud file sync without raising limits',async()=>{
  const directory=await fsp.mkdtemp(path.join(os.tmpdir(),'fluent-audio-package-'));
  try{const settings=structuredClone(defaults);settings.teams.A.logo='';settings.teams.B.logo='';settings.media.pause.enabled=true;settings.media.pause.asset='/uploads/pause.wav';const bytes=wavFixture();
    const bundle=await exportLayoutPackage({layouts:[{id:'layout-audio',name:'音频方案',createdAt:1,updatedAt:1,configuration:captureLayout(settings)}],readAsset:async reference=>{assert.equal(reference,'/uploads/pause.wav');return bytes;}});
    const restored=await importLayoutPackage(bundle,{validateConfiguration:validateSettings,uploadDir:path.join(directory,'uploads')});const asset=restored[0].configuration.media.pause.asset;assert.equal(asset,'/uploads/'+hash(bytes)+'.wav');assert.equal(hash(fs.readFileSync(path.join(directory,asset.slice(1)))),hash(bytes));
    for(const ext of ['wav','mp3','ogg','flac','m4a'])assert.equal(safeFile('uploads/'+hash(bytes)+'.'+ext),'uploads/'+hash(bytes)+'.'+ext);
  }finally{await fsp.rm(directory,{recursive:true,force:true});}
});
test('one local audio lease is active across sources; expiry, release and invalid IDs are bounded',()=>{
  let now=100;const lease=createMediaLease({now:()=>now}),one=crypto.randomUUID(),two=crypto.randomUUID();assert.equal(lease.claim(one).owner,true);assert.equal(lease.claim(two).owner,false);now+=4999;assert.equal(lease.claim(two).owner,false);now++;assert.equal(lease.claim(two).owner,true);lease.release(one);assert.equal(lease.claim(one).owner,false);lease.release(two);assert.equal(lease.claim(one).owner,true);assert.throws(()=>lease.claim('__proto__'));lease.clear();assert.equal(lease.claim(two).owner,true);
});
