from pathlib import Path
import json
pkg=Path(__file__).resolve().parents[1];src=pkg/'server/observer'
base=(src/'fluent-base.mjs').read_text('utf8')
v1=(src/'dual-v1.mjs').read_text('utf8')
point='      if (!currentAlive) {\n        const currentDead ='
assert base.count(point)==1
patch="""      // Optional handoff before the normal target commit. The original bookkeeping,
      // switch history and native selection path remain shared across policies.
      const planned = this.chooseCamera?.(predictions, validRecentHurt, validRecentKill, nowMs);
      if (planned) {
        nextTarget = planned.target;
        reason = planned.reason;
        this.pendingCandidate = { steamid: null, streak: 0 };
        this.deathState = { steamid: null, diedAt: 0, killerSteamId: null };
        if (reason === 'UTILITY_IDLE_ROTATION') this.lastUtilitySwitchAt = nowMs;
      } else if (!currentAlive) {
        const currentDead ="""
(src/'fluent-camera.mjs').write_text(base.replace(point,patch),encoding='utf8',newline='\n')
cfg=json.loads((pkg/'evaluation/selection.json').read_text('utf8'))['config']
s="""/** YuziCup × FluentStudio. Same experts and scoring as V1, time-based camera controller. */
import {CameraPlan} from './models/yuzi-camera.mjs';
export const CAMERA_PRESET=Object.freeze("""+json.dumps(cfg,indent=2)+""");
"""+v1[v1.index('import {KillPredictor'):].replace("from './fluent-base.mjs'", "from './fluent-camera.mjs'")
s=s.replace('    this.strategy.dualEnabled=true;',"""    const t=CAMERA_PRESET;
    Object.assign(this.strategy,{dualEnabled:true,dualCameraEnabled:true,cameraMinMs:t.floor,
      cameraNormalMs:t.normal,cameraDeathMs:t.dead,cameraContactMs:t.protect,
      cameraMargin:t.margin,cameraIdleMs:t.idle});
    this.camera=new CameraPlan(t,this.strategy);
    this.clock=null;""")
s=s.replace('    this.dual?.reset();this.context=null;',"""    this.dual?.reset();this.context=null;
    this.camera?.clear();this.clock=null;""")
s=s.replace('    const before=this.strategy.dualEnabled;', '    const before=this.strategy;')
s=s.replace('    if(before!==this.strategy.dualEnabled && this.dual)this.resetSmoothing(true);',"""    if(this.camera)this.camera.options=this.strategy;
    if(this.dual && (before.dualEnabled!==this.strategy.dualEnabled ||
       before.dualCameraEnabled!==this.strategy.dualCameraEnabled))this.resetSmoothing(true);
    if(!this.strategy.autoSwitchEnabled)this.camera?.clear();""")
hook="""  // The base class invokes this only when automatic switching is enabled.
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
"""
s=s.replace("  evaluate(frame,now=Date.now()){",hook+"  evaluate(frame,now=Date.now()){")
s=s.replace("    this.context={frame,now};\n    try{\n      const out=super.evaluate", "    this.syncTimeline(frame,now);\n    this.context={frame,now};\n    try{\n      const out=super.evaluate")
s=s.replace("      if(ctx.detail){", """      if(ctx.plan){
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
      if(ctx.detail){""")
(src/'kill-predictor.mjs').write_text(s,encoding='utf8',newline='\n')
