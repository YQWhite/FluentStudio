import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { defaults } from '../shared/model.mjs';
import { dataSourceDefaults } from '../shared/data-source.mjs';
import { realtimePushDefaults,validateRealtimePush,realtimeGsi } from '../shared/realtime-push.mjs';
import { createRealtimePush } from '../server/realtime-push.mjs';
import { startServer } from '../server/index.mjs';
const {WebSocket}=createRequire(import.meta.url)('ws');
const {broadcastToken}=createRequire(import.meta.url)('../server/broadcast-events.cjs');
const example=JSON.parse(await fs.readFile(new URL('../examples/push-sender/gsi.example.json',import.meta.url),'utf8'));
const killExample=JSON.parse(await fs.readFile(new URL('../examples/push-sender/kill.example.json',import.meta.url),'utf8'));
const fixture=()=>{
  const settings=structuredClone(defaults),raw=structuredClone(example.gsi);raw.auth={token:'never-upload-gsi-secret'};raw.previously={auth:{token:'never-upload-gsi-secret'}};raw.privateExtra='never-upload-extra';
  settings.library.players=[{steamId:killExample.kill.attacker.steamId,name:'Custom A',cameraUrl:'https://never-upload-camera.example/private'}];
  return{raw,settings,match:{map:'de_mirage',round:13,roundIndex:12,mapPhase:'live',roundState:'live',phase:'live',score:{CT:7,T:5},teamSides:{A:'CT',B:'T'},
    players:Object.entries(raw.allplayers).map(([id,p])=>({id,name:p.name,team:p.team,teamKnown:true,hp:p.state.health}))}};
};
const event=(id='hlae-live-test-1')=>({id,time:1_000_000,attacker:{id:killExample.kill.attacker.steamId,name:'Game A',team:'CT'},victim:{id:killExample.kill.victim.steamId,name:'Game B',team:'T'},assist:null,weapon:'ak47',headshot:true,wallbang:true});
const config=()=>validateRealtimePush({usePulledMatchId:false,matchId:'match-one',token:'website-bearer-fixture',gsi:{enabled:true,url:'https://stats.example/api/{matchId}/gsi'},kills:{enabled:true,url:'https://stats.example/api/{matchId}/kills'}});
async function waitFor(predicate){for(let i=0;i<100;i++){if(predicate())return;await delay(10);}assert.ok(predicate(),'condition was reached');}
async function setup(t,options={}){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'fluent-live-push-'));let clock=1_000_000;
  const calls=[],service=createRealtimePush({directory,timerMilliseconds:600000,now:()=>clock,fetchImpl:async(url,options)=>{calls.push({url,options,payload:JSON.parse(options.body)});return new Response(null,{status:204});},...options});
  t.after(async()=>{service.close();await fs.rm(directory,{recursive:true,force:true,maxRetries:20,retryDelay:100});});
  return{service,calls,directory,setTime:value=>{clock=value;}};
}

test('live push defaults are independent and validate URL, identity, timeout and custom intervals',()=>{
  assert.equal(realtimePushDefaults.gsi.enabled,false);assert.equal(realtimePushDefaults.kills.enabled,false);assert.equal(realtimePushDefaults.gsi.intervalSeconds,3);
  const value=config();assert.equal(validateRealtimePush(value).matchId,'match-one');
  for(const patch of [{gsi:{...value.gsi,intervalSeconds:0}},{gsi:{...value.gsi,intervalSeconds:3601}},{gsi:{enabled:true,url:'file:///tmp/live'}},
    {kills:{enabled:true,url:'https://user:pass@example.org/kills'}},{kills:{enabled:true,url:'https://example.org/{other}'}},
    {token:'bad\r\nheader'},{timeoutSeconds:121},{matchId:''},{gsi:null},{extra:true},{usePulledMatchId:'true'}])assert.throws(()=>validateRealtimePush({...value,...patch}));
  let reads=0;const accessor={};Object.defineProperty(accessor,'token',{enumerable:true,get(){reads++;return'bad';}});assert.throws(()=>validateRealtimePush(accessor));assert.equal(reads,0);
  const raw=fixture().raw;const safe=realtimeGsi(raw);assert.ok(safe.allplayers);assert.ok(!('auth'in safe));assert.ok(!('previously'in safe));assert.ok(!('privateExtra'in safe));assert.equal(raw.auth.token,'never-upload-gsi-secret');
});

