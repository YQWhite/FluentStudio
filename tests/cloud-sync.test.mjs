import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {createRequire} from 'node:module';
const {createCloudSync,cleanConfiguration,safeFile,validateFiles,directUrl}=createRequire(import.meta.url)('../electron/cloud-sync.cjs');
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function fixture(run){const directory=fs.mkdtempSync(path.join(os.tmpdir(),'fluent-cloud-sync-'));try{return await run(directory);}finally{assert.equal(path.dirname(directory),os.tmpdir());assert.ok(path.basename(directory).startsWith('fluent-cloud-sync-'));await fsp.rm(directory,{recursive:true,force:true,maxRetries:10,retryDelay:80});}}
// 模拟云端配置清单和文件存储，测试可以分别阻塞上传和提交。
function backend(){
  const users=new Map(),objects=new Map(),pending=new Map(),calls=[],transfers=[];let accountId='user-a',holdPut=null,corrupt=false;
  const state=id=>{if(!users.has(id))users.set(id,{enabled:false,decidedAt:null,revision:0,files:[]});return users.get(id);};
  const url=(id,file)=>`https://cn-nb2.rains3.com/fluentstudio/users/${id}/config-sync/v1/assets/${file.sha256}/${path.posix.basename(file.path)}?signature=fixture`;
  return {users,objects,calls,transfers,state,setAccount(id){accountId=id;},getAccount:()=>({user:accountId?{id:accountId}:null}),holdPut(value){holdPut=value;},corrupt(value){corrupt=value;},
    remote(id,settings,assets={}){const record=state(id);record.enabled=true;record.decidedAt=Date.now();const entries={'settings.json':Buffer.from(JSON.stringify(cleanConfiguration(settings))+'\n'),...Object.fromEntries(Object.entries(assets).map(([key,value])=>[key,Buffer.from(value)]))};record.files=Object.entries(entries).map(([name,bytes])=>{const file={path:name,size:bytes.length,sha256:digest(bytes)};objects.set(new URL(url(id,file)).pathname,bytes);return file;});record.revision++;},
    async request(route,body,method,signal){signal?.throwIfAborted();const id=accountId;if(!id)throw Object.assign(new Error('No account'),{status:401});const record=state(id);calls.push({id,route,method,body:structuredClone(body)});
      if(route==='/v1/sync/state'&&method==='GET')return structuredClone(record);
      if(route==='/v1/sync/state'&&method==='PATCH'){record.enabled=body.enabled;record.decidedAt=Date.now();return structuredClone(record);}
      if(!record.enabled)throw Object.assign(new Error('disabled'),{status:403});
      if(route==='/v1/sync/snapshot')return {revision:record.revision,expiresAt:Date.now()+300000,files:record.files.map(file=>({...file,url:url(id,file),headers:{}}))};
      if(route==='/v1/sync/prepare'){if(body.baseRevision!==record.revision)throw Object.assign(new Error('conflict'),{status:409});const uploadId=crypto.randomUUID();pending.set(uploadId,{id,body});return {uploadId,baseRevision:body.baseRevision,uploads:body.files.map(file=>({path:file.path,url:url(id,file),headers:{'Content-Type':'application/octet-stream','Content-Length':String(file.size),'x-amz-checksum-sha256':Buffer.from(file.sha256,'hex').toString('base64')}}))};}
      if(route==='/v1/sync/commit'){const transaction=pending.get(body.uploadId);if(!transaction||transaction.id!==id||transaction.body.baseRevision!==record.revision)throw Object.assign(new Error('conflict'),{status:409});record.files=transaction.body.files;record.revision++;return structuredClone(record);}
      if(route==='/v1/sync/cancel'){pending.delete(body.uploadId);return{cancelled:true};}
      throw new Error('Unexpected metadata route '+route);
    },
    async fetch(url,options){assert.equal(options.redirect,'error');assert.equal(new URL(url).hostname,'cn-nb2.rains3.com');transfers.push({url:String(url),method:options.method||'GET'});if(options.method==='PUT'){if(holdPut)await holdPut(options.signal);options.signal?.throwIfAborted();objects.set(new URL(url).pathname,Buffer.from(options.body));return new Response(null,{status:200});}const bytes=objects.get(new URL(url).pathname);if(!bytes)return new Response(null,{status:404});return new Response(corrupt?Buffer.from('corrupt'):bytes);}
  };
}
function client(directory,cloud,initial={schemaVersion:1,event:'Local tournament'},extra={}){
  fs.mkdirSync(directory,{recursive:true});let settings=structuredClone(initial);fs.writeFileSync(path.join(directory,'settings.json'),JSON.stringify(settings));
  if(!extra.unknownOwner&&!fs.existsSync(path.join(directory,'local-work-copy.json')))fs.writeFileSync(path.join(directory,'local-work-copy.json'),JSON.stringify({schemaVersion:1,known:true,userId:cloud.getAccount()?.user?.id,workspaceId:null,generation:0}));
  const engine=createCloudSync({dataDir:directory,clientVersion:'2.5.4',getAccount:cloud.getAccount,cloudRequest:cloud.request,readSettings:()=>settings,applySettings:value=>{settings=structuredClone(value);fs.writeFileSync(path.join(directory,'settings.json'),JSON.stringify(value));return settings;},defaultSettings:()=>({schemaVersion:1,event:'Fresh default',library:{players:[]}}),fetchImpl:cloud.fetch,intervalMilliseconds:30,pollMilliseconds:100,...extra});
  return {engine,get settings(){return settings;},edit(value){settings={...settings,...value};fs.writeFileSync(path.join(directory,'settings.json'),JSON.stringify(settings));},asset(name,bytes){const filename=path.join(directory,'uploads',name);fs.mkdirSync(path.dirname(filename),{recursive:true});fs.writeFileSync(filename,bytes);},directory};
}
test('cloud sync asks once before opt-in, excludes credentials and uploads only configuration plus images/fonts directly to S3',async()=>fixture(async directory=>{
  const cloud=backend(),local=client(directory,cloud,{schemaVersion:1,event:'Tournament',token:'must-not-sync',nested:{password:'must-not-sync',name:'keep'}});
  local.asset('avatar.png',Buffer.from('image bytes'));local.asset('font.woff2',Buffer.from('font bytes'));local.asset('ignored.log','not-an-asset');fs.writeFileSync(path.join(directory,'gsi-token'),'never-sync');fs.writeFileSync(path.join(directory,'account-credentials.bin'),'never-sync');
  try{await local.engine.syncNow();assert.equal(local.engine.getState().prompt,true);assert.equal(cloud.transfers.length,0);await local.engine.setEnabled(true);assert.equal(local.engine.getState().phase,'synced');const snapshot=cloud.state('user-a');assert.deepEqual(snapshot.files.map(file=>file.path).sort(),['settings.json','uploads/avatar.png','uploads/font.woff2']);const settings=snapshot.files.find(file=>file.path==='settings.json'),body=cloud.objects.get(new URL(`https://cn-nb2.rains3.com/fluentstudio/users/user-a/config-sync/v1/assets/${settings.sha256}/settings.json`).pathname).toString();assert.doesNotMatch(body,/must-not-sync/);assert.match(body,/keep/);assert.ok(cloud.transfers.every(item=>item.method==='PUT'));assert.ok(cloud.calls.every(call=>call.route.startsWith('/v1/sync/')));await local.engine.setEnabled(false);assert.equal(local.engine.getState().phase,'disabled');assert.equal(local.engine.getState().prompt,false);}finally{local.engine.close();}
}));
test('a new device restores the existing cloud snapshot first, backs up local uploads/settings and leaves credentials untouched',async()=>fixture(async directory=>{
  const cloud=backend();cloud.remote('user-a',{schemaVersion:1,event:'Cloud tournament'},{'uploads/cloud.png':'cloud asset','uploads/cloud.woff2':'cloud font'});const local=client(directory,cloud);local.asset('old.png','old local');fs.writeFileSync(path.join(directory,'gsi-token'),'keep-local-token');
  try{await local.engine.syncNow();assert.equal(local.settings.event,'Cloud tournament');assert.equal(fs.readFileSync(path.join(directory,'uploads/cloud.png'),'utf8'),'cloud asset');assert.equal(fs.existsSync(path.join(directory,'uploads/old.png')),false);const backup=fs.readdirSync(path.join(directory,'cloud-sync-backups'))[0];assert.equal(fs.readFileSync(path.join(directory,'cloud-sync-backups',backup,'uploads/old.png'),'utf8'),'old local');assert.equal(fs.readFileSync(path.join(directory,'gsi-token'),'utf8'),'keep-local-token');assert.ok(cloud.transfers.every(item=>item.method==='GET'));}finally{local.engine.close();}
}));
test('simultaneous local and cloud edits require an explicit choice and never silently overwrite either version',async()=>fixture(async directory=>{
  const cloud=backend(),local=client(directory,cloud);try{await local.engine.setEnabled(true);local.edit({event:'Local changed'});cloud.remote('user-a',{schemaVersion:1,event:'Cloud changed'});const before=cloud.transfers.length;await local.engine.syncNow();assert.equal(local.engine.getState().phase,'conflict');assert.equal(local.settings.event,'Local changed');assert.equal(cloud.transfers.length,before);await local.engine.useCloud();assert.equal(local.settings.event,'Cloud changed');local.edit({event:'Explicit local'});cloud.remote('user-a',{schemaVersion:1,event:'Other cloud edit'});await local.engine.syncNow();assert.equal(local.engine.getState().phase,'conflict');await local.engine.useLocal();assert.equal(local.engine.getState().phase,'synced');assert.equal(local.settings.event,'Explicit local');}finally{local.engine.close();}
}));
test('turning sync off immediately aborts a direct transfer and prevents any pending commit',async()=>fixture(async directory=>{
  const cloud=backend(),local=client(directory,cloud);let entered;const started=new Promise(resolve=>entered=resolve);cloud.holdPut(signal=>new Promise((resolve,reject)=>{entered();signal.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true});}));
  try{const flight=local.engine.setEnabled(true);await started;await local.engine.setEnabled(false);await flight;assert.equal(local.engine.getState().phase,'disabled');assert.equal(cloud.calls.some(call=>call.route.endsWith('/commit')),false);assert.equal(cloud.state('user-a').enabled,false);}finally{local.engine.close();}
}));
test('switching accounts never uploads the previous account workspace and initializes a clean local profile for an empty account',async()=>fixture(async directory=>{
  const cloud=backend(),local=client(directory,cloud,{schemaVersion:1,event:'Account A private'});local.asset('private.png','account-A-image');try{await local.engine.setEnabled(true);cloud.setAccount('user-b');await local.engine.setEnabled(true);assert.equal(local.settings.event,'Fresh default');assert.equal(cloud.state('user-b').files.some(file=>file.path==='uploads/private.png'),false);const file=cloud.state('user-b').files.find(file=>file.path==='settings.json'),bytes=[...cloud.objects.entries()].find(([name])=>name.includes('/user-b/')&&name.includes(file.sha256))[1];assert.doesNotMatch(bytes.toString(),/Account A private/);assert.equal(fs.existsSync(path.join(directory,'uploads/private.png')),false);assert.ok(fs.readdirSync(path.join(directory,'local-work-copies','user-a','personal','versions')).length>0);}finally{local.engine.close();}
}));
test('a declined first account still owns its local files, so the next account cannot accidentally upload them',async()=>fixture(async directory=>{
  const cloud=backend(),local=client(directory,cloud,{schemaVersion:1,event:'Unsynced account A private'});local.asset('private.png','A-private');try{local.engine.accountChanged();await local.engine.setEnabled(false);cloud.setAccount('user-b');local.engine.accountChanged();await local.engine.setEnabled(true);assert.equal(local.settings.event,'Fresh default');assert.equal(cloud.state('user-b').files.some(file=>file.path==='uploads/private.png'),false);}finally{local.engine.close();}
}));
test('hash failures and untrusted file paths/URLs leave the local settings and uploads unchanged',async()=>fixture(async directory=>{
  const cloud=backend();cloud.remote('user-a',{schemaVersion:1,event:'Remote'});cloud.corrupt(true);const local=client(directory,cloud);try{await local.engine.syncNow();assert.equal(local.engine.getState().phase,'error');assert.equal(local.settings.event,'Local tournament');for(const name of ['../credentials','uploads/../auth.png','uploads/code.js','uploads/file.png:ads','uploads/CON.png'])assert.throws(()=>safeFile(name));assert.doesNotThrow(()=>validateFiles([{path:'settings.json',sha256:'f'.repeat(64),size:16*1024*1024}]));assert.throws(()=>validateFiles([{path:'settings.json',sha256:'f'.repeat(64),size:16*1024*1024+1}]));assert.throws(()=>directUrl('https://evil.example/file','user-a',{sha256:'f'.repeat(64)}));assert.throws(()=>directUrl('https://cn-nb2.rains3.com/fluentstudio/users/user-b/config-sync/v1/assets/'+ 'f'.repeat(64)+'/settings.json','user-a',{sha256:'f'.repeat(64)}));}finally{local.engine.close();}
}));
test('periodic checks observe a website preference change promptly without any renderer action',async()=>fixture(async directory=>{
  const cloud=backend(),local=client(directory,cloud);try{await local.engine.setEnabled(true);local.engine.start();cloud.state('user-a').enabled=false;const until=Date.now()+2000;while(local.engine.getState().enabled){if(Date.now()>until)throw new Error('Server preference did not reach native state');await delay(30);}assert.equal(local.engine.getState().phase,'disabled');}finally{local.engine.close();}
}));
test('website opt-out is observed and aborts an active S3 transfer without waiting for it to finish',async()=>fixture(async directory=>{
  const cloud=backend();let clock=Date.now(),entered;const local=client(directory,cloud,undefined,{now:()=>clock}),started=new Promise(resolve=>entered=resolve);cloud.holdPut(signal=>new Promise((resolve,reject)=>{entered();signal.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true});}));
  try{local.engine.start();const flight=local.engine.setEnabled(true);await started;cloud.state('user-a').enabled=false;clock+=10000;const deadline=Date.now()+2000;while(local.engine.getState().enabled){if(Date.now()>deadline)throw new Error('Website OFF did not interrupt active transfer');await delay(30);}await flight;assert.equal(local.engine.getState().phase,'disabled');assert.equal(cloud.calls.some(call=>call.route.endsWith('/commit')),false);}finally{local.engine.close();}
}));
test('a rejected first consent keeps the original prompt and preference available for retry',async()=>fixture(async directory=>{
  const cloud=backend();let reject=true;const request=cloud.request;cloud.request=async(route,body,method,...rest)=>{if(reject && method==='PATCH')throw new Error('Offline preference request');return request(route,body,method,...rest);};
  const local=client(directory,cloud);try{await local.engine.syncNow();assert.equal(local.engine.getState().prompt,true);await assert.rejects(local.engine.setEnabled(true),/Offline/);assert.equal(local.engine.getState().prompt,true);assert.equal(local.engine.getState().phase,'prompt');assert.equal(local.engine.getState().enabled,false);assert.equal(local.engine.getState().decidedAt,null);reject=false;await local.engine.setEnabled(true);assert.equal(local.engine.getState().phase,'synced');}finally{await local.engine.close();}
}));
test('the update exit barrier waits for an interrupted restore to roll back both settings and uploads',async()=>fixture(async directory=>{
  const cloud=backend();cloud.remote('user-a',{schemaVersion:1,event:'Cloud restore'},{'uploads/cloud.png':'cloud-image'});
  let entered,release;const applying=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve);let local;
  local=client(directory,cloud,{schemaVersion:1,event:'Local original'},{applySettings:async settings=>{if(settings.event==='Cloud restore'){entered();await gate;}local.edit(settings);}});local.asset('local.png','local-image');
  try{const flight=local.engine.syncNow();await applying;assert.equal(fs.readFileSync(path.join(directory,'uploads/cloud.png'),'utf8'),'cloud-image');let settled=false;const settling=local.engine.settle().then(()=>{settled=true;});await delay(30);assert.equal(settled,false,'exit must wait for the file transaction');release();await Promise.all([flight,settling]);assert.equal(local.settings.event,'Local original');assert.equal(JSON.parse(fs.readFileSync(path.join(directory,'settings.json'),'utf8')).event,'Local original');assert.equal(fs.readFileSync(path.join(directory,'uploads/local.png'),'utf8'),'local-image');assert.equal(fs.existsSync(path.join(directory,'uploads/cloud.png')),false);assert.equal(fs.readdirSync(directory).some(name=>name.startsWith('.cloud-sync-download-')),false);assert.ok(fs.existsSync(path.join(directory,'cloud-sync-backups')));}finally{release();await local.engine.close();}
}));

