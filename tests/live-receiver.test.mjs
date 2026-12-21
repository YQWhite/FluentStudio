import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createLiveReceiver } from '../examples/live-receiver/receiver.mjs';
import { createReceiver } from '../examples/result-receiver/receiver.mjs';
const run=promisify(execFile),token='fixture-live-results-token-123456789';
const fixtures={gsi:JSON.parse(await fs.readFile(new URL('../examples/push-sender/gsi.example.json',import.meta.url),'utf8')),
  kill:JSON.parse(await fs.readFile(new URL('../examples/push-sender/kill.example.json',import.meta.url),'utf8'))};

async function server(t,create=createLiveReceiver){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'fluent-live-receiver-')),receiver=create({token,dataDir:dir});
  const listener=await new Promise(resolve=>{const listener=receiver.app.listen(0,'127.0.0.1',()=>resolve(listener));});
  t.after(async()=>{listener.closeAllConnections();await new Promise(r=>listener.close(r));receiver.close();await fs.rm(dir,{recursive:true,force:true,maxRetries:20,retryDelay:100});});
  return{base:`http://127.0.0.1:${listener.address().port}`,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'}};
}
test('website receiver authenticates both channels, orders snapshots and deduplicates stable kill IDs',async t=>{
  const f=await server(t),id=fixtures.gsi.matchId,root=f.base+'/api/matches/'+id+'/live';
  const post=async(p,url=root+'/'+(p.type==='kill'?'kills':'gsi'),headers=f.headers)=>fetch(url,{method:'POST',headers:{...headers,'Idempotency-Key':p.messageId},body:JSON.stringify(p)});
  assert.equal((await post(fixtures.gsi,root+'/gsi',{})).status,401);
  const p=structuredClone(fixtures.gsi);assert.equal((await post(p)).status,204);
  const newer={...p,messageId:randomUUID(),sequence:p.sequence+10};newer.gsi=structuredClone(p.gsi);newer.gsi.allplayers[Object.keys(newer.gsi.allplayers)[0]].state.health=12;
  assert.equal((await post(newer)).status,204);assert.equal((await post(p)).status,204);
  assert.equal((await post(fixtures.kill)).status,204);assert.equal((await post(fixtures.kill)).status,204);assert.equal((await post({...fixtures.kill,messageId:randomUUID()})).status,204);
  const state=await fetch(root,{headers:f.headers}).then(r=>r.json());assert.equal(state.snapshot.messageId,newer.messageId);assert.equal(state.kills.length,1);assert.equal(state.gsiConnected,true);
  const cursor=await fetch(root+'/kills?after=0',{headers:f.headers}).then(r=>r.json());assert.equal(cursor.events.length,1);
  assert.equal((await fetch(root+'/kills?after='+cursor.cursor,{headers:f.headers}).then(r=>r.json())).events.length,0);
  assert.equal((await post({...p,matchId:'wrong-match'})).status,400);assert.equal((await post({...p,gsi:{...p.gsi,auth:{token:'forbidden'}}})).status,400);
  assert.equal((await post({...fixtures.kill,kill:{...fixtures.kill.kill,attacker:{steamId:123}}})).status,400);
});

test('desktop sender runs GSI, kill and completed-result examples against the matching sample receivers',async t=>{
  const live=await server(t),results=await server(t,createReceiver),matchId='sender-smoke-fixture';
  const result=await run(process.execPath,[path.resolve('examples/push-sender/sender.mjs'),'all'],{env:{...process.env,API_TOKEN:token,MATCH_ID:matchId,LIVE_API_ORIGIN:live.base,RESULT_API_ORIGIN:results.base},timeout:20000});
  assert.match(result.stdout,/gsi accepted: HTTP 204/);assert.match(result.stdout,/kills accepted: HTTP 204/);assert.match(result.stdout,/results accepted: HTTP 201/);assert.doesNotMatch(result.stdout,new RegExp(token));
  const state=await fetch(live.base+'/api/matches/'+matchId+'/live',{headers:live.headers}).then(r=>r.json());assert.equal(state.snapshot.matchId,matchId);assert.equal(state.kills.length,1);
  const reports=await fetch(results.base+'/api/matches/'+matchId+'/results',{headers:results.headers}).then(r=>r.json());assert.equal(reports.reports.length,1);assert.equal(reports.reports[0].teams.length,2);
});
