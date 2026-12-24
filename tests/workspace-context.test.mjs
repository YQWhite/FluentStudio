import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {createRequire} from 'node:module';

const {createWorkspaceContext}=createRequire(import.meta.url)('../electron/workspace-context.cjs');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitFor(check,message,timeout=2500){const until=Date.now()+timeout;while(Date.now()<until){if(check())return;await delay(15);}throw new Error(message);}

async function fixture(run){
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'fluent-workspace-context-'));
  try{return await run(dataDir);}finally{assert.equal(path.dirname(dataDir),os.tmpdir());assert.ok(path.basename(dataDir).startsWith('fluent-workspace-context-'));await fsp.rm(dataDir,{recursive:true,force:true,maxRetries:10,retryDelay:50});}
}

// 允许复用同一份模拟云端，验证不同客户端进入或离开团队时各自的本地状态。
function setup(dataDir,{joined=false,personalConflict=false,backend}={}){
  fs.mkdirSync(path.join(dataDir,'uploads'),{recursive:true});
  let settings={schemaVersion:2,event:'Personal tournament',canvas:{nodes:{personal:true}}};
  const writeSettings=()=>fs.writeFileSync(path.join(dataDir,'settings.json'),JSON.stringify(settings)+'\n');writeSettings();
  fs.writeFileSync(path.join(dataDir,'uploads','personal.png'),'personal-image');
  const user={id:'account-a',tier:'flagship'};const shared=backend||{workspace:joined?{id:'space-a',code:'SPACE123456',name:'Shared Studio',avatar:null,role:'member',owner:false,passwordEnabled:false,syncEnabled:true,syncReady:true,members:[]}:null,memberships:new Map(),objects:new Map(),revision:0,remoteFiles:[],pending:new Map(),personalRemote:{schemaVersion:2,event:'Personal cloud',canvas:{nodes:{personal:true}}}};shared.memberships||=new Map();if(joined&&shared.workspace)shared.memberships.set(user.id,shared.workspace);let workspace=shared.workspace,revision=shared.revision,remoteFiles=shared.remoteFiles,personalRemote=shared.personalRemote;const objects=shared.objects,pending=shared.pending;let failPut=false;
  if(!fs.existsSync(path.join(dataDir,'local-work-copy.json')))fs.writeFileSync(path.join(dataDir,'local-work-copy.json'),JSON.stringify({schemaVersion:1,known:true,userId:user.id,workspaceId:null,generation:0}));
  const syncState=()=>({enabled:true,decidedAt:1,revision,updatedAt:revision?Date.now():null,deviceId:null,clientVersion:'2.8.1',fileCount:remoteFiles.length,totalBytes:remoteFiles.reduce((n,f)=>n+f.size,0)});
  const keyFor=file=>`workspaces/space-a/config-sync/v1/assets/${file.sha256}/${path.posix.basename(file.path)}`;
  const directUrl=file=>`https://cn-nb2.rains3.com/fluentstudio/${keyFor(file)}?fixture=ok`;
  const installRemote=(configuration,assets={})=>{
    const entries={'settings.json':Buffer.from(JSON.stringify(configuration)+'\n'),...Object.fromEntries(Object.entries(assets).map(([name,bytes])=>[name,Buffer.from(bytes)]))};
    remoteFiles=Object.entries(entries).map(([filePath,bytes])=>({path:filePath,size:bytes.length,sha256:hash(bytes)}));
    for(const file of remoteFiles)objects.set(keyFor(file),entries[file.path]);revision++;shared.revision=revision;shared.remoteFiles=remoteFiles;if(workspace)workspace.syncReady=true;shared.workspace=workspace;
  };
  if(!backend)installRemote({schemaVersion:2,event:'Shared first config',canvas:{nodes:{shared:true}}},{'uploads/shared.png':'shared-image'});
  const cloudRequest=async(route,body,method='GET')=>{
    if(route==='/v1/workspace/state'){if(shared.stateDelay)await delay(shared.stateDelay);workspace=shared.memberships.get(user.id)||null;return{eligible:true,canCreate:!workspace,workspace:workspace?structuredClone(workspace):null};}
    if(route==='/v1/sync/state')return{enabled:true,revision:1};
    if(route==='/v1/workspace/sync/state')return syncState();
    if(route==='/v1/workspace/sync/prepare'){
      if(body.baseRevision!==revision)throw Object.assign(new Error('sync conflict'),{status:409});
      const uploads=body.files.filter(file=>{const old=objects.get(keyFor(file));return!old||old.length!==file.size||hash(old)!==file.sha256;}).map(file=>({path:file.path,url:directUrl(file),headers:{'Content-Type':'application/octet-stream','Content-Length':String(file.size),'x-amz-meta-sha256':file.sha256,'x-amz-checksum-sha256':Buffer.from(file.sha256,'hex').toString('base64')}}));
      const id=crypto.randomUUID();pending.set(id,{baseRevision:revision,files:body.files});return{uploadId:id,baseRevision:revision,uploads};
    }
    if(route==='/v1/workspace/sync/commit'){
      const upload=pending.get(body.uploadId);if(!upload||upload.baseRevision!==revision)throw Object.assign(new Error('sync conflict'),{status:409});
      for(const file of upload.files){const bytes=objects.get(keyFor(file));if(!bytes||bytes.length!==file.size||hash(bytes)!==file.sha256)throw Error('incomplete upload');}
      remoteFiles=upload.files;revision++;shared.revision=revision;shared.remoteFiles=remoteFiles;pending.delete(body.uploadId);if(workspace)workspace.syncReady=true;shared.workspace=workspace;return syncState();
    }
    if(route==='/v1/workspace/sync/snapshot')return{revision,updatedAt:Date.now(),deviceId:'server-device',clientVersion:'2.8.1',expiresAt:Date.now()+300000,files:remoteFiles.map(file=>({...file,url:directUrl(file),headers:{}}))};
    if(route==='/v1/workspace/join'){workspace={id:'space-a',code:body.code,name:'Shared Studio',avatar:null,role:'member',owner:false,passwordEnabled:false,syncEnabled:true,syncReady:revision>0,members:[]};shared.workspace=workspace;shared.memberships.set(user.id,workspace);return{workspace};}
    if(route==='/v1/workspace/leave'){workspace=null;shared.workspace=null;shared.memberships.delete(user.id);return{workspace:null};}
    throw Error(`Unexpected request ${method} ${route}`);
  };
  const fetchImpl=async(url,options={})=>{
    const parsed=new URL(url),prefix='/fluentstudio/workspaces/space-a/config-sync/v1/assets/';assert.equal(parsed.origin,'https://cn-nb2.rains3.com');assert.ok(parsed.pathname.startsWith(prefix),`unexpected S3 key ${parsed.pathname}`);
    const key=decodeURIComponent(parsed.pathname.slice('/fluentstudio/'.length));
    if(options.method==='PUT'){if(failPut)throw new Error('S3 unavailable');const bytes=Buffer.from(options.body);objects.set(key,bytes);return new Response(null,{status:200});}
    const bytes=objects.get(key);return bytes?new Response(bytes):new Response(null,{status:404});
  };
  let personalPhase=personalConflict?'conflict':'synced',personalPaused=false,personalUploads=0,personalDownloads=0;
  const personalSync={
    getState:()=>({enabled:true,phase:personalPhase}),
    async syncNow(){if(personalPhase==='synced')personalUploads++;return{phase:personalPhase,error:personalPhase==='conflict'?'Personal conflict':''};},
    async pause(){personalPaused=true;},resume(){personalPaused=false;},
    async useCloud(){personalDownloads++;settings=structuredClone(personalRemote);writeSettings();if(fs.existsSync(path.join(dataDir,'uploads')))await fsp.rm(path.join(dataDir,'uploads'),{recursive:true,force:true});await fsp.mkdir(path.join(dataDir,'uploads'),{recursive:true});return{phase:'synced'};},
    async useLocal(){personalUploads++;return{phase:'synced'};},
  };
  const context=createWorkspaceContext({dataDir,clientVersion:'2.8.1',getAccount:()=>({user}),cloudRequest,readSettings:()=>structuredClone(settings),applySettings:async next=>{settings=structuredClone(next);writeSettings();},defaultSettings:async()=>({schemaVersion:2,event:'Fresh defaults',canvas:{nodes:{}}}),personalSync,fetchImpl,intervalMilliseconds:100000});
  return{dataDir,context,backend:shared,personalSync,get settings(){return settings;},set settings(value){settings=value;writeSettings();},get workspace(){return workspace;},get revision(){return revision;},get failPut(){return failPut;},set failPut(value){failPut=value;},get personalUploads(){return personalUploads;},get personalDownloads(){return personalDownloads;},get personalPaused(){return personalPaused;},set personalConflict(value){personalPhase=value?'conflict':'synced';},setAccount(id){user.id=id;workspace=shared.memberships.get(id)||null;},installRemote};
}