test('explicit syncNow waits for an in-flight automatic run and then uploads edits made meanwhile',async()=>fixture(async directory=>{
  const cloud=backend(),local=client(directory,cloud,{schemaVersion:1,event:'First'});
  const remoteEvent=()=>{const file=cloud.state('user-a').files.find(item=>item.path==='settings.json');return JSON.parse(cloud.objects.get(`/fluentstudio/users/user-a/config-sync/v1/assets/${file.sha256}/settings.json`).toString()).event;};
  try{
    await local.engine.setEnabled(true);assert.equal(local.engine.getState().phase,'synced');assert.equal(remoteEvent(),'First');
    local.edit({event:'Second'});
    let release,held=false;const gate=new Promise(resolve=>{release=resolve;});
    cloud.holdPut(async()=>{held=true;await gate;});
    await local.engine.pause();local.engine.resume();
    for(let i=0;i<200&&!held;i++)await delay(5);
    assert.equal(held,true,'automatic run is uploading');
    local.edit({event:'Third'});
    const manual=local.engine.syncNow();
    cloud.holdPut(null);release();
    const result=await manual;
    assert.equal(result.phase,'synced',JSON.stringify(result));
    assert.equal(remoteEvent(),'Third','the manual sync must contain edits made while the automatic run was in flight');
  }finally{await local.engine.close();}
}));

