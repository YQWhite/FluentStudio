import {KillPredictor as V1} from '../server/observer/dual-v1.mjs';
import {manifest,frames,work,model} from './frames.mjs';
import path from 'node:path';
import fs from 'node:fs';
import zlib from 'node:zlib';
import assert from 'node:assert/strict';
// The trace is strictly causal. No outcome file is read by this program.
const name=process.argv[2];
assert([...manifest.split.train,...manifest.split.validation].includes(name));
const file=path.join(work,name+'.signals.gz');
const engine=model(V1,2);
const logs=[];
for await(const {frame,reset,now} of frames(name)){
  if(reset)engine.resetSmoothing(true);
  const e=engine.evaluate(frame,now);
  assert.equal(e.dualStatus,'dual');
  const s=e.predictions.slice().sort((a,b)=>a.slot-b.slot).map(p=>{
    if(!p.alive)return null;
    const r=p.dual;
    assert(r);
    return [r.kill112,r.engage192,r.tuned,r.forest,p.aimAlign,p.mutualDuel,Number(p.duelOpponentSteamId),p.holdingUtility,p.utilityBonus,p.hasFirearm,p.health,p.rawProb,p.killProb,p.nearestDist,p.proximity,p.scoped];
  });
  const event=k=>k?[+k.attackerSteamId,+k.victimSteamId]:null;
  logs.push(JSON.stringify([frame.tick,reset,e.observed.slot,e.observed.reason,event(frame.recentHurt),event(frame.recentKill),s]));
}
fs.writeFileSync(file,zlib.gzipSync(logs.join('\n'),{level:1}),{flag:'wx'});
console.log(name,'development trace',logs.length);
