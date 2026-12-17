import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {CameraPlan} from '../server/observer/models/yuzi-camera.mjs';
import {KillPredictor,CAMERA_PRESET as t} from '../server/observer/kill-predictor.mjs';
import {KillPredictor as Prior} from '../docs/observer-models/Dual-Camera-v2-20261216/server/observer/dual-v1.mjs';
const folder=fileURLToPath(new URL('../observer-assets/models/checkpoints/',import.meta.url));
const sample=JSON.parse(readFileSync(new URL('../docs/observer-models/Dual-Camera-v2-20261216/example/frame.json',import.meta.url)));
const epoch=1700000000000;
const point=(id,k,e=k)=>({id,team:id===1?'CT':'T',slot:id,k,e,t:k,duel:0,peer:null,util:false,ready:true,hp:100,dist:900});
const quiet=()=>[point(1,.04),point(2,.01)];
const urgent=()=>[point(1,.01),point(2,.71)];
const advance=(p,till,fn=quiet,step=125)=>{let out;for(let now=0;now<=till;now+=step)out=p.choose(fn(),now);return out;};
function controller(){
 const p=new KillPredictor(folder);
 p.loadModel('yuzi_dual_112_192.json');
 p.updateStrategy({autoSwitchEnabled:true});
 return p;
}
test('Camera parameters are identical to the locked selection',()=>{
 const selection=JSON.parse(readFileSync(new URL('../docs/observer-models/Dual-Camera-v2-20261216/evaluation/selection.json',import.meta.url)));
 assert.deepEqual(t,selection.config);
});
test('Strong evidence can cut on the floor, never earlier. Confirmation uses time at 8/16/40 Hz',()=>{
 for(const dt of [125,62.5,25]){
  const p=new CameraPlan(t);
  p.choose(quiet(),0);
  for(let j=dt;j<1500;j+=dt)assert.equal(p.choose(urgent(),j).id,1);
  const o=p.choose(urgent(),1500);
  assert.equal(o.id,2);assert.equal(o.reason,'DUAL_FIGHT_SWITCH');
  assert.deepEqual(p.choose(quiet(),1500),o);
 }
});
test('An isolated weak spike is discarded. Sustained early candidate requires confirmation',()=>{
 const p=new CameraPlan(t);
 advance(p,3500);
 const build=()=>[point(1,.005),point(2,.09,.40)];
 assert.equal(p.choose(build(),3625).id,1);
 assert.equal(p.choose(quiet(),3750).id,1);
 assert.equal(p.choose(build(),3875).id,1);
 assert.equal(p.choose(build(),4000).id,1);
 const r=p.choose(build(),4125);
 assert.equal(r.id,2);assert.equal(r.reason,'DUAL_EARLY_SWITCH');
});
test('Confirmed contact on the current pair overrides an immediate reversal',()=>{
 const p=new CameraPlan(t);advance(p,4000);
 const r=p.choose(urgent(),4125,2,1);
 assert.equal(r.id,1);assert.equal(r.reason,'DUEL_AB_LOCK');
 assert.equal(p.choose(urgent(),4500).id,1);
 assert.equal(p.choose(urgent(),4875).id,2);
});
test('Normal and urgent death exits respect minimum shot and can release after 250 ms',()=>{
 for(const fast of [true,false]){
  const p=new CameraPlan(t);advance(p,3250);
  const next=[point(2,fast?.4:.03)];
  assert.equal(p.choose(next,3375).reason,'POST_DEATH_HOLD');
  const end=3375+(fast?250:750);
  assert.equal(p.choose(next,end-125).id,1);
  assert.equal(p.choose(next,end).id,2);
 }
 const p=new CameraPlan(t);p.choose(quiet(),0);
 for(let at=125;at<1500;at+=125)assert.equal(p.choose([point(2,.6)],at).id,1);
 assert.equal(p.choose([point(2,.6)],1500).id,2);
});
test('Return suppression prevents A-B-A, including forced handoff with comparable alternatives',()=>{
 const p=new CameraPlan(t);advance(p,1500);
 assert.equal(p.choose(urgent(),1625).id,2);
 for(let at=1750;at<=3250;at+=125)assert.equal(p.choose([point(1,.8),point(2,.02)],at).id,2);
 assert.equal(p.choose([point(1,.36),point(3,.34)],3375).reason,'POST_DEATH_HOLD');
 const r=p.choose([point(1,.36),point(3,.34)],3625);
 assert.equal(r.id,3);assert.equal(r.reason,'POST_DEATH_REFRAME');
});
test('Elapsed gap, rewind, explicit reset and source changes break stale camera state',()=>{
 const p=new CameraPlan(t);advance(p,1875);
 assert.equal(p.choose(urgent(),3000).reason,'INITIAL_LOCK');
 assert.equal(p.choose(quiet(),500).id,1);
 p.clear();assert.equal(p.current,null);
 const driver=controller();
 for(const [i,patch] of [{},{source:'demo:new'},{map:'de_other'},{round:3},{roundEpoch:2},{tick:100}].entries()){
  const r=driver.evaluate({...sample,...patch},epoch+i*125);
  assert.equal(r.cameraMode,'adaptive-v2');assert.equal(r.observed.reason,'INITIAL_LOCK');
 }
});
test('Auto off emits no observed target. Pause falls back. Resuming starts a fresh shot',()=>{
 const p=controller();
 p.updateStrategy({autoSwitchEnabled:false});
 const off=p.evaluate(sample,epoch);
 assert.equal(off.observed,null);assert.equal(off.cameraMode,'native');
 p.updateStrategy({autoSwitchEnabled:true});
 assert.equal(p.evaluate(sample,epoch+125).cameraMode,'adaptive-v2');
 assert.equal(p.evaluate({...sample,isPaused:true},epoch+250).cameraMode,'native');
 assert.equal(p.evaluate(sample,epoch+375).observed.reason,'INITIAL_LOCK');
});
test('V1 switch reproduces the previous predictor and original raw scores exactly',()=>{
 const p=controller(),o=new Prior(folder);
 o.loadModel('yuzi_dual_112_192.json');o.updateStrategy({autoSwitchEnabled:true});
 p.updateStrategy({dualCameraEnabled:false});
 for(let k=0;k<40;k++){
  const f={...sample,tick:sample.tick+k*8,bombPlanted:k>17};
  const x=p.evaluate(f,epoch+125*k),y=o.evaluate(f,epoch+125*k);
  assert.equal(x.cameraMode,'native');assert.deepEqual(x.observed,y.observed);assert.deepEqual(x.predictions,y.predictions);
 }
 p.updateStrategy({dualCameraEnabled:true});
 assert.equal(p.evaluate(sample,epoch+5500).cameraMode,'adaptive-v2');
});
test('Idle rotation is optional and does not interrupt a protected fight',()=>{
 const p=new CameraPlan(t,{idleSwitchEnabled:false});assert.equal(advance(p,14000).id,1);
 const q=new CameraPlan(t);advance(q,12875);
 assert.equal(q.choose(quiet(),13000,1,2).id,1);
 const r=new CameraPlan(t);assert.equal(advance(r,13000).reason,'IDLE_ROTATION');
});