test('unknown legacy material is quarantined before disabled consent and requires an explicit personal import',async()=>fixture(async directory=>{
  const cloud=backend(),local=client(directory,cloud,{schemaVersion:1,event:'Unknown private tournament'},{unknownOwner:true});
  local.asset('unknown.png','unknown-private-image');
  try {
    await local.engine.syncNow();
    assert.equal(local.settings.event,'Fresh default');assert.equal(cloud.transfers.length,0);
    const [backup]=local.engine.getState().localRecovery;
    assert.match(fs.readFileSync(path.join(backup.path,'settings.json'),'utf8'),/Unknown private tournament/);
    assert.equal(fs.readFileSync(path.join(backup.path,'uploads/unknown.png'),'utf8'),'unknown-private-image');
    assert.equal(fs.existsSync(path.join(directory,'uploads/unknown.png')),false);
    await local.engine.pause();
    await local.engine.ownership.importQuarantine('user-a',backup.id);
    assert.equal(local.settings.event,'Unknown private tournament');
    local.engine.ownership.setScope('user-a','workspace-a');
    await assert.rejects(local.engine.ownership.importQuarantine('user-a',backup.id),/个人配置/);
  } finally {await local.engine.close();}
}));

test('quarantining unknown files drops an old sync baseline before restoring an existing remote snapshot',async()=>fixture(async directory=>{
  const cloud=backend();cloud.remote('user-a',{schemaVersion:1,event:'Existing cloud content'});
  fs.writeFileSync(path.join(directory,'cloud-sync-state.json'),JSON.stringify({schemaVersion:1,deviceId:crypto.randomUUID(),workspaceUserId:'user-a',accounts:{'user-a':{revision:1,lastHash:'stale-before-migration'}}}));
  const local=client(directory,cloud,{schemaVersion:1,event:'Unknown legacy content'},{unknownOwner:true});
  try{await local.engine.syncNow();assert.equal(local.settings.event,'Existing cloud content');assert.equal(cloud.state('user-a').revision,1);assert.equal(local.engine.getState().localRecovery.length,1);assert.equal(cloud.calls.some(call=>call.route.endsWith('/prepare')),false);}finally{await local.engine.close();}
}));

