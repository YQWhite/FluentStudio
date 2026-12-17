import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {KillPredictor} from '../server/observer/kill-predictor.mjs';
const modelDir=fileURLToPath(new URL('../observer-assets/models/checkpoints/',import.meta.url));
const make=enabled=>{
  const p=new KillPredictor(modelDir);
  p.loadModel('yuzi_dual_112_192.json');
  p.updateStrategy({autoSwitchEnabled:true,dualCameraEnabled:enabled});
  return p;
};
const engines=[make(false),make(true)];
const frames=JSON.parse(gunzipSync(readFileSync(new URL('round.json.gz',import.meta.url))));
const decisions=[], output=[];
let last='';
for(const frame of frames){
  const now=1700000000000+frame.tick*1000/64;
  const [a,b]=engines.map(p=>p.evaluate(frame,now));
  assert.equal(a.dualStatus,'dual');assert.equal(a.cameraMode,'native');
  assert.equal(b.dualStatus,'dual');assert.equal(b.cameraMode,'adaptive-v2');
  const slots=[a.observed.slot,b.observed.slot];
  decisions.push(slots);
  const key=slots.join('-');
  if(key!==last){
    output.push({seconds:((frame.tick-frames[0].tick)/64).toFixed(3),tick:frame.tick,V1:'P'+slots[0],V2:'P'+slots[1],
     V2_reason:b.observed.reason,V2_held_ms:b.observed.holdMs});
    last=key;
  }
}
const reference=JSON.parse(readFileSync(new URL('cameras.json',import.meta.url)));
assert.deepEqual(decisions,reference);
console.log('YuziCup × FluentStudio | first validation segment | 8 Hz | V1 and V2 match saved cameras on all '+decisions.length+' frames.');
console.table(output);
