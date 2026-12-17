import {createHash} from 'node:crypto';
import {candidates,RecentEvents} from './yuzi-engagement.mjs';
const F=Math.fround;
const sig=x=>1/(1+Math.exp(-x));
const clamp=x=>Math.max(0,Math.min(1,x));
const logit=p=>Math.log(p)-Math.log1p(-p);
const PIN='ed54a868ebf54671f49886341437f263713a2cd2e1f657f1e2b39396b79cf712';

// Bind to the validated, acyclic arrays from the exported file. Upstream can strip metadata at save time.
export function modelId(m){
  return createHash('sha256').update(JSON.stringify([m.format,m.arch,m.feature_names,m.weights,m.yuzibeiDual])).digest('hex');
}
export function checkDual(m){
  return m?.yuzibeiDual?.version===1 && modelId(m)===PIN;
}
export function engagementForest(forest, x){
  let total=0;
  for(const t of forest.trees){
    let i=0;
    while(t.left[i]!==-1)i=x[t.feature[i]]<=t.threshold[i]?t.left[i]:t.right[i];
    const [neg,pos]=t.value[i];
    total+=pos/(pos+neg);
  }
  return F(total/forest.trees.length);
}
function estimate(gate,x){
  let v=gate.bias;
  for(const tree of gate.trees){
    let u=tree[0];
    while(u.length!==1)u=tree[x[u[0]]<=u[1]?u[2]:u[3]];
    v+=u[0];
  }
  return sig(v);
}
function maxima(a){
  let first=0,second=0,who=-1;
  for(let j=0;j<10;j++){
    const v=a[j];
    if(v>first){second=first;first=v;who=j;}
    else if(v>second)second=v;
  }
  return j=>j===who?second:first;
}
// Input columns: tuned, forest, eligible, rule, 8 archive inputs, 5 past-event fields, 20 native fields.
// The last 3 columns are derived only from this frame. Missing candidates carry an explicit availability bit.
export function combine(model,rows){
  const active=rows.filter(Boolean).length;
  const f=maxima(rows.map(r=>r?.[0]??0)),y=maxima(rows.map(r=>r?.[1]??0));
  const [slope,intercept]=model.nativeScale;
  let peak=0;
  const info=rows.map((r,i)=>{
    if(!r)return null;
    if(r.length!==37||!r.every(Number.isFinite))throw Error('invalid input row');
    const x=[...r,f(i),y(i),active];
    const kill=estimate(model.kill,x);
    const engage=Math.max(kill,estimate(model.engagement,x));
    // Existing timers and thresholds operate on the tuned model's uncalibrated score scale.
    const strength=sig((logit(Math.min(1-1e-8,Math.max(1e-8,kill)))-intercept)/slope);
    peak=Math.max(peak,strength);
    return {kill112:kill,engage192:engage,tuned:r[0],forest:r[2]?r[1]:null,strength};
  });
  // Only weak-confidence frames receive an anticipation adjustment. Keep probability fields separate.
  const calm=clamp((.45-peak)/.32);
  for(const d of info){
    if(!d)continue;
    const bonus=d.forest===null?0:.12*calm*clamp((d.engage192-.05)/.35);
    d.priority=F(d.strength+(1-d.strength)*bonus);
  }
  return info;
}
export class DualScorer {
  constructor(model){
    if(!checkDual(model))throw Error('Unrecognized dual weights');
    this.model=model.yuzibeiDual;
    this.events=new RecentEvents();
  }
  reset(){this.events.clear();}
  score(frame,now,features,alive,teams,fluent){
    const ps=frame.players||[];
    if(frame.isPaused||frame.isFreezePeriod||frame.isRoundOver||
       (frame.roundPhase && frame.roundPhase!=='live')){
      this.reset();return null;
    }
    const ids=new Set(ps.map(p=>String(p.steamid??'')));
    if(ps.length>10 || ids.size!==ps.length || ids.has('') || ids.has('0') ||
       !Array.from(alive).some((a,i)=>a&&teams[i]===0) ||
       !Array.from(alive).some((a,i)=>a&&teams[i]===1)){
      this.reset();return null;
    }
    const history=this.events.update(frame,ps,alive,now);
    const legacy=candidates(ps,alive,teams,frame.map,history);
    if(!legacy){this.reset();return null;}
    const rows=Array.from({length:10},(_,i)=>{
      if(!alive[i])return null;
      const v=legacy[i],has=Number(v!==null);
      const prob=has?engagementForest(this.model.forest,v.slice(1)):0;
      return [fluent[i],prob,has,...(v??Array(9).fill(0)),...history[i],...features.slice(i*20,i*20+20)].map(F);
    });
    return combine(this.model,rows);
  }
}