test('workspace transfers lasting twelve clock seconds use workspace permission checks independently of personal consent',async()=>fixture(async directory=>{
  const cloud=backend(),routes=[];let clock=1000,entered,release;
  const started=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve);
  cloud.state('user-a').enabled=true;cloud.state('user-a').decidedAt=1;
  cloud.holdPut(async()=>{entered();await gate;});
  const local=client(directory,cloud,undefined,{routePrefix:'/v1/workspace/sync',pollMilliseconds:8000,now:()=>clock,cloudRequest:async(route,...args)=>{routes.push(route);if(route==='/v1/sync/state')return{enabled:false,decidedAt:1,revision:0};return cloud.request(route.replace('/v1/workspace/sync','/v1/sync'),...args);}});
  try {
    local.engine.start();await started;clock+=12000;
    const until=Date.now()+2000;while(routes.filter(route=>route==='/v1/workspace/sync/state').length<2){assert.ok(Date.now()<until);await delay(15);}
    release();await local.engine.syncNow();
    assert.equal(local.engine.getState().phase,'synced');assert.equal(cloud.state('user-a').revision,1);
    assert.equal(routes.includes('/v1/sync/state'),false);
  } finally {release();await local.engine.close();}
}));

test('revoking workspace permission during a long transfer aborts it and cancels its prepared session without committing',async()=>fixture(async directory=>{
  const cloud=backend(),routes=[];let clock=1000,revoked=false,entered;
  const started=new Promise(resolve=>entered=resolve);
  cloud.state('user-a').enabled=true;cloud.state('user-a').decidedAt=1;
  cloud.holdPut(signal=>new Promise((resolve,reject)=>{entered();signal.addEventListener('abort',()=>reject(new DOMException('revoked','AbortError')),{once:true});}));
  const local=client(directory,cloud,undefined,{routePrefix:'/v1/workspace/sync',pollMilliseconds:8000,now:()=>clock,cloudRequest:async(route,...args)=>{routes.push(route);if(revoked&&route.endsWith('/state'))throw Object.assign(new Error('Workspace permission revoked'),{status:403,code:'workspace_sync_disabled'});return cloud.request(route.replace('/v1/workspace/sync','/v1/sync'),...args);}});
  try {
    local.engine.start();await started;revoked=true;clock+=12000;
    const until=Date.now()+2000;while(local.engine.getState().phase!=='disabled'){assert.ok(Date.now()<until);await delay(15);}
    await local.engine.settle();assert.equal(cloud.state('user-a').revision,0);
    assert.equal(routes.some(route=>route.endsWith('/commit')),false);assert.ok(routes.some(route=>route.endsWith('/cancel')));
  } finally {await local.engine.close();}
}));

