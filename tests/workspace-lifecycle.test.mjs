// Regression tests for configuration loss when entering/leaving team workspaces.
// Uses the real personal cloud-sync engine together with the real workspace context
// (the older workspace-context tests use a fake personal engine that cannot race).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {createRequire} from 'node:module';
import { startServer } from '../server/index.mjs';

const require=createRequire(import.meta.url);
const {createWorkspaceContext}=require('../electron/workspace-context.cjs');
const {createCloudSync,cleanConfiguration}=require('../electron/cloud-sync.cjs');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitFor(check,label,timeout=4000){const until=Date.now()+timeout;while(Date.now()<until){if(await check())return;await delay(15);}throw new Error('timeout: '+label);}
async function fixture(run){
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'fluent-workspace-life-'));
  try{return await run(dataDir);}finally{assert.equal(path.dirname(dataDir),os.tmpdir());await fsp.rm(dataDir,{recursive:true,force:true,maxRetries:10,retryDelay:50});}
}
const conf=event=>({schemaVersion:2,event,canvas:{nodes:{[event.replace(/\W+/g,'_')]:true}}});

// 各客户端共享一份模拟云端，团队空间和账号配置分别保留。
function cloud(){
  const objects=new Map(),pending=new Map(),personal=new Map(),spaces=new Map(),members=new Map();let seq=0;
  const record=(map,id)=>{if(!map.has(id))map.set(id,{enabled:false,decidedAt:null,revision:0,files:[]});return map.get(id);};
  const personalKey=(id,file)=>`/fluentstudio/users/${id}/config-sync/v1/assets/${file.sha256}/${path.posix.basename(file.path)}`;
  const spaceKey=(id,file)=>`/fluentstudio/workspaces/${id}/config-sync/v1/assets/${file.sha256}/${path.posix.basename(file.path)}`;
  const install=(target,key,configuration,assets={})=>{
    const entries={'settings.json':Buffer.from(JSON.stringify(cleanConfiguration(configuration))+'\n'),...Object.fromEntries(Object.entries(assets).map(([n,b])=>[n,Buffer.from(b)]))};
    target.files=Object.entries(entries).map(([name,bytes])=>{const file={path:name,size:bytes.length,sha256:hash(bytes)};objects.set(key(file),bytes);return file;});target.revision++;target.enabled=true;target.decidedAt=1;
  };
  const read=(target,key)=>JSON.parse(objects.get(key(target.files.find(f=>f.path==='settings.json'))).toString());
  const api={objects,personal,spaces,members,
    personalEnabled(id,configuration){const r=record(personal,id);r.enabled=true;r.decidedAt=1;if(configuration)install(r,file=>personalKey(id,file),configuration);},
    personalSettings:id=>{const r=record(personal,id);return r.revision?read(r,file=>personalKey(id,file)):null;},
    createSpace(id,configuration,owner='owner-x'){const space={sync:{enabled:true,decidedAt:1,revision:0,files:[]},info:{id,code:'CODE'+id.toUpperCase().replace(/\W/g,'').padEnd(8,'0'),name:'Space '+id,avatar:null,passwordEnabled:false,syncReady:false,members:[]}};spaces.set(id,space);members.set(owner,id);if(configuration){install(space.sync,file=>spaceKey(id,file),configuration);space.info.syncReady=true;}return space;},
    spaceSettings:id=>{const s=spaces.get(id);return s.sync.revision?read(s.sync,file=>spaceKey(id,file)):null;},
    spaceEdit(id,configuration){install(spaces.get(id).sync,file=>spaceKey(id,file),configuration);},
    view(userId){const id=members.get(userId);const space=id&&spaces.get(id);if(!space)return null;return{...structuredClone(space.info),role:'member',owner:false,syncEnabled:true,members:[{userId,nickname:'n',role:'member',owner:false,syncEnabled:true}]};},
    request(getUser){return async(route,body,method='GET')=>{
      const userId=getUser()?.id;if(!userId)throw Object.assign(new Error('No account'),{status:401});
      if(route==='/v1/sync/state'&&method==='GET')return structuredClone(record(personal,userId));
      if(route==='/v1/sync/state'&&method==='PATCH'){const r=record(personal,userId);r.enabled=body.enabled;r.decidedAt=1;return structuredClone(r);}
      if(route.startsWith('/v1/sync/'))return transfer(record(personal,userId),route.slice('/v1/sync'.length),body,file=>personalKey(userId,file));
      if(route==='/v1/workspace/state'){const view=api.view(userId);return{eligible:true,canCreate:!view,workspace:view};}
      if(route==='/v1/workspace/verification-code')return{ok:true};
      if(route==='/v1/workspace/create'){const id='space-'+(++seq);api.createSpace(id,null,userId);return{workspace:api.view(userId)};}
      if(route==='/v1/workspace/join'){const space=[...spaces.values()].find(s=>s.info.code===body.code);if(!space)throw new Error('bad code');members.set(userId,space.info.id);return{workspace:api.view(userId)};}
      if(route==='/v1/workspace/leave'){members.delete(userId);return{workspace:null};}
      if(route.startsWith('/v1/workspace/sync/')){const id=members.get(userId);if(!id)throw Object.assign(new Error('not a member'),{status:403});const space=spaces.get(id);const r=await transfer(space.sync,route.slice('/v1/workspace/sync'.length),body,file=>spaceKey(id,file));if(space.sync.revision)space.info.syncReady=true;return r;}
      throw new Error('Unexpected '+method+' '+route);
    };},
    async fetch(url,options={}){const key=new URL(url).pathname;if(options.method==='PUT'){objects.set(key,Buffer.from(options.body));return new Response(null,{status:200});}const bytes=objects.get(key);return bytes?new Response(bytes):new Response(null,{status:404});},
  };
  async function transfer(target,route,body,key){
    if(route==='/state')return structuredClone(target);
    if(!target.enabled)throw Object.assign(new Error('disabled'),{status:403});
    if(route==='/snapshot')return{revision:target.revision,expiresAt:Date.now()+300000,files:target.files.map(file=>({...file,url:'https://cn-nb2.rains3.com'+key(file)+'?sig=1',headers:{}}))};
    if(route==='/prepare'){if(body.baseRevision!==target.revision)throw Object.assign(new Error('conflict'),{status:409});const uploadId=crypto.randomUUID();pending.set(uploadId,{target,body});return{uploadId,baseRevision:body.baseRevision,uploads:body.files.map(file=>({path:file.path,url:'https://cn-nb2.rains3.com'+key(file)+'?sig=1',headers:{'Content-Type':'application/octet-stream'}}))};}
    if(route==='/commit'){const t=pending.get(body.uploadId);if(!t||t.target!==target||t.body.baseRevision!==target.revision)throw Object.assign(new Error('conflict'),{status:409});target.files=t.body.files;target.revision++;pending.delete(body.uploadId);return structuredClone(target);}
    throw new Error('Unexpected sync route '+route);
  }
  return api;
}