test('joining loads the shared workspace, keeps a separate personal backup, and explicit leave restores the personal backup',async()=>fixture(async dataDir=>{
  const f=setup(dataDir);const before=fs.readFileSync(path.join(dataDir,'settings.json'),'utf8');
  const joined=await f.context.invoke('workspace-join',{code:'SPACE123456'});
  assert.equal(f.context.getState().active,true,JSON.stringify(f.context.getState()));assert.equal(f.settings.event,'Shared first config',JSON.stringify(f.context.getState()));assert.equal(f.personalPaused,true);
  assert.equal(fs.readFileSync(path.join(dataDir,'workspace-local-backups','account-a','settings.json'),'utf8'),before);
  assert.equal(fs.readFileSync(path.join(dataDir,'uploads','shared.png'),'utf8'),'shared-image');assert.ok(joined.workspace);
  f.settings={schemaVersion:2,event:'Workspace edit',canvas:{nodes:{updated:true}}};await f.context.workspaceSync.syncNow();assert.equal(f.revision,2);
  // 2.8.6 called personalSync.resume()+useCloud() here; the automatic run started by resume()
  // uploaded the workspace files into the personal cloud first. Leave now restores the local
  // personal backup and lets the personal engine reconcile (see workspace-lifecycle tests).
  await f.context.invoke('workspace-leave');assert.equal(f.workspace,null);assert.equal(f.settings.event,'Personal tournament');assert.equal(f.personalDownloads,0);assert.equal(f.personalPaused,false);
  assert.equal(fs.readFileSync(path.join(dataDir,'uploads','personal.png'),'utf8'),'personal-image');
  assert.equal(fs.existsSync(path.join(dataDir,'uploads','shared.png')),false);await f.context.close();
}));

