import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {KillPredictor} from '../server/observer/kill-predictor.mjs';
import {KillPredictor as Native} from '../server/observer/fluent-base.mjs';
import {checkDual} from '../server/observer/models/yuzi-dual.mjs';
import {validateObserverConfiguration} from './configuration.mjs';

const url=path => new URL('../'+path, import.meta.url);
const read=path => JSON.parse(readFileSync(url(path),'utf8'));
const digest=path => createHash('sha256').update(readFileSync(url(path))).digest('hex');
const name='yuzi_dual_112_192.json', folder='observer-assets/models/checkpoints/';
const dir=fileURLToPath(url(folder));
const model=read(folder+name), ref=read('tests/reference.json'), frame=read('example/frame.json');
const now=1700000000000;
function fresh(){
  const p=new KillPredictor(dir);
  p.loadModel(name);
  return p;
}
test('Frozen checkpoint, runtime, predictor, camera controller and replay protocol',()=>{
  const lock=read('evaluation/previous/locked.json'), runtime=read('evaluation/runtime-lock.json');
  for(const [file,h] of Object.entries(runtime.hashes)) assert.equal(digest(file),h,file);
  assert.equal(digest(folder+name),lock.checkpointSha256);
  assert.equal(digest('server/observer/dual-v1.mjs'),read('evaluation/previous/runtime-lock.json').hashes['server/observer/kill-predictor.mjs']);
  assert.equal(digest('evaluation/previous/protocol.json'),lock.protocolSha256);
  assert.equal(read('evaluation/selection.json').chosen,runtime.selection);
  assert.equal(digest('server/observer/fluent-base.mjs'),read('evaluation/previous/protocol.json').predictor);
  assert.ok(checkDual(model));
  assert.equal(model.yuzibeiDual.forest.trees.length,120);
});
test('Native configuration accepts checkpoint after removing local metadata',()=>{
  const m=structuredClone(model);
  delete m.metadata.demos;
  const config=validateObserverConfiguration({version:1,strategy:{autoSwitchEnabled:false,dualEnabled:true,dualCameraEnabled:true,cameraMinMs:1500},
    onboarded:true,cinematicEnabled:false,cinematics:{schemaVersion:4,settings:{},cinematics:[]},
    customModel:{filename:name,model:m}});
  assert.ok(checkDual(config.customModel.model));
  const p=fresh();
  p.useModel(name,config.customModel.model);
  assert.equal(p.predictFrame(frame,now).status,'dual');
  assert.ok(p.listCheckpoints().some(x=>x.filename===name));
});
test('Both frozen experts reproduce the independent sample per slot',()=>{
  const out=fresh().predictFrame(frame,now);
  assert.equal(out.status,'dual');
  assert.deepEqual(out.predictions.map(r=>r.tuned),ref.tuned);
  assert.deepEqual(out.predictions.map(r=>r.forest??0),ref.legacy);
  assert.equal(out.predictions[2].forest,null);
  for(const r of out.predictions){
    assert.ok(r.alive && 0<r.kill112 && r.kill112<=r.engage192 && r.engage192<1);
    assert.ok(r.priority>=0 && r.priority<=1);
  }
});
test('Camera decisions expose details only for the matching slot',()=>{
  const p=fresh(); p.updateStrategy({autoSwitchEnabled:true});
  const out=p.evaluate(frame,now), expected=fresh().predictFrame(frame,now);
  assert.equal(out.dualStatus,'dual');
  assert.ok(out.observed);
  for(const r of [...out.predictions,out.observed]){
    const slot=expected.predictions.find(x=>x.steamid===r.steamid);
    assert.equal(r.dual.kill112,slot.kill112);
    assert.equal(r.dual.engage192,slot.engage192);
  }
});
test('Disabled dual branch matches upstream tuned decisions over 24 evaluations',()=>{
  const p=fresh(), base=new Native(dir);
  const {yuzibeiDual,...plain}=model;
  base.useModel('plain.json',plain);
  p.updateStrategy({dualEnabled:false,autoSwitchEnabled:true});
  base.updateStrategy({autoSwitchEnabled:true});
  assert.equal(p.predictFrame(frame,now).status,'transformer');
  for(let i=0;i<24;i++){
    const f={...frame,tick:frame.tick+i*8,bombPlanted:i>=10};
    const a=p.evaluate(f,now+125*i), b=base.evaluate(f,now+125*i);
    assert.deepEqual(a.predictions,b.predictions);
    assert.deepEqual(a.observed,b.observed);
  }
  p.updateStrategy({dualEnabled:true});
  assert.equal(p.predictFrame(frame,now).status,'dual');
  p.useModel('plain.json',plain);
  assert.equal(p.predictFrame(frame,now).status,'transformer');
});
test('Pause, end, invalid identity and incomplete telemetry revert to the tuned branch',()=>{
  const p=fresh();
  for(const patch of [{isPaused:true},{isFreezePeriod:true},{roundPhase:'warmup'},{isRoundOver:true},
     ...[{steamid:''},{steamid:frame.players[1].steamid},{pitch:undefined}].map(values=>{
       const players=structuredClone(frame.players);
       Object.assign(players[0],values);return {players};
     })]){
    const f={...frame,...patch};
    const r=p.predictFrame(f,now);
    assert.equal(r.status,'frame-unavailable');
    assert.ok(r.predictions.every(x=>x.kill112===null&&x.forest===null&&x.priority===x.tuned));
  }
  assert.equal(p.predictFrame(frame,now).status,'dual');
});
test('Future events have no effect and crossing a round clears prior events',()=>{
  const p=fresh();
  const future={tick:frame.tick+1,kind:'death',attackerSteamId:'7',victimSteamId:'1'};
  const a=p.predictFrame({...frame,pastEvents:[...frame.pastEvents,future]},now);
  assert.deepEqual(a,fresh().predictFrame(frame,now));
  const b={...frame,tick:frame.tick+8,round:2,pastEvents:[]};
  assert.deepEqual(p.predictFrame(b,now+125),fresh().predictFrame(b,now+125));
});
test('Reject altered trees before scoring with fallback for a valid transformer',()=>{
  const p=fresh(), bad=structuredClone(model);
  bad.yuzibeiDual.forest.trees[0].left[0]=0;
  assert.equal(checkDual(bad),false);
  p.useModel(name,bad);
  const r=p.predictFrame(frame,now);
  assert.equal(r.status,'dual-checkpoint-mismatch');
  assert.deepEqual(r.predictions.map(x=>x.priority),ref.tuned);
  assert.equal(p.evaluate(frame,now).dualStatus,'dual-checkpoint-mismatch');
});
