import {CameraPlan} from '../server/observer/models/yuzi-camera.mjs';
import {manifest,work,ev,cache,json,sha} from './frames.mjs';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import assert from 'node:assert/strict';
const inputs=[...manifest.split.validation,...manifest.split.train];
const times=[
  {floor:1500,normal:3250,confirm:125,protect:625,dead:750,urgentDead:250,urgent:.32,pair:.060},
  {floor:1625,normal:3750,confirm:125,protect:750,dead:875,urgentDead:375,urgent:.35,pair:.080},
  {floor:1875,normal:4250,confirm:250,protect:875,dead:1000,urgentDead:375,urgent:.36,pair:.090}
];
const shapes=[{tau:125,lead:.12,trend:.07},{tau:185,lead:.20,trend:.12},{tau:250,lead:.29,trend:.14}];
const pacing=[{idle:11000,early:.60,returnGap:.15},{idle:13000,early:.72,returnGap:.22}];
const configs=times.flatMap(p=>shapes.flatMap(s=>pacing.flatMap(a=>[.078,.095,.115,.135].map(margin=>({...p,...s,...a,margin})))));
const metric={n:0,h:0,both:0,half:0,early:0,stayHalf:0,stayEarly:0,cuts:0,intervals:0,short:0,bounce:0,dead:0};
function add(m,rec){for(const k in metric)m[k]+=rec[k];}
export function report(m){
 const a={};for(const k of ['h','both','half','early','stayHalf','stayEarly','dead'])a[k]=100*m[k]/m.n;
 a.cpm=480*m.cuts/m.intervals;
 a.short=100*m.short/m.cuts;a.bounce=100*m.bounce/m.cuts;
 a.quality=.25*a.h+.14*a.both+.11*a.half+.20*a.early+.14*a.stayHalf+.16*a.stayEarly
   -1.7*Math.max(0,a.cpm-8.6)-.48*Math.max(0,a.short-1.8)-1.5*Math.max(0,a.bounce-.65);
 return {...m,metrics:a};
}
function summarize(s,events,view){
 const res={...metric};
 let prev=0,left=0,start=0;
 const age=new Int32Array(s.length);
 for(let i=0;i<s.length;i++){
   const {reset}=s[i],a=view[i];
   if(reset){prev=a;left=0;start=i;continue;}
   res.intervals++;
   if(a!==prev){
     res.cuts++;
     if(i-start<12)res.short++;
     if(i-start<=24&&left===a)res.bounce++;
     start=i;left=prev;prev=a;
   }
   age[i]=i-start;
 }
 for(const [i,a,b] of events){
   const k=view[i]===a;
   res.n++;res.h+=+k;res.both+=+(k||view[i]===b);
   res.half+=+(view[i-4]===a);res.early+=+(view[i-8]===a);
   res.stayHalf+=+(k&&age[i]>=4);res.stayEarly+=+(k&&age[i]>=8);
   res.dead+=+(!s[i].people.some(q=>q.id===view[i]));
 }
 return res;
}
const summaries=[null,...configs].map((config,i)=>({id:i-1,config,train:{...metric},validation:{...metric},perDemo:{}}));
const hashes={};
for(const key of inputs){
 const group=manifest.split.validation.includes(key)?'validation':'train';
 const trace=path.join(work,key+'.signals.gz');
 const labels=path.join(cache,key+'.outcomes.json');
 hashes[key]={trace:sha(trace),outcomes:sha(labels),source:sha(path.join(cache,key+'.frames.gz'))};
 const byTick=new Map();
 let seg=0;
 const s=zlib.gunzipSync(fs.readFileSync(trace)).toString().split('\n').map((line,i)=>{
   const [tick,reset,prev,why,h,k,x]=JSON.parse(line);
   if(reset)seg++;
   byTick.set(tick,i);
   const people=[];
   for(let j=0;j<x.length;j++){
     const y=x[j];if(!y)continue;
     people.push({id:j+1,slot:j+1,team:j<5?'CT':'T',k:y[0],e:y[1],t:y[2],duel:y[5],peer:y[6],util:y[7],bonus:y[8],ready:y[9],hp:y[10],dist:y[13]});
   }
   return {reset,seg,prev,people,time:tick*15.625,ha:h?.[0],hv:h?.[1],ka:k?.[0],kv:k?.[1]};
 });
 const label=json(labels);
 assert.equal(label.split,group);assert.equal(label.frames,s.length);
 const events=label.events.map(([r,t,k,a,b])=>[byTick.get(t),+a,+b]).filter(([i])=>i>=8&&s[i].seg===s[i-8].seg);
 for(const row of summaries){
  const cam=row.config?new CameraPlan(row.config):null;
  const view=new Int32Array(s.length);
  for(let i=0;i<s.length;i++){
    const r=s[i];
    if(!cam){view[i]=r.prev;continue;}
    if(r.reset)cam.clear();
    view[i]=cam.choose(r.people,r.time,r.ha,r.hv,r.ka,r.kv).id;
  }
  const scores=summarize(s,events,view);
  add(row[group],scores);row.perDemo[key]=scores;
 }
 console.log(key,s.length,events.length);
}
const finished=summaries.map(row=>({...row,train:report(row.train),validation:report(row.validation)}));
const order=finished.filter(r=>r.config).sort((a,b)=>b.train.metrics.quality-a.train.metrics.quality);
// Shortlist on development recordings first, validate only this shortlist. Do not open the test split.
const shortlist=order.slice(0,6).map(r=>({id:r.id,score:.65*r.train.metrics.quality+.35*r.validation.metrics.quality})).sort((a,b)=>b.score-a.score);
const chosen=finished.find(r=>r.id===shortlist[0].id);
const dump=(f,d)=>fs.writeFileSync(path.join(ev,f),JSON.stringify(d,null,2)+'\n');
dump('development.json',{hashes,finished,shortlist,chosen:chosen.id});
dump('selection.json',{config:chosen.config,chosen:chosen.id,train:chosen.train,validation:chosen.validation,previous:finished[0],shortlist});
for(const r of [finished[0],...order.slice(0,6),order.at(-1)]){
 const show=m=>['h','both','half','early','stayHalf','stayEarly','cpm','short','bounce','dead','quality'].map(k=>m.metrics[k].toFixed(2)).join(' ');
 console.log(r.id,show(r.train),'|',show(r.validation));
}
console.log('selected',chosen.id,JSON.stringify(chosen.config));
