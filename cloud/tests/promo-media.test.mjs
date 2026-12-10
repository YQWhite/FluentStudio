import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.mjs';
import { createSite } from '../site.mjs';
import { inspectPromoVideo, publishPromoVideo, readPromoManifest, promoVideoRedirect, promoStorageOrigin, PROMO_MAX_BYTES } from '../promo-media.mjs';

function mp4({duration=45,handler='vide',badBoundary=false}={}) {
  const box=(name,body)=>{const bytes=Buffer.alloc(8+body.length);bytes.writeUInt32BE(bytes.length);bytes.write(name,4);body.copy(bytes,8);return bytes;};
  const mvhd=Buffer.alloc(24);mvhd.writeUInt32BE(1000,12);mvhd.writeUInt32BE(duration*1000,16);
  const hdlr=Buffer.alloc(12);hdlr.write(handler,8);
  const bytes=Buffer.concat([box('ftyp',Buffer.from('isom\0\0\0\0isommp42')),box('moov',Buffer.concat([box('mvhd',mvhd),box('trak',box('mdia',box('hdlr',hdlr)))])),box('mdat',Buffer.from('fixture-video-payload'))]);
  if(badBoundary)bytes.writeUInt32BE(bytes.length+1000);return bytes;
}
function fixture(t) {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'fluent-promo-video-')),cfg=config({dataDir:directory,cookieSecure:false});
  const filename=path.join(directory,'宣传片.mp4');fs.writeFileSync(filename,mp4());
  const cleanup=[];t.after(async()=>{for(const fn of cleanup)await fn();fs.rmSync(directory,{recursive:true,force:true});});return{cfg,directory,filename,cleanup};
}
function storage() {
  const objects=new Map(),calls=[];return{configured:true,objects,calls,failVerify:false,
    async putFile(input){calls.push(['put',input.key,input.contentType]);objects.set(input.key,fs.readFileSync(input.filename));},
    async verify(key,expected){calls.push(['verify',key]);if(this.failVerify)throw new Error('verification failed');const bytes=objects.get(key);assert.equal(bytes.length,expected.size);assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),expected.sha256);},
    async presignedGet(key,options){calls.push(['presign',key,options]);return 'https://cn-nb2.rains3.com/fluentstudio/'+key+'?X-Amz-Signature=fixture';},
  };
}
test('publisher validates MP4 structure/duration and only atomically activates after complete private-S3 verification',async t=>{
  const {cfg,filename,directory}=fixture(t),s3=storage();
  const info=await inspectPromoVideo(filename);assert.equal(info.duration,45);assert.equal(info.size,fs.statSync(filename).size);
  const result=await publishPromoVideo({cfg,filename,duration:45,width:1920,height:1080,storage:s3,now:12345});
  assert.equal(result.objectKey,`website/promo/${info.sha256}.mp4`);assert.deepEqual(readPromoManifest(cfg),result);assert.equal(s3.calls[0][2],'video/mp4');assert.equal(s3.calls[1][0],'verify');
  assert.deepEqual(fs.readdirSync(path.join(directory,'public-media')),['promo.json']);assert.doesNotMatch(JSON.stringify(result),/accessKey|Signature|https:\/\//);
  const old=fs.readFileSync(path.join(directory,'public-media/promo.json'),'utf8');fs.writeFileSync(filename,mp4({duration:60}));s3.failVerify=true;
  await assert.rejects(publishPromoVideo({cfg,filename,storage:s3}),/verification failed/);assert.equal(fs.readFileSync(path.join(directory,'public-media/promo.json'),'utf8'),old);
});
test('invalid/oversized/non-video containers and conflicting duration are rejected before S3 upload',async t=>{
  const {cfg,filename,directory}=fixture(t),s3=storage();
  for(const bytes of [Buffer.from('<script>not a video</script>'),mp4({handler:'soun'}),mp4({duration:0}),mp4({badBoundary:true})]){fs.writeFileSync(filename,bytes);await assert.rejects(publishPromoVideo({cfg,filename,storage:s3}));}
  fs.writeFileSync(filename,mp4());await assert.rejects(publishPromoVideo({cfg,filename,duration:90,storage:s3}),/时长/);
  const huge=path.join(directory,'huge.mp4');fs.writeFileSync(huge,'');fs.truncateSync(huge,PROMO_MAX_BYTES+1);await assert.rejects(inspectPromoVideo(huge));assert.equal(s3.calls.length,0);
  assert.throws(()=>promoStorageOrigin('http://plain.test'));assert.throws(()=>promoStorageOrigin('https://user:password@storage.test'));assert.throws(()=>promoStorageOrigin('https://storage.test/path'));
});
test('film route redirects GET and HEAD to private S3 inline media and never reads or relays object bytes',async t=>{
  const {cfg,filename,directory,cleanup}=fixture(t),s3=storage();await publishPromoVideo({cfg,filename,storage:s3});
  s3.open=()=>{throw new Error('Video proxy must never open S3 bytes');};
  const site=createSite({config:cfg,siteDir:directory,promoStorage:s3}),server=await new Promise(resolve=>{const value=site.app.listen(0,'127.0.0.1',()=>resolve(value));});
  cleanup.push(async()=>{await new Promise(resolve=>server.close(resolve));site.close();});
  const base=`http://127.0.0.1:${server.address().port}`;
  for(const method of ['GET','HEAD']){
    const response=await fetch(base+'/portal-api/film',{method,redirect:'manual',headers:{Range:'bytes=0-1'}});assert.equal(response.status,302);
    const target=new URL(response.headers.get('location'));assert.equal(target.hostname,'cn-nb2.rains3.com');assert.match(target.pathname,/^\/fluentstudio\/website\/promo\/[a-f0-9]{64}\.mp4$/);assert.match(response.headers.get('cache-control'),/no-store/);assert.doesNotMatch(response.headers.get('content-type')||'',/video/);
    assert.match(response.headers.get('content-security-policy'),/media-src 'self' https:\/\/cn-nb2\.rains3\.com/);
  }
  const signed=s3.calls.find(call=>call[0]==='presign');assert.equal(signed[2].disposition,'inline');assert.equal(signed[2].expiresIn,300);assert.equal(signed[2].contentType,'video/mp4');
  assert.deepEqual(s3.calls.filter(call=>call[0]==='presign').map(call=>call[2].method),['GET','HEAD']);
  const count=s3.calls.filter(call=>call[0]==='presign').length;assert.equal((await fetch(base+'/portal-api/film?url=https://evil.test/video',{redirect:'manual'})).status,302);assert.equal(s3.calls.filter(call=>call[0]==='presign').length,count+1);
});
test('unpublished video falls back to the old local film and tampered manifests or URLs cannot redirect elsewhere',async t=>{
  const {cfg,filename,directory}=fixture(t),s3=storage();assert.deepEqual(await promoVideoRedirect({cfg,storage:s3}),{url:'/assets/product-film.mp4',fallback:true});
  await publishPromoVideo({cfg,filename,storage:s3});s3.presignedGet=async()=> 'https://evil.test/film.mp4?secret=not-logged';await assert.rejects(promoVideoRedirect({cfg,storage:s3}),/链接无效/);
  const file=path.join(directory,'public-media/promo.json'),manifest=JSON.parse(fs.readFileSync(file,'utf8'));manifest.objectKey='releases/other.mp4';fs.writeFileSync(file,JSON.stringify(manifest));assert.throws(()=>readPromoManifest(cfg),/清单/);
});