function client(dataDir,backend,{userId='account-a',initial=conf('Personal original'),service,complete=false}={}){
  fs.mkdirSync(path.join(dataDir,'uploads'),{recursive:true});
  let settings=structuredClone(initial);
  if(!fs.existsSync(path.join(dataDir,'settings.json')))fs.writeFileSync(path.join(dataDir,'settings.json'),JSON.stringify(settings));
  else settings=JSON.parse(fs.readFileSync(path.join(dataDir,'settings.json'),'utf8'));
  const account={user:userId?{id:userId,tier:'flagship'}:null};
  const getAccount=()=>account;
  const cloudRequest=backend.request(()=>account.user);
  const applySettings=async next=>{settings=structuredClone(next);fs.writeFileSync(path.join(dataDir,'settings.json'),JSON.stringify(settings));return settings;};
  const settingsAccess=complete?{
    readSettings:service.readCompleteConfiguration,
    applySettings:service.applyCompleteConfiguration,
    defaultSettings:service.getDefaultCompleteConfiguration,
  }:service?{
    readSettings:()=>service.getSettings(),
    applySettings:next=>service.importUserConfiguration(next),
    defaultSettings:()=>service.getDefaultUserConfiguration(),
  }:{readSettings:()=>settings,applySettings,defaultSettings:async()=>conf('Fresh defaults')};
  const options={dataDir,clientVersion:'2.8.7',getAccount,cloudRequest,...settingsAccess,fetchImpl:backend.fetch};
  if(!fs.existsSync(path.join(dataDir,'local-work-copy.json')))fs.writeFileSync(path.join(dataDir,'local-work-copy.json'),JSON.stringify({schemaVersion:1,known:true,userId,workspaceId:null,generation:0}));
  const personal=createCloudSync({...options,intervalMilliseconds:20});
  const context=createWorkspaceContext({...options,personalSync:personal});
  return{context,personal,account,
    get settings(){return settings;},
    async edit(event){await applySettings(conf(event));},
    async start(){await personal.pause();personal.start();context.start();await waitFor(()=>!context.getState().phase.includes('switching')&&(context.getState().active||personal.getState().phase!=='checking'),'start');},
    async signOut(){await context.prepareLogout();account.user=null;personal.accountChanged();await context.accountChanged();},
    async signIn(id){account.user={id,tier:'flagship'};personal.accountChanged();await context.accountChanged();},
    async close(){await context.close();await personal.close();},
  };
}
const settledPersonal=async(f,label)=>waitFor(()=>['synced','disabled','prompt','conflict','error'].includes(f.personal.getState().phase)&&!f.personal.isPaused?.(),label);

