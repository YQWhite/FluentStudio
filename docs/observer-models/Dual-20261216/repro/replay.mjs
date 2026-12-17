import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import zlib from 'node:zlib';
import readline from 'node:readline';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import {KillPredictor} from '../server/observer/kill-predictor.mjs';
import {isRealEnemyHurt} from '../server/observer/models/features.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const name=process.argv[2];
assert.match(name,/^demo[0-9]{2}$/);
const dir=path.join(root,'work'), dual=path.join(root,'package','observer-assets','models','checkpoints');
const models=['fluent_kill_transformer.json','FluentStudio-20261216-112t.json','yuzi_dual_112_192.json'];
const engines=models.map(file=>{
  const p=new KillPredictor(dir,dual);
  p.loadModel(file);p.updateStrategy({autoSwitchEnabled:true});
  return p;
});
function unpack(p){
 return {steamid:p[0],slot:Number(p[0]),team:p[1],name:'P'+p[0],health:p[2],armor:p[3],x:p[4],y:p[5],z:p[6],pitch:p[7],yaw:p[8],
  vx:p[9],vy:p[10],vz:p[11],angVelYaw:p[12],angVelPitch:p[13],weapon:p[14],scoped:p[15],flash:p[16],alive:p[17]};
}
const f=path.join(root,'cache',name+'.frames.gz');
const reader=readline.createInterface({input:fs.createReadStream(f).pipe(zlib.createGunzip()),crlfDelay:Infinity});
const log=fs.createWriteStream(path.join(dir,name+'.timeline.csv'));
log.write('tick,round,reset,original,tuned,dual\n');
let count=0,missing=0;
const elapsed=[0,0,0];
for await(const raw of reader){
 const [tick,round,map,reset,bombPlanted,ps,signals]=JSON.parse(raw);
 const frame={source:'demo:local',map,tick,round,roundPhase:'live',bombPlanted,players:ps.map(unpack)};
 for(const [t,a,v,k,w,dmg] of signals){
   assert(t<=tick);
   const event={tick:t,attackerSteamId:a,victimSteamId:v,weapon:w,dmgHealth:dmg};
   if(k)frame.recentKill=event;
   else if(isRealEnemyHurt(event,frame.players,{minFirearmDmg:8,minUtilityDmg:25})&&(!frame.recentHurt||frame.recentHurt.dmgHealth<=dmg))frame.recentHurt=event;
 }
 const observed=engines.map((p,j)=>{
   if(reset)p.resetSmoothing(true);
   const t0=performance.now();
   const e=p.evaluate(frame,1700000000000+tick*1000/64);
   elapsed[j]+=performance.now()-t0;
   if(j===2 && e.dualStatus!=='dual')missing++;
   assert(e.autoSwitchEnabled && e.observed && Number.isInteger(e.observed.slot));
   return e.observed.slot;
 });
 if(!log.write([tick,round,+reset,...observed].join(',')+'\n'))await once(log,'drain');
 count++;
 if(count%4000===0)console.log(name,count,'frames');
 if(process.argv[3]==='smoke'&&count===200)break;
}
log.end();await once(log,'finish');
assert.equal(missing,0);
console.log(name,count,'frames OK',elapsed.map(ms=>(ms/count).toFixed(3)));
