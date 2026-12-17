/** YuziCup × FluentStudio. Same experts and scoring as V1, time-based camera controller. */
import {CameraPlan} from './models/yuzi-camera.mjs';
export const CAMERA_PRESET=Object.freeze({
  "floor": 1500,
  "normal": 3250,
  "confirm": 125,
  "protect": 625,
  "dead": 750,
  "urgentDead": 250,
  "urgent": 0.32,
  "pair": 0.06,
  "tau": 125,
  "lead": 0.12,
  "trend": 0.07,
  "idle": 13000,
  "early": 0.72,
  "returnGap": 0.22,
  "margin": 0.078
});
import {KillPredictor as Base} from './fluent-camera.mjs';
import {DualScorer} from './models/yuzi-dual.mjs';
import {buildTickFeatures} from './models/features.mjs';

export class KillPredictor extends Base {
  constructor(...args){
    super(...args);
    const t=CAMERA_PRESET;
    Object.assign(this.strategy,{dualEnabled:true,dualCameraEnabled:true,cameraMinMs:t.floor,
      cameraNormalMs:t.normal,cameraDeathMs:t.dead,cameraContactMs:t.protect,
      cameraMargin:t.margin,cameraIdleMs:t.idle});
    this.camera=new CameraPlan(t,this.strategy);
    this.clock=null;
  }
  useModel(filename,model){
    const reset=Boolean(this.dual||model?.yuzibeiDual);
    this.dual=null;this.dualIssue=null;
    if(model?.yuzibeiDual){
      try{this.dual=new DualScorer(model);}
      catch{this.dualIssue='dual-checkpoint-mismatch';}
    }
    const state=super.useModel(filename,model);
    if(reset)this.resetSmoothing(true);
    return state;
  }
  resetSmoothing(clear=false){
    this.dual?.reset();this.context=null;
    this.camera?.clear();this.clock=null;
    return super.resetSmoothing(clear);
  }
  updateStrategy(patch){
    const before=this.strategy;
    const r=super.updateStrategy(patch);
    if(this.camera)this.camera.options=this.strategy;
    if(this.dual && (before.dualEnabled!==this.strategy.dualEnabled ||
       before.dualCameraEnabled!==this.strategy.dualCameraEnabled))this.resetSmoothing(true);
    if(!this.strategy.autoSwitchEnabled)this.camera?.clear();
    return r;
  }
  // Native forwardTransformer has no game snapshot. Direct calls always keep the native contract.
  forwardTransformer(features,alive,teams){
    const raw=super.forwardTransformer(features,alive,teams);
    const ctx=this.context;
    if(!ctx||!this.dual||this.strategy.dualEnabled===false)return raw;
    ctx.tuned=raw;
    try{
      ctx.detail=this.dual.score(ctx.frame,ctx.now,features,alive,teams,raw);
      if(ctx.detail)return Float32Array.from(ctx.detail,d=>d?.priority??0);
      ctx.status='frame-unavailable';
    }catch{
      this.dual.reset();ctx.status='invalid-dual-input';
    }
    return raw;
  }
  // Stateless with respect to camera locks; the optional event history remains per predictor.
  predictFrame(frame,now=Date.now()){
    const ps=(frame.players||[]).slice(0,10);
    const {features,aliveMask,teamIds}=buildTickFeatures(ps,Boolean(frame.bombPlanted));
    this.context={frame,now};
    try{
      const priority=this.forwardTransformer(features,aliveMask,teamIds);
      const ctx=this.context;
      return {status:ctx.detail?'dual':ctx.status||this.dualIssue||'transformer',
        predictions:ps.map((p,i)=>({slot:p.slot??i+1,steamid:String(p.steamid??i),
          alive:Boolean(aliveMask[i]),tuned:(ctx.tuned||priority)[i],
          forest:null,engage192:null,kill112:null,priority:priority[i],...ctx.detail?.[i]}))};
    }finally{this.context=null;}
  }
  // The base class invokes this only when automatic switching is enabled.
  chooseCamera(predictions,hurt,kill,now){
    const ctx=this.context;
    if(!ctx?.detail||this.strategy.dualCameraEnabled===false||!this.camera)return null;
    const byId=new Map(predictions.map(p=>[p.steamid,p]));
    const people=[];
    for(const [i,p] of ctx.frame.players.entries()){
      const q=byId.get(String(p.steamid)),d=ctx.detail[i];
      if(!q?.alive||!d)continue;
      people.push({id:q.steamid,slot:q.slot,team:q.team,k:d.kill112,e:d.engage192,t:d.tuned,
        duel:q.mutualDuel,peer:q.duelOpponentSteamId,util:q.holdingUtility,
        ready:q.hasFirearm,hp:q.health,dist:q.nearestDist});
    }
    const id=x=>x==null?null:String(x);
    const a=this.camera.choose(people,now,id(hurt?.attackerSteamId),id(hurt?.victimSteamId),
          id(kill?.attackerSteamId),id(kill?.victimSteamId));
    if(!a)return null;
    const target=byId.get(a.id);
    if(!target){this.camera.clear();return null;}
    ctx.plan=a;
    return {target,reason:a.reason};
  }
  syncTimeline(frame,now){
    if(this.strategy.dualCameraEnabled===false)return;
    const key=JSON.stringify([frame.source,frame.map,frame.roundEpoch,frame.round]);
    const tick=Number.isFinite(frame.tick)?frame.tick:null;
    const prev=this.clock;
    if(prev && (prev.key!==key||now<prev.now||now-prev.now>1000||
       (tick!==null && prev.tick!==null && (tick<prev.tick||tick-prev.tick>64)))){
      this.resetSmoothing(true);
    }
    this.clock={key,tick,now};
  }
  evaluate(frame,now=Date.now()){
    if(!this.dual||this.strategy.dualEnabled===false){
      const out=super.evaluate(frame,now);
      if(this.dualIssue)out.dualStatus=this.dualIssue;
      return out;
    }
    this.syncTimeline(frame,now);
    this.context={frame,now};
    try{
      const out=super.evaluate(frame,now);
      const ctx=this.context;
      out.dualStatus=ctx.detail?'dual':ctx.status||'transformer';
      if(ctx.plan){
        const a=ctx.plan;
        out.cameraMode='adaptive-v2';
        out.cameraState={leader:a.lead,leaderScore:a.leadScore,observedScore:a.score,
          confirmationMs:a.confirmedMs,pending:a.pending,remainingMs:a.remaining};
        if(out.observed){
          out.observed.postDeathRemainingMs=a.reason==='POST_DEATH_HOLD'?a.remaining:0;
          out.observed.postCombatRemainingMs=a.reason==='CONTACT_HOLD'||a.reason==='DUEL_AB_LOCK'?a.remaining:0;
          out.observed.duelLockCount=a.reason==='DUEL_AB_LOCK'?1:0;
        }
      }else{
        if(!ctx.detail||!out.autoSwitchEnabled)this.camera?.clear();
        out.cameraMode='native';
      }
      if(ctx.detail){
        const byId=new Map(frame.players.map((p,i)=>[String(p.steamid),ctx.detail[i]]));
        for(const p of out.predictions) p.dual=byId.get(p.steamid)??null;
        if(out.observed)out.observed.dual=byId.get(out.observed.steamid)??null;
      }
      return out;
    }finally{this.context=null;}
  }
}