test('AI director, radar, launch options and replay settings follow personal and workspace snapshots independently',async()=>fixture(async dataDir=>{
  const backend=cloud();
  const paths=['source','destination'].map(name=>path.join(dataDir,name));
  const services=[];
  const clients=[];
  const radar={playerSize:29,iconSize:24,highlightHeldUtility:true,showTrajectories:true};
  const defaultTiming={gotvDelay:5,pre:3,post:2,retentionRounds:2};
  const personalTiming={gotvDelay:18,pre:4,post:3,retentionRounds:5};
  const saved=[{...personalTiming},{...defaultTiming}];
  const send=(service,route,body,method='POST')=>fetch('http://127.0.0.1:'+service.port+route,{
    method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
  });
  try {
    for(const [index,folder] of paths.entries()) {
      services.push(await startServer({ port:0,dataDir:folder,observerResourcesDir:path.resolve('observer-assets'),
        readReplayPackageSettings:()=>saved[index],applyReplayPackageSettings:value=>{saved[index]=value;} }));
    }
    const [source,destination]=services;
    assert.equal((await send(source,'/api/observer/strategy',{minHoldMs:8000,manualSuppressEnabled:true})).status,200);
    assert.equal((await send(source,'/api/director-radar',radar,'PUT')).status,200);
    source.saveHlaeOptions('-console');
    backend.personalEnabled('account-a');
    const first=client(paths[0],backend,{service:source,complete:true});clients.push(first);
    await first.start();await settledPersonal(first,'upload personal extensions');
    assert.equal(backend.personalSettings('account-a').configurationExtras.observer.strategy.minHoldMs,8000);
    const second=client(paths[1],backend,{service:destination,complete:true});clients.push(second);
    await second.start();await settledPersonal(second,'download personal extensions');
    const personal=await destination.readCompleteConfiguration();
    assert.equal(personal.configurationExtras.observer.strategy.minHoldMs,8000);
    assert.equal(personal.configurationExtras.observer.strategy.manualSuppressEnabled,true);
    assert.deepEqual(destination.readDirectorRadar(),radar);
    assert.equal(destination.readHlaeOptions(),'-console');
    assert.deepEqual(saved[1],personalTiming);
    const teamTiming={...defaultTiming,gotvDelay:25};
    const teamExtras={...personal.configurationExtras,hlae:'-windowed',replay:teamTiming,
      observer:{...personal.configurationExtras.observer,strategy:{minHoldMs:6500}}};
    const {info:{code}}=backend.createSpace('space-a',{...personal,configurationExtras:teamExtras});
    await second.context.invoke('workspace-join',{code});
    assert.equal((await destination.readCompleteConfiguration()).configurationExtras.observer.strategy.minHoldMs,6500);
    assert.equal(destination.readHlaeOptions(),'-windowed');
    assert.deepEqual(saved[1],teamTiming);
    assert.equal((await send(destination,'/api/observer/strategy',{minHoldMs:6600})).status,200);
    assert.equal((await second.context.invoke('workspace-sync-now')).phase,'synced');
    assert.equal(backend.spaceSettings('space-a').configurationExtras.observer.strategy.minHoldMs,6600);
    await second.context.invoke('workspace-leave');
    assert.equal((await destination.readCompleteConfiguration()).configurationExtras.observer.strategy.minHoldMs,8000);
    assert.deepEqual(saved[1],personalTiming);
    assert.equal(destination.readHlaeOptions(),'-console');
  } finally {
    for(const app of clients.reverse()) await app.close();
    await Promise.all(services.map(service=>service.close()));
  }
}));