test('GSI cadence coalesces the latest state, preserves game details and stops stale output',async t=>{
  const f=await setup(t),x=fixture();f.service.configure(config());f.service.observe(x.match,x.settings,x.raw);await f.service.tick();
  assert.equal(f.calls.length,1);const first=f.calls[0];assert.equal(first.payload.type,'gsi');assert.equal(first.payload.matchId,'match-one');assert.equal(first.options.redirect,'manual');assert.equal(first.options.headers.Authorization,'Bearer website-bearer-fixture');
  assert.equal(first.options.headers['Idempotency-Key'],first.payload.messageId);assert.doesNotMatch(first.options.body,/never-upload|auth|cameraUrl/);
  assert.equal(first.payload.teams[0].side,'CT');assert.equal(first.payload.teams[0].score,7);assert.equal(Object.keys(first.payload.gsi.allplayers).length,10);
  f.setTime(1_001_000);const next=structuredClone(x.raw);next.allplayers[event().attacker.id].state.health=23;f.service.observe(x.match,x.settings,next);await f.service.tick();assert.equal(f.calls.length,1);
  f.setTime(1_003_000);await f.service.tick();assert.equal(f.calls.length,2);assert.equal(f.calls[1].payload.gsi.allplayers[event().attacker.id].state.health,23);
  f.setTime(1_016_001);await f.service.tick();assert.equal(f.calls.length,2);assert.equal(f.service.snapshot().gsi.phase,'stale');
  f.service.configure({...config(),gsi:{...config().gsi,enabled:false}});f.service.observe(x.match,x.settings,x.raw);await f.service.tick();assert.equal(f.calls.length,2);
});

test('exact kills push independently, deduplicate and freeze their match ID across retries',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'fluent-live-retry-'));let clock=1_000_000,pulled='old-match';const calls=[];
  const service=createRealtimePush({directory,timerMilliseconds:600000,now:()=>clock,getPulledMatch:()=>({matchId:pulled,signature:'fixture-source'}),fetchImpl:async(url,options)=>{calls.push({url,payload:JSON.parse(options.body),headers:options.headers});return new Response(null,{status:calls.length===1?503:204});}});
  t.after(async()=>{service.close();await fs.rm(directory,{recursive:true,force:true,maxRetries:20,retryDelay:100});});
  service.configure({...config(),usePulledMatchId:true,gsi:{...config().gsi,enabled:false}});const x=fixture();
  service.event(event(),x.match,x.settings,'manual');assert.equal(calls.length,0);
  service.event(event(),x.match,x.settings,'hlae');service.event(event(),x.match,x.settings,'hlae');await waitFor(()=>service.snapshot().kills.phase==='error');
  assert.equal(calls.length,1);assert.equal(calls[0].payload.kill.attacker.name,'Custom A');assert.equal(calls[0].payload.kill.attacker.team,'A');assert.equal(calls[0].payload.kill.victim.team,'B');assert.equal(calls[0].payload.kill.wallbang,true);
  pulled='next-match';clock+=2000;await service.tick();assert.equal(calls.length,2);assert.deepEqual(calls[1].payload,calls[0].payload);assert.ok(calls[1].url.includes('/old-match/'));assert.equal(calls[1].headers['Idempotency-Key'],calls[0].headers['Idempotency-Key']);
  assert.equal(service.snapshot().effectiveMatchId,'next-match');assert.equal(service.snapshot().kills.pending,0);
});

test('queued kills and dedup survive restart; changing destination pauses old deliveries',async t=>{
  const f=await setup(t),x=fixture();f.service.configure(config());
  // Capture with no writer permission after persisting the event's original destination.
  let allowed=true,calls=0;
  const second=createRealtimePush({directory:f.directory,timerMilliseconds:600000,now:()=>1_000_000,canWrite:()=>allowed,fetchImpl:async()=>{calls++;return new Response(null,{status:503});}});
  second.event(event('hlae-restart'),x.match,x.settings,'hlae');await waitFor(()=>second.snapshot().kills.phase==='error');second.close();
  const sent=[];const restored=createRealtimePush({directory:f.directory,timerMilliseconds:600000,now:()=>1_002_000,fetchImpl:async(url,options)=>{sent.push({url,payload:JSON.parse(options.body)});return new Response(null,{status:204});}});t.after(()=>restored.close());
  restored.configure({...config(),kills:{...config().kills,url:'https://new.example/kills'}});await restored.tick();assert.equal(sent.length,0);assert.equal(restored.snapshot().kills.paused,1);
  restored.configure(config());await restored.tick();assert.equal(sent.length,1);restored.event(event('hlae-restart'),x.match,x.settings,'hlae');await restored.tick();assert.equal(sent.length,1);
});

