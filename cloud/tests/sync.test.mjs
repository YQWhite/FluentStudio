import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.mjs';
import { openDb } from '../db.mjs';
import { createSession } from '../auth.mjs';
import { createApi } from '../api.mjs';
import { sha256 } from '../crypto.mjs';
import { initSync, syncState, setSyncState, syncFiles, prepareSync, commitSync, syncSnapshot, cancelSync } from '../sync.mjs';

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fluent-sync-test-')),cfg=config({dataDir:dir,cookieSecure:false}),db=openDb(dir);
  initSync(db);t.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true});});
  function user(){const id=crypto.randomUUID(),now=Date.now();db.prepare('INSERT INTO users(id,login_id,email,nickname,password_hash,cycle_anchor_ms,created_at,password_changed_at) VALUES(?,?,?,?,?,?,?,?)').run(id,id,id+'@example.test','同步用户','unused',now,now,now);const token=createSession(db,id);return{userId:id,sessionHash:sha256(token),token};}
  return{db,cfg,user,storage:fakeStorage()};
}
function fakeStorage(){
  const objects=new Map(),calls=[];
  return{configured:true,objects,calls,
    async head(key){calls.push(['head',key]);await this.beforeHead?.(key);const object=objects.get(key);if(!object)throw new Error('NotFound');return{size:object.body.length,sha256:object.sha256,checksumSHA256:object.checksum};},
    async presignedUpload(key,{size,sha256,expiresIn}){calls.push(['sign-put',key,expiresIn]);return{url:'https://cn-nb2.rains3.com/fluentstudio/'+key,headers:{'Content-Type':'application/octet-stream','Content-Length':String(size),'x-amz-meta-sha256':sha256,'x-amz-checksum-sha256':Buffer.from(sha256,'hex').toString('base64')}};},
    upload(upload,body){const bytes=Buffer.from(body),headers=upload.headers;assert.equal(bytes.length,Number(headers['Content-Length']));assert.equal(sha256(bytes),headers['x-amz-meta-sha256']);assert.equal(crypto.createHash('sha256').update(bytes).digest('base64'),headers['x-amz-checksum-sha256']);const key=new URL(upload.url).pathname.slice('/fluentstudio/'.length);objects.set(key,{body:bytes,sha256:sha256(bytes),checksum:headers['x-amz-checksum-sha256']});},
    async writeManifest(key,bytes){calls.push(['manifest-put',key]);await this.beforeWrite?.(key,bytes);objects.set(key,{body:Buffer.from(bytes)});},
    async readManifest(key){calls.push(['manifest-get',key]);await this.beforeRead?.(key);return objects.get(key)?.body;},
    async presignedDownload(key,{expiresIn}){calls.push(['sign-get',key,expiresIn]);await this.beforeSignGet?.(key);return'https://cn-nb2.rains3.com/fluentstudio/'+key+'?temporary=fixture';},
  };
}
function filesFixture(){const bytes={'settings.json':Buffer.from('{"appearance":{"accent":"lime"}}'),'uploads/avatar.png':Buffer.from('fake image bytes')};return{bytes,files:Object.entries(bytes).map(([path,body])=>({path,sha256:sha256(body),size:body.length}))};}
// 先走准备接口，再把返回的待上传内容放入模拟存储，供提交阶段验证。
async function prepared(f,auth,input=filesFixture(),baseRevision=0,deviceId='device-fixture-0001'){const value=await prepareSync(f.db,auth,{baseRevision,clientVersion:'2.5.4',deviceId,files:input.files},f.storage);for(const upload of value.uploads)f.storage.upload(upload,input.bytes[upload.path]);return value;}