test('existing workspace members share avatar and results settings and restore personal settings on leave',async()=>fixture(async dataDir=>{
  const backend=cloud();
  const memberA=path.join(dataDir,'member-a'),memberB=path.join(dataDir,'member-b');
  const serverA=await startServer({port:0,dataDir:memberA});
  let serverB,a,b;
  try {
    serverB=await startServer({port:0,dataDir:memberB});
    const legacy=serverA.getDefaultUserConfiguration();
    delete legacy.focus.hideDefaultAvatar;
    delete legacy.focus.hideRosterDefaultAvatars;
    delete legacy.focus.defaultAvatarCT;
    delete legacy.focus.defaultAvatarT;
    delete legacy.broadcast.economyCurve;
    legacy.event='Older shared config';
    const {info:{code}}=backend.createSpace('space-a',legacy);
    serverB.importUserConfiguration({...serverB.getDefaultUserConfiguration(),event:'B personal config'});
    a=client(memberA,backend,{service:serverA});
    b=client(memberB,backend,{userId:'account-b',service:serverB});
    await Promise.all([a.start(),b.start()]);
    await a.context.invoke('workspace-join',{code});
    await b.context.invoke('workspace-join',{code});
    assert.equal(serverB.getSettings().event,'Older shared config');
    assert.equal(serverB.getSettings().focus.hideDefaultAvatar,false);
    assert.equal(serverB.getSettings().focus.hideRosterDefaultAvatars,false);
    assert.equal(serverB.getSettings().focus.defaultAvatarCT,'');
    const defaultImage = fs.readFileSync('public/assets/logos/player_CT_default.png');
    fs.writeFileSync(path.join(memberA,'uploads/default-player.png'),defaultImage);

    const response=await fetch(`http://127.0.0.1:${serverA.port}/api/settings`,{
      method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({
        focus:{hideDefaultAvatar:true,hideRosterDefaultAvatars:true,defaultAvatarCT:'/uploads/default-player.png',defaultAvatarT:'/uploads/default-player.png'},
        broadcast:{economyCurve:true,autoResults:true,transition:{style:'fade',durationMs:900}},
      }),
    });
    assert.equal(response.status,200,await response.text());
    assert.equal((await a.context.invoke('workspace-sync-now')).phase,'synced');
    assert.equal(backend.spaceSettings('space-a').focus.hideRosterDefaultAvatars,true);
    assert.equal((await b.context.invoke('workspace-sync-now')).phase,'synced');
    assert.deepEqual(serverB.getSettings().focus,serverA.getSettings().focus);
    assert.deepEqual(fs.readFileSync(path.join(memberB,'uploads/default-player.png')),defaultImage);
    assert.equal(serverB.getSettings().focus.hideDefaultAvatar,true);
    assert.equal(serverB.getSettings().broadcast.economyCurve,true);
    assert.equal(serverB.getSettings().broadcast.autoResults,true);
    assert.equal(serverB.getSettings().broadcast.transition.style,'fade');
    assert.equal(serverB.getSettings().broadcast.transition.durationMs,900);

    await b.context.invoke('workspace-leave');
    assert.equal(serverB.getSettings().event,'B personal config');
    assert.equal(serverB.getSettings().focus.hideDefaultAvatar,false);
    assert.equal(serverB.getSettings().focus.hideRosterDefaultAvatars,false);
    assert.equal(backend.spaceSettings('space-a').focus.hideDefaultAvatar,true);
  } finally {
    await Promise.allSettled([a?.close(),b?.close()]);
    await Promise.all([serverA.close(),serverB?.close()]);
  }
}));

