import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {KillPredictor as Original} from '../server/observer/fluent-base.mjs';
import {KillPredictor as Previous} from '../server/observer/dual-v1.mjs';
import {KillPredictor as Adaptive,CAMERA_PRESET} from '../server/observer/kill-predictor.mjs';
import {ev,work,pkg,cache,json,model,sha,manifest,frames} from './frames.mjs';
const [name,part='0',count='1']=process.argv.slice(2);
const development=name==='demo06',id=Number(part),n=Number(count);
assert(Number.isInteger(n)&&n>=1&&n<=8&&Number.isInteger(id)&&id>=0&&id<n);
assert.deepEqual(CAMERA_PRESET,json(path.join(ev,'selection.json')).config);
if(!development){
  const lock=json(path.join(ev,'runtime-lock.json'));
  assert(manifest.split.test.includes(name));
  for(const [file,digest] of Object.entries(lock.hashes))assert.equal(sha(path.join(pkg,file)),digest,file);
  assert.equal(sha(path.join(cache,name+'.frames.gz')),lock.test[name].frames);
  for(const f of ['fluent_kill_transformer.json','FluentStudio-20261216-112t.json']){
    assert.equal(sha(path.join(work,f)),lock.baselines[f]);
  }
}
const engines=development?[model(Adaptive,2)]:[model(Original,0),model(Original,1),model(Previous,2),model(Adaptive,2)];
const columns=development?['adaptive']:['original','tuned','dual','adaptive'];
const fields=['tick','round','reset','segment','aliveMask',...columns.flatMap(x=>[x,x+'Reason'])];
const elapsed=engines.map(()=>0);
const result=[fields.join(',')];
let seg=0,validated=0;
for await(const {frame,reset,now} of frames(name)){
  if(reset)seg++;
  if((seg-1)%n!==id)continue;
  const mask=frame.players.reduce((v,p,i)=>v+(p.alive?1<<i:0),0);
  const row=[frame.tick,frame.round,+reset,seg,mask];
  const outputs=engines.map((engine,j)=>{
    if(reset)engine.resetSmoothing(true);
    const t=performance.now(),e=engine.evaluate(frame,now);
    elapsed[j]+=performance.now()-t;
    assert(e.autoSwitchEnabled&&e.observed&&Number.isInteger(e.observed.slot));
    const o=e.observed;
    assert(o.slot>=1&&o.slot<=10&&Boolean(mask&(1<<(o.slot-1)))===o.alive);
    row.push(o.slot,o.reason);
    if(columns[j]==='adaptive'){
      assert.equal(e.cameraMode,'adaptive-v2');assert.equal(e.dualStatus,'dual');
      assert(o.alive||o.reason==='POST_DEATH_HOLD');
    }
    return e;
  });
  if(!development){
    // Any change in the frozen scoring path invalidates this policy-only comparison.
    assert.equal(outputs[2].dualStatus,'dual');
    const ref=new Map(outputs[2].predictions.map(p=>[p.steamid,p.dual]));
    for(const p of outputs[3].predictions)if(p.alive){
      const r=ref.get(p.steamid);
      assert(r&&p.dual&&r.kill112===p.dual.kill112&&r.engage192===p.dual.engage192&&r.priority===p.dual.priority);
      validated++;
    }
  }
  result.push(row.join(','));
}
const base=path.join(work,name+'.part'+id);
assert(result.length>1);
fs.writeFileSync(base+'.csv',result.join('\n')+'\n',{flag:'wx'});
const stats={name,part:id,parts:n,frames:result.length-1,validated,elapsed};
fs.writeFileSync(base+'.json',JSON.stringify(stats)+'\n',{flag:'wx'});
console.log(name,id,'done',stats.frames,'frames',validated,'paired player scores');