test('existing accounts default to undecided/off, opt-in is per account and never creates a usage lease',t=>{
  const f=fixture(t),a=f.user(),b=f.user();assert.deepEqual(syncState(f.db,a.userId),{enabled:false,decidedAt:null,revision:0,updatedAt:null,deviceId:null,clientVersion:null,fileCount:0,totalBytes:0});
  const enabled=setSyncState(f.db,a,{enabled:true});assert.equal(enabled.enabled,true);assert.ok(enabled.decidedAt);assert.equal(syncState(f.db,b.userId).enabled,false);
  const firstDecision=enabled.decidedAt;assert.equal(setSyncState(f.db,a,{enabled:true}).decidedAt,firstDecision);
  assert.throws(()=>setSyncState(f.db,a,{enabled:1}));assert.throws(()=>setSyncState(f.db,a,{enabled:true,userId:b.userId}));
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM leases').get().n,0);
});
test('strict manifest paths, Windows aliases, size/hash limits and duplicate paths are rejected',()=>{
  const settings={path:'settings.json',size:2,sha256:'a'.repeat(64)};
  for(const badPath of ['../settings.json','credentials.json','/uploads/a.png','uploads/../auth.json','uploads/a\\b.png','uploads/C:/a.png','uploads/CON.png','uploads/.env','uploads/a.png.','uploads/a.png ','uploads/gsi-token','uploads/session.json','uploads/%2e%2e/key','uploads//a.png'])assert.throws(()=>syncFiles([settings,{...settings,path:badPath}]));
  assert.equal(syncFiles([{...settings,size:16*1024*1024}])[0].size,16*1024*1024);
  assert.equal(syncFiles([settings,{...settings,path:'uploads/background.gif',size:1024**4},{...settings,path:'uploads/pause.wav',size:1024**4}]).length,3);
  assert.throws(()=>syncFiles([settings,{...settings,path:'uploads/pause.wav',size:Number.MAX_SAFE_INTEGER}]));
  for(const bad of [[{...settings,sha256:'bad'}],[{...settings,size:0}],[{...settings,size:16*1024*1024+1}],[{...settings,extra:true}],Array.from({length:1001},(_,i)=>({...settings,path:i?'uploads/'+i+'.png':'settings.json'})),[settings,{...settings,path:'uploads/A.png'},{...settings,path:'uploads/a.png'}],[{...settings,path:'uploads/only.png'}]])assert.throws(()=>syncFiles(bad));
});
test('direct PUT checksums, HEAD-only commit, S3 manifest and isolated presigned GET restore roundtrip',async t=>{
  const f=fixture(t),auth=f.user();setSyncState(f.db,auth,{enabled:true});
  assert.deepEqual((await syncSnapshot(f.db,auth,f.storage)).files,[]);
  const input=filesFixture(),upload=await prepared(f,auth,input);
  assert.equal(upload.baseRevision,0);assert.equal(upload.uploads.length,2);assert.ok(upload.expiresAt>Date.now());
  for(const entry of upload.uploads){assert.ok(new URL(entry.url).pathname.startsWith('/fluentstudio/users/'+auth.userId+'/config-sync/v1/assets/'));assert.ok(entry.headers['x-amz-checksum-sha256']);}
  const committed=await commitSync(f.db,auth,{uploadId:upload.uploadId},f.storage);assert.equal(committed.revision,1);assert.equal(committed.fileCount,2);assert.equal(committed.totalBytes,Object.values(input.bytes).reduce((sum,body)=>sum+body.length,0));
  const pointer=f.db.prepare('SELECT manifest_key FROM cloud_sync_preferences WHERE user_id=?').get(auth.userId).manifest_key;
  assert.match(pointer,new RegExp('^users/'+auth.userId+'/config-sync/v1/snapshots/[a-f0-9-]+/manifest.json$'));
  const manifest=JSON.parse(f.storage.objects.get(pointer).body);assert.equal(manifest.schemaVersion,1);assert.deepEqual(manifest.files,syncFiles(input.files));
  const restored=await syncSnapshot(f.db,auth,f.storage);assert.equal(restored.revision,1);assert.equal(restored.files.length,2);assert.equal(restored.deviceId,'device-fixture-0001');
  for(const file of restored.files){assert.equal(file.sha256,sha256(input.bytes[file.path]));assert.ok(new URL(file.url).pathname.includes('/users/'+auth.userId+'/'));assert.deepEqual(file.headers,{});}
  assert.equal(f.storage.calls.filter(call=>call[0]==='manifest-get').length,1);assert.ok(f.storage.calls.filter(call=>call[0]==='sign-get').every(call=>call[2]===300));
  const retry=await prepareSync(f.db,auth,{baseRevision:1,clientVersion:'2.5.4',deviceId:'device-fixture-0001',files:input.files},f.storage);assert.deepEqual(retry.uploads,[],'Identical content is not uploaded again');
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM leases').get().n,0);assert.equal(f.db.prepare('SELECT credit_ms FROM users WHERE id=?').get(auth.userId).credit_ms,0);
});
test('cross-account uploads and other login sessions cannot commit; missing assets and bad S3 checksum never advance pointer',async t=>{
  const f=fixture(t),a=f.user(),b=f.user();setSyncState(f.db,a,{enabled:true});setSyncState(f.db,b,{enabled:true});
  const input=filesFixture(),upload=await prepareSync(f.db,a,{baseRevision:0,deviceId:'device-fixture-0001',clientVersion:'2.5.4',files:input.files},f.storage);
  await assert.rejects(commitSync(f.db,b,{uploadId:upload.uploadId},f.storage),error=>error.status===404);
  const second={...a,sessionHash:sha256(createSession(f.db,a.userId))};await assert.rejects(commitSync(f.db,second,{uploadId:upload.uploadId},f.storage),error=>error.code==='sync_session_mismatch');
  await assert.rejects(commitSync(f.db,a,{uploadId:upload.uploadId},f.storage),error=>error.code==='sync_upload_incomplete');
  for(const entry of upload.uploads)f.storage.upload(entry,input.bytes[entry.path]);
  const firstKey=new URL(upload.uploads[0].url).pathname.slice('/fluentstudio/'.length),object=f.storage.objects.get(firstKey);object.checksum=Buffer.alloc(32).toString('base64');
  await assert.rejects(commitSync(f.db,a,{uploadId:upload.uploadId},f.storage),error=>error.code==='sync_checksum_mismatch');
  assert.equal(syncState(f.db,a.userId).revision,0);assert.equal(syncState(f.db,b.userId).revision,0);
});
test('parallel commits use optimistic revision CAS and losing attempts cannot overwrite winning S3 manifest',async t=>{
  const f=fixture(t),auth=f.user();setSyncState(f.db,auth,{enabled:true});
  const a=await prepared(f,auth),b=await prepared(f,auth,filesFixture(),0,'device-fixture-0002');let arrived=0,release;const barrier=new Promise(resolve=>release=resolve);
  f.storage.beforeWrite=async()=>{if(++arrived===2)release();await barrier;};
  const results=await Promise.allSettled([commitSync(f.db,auth,{uploadId:a.uploadId},f.storage),commitSync(f.db,auth,{uploadId:b.uploadId},f.storage)]);
  assert.equal(results.filter(result=>result.status==='fulfilled').length,1);assert.equal(results.find(result=>result.status==='rejected').reason.code,'sync_conflict');
  assert.equal(syncState(f.db,auth.userId).revision,1);assert.equal(f.storage.calls.filter(call=>call[0]==='manifest-put').length,2);
  assert.equal((await syncSnapshot(f.db,auth,f.storage)).revision,1);
  await assert.rejects(prepareSync(f.db,auth,{baseRevision:0,deviceId:'device-fixture-0001',clientVersion:'2.5.4',files:filesFixture().files},f.storage),error=>error.status===409);
});
test('disable, disable/re-enable, revoke, expiry and disabling the account during asynchronous commit all prevent activation',async t=>{
  for(const action of ['disable','disable-reenable','revoke','expire','account-disabled']){
    const f=fixture(t),auth=f.user();setSyncState(f.db,auth,{enabled:true});const upload=await prepared(f,auth);let ran=false;
    f.storage.beforeWrite=async()=>{if(ran)return;ran=true;if(action==='disable'||action==='disable-reenable'){setSyncState(f.db,auth,{enabled:false});if(action==='disable-reenable')setSyncState(f.db,auth,{enabled:true});}else if(action==='revoke')f.db.prepare('DELETE FROM sessions WHERE token_hash=?').run(auth.sessionHash);else if(action==='expire')f.db.prepare('UPDATE sessions SET expires_at=0 WHERE token_hash=?').run(auth.sessionHash);else f.db.prepare('UPDATE users SET disabled=1 WHERE id=?').run(auth.userId);};
    await assert.rejects(commitSync(f.db,auth,{uploadId:upload.uploadId},f.storage));assert.equal(syncState(f.db,auth.userId).revision,0,action);
  }
});
test('manifest hash corruption and disabling while snapshot links are being signed never return trusted snapshot data',async t=>{
  const f=fixture(t),auth=f.user();setSyncState(f.db,auth,{enabled:true});const upload=await prepared(f,auth);await commitSync(f.db,auth,{uploadId:upload.uploadId},f.storage);
  const key=f.db.prepare('SELECT manifest_key FROM cloud_sync_preferences WHERE user_id=?').get(auth.userId).manifest_key,original=f.storage.objects.get(key).body;
  f.storage.objects.get(key).body=Buffer.from('tampered');await assert.rejects(syncSnapshot(f.db,auth,f.storage),/校验失败/);f.storage.objects.get(key).body=original;
  f.storage.beforeSignGet=async()=>{setSyncState(f.db,auth,{enabled:false});};await assert.rejects(syncSnapshot(f.db,auth,f.storage),error=>error.code==='sync_disabled');
});
test('only the sync prepare route accepts metadata beyond 64KiB; API exposes no binary sync proxy',async t=>{
  const f=fixture(t),auth=f.user();setSyncState(f.db,auth,{enabled:true});const service=createApi({db:f.db,config:f.cfg,syncStorage:f.storage});
  const server=await new Promise(resolve=>{const s=service.app.listen(0,'127.0.0.1',()=>resolve(s));});t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));service.close();});
  const base='http://127.0.0.1:'+server.address().port,headers={Authorization:'Bearer '+auth.token,'Content-Type':'application/json'};
  const files=filesFixture().files.slice(0,1);for(let i=0;i<600;i++)files.push({path:'uploads/'+i+'-'+('a'.repeat(75))+'.png',size:1,sha256:'a'.repeat(64)});
  const body=JSON.stringify({baseRevision:0,deviceId:'device-fixture-0001',clientVersion:'2.5.4',files});assert.ok(Buffer.byteLength(body)>65536);
  const response=await fetch(base+'/v1/sync/prepare',{method:'POST',headers,body});assert.equal(response.status,200);assert.equal((await response.json()).uploads.length,601);
  const thousand=Array.from({length:1000},(_,i)=>({path:i?'uploads/'+i+'-'+('a'.repeat(75))+'.png':'settings.json',size:1,sha256:'a'.repeat(64)}));
  const payload=files=>JSON.stringify({baseRevision:0,deviceId:'device-fixture-0001',clientVersion:'2.5.4',files});
  assert.equal((await fetch(base+'/v1/sync/prepare',{method:'POST',headers,body:payload(thousand)})).status,200);
  const tooMany=await fetch(base+'/v1/sync/prepare',{method:'POST',headers,body:payload([...thousand,{path:'uploads/1001.png',size:1,sha256:'a'.repeat(64)}])});
  assert.equal(tooMany.status,400);assert.equal((await tooMany.json()).code,'sync_file_count');
  const normal=await fetch(base+'/v1/me',{method:'PATCH',headers,body:JSON.stringify({nickname:'x'.repeat(70000)})});assert.equal(normal.status,413);
  assert.equal((await fetch(base+'/v1/sync/upload',{method:'POST',headers,body:'{}'})).status,404);
  const unauth=await fetch(base+'/v1/sync/state');assert.equal(unauth.status,401);
});

test('abandoned sessions are superseded per device and can only be cancelled by the original account and session',async t=>{
  const f=fixture(t),auth=f.user();setSyncState(f.db,auth,{enabled:true});
  let latest;
  for(let i=0;i<7;i++)latest=await prepared(f,auth);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM cloud_sync_pending').get().n,1);
  const other={...auth,sessionHash:sha256(createSession(f.db,auth.userId))};
  cancelSync(f.db,other,{uploadId:latest.uploadId});assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM cloud_sync_pending').get().n,1);
  setSyncState(f.db,auth,{enabled:false});
  assert.equal(cancelSync(f.db,auth,{uploadId:latest.uploadId}).cancelled,true);
  setSyncState(f.db,auth,{enabled:true});latest=await prepared(f,auth);cancelSync(f.db,auth,{uploadId:latest.uploadId});
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM cloud_sync_pending').get().n,0);
});