test('leaving a workspace with personal cloud sync restores personal files and never uploads workspace files to the personal cloud',async()=>fixture(async dataDir=>{
  const backend=cloud();backend.personalEnabled('account-a',conf('Personal original'));backend.createSpace('space-a',conf('Team config'));
  const f=client(dataDir,backend);await f.start();await settledPersonal(f,'initial personal');
  assert.equal(f.settings.event,'Personal original');
  await f.context.invoke('workspace-join',{code:backend.spaces.get('space-a').info.code});
  assert.equal(f.settings.event,'Team config');
  await f.edit('Team edit by A');await f.context.invoke('workspace-sync-now');
  assert.equal(backend.spaceSettings('space-a').event,'Team edit by A');
  await f.context.invoke('workspace-leave');
  assert.equal(f.settings.event,'Personal original');
  await settledPersonal(f,'personal after leave');await delay(120);
  assert.equal(backend.personalSettings('account-a').event,'Personal original');
  assert.equal(f.settings.event,'Personal original');
  assert.equal(backend.spaceSettings('space-a').event,'Team edit by A');
  await f.close();
}));

test('personal edits made on another device while in a workspace are pulled in after leaving',async()=>fixture(async dataDir=>{
  const backend=cloud();backend.personalEnabled('account-a',conf('Personal original'));backend.createSpace('space-a',conf('Team config'));
  const f=client(dataDir,backend);await f.start();await settledPersonal(f,'initial personal');
  await f.context.invoke('workspace-join',{code:backend.spaces.get('space-a').info.code});
  backend.personalEnabled('account-a',conf('Personal edit on laptop'));
  await f.context.invoke('workspace-leave');
  await waitFor(()=>f.settings.event==='Personal edit on laptop','pull newer personal cloud edit');
  assert.equal(backend.personalSettings('account-a').event,'Personal edit on laptop');
  await f.close();
}));

test('an update check (or failed update) while inside a workspace does not resume personal sync over workspace files',async()=>fixture(async dataDir=>{
  const backend=cloud();backend.personalEnabled('account-a',conf('Personal original'));backend.createSpace('space-a',conf('Team config'));
  const f=client(dataDir,backend);await f.start();await settledPersonal(f,'initial personal');
  await f.context.invoke('workspace-join',{code:backend.spaces.get('space-a').info.code});
  // 2.8.6 main.cjs resumed personal sync directly on every update check result.
  await f.context.settle();(f.context.resumeSync||(()=>f.personal.resume()))();
  await delay(150);await waitFor(()=>!f.context.getState().phase.includes('switching'),'resume decision');await delay(100);
  assert.equal(backend.personalSettings('account-a').event,'Personal original');
  if(f.personal.isPaused)assert.equal(f.personal.isPaused(),true);
  const main=fs.readFileSync(path.resolve('electron/main.cjs'),'utf8');
  assert.doesNotMatch(main,/onState:\s*update\s*=>\s*\{[^}]*cloudSync\?\.resume\(\)/,'updater must not resume personal sync directly');
  await f.close();
}));