test('upload completeness and checksum errors remain retryable errors instead of overwrite choices',async()=>fixture(async directory=>{
  for(const code of ['sync_upload_incomplete','sync_checksum_mismatch','workspace_sync_upload_incomplete','workspace_sync_checksum_mismatch']){
    const cloud=backend(),request=cloud.request;cloud.request=async(route,...args)=>{if(route.endsWith('/commit'))throw Object.assign(new Error('Retry file transfer'),{status:409,code});return request(route,...args);};
    const local=client(path.join(directory,code),cloud);
    try{const result=await local.engine.setEnabled(true);assert.equal(result.phase,'error',code);assert.equal(result.conflict,null);assert.match(result.error,/Retry file transfer/);}finally{await local.engine.close();}
  }
}));

test('idle scheduling measures separate remote polls and low-frequency scans, and repeated resume stays idle',async t=>fixture(async directory=>{
  const cloud=backend();let clock=0;
  const local=client(directory,cloud,undefined,{now:()=>clock,intervalMilliseconds:2,pollMilliseconds:8000,localScanMilliseconds:60000});
  local.asset('avatar.png','avatar');
  async function settled(){for(let i=0;i<100;i++){const before=local.engine.getDiagnostics().stateRequests;await delay(3);const after=local.engine.getDiagnostics();if(before===after.stateRequests&&!after.running)return;}assert.fail('timer failed to settle');}
  try {
    await local.engine.setEnabled(true);local.engine.start();await settled();const baseline=local.engine.getDiagnostics();
    for(let tick=1;tick<=300;tick++){clock=tick*2000;local.engine.resume();await settled();}
    const idle=local.engine.getDiagnostics();
    t.diagnostic(JSON.stringify({simulatedIdleMilliseconds:600000,stateRequests:idle.stateRequests-baseline.stateRequests,localScans:idle.localScans-baseline.localScans,assetStats:idle.assetStats-baseline.assetStats,assetReads:idle.assetReads-baseline.assetReads}));
    assert.ok(idle.stateRequests-baseline.stateRequests<=76,JSON.stringify({baseline,idle}));
    assert.ok(idle.localScans-baseline.localScans<=11,JSON.stringify({baseline,idle}));
    assert.ok(idle.assetStats-baseline.assetStats<=11,JSON.stringify({baseline,idle}));
    assert.equal(idle.assetReads,baseline.assetReads,'idle scans reuse cached content hashes');
    local.edit({event:'Edited while idle'});local.engine.markDirty();clock+=2000;await settled();
    assert.equal(cloud.state('user-a').revision,2,'dirty notification is submitted by the next timer tick');
    fs.writeFileSync(path.join(directory,'uploads/avatar.png'),'external replacement');clock+=60000;await settled();
    assert.equal(cloud.state('user-a').revision,3,'external changes are found by the calibration scan');
    cloud.remote('user-a',{schemaVersion:1,event:'Remote edit'});clock+=8000;await settled();assert.equal(local.settings.event,'Remote edit');
    cloud.state('user-a').enabled=false;clock+=8000;await settled();assert.equal(local.engine.getState().phase,'disabled');
  } finally {await local.engine.close();}
}));