test('workspace-sync-now action explicitly flushes pending settings to the active workspace',async()=>fixture(async dataDir=>{
  const f=setup(dataDir,{joined:true});await f.context.start();await waitFor(()=>f.context.getState().sync?.phase==='synced','initial workspace restore');
  f.settings={schemaVersion:2,event:'Manual workspace sync',canvas:{nodes:{manual:true}}};
  const result=await f.context.invoke('workspace-sync-now');
  assert.equal(result.phase,'synced');assert.equal(f.revision,2);assert.equal(f.backend.remoteFiles.length>0,true);
  await f.context.close();
}));

test('server membership survives restart; logout caches space edits and a later remote edit produces an explicit conflict',async()=>fixture(async dataDir=>{
  let f=setup(dataDir,{joined:true});await f.context.start();await waitFor(()=>f.context.getState().sync?.phase==='synced','initial workspace restore');assert.equal(f.settings.event,'Shared first config');
  f.settings={schemaVersion:2,event:'Logout pending local edit',canvas:{nodes:{pending:true}}};f.failPut=true;await f.context.prepareLogout();assert.equal(f.context.getState().active,false);assert.equal(f.settings.event,'Fresh defaults');assert.equal(fs.readFileSync(path.join(dataDir,'workspace-local-cache','account-a','settings.json'),'utf8').includes('Logout pending local edit'),true);await f.context.close();
  f.installRemote({schemaVersion:2,event:'Another member edit',canvas:{nodes:{remote:true}}});f.failPut=false;
  const backend=f.backend;f=setup(dataDir,{joined:true,backend});await f.context.start();await waitFor(()=>f.context.getState().sync?.phase==='conflict','workspace conflict after restart');
  assert.equal(f.settings.event,'Logout pending local edit');assert.equal(f.context.getState().active,true);const cloudChoice=await f.context.invoke('workspace-use-cloud');assert.equal(cloudChoice.phase,'synced');assert.equal(f.settings.event,'Another member edit');
  await f.context.invoke('workspace-leave');await f.context.close();
}));

test('personal sync conflict blocks joining before any membership change or configuration switch',async()=>fixture(async dataDir=>{
  const f=setup(dataDir,{personalConflict:true}),before=fs.readFileSync(path.join(dataDir,'settings.json'),'utf8');
  await assert.rejects(f.context.invoke('workspace-join',{code:'SPACE123456'}),/Personal conflict/);
  assert.equal(f.workspace,null);assert.equal(f.personalPaused,false);assert.equal(fs.readFileSync(path.join(dataDir,'settings.json'),'utf8'),before);
  assert.equal(fs.existsSync(path.join(dataDir,'workspace-local-backups','account-a','settings.json')),false);await f.context.close();
}));

