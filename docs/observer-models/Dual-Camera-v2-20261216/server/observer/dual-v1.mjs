/**
 * Drop-in predictor for YQWhite/FluentStudio 331935a.
 * The original implementation owns the camera policy. This subclass hooks only the model scoring step.
 */
import {KillPredictor as Base} from './fluent-base.mjs';
import {DualScorer} from './models/yuzi-dual.mjs';
import {buildTickFeatures} from './models/features.mjs';

export class KillPredictor extends Base {
  constructor(...args){
    super(...args);
    this.strategy.dualEnabled=true;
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
    return super.resetSmoothing(clear);
  }
  updateStrategy(patch){
    const before=this.strategy.dualEnabled;
    const r=super.updateStrategy(patch);
    if(before!==this.strategy.dualEnabled && this.dual)this.resetSmoothing(true);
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
  evaluate(frame,now=Date.now()){
    if(!this.dual||this.strategy.dualEnabled===false){
      const out=super.evaluate(frame,now);
      if(this.dualIssue)out.dualStatus=this.dualIssue;
      return out;
    }
    this.context={frame,now};
    try{
      const out=super.evaluate(frame,now);
      const ctx=this.context;
      out.dualStatus=ctx.detail?'dual':ctx.status||'transformer';
      if(ctx.detail){
        const byId=new Map(frame.players.map((p,i)=>[String(p.steamid),ctx.detail[i]]));
        for(const p of out.predictions) p.dual=byId.get(p.steamid)??null;
        if(out.observed)out.observed.dual=byId.get(out.observed.steamid)??null;
      }
      return out;
    }finally{this.context=null;}
  }
}
