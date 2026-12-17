import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import readline from 'node:readline';
import zlib from 'node:zlib';
import assert from 'node:assert/strict';
import {isRealEnemyHurt} from '../server/observer/models/features.mjs';
export const pkg=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),root=path.dirname(pkg);
export const ev=path.join(pkg,'evaluation'),work=path.join(root,'work'),cache=path.join(root,'cache');
export const checkpoints=path.join(pkg,'observer-assets','models','checkpoints');
export const json=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\ufeff/,''));
export const manifest=json(path.join(ev,'previous/protocol.json'));
export const sha=f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex');
export const files=['fluent_kill_transformer.json','FluentStudio-20261216-112t.json','yuzi_dual_112_192.json'];
export function model(Cls,index){
  const p=new Cls(work,checkpoints);
  p.loadModel(files[index]);
  p.updateStrategy({autoSwitchEnabled:true});
  return p;
}
function unpack(p){
  return {steamid:p[0],slot:Number(p[0]),team:p[1],name:'P'+p[0],health:p[2],armor:p[3],x:p[4],y:p[5],z:p[6],pitch:p[7],yaw:p[8],
   vx:p[9],vy:p[10],vz:p[11],angVelYaw:p[12],angVelPitch:p[13],weapon:p[14],scoped:p[15],flash:p[16],alive:p[17]};
}
export async function* frames(name){
 assert.match(name,/^demo[0-9]{2}$/);
 const f=path.join(cache,name+'.frames.gz');
 const reader=readline.createInterface({input:fs.createReadStream(f).pipe(zlib.createGunzip()),crlfDelay:Infinity});
 for await(const raw of reader){
  const [tick,round,map,reset,bombPlanted,ps,signals]=JSON.parse(raw);
  const frame={source:'demo:local',map,tick,round,roundPhase:'live',bombPlanted,players:ps.map(unpack)};
  for(const [t,a,v,k,w,dmg] of signals){
    assert(t<=tick);
    const event={tick:t,attackerSteamId:a,victimSteamId:v,weapon:w,dmgHealth:dmg};
    if(k)frame.recentKill=event;
    else if(isRealEnemyHurt(event,frame.players,{minFirearmDmg:8,minUtilityDmg:25})&&(!frame.recentHurt||frame.recentHurt.dmgHealth<=dmg))frame.recentHurt=event;
  }
  yield {frame,reset,now:1700000000000+tick*1000/64};
 }
}
