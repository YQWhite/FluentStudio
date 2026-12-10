import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { Server as SocketServer } from 'socket.io';
import { createMediaLease } from '../server/media-lease.mjs';
const root=path.resolve(import.meta.dirname,'..'), absolute=file=>JSON.stringify(path.join(root,file).replaceAll('\\','/'));
let server,browser,sockets;const lease=createMediaLease(),requests=[],errors=[];
try{
  const result=await build({stdin:{contents:`import React from'react';import{createRoot}from'react-dom/client';import MediaController from ${absolute('src/hud/MediaController.tsx')};import{defaults}from ${absolute('shared/model.mjs')};import{settingsStore,statusStore,connectionStore,gsiStore,connect}from ${absolute('src/state/store.ts')};const settings=structuredClone(defaults);settings.media.pause={...settings.media.pause,enabled:true,asset:'/uploads/pause.wav',when:{kind:'state',path:'always',op:'eq',value:true}};settings.media.rules=[{id:'media_hit',name:'健康测试',asset:'/uploads/hit.wav',when:{kind:'gsi',path:'player.state.health',op:'eq',value:0},trigger:'enter',loop:false,resume:false,volume:1,priority:80}];settingsStore.set(settings);connectionStore.set(true);statusStore.set({...statusStore.get(),connected:true,mode:'live'});gsiStore.set({player:{state:{health:100}}});window.health=value=>gsiStore.set({player:{state:{health:value}}});window.enableSplitPause=()=>{settings.media.pause={...settings.media.pause,splitKinds:true,technical:'/uploads/technical.wav',tactical:'/uploads/tactical.wav'};settingsStore.set({...settings,media:{...settings.media}});connect();};window.pauseOutputs=(browser,system)=>settingsStore.set({...settings,broadcast:{...settings.broadcast,pauseBrowserAudio:browser,pauseSystemAudio:system}});const query=new URLSearchParams(location.search);createRoot(document.getElementById('root')).render(<MediaController systemMonitor={location.pathname==='/'} preview={location.pathname==='/preview'} layer={query.get('layer')||'all'}/>);`,loader:'tsx',resolveDir:root},outfile:path.join(root,'.local/media-fixture.js'),bundle:true,write:false,format:'iife',jsx:'automatic',logLevel:'silent'});
  const js=result.outputFiles.find(file=>file.path.endsWith('.js')).contents,css=result.outputFiles.find(file=>file.path.endsWith('.css')).contents;
  server=http.createServer(async(req,res)=>{
    if(req.url==='/fixture.js'){res.setHeader('Content-Type','application/javascript');res.end(js);return;}
    if(req.url==='/fixture.css'){res.setHeader('Content-Type','text/css');res.end(css);return;}
    if(req.url.startsWith('/api/media/')){const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=JSON.parse(Buffer.concat(chunks));requests.push({path:req.url,id:body.clientId,output:body.output});res.setHeader('Content-Type','application/json');res.end(JSON.stringify(req.url.endsWith('/release')?lease.release(body.clientId):lease.claim(body.clientId,body.output)));return;}
    res.setHeader('Content-Type','text/html');res.end('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script src="/fixture.js"></script>');
  });
  sockets=new SocketServer(server);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  browser=await chromium.launch({headless:true});const base=`http://127.0.0.1:${server.address().port}`;
  async function page(allowed=false, obs=false){const context=await browser.newContext();await context.addInitScript(({allowed,obs})=>{
    if(obs)window.obsstudio={};
    window.allowAudio=allowed;window.metrics={contexts:0,plays:[],pauses:0};window.audios=[];let hidden=false;
    Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>hidden?'hidden':'visible'});window.hideOutput=value=>{hidden=value;document.dispatchEvent(new Event('visibilitychange'));};
    window.AudioContext=class{constructor(){window.metrics.contexts++;this.state='suspended';this.currentTime=0;this.destination={};}resume(){if(!window.allowAudio)return Promise.reject(Object.assign(new Error('blocked'),{name:'NotAllowedError'}));this.state='running';return Promise.resolve();}close(){this.state='closed';return Promise.resolve();}createMediaElementSource(){return{connect(){},disconnect(){}};}createGain(){const gain={value:0,cancelScheduledValues(){},cancelAndHoldAtTime(){},setValueAtTime(value){gain.value=value;},linearRampToValueAtTime(value){gain.value=value;}};return{gain,connect(){},disconnect(){}};}};
    window.Audio=class extends EventTarget{constructor(asset){super();this.asset=asset;this.currentTime=0;this.duration=20;this.playbackRate=1;this.paused=true;this.ended=false;window.audios.push(this);}play(){if(!window.allowAudio)return Promise.reject(Object.assign(new Error('blocked'),{name:'NotAllowedError'}));this.paused=false;this.ended=false;window.metrics.plays.push({asset:this.asset,time:this.currentTime});return Promise.resolve();}pause(){window.metrics.pauses++;this.paused=true;}removeAttribute(){}load(){}end(){this.ended=true;this.paused=true;this.dispatchEvent(new Event('ended'));}};
  },{allowed,obs});const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));return page;}
  const preview=await page(),radar=await page();await preview.goto(base+'/preview?editor=1');await radar.goto(base+'/overlay?layer=radar');await preview.waitForTimeout(100);assert.equal(await preview.evaluate(()=>window.metrics.contexts),0);assert.equal(await radar.evaluate(()=>window.metrics.contexts),0);assert.equal(requests.length,0);
  const first=await page();await first.goto(base+'/overlay?layer=all');await first.getByRole('button',{name:'启用音频'}).waitFor();assert.equal(await first.evaluate(()=>window.metrics.plays.length),0);
  await first.evaluate(()=>{window.allowAudio=true;});await first.getByRole('button',{name:'启用音频'}).click();await first.waitForFunction(()=>window.metrics.plays.some(value=>value.asset==='/uploads/pause.wav'));
  await first.evaluate(()=>{window.audios.find(audio=>audio.asset==='/uploads/pause.wav').currentTime=7;window.health(0);});await first.waitForFunction(()=>window.metrics.plays.some(value=>value.asset==='/uploads/hit.wav'));await first.evaluate(()=>window.audios.find(audio=>audio.asset==='/uploads/hit.wav').end());await first.waitForFunction(()=>window.metrics.plays.filter(value=>value.asset==='/uploads/pause.wav').length===2);
  assert.equal(await first.evaluate(()=>window.metrics.plays.filter(value=>value.asset==='/uploads/pause.wav').at(-1).time),7);
  const second=await page(true);await second.goto(base+'/overlay?layer=hud');await second.waitForTimeout(200);assert.equal(await second.evaluate(()=>window.metrics.contexts),0);assert.equal(await second.evaluate(()=>window.metrics.plays.length),0);
  await first.evaluate(()=>window.hideOutput(true));await first.waitForFunction(()=>window.audios.every(audio=>audio.paused));await second.waitForFunction(()=>window.metrics.plays.some(value=>value.asset==='/uploads/pause.wav'),{},{timeout:6000});
  assert.equal(await first.evaluate(()=>window.audios.some(audio=>!audio.paused)),false);assert.equal(await preview.evaluate(()=>window.metrics.contexts),0);assert.equal(await radar.evaluate(()=>window.metrics.contexts),0);assert.deepEqual(errors,[]);

  const system=await page(true);
  await system.goto(base+'/');
  await system.evaluate(()=>window.hideOutput(true));
  await system.waitForFunction(()=>window.audios.some(audio=>audio.asset==='/uploads/pause.wav'&&!audio.paused));
  const obs=await page(true,true);
  await obs.goto(base+'/overlay');
  await obs.waitForFunction(()=>window.audios.some(audio=>audio.asset==='/uploads/pause.wav'&&!audio.paused));
  await second.waitForFunction(()=>window.audios.every(audio=>audio.paused),{},{timeout:6000});
  await system.evaluate(()=>window.health(0));
  await obs.evaluate(()=>window.health(0));
  await obs.waitForFunction(()=>window.metrics.plays.some(audio=>audio.asset==='/uploads/hit.wav'));
  assert.deepEqual(await system.evaluate(()=>window.metrics.plays.map(audio=>audio.asset)),['/uploads/pause.wav']);
  assert.equal(await system.evaluate(()=>window.audios.some(audio=>!audio.paused)),true);
  await obs.evaluate(()=>{window.pauseOutputs(false,true);window.audios.find(audio=>audio.asset==='/uploads/hit.wav').end();});
  await obs.waitForFunction(()=>window.audios.every(audio=>audio.paused));
  assert.equal(await system.evaluate(()=>window.audios.some(audio=>audio.asset==='/uploads/pause.wav'&&!audio.paused)),true);
  await obs.evaluate(()=>window.pauseOutputs(true,false));
  await system.evaluate(()=>window.pauseOutputs(true,false));
  await system.waitForFunction(()=>window.audios.every(audio=>audio.paused));
  await obs.waitForFunction(()=>window.audios.some(audio=>audio.asset==='/uploads/pause.wav'&&!audio.paused));
  await obs.evaluate(()=>window.pauseOutputs(false,false));
  await obs.waitForFunction(()=>window.audios.every(audio=>audio.paused));
  await obs.evaluate(()=>window.health(100));
  await obs.evaluate(()=>window.health(0));
  await obs.waitForFunction(()=>window.metrics.plays.filter(audio=>audio.asset==='/uploads/hit.wav').length>=2);
  await obs.evaluate(()=>{window.health(100);window.pauseOutputs(true,true);window.audios.find(audio=>audio.asset==='/uploads/hit.wav').end();});
  await system.evaluate(()=>window.pauseOutputs(true,true));
  const connectedSources = new Promise(resolve=>{
    let connected=0;
    sockets.on('connection',()=>{if(++connected===2)resolve();});
  });
  await Promise.all([obs,system].map(source=>source.evaluate(()=>window.enableSplitPause())));
  await connectedSources;
  for(const [phase,asset] of [['paused','/uploads/technical.wav'],['timeout_t','/uploads/tactical.wav']]){
    sockets.emit('match',{players:[],phase});
    await Promise.all([obs,system].map(source=>source.waitForFunction(asset=>window.audios.some(audio=>audio.asset===asset&&!audio.paused),asset)));
  }
  assert.ok(requests.some(request=>request.output==='obs'));
  assert.ok(requests.some(request=>request.output==='system'));
  assert.deepEqual(errors,[]);
  const output=path.join(root,'.local/media-controller-smoke.json');
  await fs.mkdir(path.dirname(output),{recursive:true});
  await fs.writeFile(output,JSON.stringify({ok:true,noRealAudioDeviceUsed:true,previewAndOtherLayersCreateNoAudio:true,autoplayBlockHasExplicitUnlock:true,pauseResumesAtSavedPosition:true,customGsiRuleTriggers:true,secondOutputMutedByLease:true,hiddenOwnerStopsImmediately:true,secondOutputTakesReleasedLease:true,obsTakesPriority:true,systemMonitorContinuesInTray:true,systemMonitorOnlyPlaysPauseMusic:true,pauseOutputsToggleIndependently:true,metadataRequests:requests.map(value=>value.path),errors},null,2)+'\n');
  console.log('PASS MediaController routes pause audio to the main OBS source and the separate system monitor: '+output);
}finally{await browser?.close();if(sockets)await sockets.close();else if(server)await new Promise(resolve=>server.close(resolve));}
