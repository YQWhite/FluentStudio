import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import { replayClient, replayCompatibility, replayCompatibilityRoutes } from '../replay-compatibility.mjs';
import { createReplayRendezvous } from '../replay-network.mjs';

test('server compatibility uses control protocol and settings schema independently of release versions', async t => {
  const main = {version:'2.12.6',protocol:1,settingsSchema:2}, replay = {...main,version:'2.12.2'};
  assert.equal(replayCompatibility(replayClient(main),replayClient(replay)).compatible,true);
  assert.equal(replayCompatibility(replayClient(main),replayClient(undefined)).compatible,true,'existing Replay remains compatible');
  assert.equal(replayCompatibility(main,{...replay,protocol:2}).compatible,false);
  assert.equal(replayCompatibility(main,{...replay,settingsSchema:3}).compatible,false);
  assert.equal(replayCompatibility({...main,protocol:9},{...replay,protocol:9}).compatible,false,'server must support the protocol');
  const app=express(); app.use(express.json()); replayCompatibilityRoutes(app); app.use((e,_req,res,_next)=>res.status(e.status||500).json({error:e.message}));
  const server=app.listen(0,'127.0.0.1'); await new Promise(r=>server.once('listening',r)); t.after(()=>new Promise(r=>server.close(r)));
  const url=`http://127.0.0.1:${server.address().port}/v1/client/replay-compatibility`;
  assert.deepEqual((await fetch(url).then(r=>r.json())).protocols,[1]);
  const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({main,replay})});
  const result=await response.json(); assert.equal(result.compatible,true); assert.equal(result.mainVersion,'2.12.6'); assert.equal(result.replayVersion,'2.12.2');
});

test('rendezvous rejects incompatible pairs and withdraws an active plan when a protocol changes', () => {
  const {publicKey,privateKey}=crypto.generateKeyPairSync('ed25519');
  const rendezvous=createReplayRendezvous({key:publicKey});
  const make=role=>{
    const pair=crypto.generateKeyPairSync('x25519');
    const payload={type:'fluent-lan-v1',role,user:'same-user',device:crypto.randomUUID(),key:pair.publicKey.export({type:'spki',format:'der'}).toString('base64url'),expires:Date.now()+60000};
    return {action:'status',instance:crypto.randomUUID(),mode:'p2p',ticket:{payload,signature:crypto.sign(null,Buffer.from(JSON.stringify(payload)),privateKey).toString('base64')},
      client:{version:role==='main'?'2.12.6':'2.12.2',protocol:1,settingsSchema:2}};
  };
  const main=make('main'),replay=make('replay');
  const announce=rendezvous('same-user','8.8.4.4',main);
  assert.equal(rendezvous('same-user','1.0.0.1',replay).compatibility.compatible,true);
  const joined=rendezvous('same-user','1.0.0.1',{...replay,action:'join',device:main.ticket.payload.device,code:announce.code});
  assert.equal(joined.plan.compatibility.compatible,true);
  const changed={...replay,client:{...replay.client,protocol:2}};
  const blocked=rendezvous('same-user','1.0.0.1',changed);
  assert.equal(blocked.compatibility.compatible,false); assert.equal(blocked.plan,undefined);
  assert.equal(rendezvous('same-user','8.8.4.4',main).plan,undefined);
  assert.throws(()=>rendezvous('same-user','1.0.0.1',{...changed,action:'join',device:main.ticket.payload.device,code:announce.code}),/协议不兼容/);
});