test('kills wait for a pulled ID and never bind to a different fixture source',async t=>{
  let id='',signature='same-source';const f=await setup(t,{getPulledMatch:()=>({matchId:id,signature})}),x=fixture();
  f.service.configure({...config(),usePulledMatchId:true,gsi:{...config().gsi,enabled:false}});
  f.service.event(event('hlae-missing-id'),x.match,x.settings,'hlae');await delay(0);assert.equal(f.calls.length,0);assert.equal(f.service.snapshot().kills.pending,1);
  id='resolved-id';await f.service.tick();assert.equal(f.calls.length,1);assert.equal(f.calls[0].payload.matchId,id);
  id='';signature='new-source';f.service.event(event('hlae-do-not-rebind'),x.match,x.settings,'hlae');await delay(0);
  id='different-fixture';signature='changed-again';await f.service.tick();assert.equal(f.calls.length,1);assert.equal(f.service.snapshot().kills.failed,1);
});

test('slow or aborted GSI does not block kills and account changes isolate requests and secrets',async t=>{
  let account='account-a',started=false;const calls=[];
  const f=await setup(t,{identity:()=>account,fetchImpl:async(url,options)=>{
    calls.push({url,payload:JSON.parse(options.body)});
    if(calls.at(-1).payload.type==='gsi'){started=true;return new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(new DOMException('cancelled','AbortError')),{once:true}));}
    return new Response(null,{status:204});
  }}),x=fixture();f.service.configure(config());f.service.observe(x.match,x.settings,x.raw);const flight=f.service.tick();await waitFor(()=>started);
  await f.service.tick();assert.equal(calls.length,1,'no overlapping GSI requests');
  f.service.event(event(),x.match,x.settings,'hlae');await waitFor(()=>f.service.snapshot().kills.sent===1);assert.ok(calls.some(c=>c.payload.type==='kill'));assert.equal(f.service.snapshot().kills.pending,0);
  account='account-b';const state=f.service.snapshot();await flight;assert.equal(state.config.token,'');assert.equal(state.kills.pending,0);assert.equal(state.gsi.lastCapturedAt,0);assert.equal(state.config.gsi.enabled,false);
  account=null;await f.service.tick();assert.equal(calls.length,2);
});

test('real GSI and game-event socket drive both outbound channels, while manual/demo input stays excluded',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'fluent-live-api-')),requests=[];
  const remote=http.createServer(async(req,res)=>{const chunks=[];for await(const c of req)chunks.push(c);requests.push({url:req.url,payload:JSON.parse(Buffer.concat(chunks)),headers:req.headers});res.writeHead(204);res.end();});
  remote.listen(0,'127.0.0.1');await once(remote,'listening');const service=await startServer({port:0,dataDir:directory});let peer;
  t.after(async()=>{peer?.terminate();await service.close();await new Promise(r=>remote.close(r));await fs.rm(directory,{recursive:true,force:true,maxRetries:20,retryDelay:100});});
  const base=`http://127.0.0.1:${service.port}`,token=(await fs.readFile(path.join(directory,'gsi-token'),'utf8')).trim(),x=fixture();
  const call=async(route,method,body)=>{const r=await fetch(base+route,{method,headers:{'Content-Type':'application/json'},...(body&&{body:JSON.stringify(body)})});assert.equal(r.status,200,await r.clone().text());return r.json();};
  await call('/api/data-source','PUT',{...dataSourceDefaults,matchId:'linked-fixture'});
  const source=`http://127.0.0.1:${remote.address().port}`;
  await call('/api/realtime-push','PUT',{...config(),usePulledMatchId:true,gsi:{enabled:true,url:source+'/gsi',intervalSeconds:1},kills:{enabled:true,url:source+'/kills',retryOnFailure:true}});
  x.raw.auth.token=token;await call('/gsi','POST',x.raw);await waitFor(()=>requests.some(r=>r.payload.type==='gsi'));
  const input={type:'player_death',id:'hlae-manual-not-live',attackerSteamId:event().attacker.id,victimSteamId:event().victim.id,weapon:'ak47',headshot:true};
  await call('/api/events','POST',input);await delay(20);assert.equal(requests.filter(r=>r.payload.type==='kill').length,0);
  peer=new WebSocket(`ws://127.0.0.1:${service.port}/broadcast-events?token=${broadcastToken(token)}`);await once(peer,'open');
  peer.send(JSON.stringify({...input,id:'hlae-actual-live'}));await waitFor(()=>requests.some(r=>r.payload.type==='kill'));
  const kill=requests.find(r=>r.payload.type==='kill');assert.equal(kill.payload.matchId,'linked-fixture');assert.equal(kill.payload.kill.attacker.steamId,event().attacker.id);assert.equal(kill.headers['idempotency-key'],kill.payload.messageId);
  assert.doesNotMatch(JSON.stringify(requests.map(r=>r.payload)),new RegExp(token));
  await call('/api/mode','POST',{mode:'demo'});const count=requests.length;await call('/gsi','POST',x.raw);peer.send(JSON.stringify({...input,id:'hlae-demo-ignored'}));await delay(350);assert.equal(requests.length,count);
});
