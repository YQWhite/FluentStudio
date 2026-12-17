import assert from 'node:assert/strict';
import path from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {readFileSync,existsSync} from 'node:fs';
const [root,prior]=process.argv.slice(2);
const pkg=fileURLToPath(new URL('../',import.meta.url));
const current=path.join(pkg,'integrate.mjs');
const src=path.join(root,'server/observer/kill-predictor.mjs');
const models=path.join(root,'observer-assets/models/checkpoints');
const dual='yuzi_dual_112_192.json', original='fluent_kill_transformer.json';
const frame=JSON.parse(readFileSync(path.join(pkg,'example/frame.json')));
const first=readFileSync(src);
const run=(mode,script=current)=>console.log(execFileSync(process.execPath,[script,mode,root],{encoding:'utf8'}).trim().replace(root,'<isolated-source>'));
const ensureRefused=mode=>assert.notEqual(spawnSync(process.execPath,[current,mode,root]).status,0);
async function smoke(n){
  const {KillPredictor}=await import(pathToFileURL(src).href+'?case='+n);
  const p=new KillPredictor(models);
  assert.ok(p.listCheckpoints().some(v=>v.filename===dual));
  p.loadModel(original);p.updateStrategy({autoSwitchEnabled:true});
  assert.equal(p.predictFrame(frame).status,'transformer');
  p.loadModel(dual);
  const e=p.evaluate(frame);assert.equal(e.dualStatus,'dual');assert.equal(e.cameraMode,'adaptive-v2');
  p.updateStrategy({dualCameraEnabled:false});
  const v1=p.evaluate(frame);assert.equal(v1.cameraMode,'native');assert.equal(v1.dualStatus,'dual');
  p.updateStrategy({dualEnabled:false});assert.equal(p.predictFrame(frame).status,'transformer');
  p.loadModel(original);assert.equal(p.predictFrame(frame).status,'transformer');
  console.log('OK | original -> V2 -> V1 -> tuned -> original');
}
run('--check');run('--apply');run('--verify');ensureRefused('--apply');ensureRefused('--upgrade');
await smoke(1);run('--restore');run('--check');assert.ok(first.equals(readFileSync(src)));
assert.ok(!existsSync(path.join(models,dual)));
if(prior){
 run('--apply',prior);const v1=readFileSync(src);run('--check');run('--upgrade');run('--verify');
 await smoke(2);run('--downgrade');assert.ok(v1.equals(readFileSync(src)));run('--verify',prior);
 run('--restore',prior);assert.ok(first.equals(readFileSync(src)));
}
console.log('OK | original restored byte-for-byte');