test('re-joining a previously joined workspace loads the team config instead of pushing personal files into it',async()=>fixture(async dataDir=>{
  const backend=cloud();backend.createSpace('space-a',conf('Team config'));
  const f=client(dataDir,backend);await f.start();
  const code=backend.spaces.get('space-a').info.code;
  await f.context.invoke('workspace-join',{code});await f.context.invoke('workspace-leave');
  assert.equal(f.settings.event,'Personal original');
  await f.edit('Personal edit after leaving');
  await f.context.invoke('workspace-join',{code});
  assert.equal(f.context.getState().sync.phase,'synced',JSON.stringify(f.context.getState().sync));
  assert.equal(f.settings.event,'Team config');
  assert.equal(backend.spaceSettings('space-a').event,'Team config');
  await f.context.invoke('workspace-leave');
  assert.equal(f.settings.event,'Personal edit after leaving');
  await f.close();
}));

test('creating a workspace after having been in another one seeds it with the current personal config, not defaults',async()=>fixture(async dataDir=>{
  const backend=cloud();backend.createSpace('space-a',conf('Team config'));
  const f=client(dataDir,backend);await f.start();
  await f.context.invoke('workspace-join',{code:backend.spaces.get('space-a').info.code});await f.context.invoke('workspace-leave');
  await f.edit('Personal config for new space');
  await f.context.invoke('workspace-create',{name:'Mine',code:'123456'});
  const id=f.context.getState().workspace.id;
  assert.equal(f.settings.event,'Personal config for new space');
  assert.equal(backend.spaceSettings(id).event,'Personal config for new space');
  await f.close();
}));

test('joining through the website refreshes a stale personal backup before switching files',async()=>fixture(async dataDir=>{
  const backend=cloud();backend.createSpace('space-a',conf('Team A'));backend.createSpace('space-b',conf('Team B'),'owner-b');
  const f=client(dataDir,backend);await f.start();
  await f.context.invoke('workspace-join',{code:backend.spaces.get('space-a').info.code});await f.context.invoke('workspace-leave');
  await f.edit('Personal newer edit');
  backend.members.set('account-a','space-b');await f.context.refresh();
  assert.equal(f.settings.event,'Team B');
  await f.context.invoke('workspace-leave');
  assert.equal(f.settings.event,'Personal newer edit');
  await f.close();
}));

test('removed from a workspace while signed out: signing back in restores personal config and keeps the personal cloud intact',async()=>fixture(async dataDir=>{
  const backend=cloud();backend.personalEnabled('account-a',conf('Personal original'));backend.createSpace('space-a',conf('Team config'));
  const f=client(dataDir,backend);await f.start();await settledPersonal(f,'initial personal');
  await f.context.invoke('workspace-join',{code:backend.spaces.get('space-a').info.code});
  await f.signOut();assert.equal(f.settings.event,'Fresh defaults');
  backend.members.delete('account-a');
  await f.signIn('account-a');
  assert.equal(f.settings.event,'Personal original');
  await settledPersonal(f,'personal after re-login');await delay(120);
  assert.equal(backend.personalSettings('account-a').event,'Personal original');
  assert.equal(f.context.getState().active,false);
  await f.close();
}));

test('removed from a workspace while the client was closed: next start restores personal config instead of uploading team files',async()=>fixture(async dataDir=>{
  const backend=cloud();backend.personalEnabled('account-a',conf('Personal original'));backend.createSpace('space-a',conf('Team config'));
  let f=client(dataDir,backend);await f.start();await settledPersonal(f,'initial personal');
  await f.context.invoke('workspace-join',{code:backend.spaces.get('space-a').info.code});
  assert.equal(f.settings.event,'Team config');await f.close();
  backend.members.delete('account-a');
  f=client(dataDir,backend);await f.start();
  await waitFor(()=>f.settings.event==='Personal original','personal restored at startup');
  await settledPersonal(f,'personal after restart');await delay(120);
  assert.equal(backend.personalSettings('account-a').event,'Personal original');
  await f.close();
}));

