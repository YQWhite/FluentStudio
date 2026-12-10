import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {createRequire} from 'node:module';
import {createApi} from '../cloud/api.mjs';
import {config} from '../cloud/config.mjs';
import {openDb} from '../cloud/db.mjs';
import {createSession} from '../cloud/auth.mjs';
const {createCloudSync}=createRequire(import.meta.url)('../electron/cloud-sync.cjs');
const sha=body=>crypto.createHash('sha256').update(body).digest('hex');

test('native sync speaks the actual API contract, deduplicates S3 assets and restores another device without API binary transport',async()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'fluent-sync-contract-')),database=path.join(directory,'database');fs.mkdirSync(database);
  const cfg=config({dataDir:database,cookieSecure:false}),db=openDb(database),id=crypto.randomUUID(),created=Date.now();
  db.prepare('INSERT INTO users(id,login_id,email,nickname,password_hash,cycle_anchor_ms,created_at,password_changed_at) VALUES(?,?,?,?,?,?,?,?)').run(id,id,id+'@example.test','Native Sync Contract','unused',created,created,created);
  const token=createSession(db,id),objects=new Map(),transfers=[],calls=[];
  const storage={configured:true,close(){},async head(key){const object=objects.get(key);if(!object)throw new Error('NotFound');return{size:object.body.length,sha256:object.sha256,checksumSHA256:object.checksum};},async presignedUpload(key,{size,sha256}){return{url:'https://cn-nb2.rains3.com/fluentstudio/'+key,headers:{'Content-Type':'application/octet-stream','Content-Length':String(size),'x-amz-meta-sha256':sha256,'x-amz-checksum-sha256':Buffer.from(sha256,'hex').toString('base64')}};},async writeManifest(key,body){objects.set(key,{body:Buffer.from(body)});},async readManifest(key){return objects.get(key)?.body;},async presignedDownload(key){return'https://cn-nb2.rains3.com/fluentstudio/'+key+'?fixture=yes';}};
  const service=createApi({db,config:cfg,syncStorage:storage}),server=await new Promise(resolve=>{const server=service.app.listen(0,'127.0.0.1',()=>resolve(server));}),base='http://127.0.0.1:'+server.address().port;
  const cloudRequest=async(route,body,method,signal)=>{calls.push({route,body});assert.ok(route.startsWith('/v1/sync/'));const response=await fetch(base+route,{method,signal,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})}),result=await response.json();if(!response.ok)throw Object.assign(new Error(result.error),{status:response.status});return result;};
  const direct=async(url,options)=>{assert.equal(options.redirect,'error');const parsed=new URL(url);assert.equal(parsed.origin,'https://cn-nb2.rains3.com');assert.ok(parsed.pathname.startsWith('/fluentstudio/users/'+id+'/'));const key=decodeURIComponent(parsed.pathname.slice('/fluentstudio/'.length));transfers.push(options.method||'GET');if(options.method==='PUT'){const bytes=Buffer.from(options.body);assert.equal(bytes.length,Number(options.headers['Content-Length']));assert.equal(sha(bytes),options.headers['x-amz-meta-sha256']);assert.equal(crypto.createHash('sha256').update(bytes).digest('base64'),options.headers['x-amz-checksum-sha256']);objects.set(key,{body:bytes,sha256:sha(bytes),checksum:options.headers['x-amz-checksum-sha256']});return new Response(null,{status:200});}return new Response(objects.get(key)?.body);};
  function client(name,initial){const dataDir=path.join(directory,name);fs.mkdirSync(dataDir);let settings=initial;fs.writeFileSync(path.join(dataDir,'settings.json'),JSON.stringify(initial));const engine=createCloudSync({dataDir,clientVersion:'2.5.4',getAccount:()=>({user:{id}}),cloudRequest,readSettings:()=>settings,applySettings:next=>{settings=next;fs.writeFileSync(path.join(dataDir,'settings.json'),JSON.stringify(next));},defaultSettings:()=>({schemaVersion:1}),fetchImpl:direct});return{engine,dataDir,get settings(){return settings;},edit(next){settings={...settings,...next};}};}
  const first=client('first',{schemaVersion:1,event:'Actual API tournament',layoutLibrary:{layouts:[{id:'one',name:'Saved layout',canvas:{nodes:{},groups:[],elements:[]}}]}}),second=client('second',{schemaVersion:1,event:'New device'});
  try{
    fs.mkdirSync(path.join(first.dataDir,'uploads'));fs.writeFileSync(path.join(first.dataDir,'uploads/avatar.png'),Buffer.from('PNG fixture bytes'));fs.writeFileSync(path.join(first.dataDir,'uploads/font.woff2'),'Font fixture bytes');
    await first.engine.syncNow();assert.equal(first.engine.getState().prompt,true);await first.engine.setEnabled(true);assert.equal(first.engine.getState().phase,'synced',first.engine.getState().error);assert.equal(first.engine.getState().revision,1);assert.equal(transfers.filter(method=>method==='PUT').length,3);
    await first.engine.useLocal();assert.equal(first.engine.getState().revision,2);assert.equal(transfers.filter(method=>method==='PUT').length,3,'Immutable assets are not uploaded again');
    await second.engine.syncNow();assert.equal(second.engine.getState().phase,'synced',second.engine.getState().error);assert.equal(second.settings.event,'Actual API tournament');assert.deepEqual(second.settings.layoutLibrary,first.settings.layoutLibrary);assert.equal(fs.readFileSync(path.join(second.dataDir,'uploads/font.woff2'),'utf8'),'Font fixture bytes');assert.equal(transfers.filter(method=>method==='GET').length,3);
    first.edit({event:'Local change'});second.edit({event:'Remote change'});await second.engine.syncNow();await first.engine.syncNow();assert.equal(first.engine.getState().phase,'conflict');await first.engine.useCloud();assert.equal(first.settings.event,'Remote change');assert.equal(first.engine.getState().phase,'synced');
    await first.engine.setEnabled(false);await second.engine.syncNow();assert.equal(second.engine.getState().phase,'disabled');assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leases').get().n,0);assert.ok(calls.every(call=>call.body===undefined||Buffer.byteLength(JSON.stringify(call.body))<20000));
  }finally{first.engine.close();second.engine.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));service.close();db.close();assert.equal(path.dirname(directory),os.tmpdir());assert.ok(path.basename(directory).startsWith('fluent-sync-contract-'));fs.rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});