test('member with workspace sync disabled still caches local edits across logout and relogin',async()=>fixture(async dataDir=>{
  let f=setup(dataDir,{joined:true});f.backend.workspace.syncEnabled=false;await f.context.start();await waitFor(()=>f.context.getState().active,'workspace activation');
  f.settings={schemaVersion:2,event:'Locally saved while cloud disabled',canvas:{nodes:{local:true}}};
  await f.context.prepareLogout();
  assert.equal(fs.readFileSync(path.join(dataDir,'workspace-local-cache','account-a','settings.json'),'utf8').includes('Locally saved while cloud disabled'),true);
  const meta=JSON.parse(fs.readFileSync(path.join(dataDir,'workspace-context.json'),'utf8'));assert.deepEqual(meta.accounts['account-a'],{workspaceId:'space-a',restoreWorkspaceOnLogin:true});
  const backend=f.backend;assert.ok(backend.workspace);assert.ok(backend.memberships.get('account-a'));await f.context.close();f=setup(dataDir,{joined:true,backend});await f.context.start();await waitFor(()=>f.context.getState().active,'workspace relogin restore');
  assert.equal(f.settings.event,'Locally saved while cloud disabled',JSON.stringify(f.context.getState()));assert.equal(f.context.getState().active,true);assert.equal(f.context.getState().workspace.syncEnabled,false);
  await f.context.close();
}));

test('switching accounts preserves the old member workspace context and restores its private cache on return',async()=>fixture(async dataDir=>{
  const f=setup(dataDir,{joined:true});await f.context.start();await waitFor(()=>f.context.getState().sync?.phase==='synced','initial workspace restore');
  f.settings={schemaVersion:2,event:'Account A workspace edit',canvas:{nodes:{a:true}}};await f.context.workspaceSync.syncNow();
  f.backend.stateDelay=40;const pending=f.context.refresh();await delay(2);f.setAccount('account-b');await f.context.accountChanged();await pending;assert.equal(f.context.getState().active,false);assert.equal(f.settings.event,'Fresh defaults');const afterSwitch=JSON.parse(fs.readFileSync(path.join(dataDir,'workspace-context.json'),'utf8'));assert.equal(afterSwitch.accounts['account-a'].restoreWorkspaceOnLogin,true,JSON.stringify(afterSwitch));assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir,'workspace-local-cache','account-a','settings.json'),'utf8')).event,'Account A workspace edit');
  f.setAccount('account-a');await f.context.accountChanged();assert.equal(f.context.getState().active,true);assert.equal(f.settings.event,'Account A workspace edit',JSON.stringify({state:f.context.getState(),settings:f.settings,metadata:JSON.parse(fs.readFileSync(path.join(dataDir,'workspace-context.json'),'utf8'))}));
  assert.equal(fs.readFileSync(path.join(dataDir,'workspace-local-backups','account-a','settings.json'),'utf8').includes('Personal tournament'),true);await f.context.close();
}));

test('a failed sync can leave through an explicit local backup and recover only in its original account and workspace',async()=>fixture(async dataDir=>{
  const f=setup(dataDir,{joined:true});await f.context.start();await waitFor(()=>f.context.getState().sync?.phase==='synced','joined');
  try {
    f.settings={schemaVersion:2,event:'Unsynced recoverable edit',canvas:{nodes:{private:true}}};f.failPut=true;
    await assert.rejects(f.context.invoke('workspace-leave'),/保留本地备份/);
    assert.equal(f.context.getState().active,true);
    await f.context.invoke('workspace-leave',{localBackup:true});assert.equal(f.context.getState().active,false);
    const backup=f.context.getState().localBackup;assert.equal(backup.userId,'account-a');assert.equal(backup.workspaceId,'space-a');
    assert.match(fs.readFileSync(path.join(backup.path,'settings.json'),'utf8'),/Unsynced recoverable edit/);
    await assert.rejects(f.context.invoke('workspace-restore-backup'),/同一工作空间/);
    f.failPut=false;await f.context.invoke('workspace-join',{code:'SPACE123456'});
    assert.equal(f.settings.event,'Shared first config');
    await f.context.invoke('workspace-restore-backup');assert.equal(f.settings.event,'Unsynced recoverable edit');
    await f.context.workspaceSync.syncNow();assert.equal(f.context.getState().sync.phase,'synced');
    f.setAccount('account-b');await f.context.accountChanged();
    assert.equal(f.context.getState().localBackup,null);await assert.rejects(f.context.invoke('workspace-restore-backup'),/同一工作空间/);
  } finally {await f.context.close();}
}));