test('a sign-out cache from another workspace is never restored into a different workspace',async()=>fixture(async dataDir=>{
  const backend=cloud();backend.createSpace('space-a',conf('Team A'));backend.createSpace('space-b',conf('Team B'),'owner-b');
  const f=client(dataDir,backend);await f.start();
  await f.context.invoke('workspace-join',{code:backend.spaces.get('space-a').info.code});
  await f.edit('Unsynced Team A edit');
  await f.signOut();
  backend.members.set('account-a','space-b');
  await f.signIn('account-a');
  await waitFor(()=>f.context.getState().sync?.phase==='synced','space b sync');
  assert.equal(f.settings.event,'Team B');
  assert.equal(backend.spaceSettings('space-b').event,'Team B');
  await f.close();
}));

test('offline start while in a workspace keeps personal sync paused',async()=>fixture(async dataDir=>{
  const backend=cloud();backend.personalEnabled('account-a',conf('Personal original'));backend.createSpace('space-a',conf('Team config'));
  let f=client(dataDir,backend);await f.start();await settledPersonal(f,'initial personal');
  await f.context.invoke('workspace-join',{code:backend.spaces.get('space-a').info.code});await f.close();
  const offline={...backend,request:get=>{const real=backend.request(get);return async(route,...rest)=>{if(route==='/v1/workspace/state')throw new Error('offline');return real(route,...rest);};}};
  f=client(dataDir,offline);await f.personal.pause();f.personal.start();f.context.start();
  await waitFor(()=>f.context.getState().error==='offline','offline refresh');await delay(150);
  assert.equal(backend.personalSettings('account-a').event,'Personal original');
  if(f.personal.isPaused)assert.equal(f.personal.isPaused(),true);
  assert.equal(f.settings.event,'Team config');
  await f.close();
}));

test('account ownership is isolated before creating a workspace with disabled, undecided, or enabled personal sync',async()=>fixture(async directory=>{
  for(const preference of ['disabled','undecided','enabled']){
    const dataDir=path.join(directory,preference),backend=cloud();
    backend.personal.set('account-a',{enabled:false,decidedAt:1,revision:0,files:[]});
    backend.personal.set('account-b',{enabled:preference==='enabled',decidedAt:preference==='undecided'?null:1,revision:0,files:[]});
    let f=client(dataDir,backend,{initial:conf('Account A private '+preference)});
    fs.writeFileSync(path.join(dataDir,'uploads/a-private.png'),'A private asset');
    try {
      await f.start();await f.signOut();await f.signIn('account-b');
      assert.equal(f.settings.event,'Fresh defaults',preference);
      assert.equal(fs.existsSync(path.join(dataDir,'uploads/a-private.png')),false);
      await f.context.invoke('workspace-create',{name:'B workspace',code:'123456'});
      const workspaceId=f.context.getState().workspace.id;
      assert.equal(backend.spaceSettings(workspaceId).event,'Fresh defaults');
      assert.equal(backend.spaces.get(workspaceId).sync.files.some(file=>file.path==='uploads/a-private.png'),false);
      assert.doesNotMatch(fs.readFileSync(path.join(dataDir,'workspace-local-backups/account-b/settings.json'),'utf8'),/Account A private/);
      await f.context.invoke('workspace-leave');await f.close();
      f=client(dataDir,backend,{userId:'account-b'});await f.start();
      assert.equal(f.settings.event,'Fresh defaults');
      await f.signOut();await f.signIn('account-a');
      assert.equal(f.settings.event,'Account A private '+preference);
      assert.equal(fs.readFileSync(path.join(dataDir,'uploads/a-private.png'),'utf8'),'A private asset');
    } finally {await f.close();}
  }
}));
