import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {KillPredictor} from '../server/observer/kill-predictor.mjs';
const modelDir=fileURLToPath(new URL('../observer-assets/models/checkpoints/',import.meta.url));
const p=new KillPredictor(modelDir);
p.loadModel('yuzi_dual_112_192.json');
const frame=JSON.parse(readFileSync(new URL('frame.json',import.meta.url),'utf8'));
const out=p.predictFrame(frame,1700000000000);
if(out.status!=='dual') throw Error(out.status);
const pct=x=>x==null?'-':(100*x).toFixed(2)+'%';
console.log('YuziCup × FluentStudio | '+out.status+' | '+frame.map+' | tick '+frame.tick);
console.table(out.predictions.filter(r=>r.alive).sort((a,b)=>b.priority-a.priority).map(r=>({
  slot:r.slot, tunedScore:r.tuned.toFixed(4), forestScore:r.forest?.toFixed(4)??'-',
  kill_1_75s:pct(r.kill112), engage_3s:pct(r.engage192), priority:r.priority.toFixed(4)
})));
