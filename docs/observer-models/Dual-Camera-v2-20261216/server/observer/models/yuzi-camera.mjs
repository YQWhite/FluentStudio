/**
 * Time-based camera policy. Inputs are limited to this snapshot, past state,
 * calibrated per-player scores and already observed damage/death events.
 * The instance owns one timeline. No randomness, map IDs or player priors.
 */
const clamp=(x,a,b)=>Math.min(b,Math.max(a,x));
const ms=(x,def,min,max)=>Number.isFinite(x)?clamp(x,min,max):def;
const INF=1e14;
const cmp=(x,y)=>x.score>y.score || (x.score===y.score&&x.slot<y.slot);
export class CameraPlan {
  constructor(tuning,options={}){
    this.t=tuning;
    this.options=options;
    this.clear();
  }
  clear(){
    this.current=null;this.previous=null;this.entered=-INF;this.last=-INF;
    this.votes=null;this.since=-INF;this.release=null;this.snap=null;
    this.track=new Map();this.lastUtil=-INF;this.exposure=0;this.leftAt=-INF;
    this.wasUtil=false;this.throwEnd=-INF;
  }
  choose(people,time,hurtBy=null,injured=null,killer=null,victim=null){
    if(!people.length||!Number.isFinite(time)){this.clear();return null;}
    if(time<this.last || time-this.last>1000)this.clear();
    if(time===this.last&&this.snap && people.some(p=>p.id===this.current))return this.snap;
    const dt=clamp(time-this.last,1,1000),t=this.t,o=this.options;
    const min=ms(o.cameraMinMs,t.floor,1000,5000);
    const normal=Math.max(min,ms(o.cameraNormalMs,t.normal,1500,8000));
    const margin=ms(o.cameraMargin,t.margin,.025,.25);
    const hold=ms(o.cameraContactMs,t.protect,250,2000);
    const cool=ms(o.abReturnLockMs,6000,0,12000);
    const idle=ms(o.cameraIdleMs,t.idle,4000,45000);
    const fast=1-Math.exp(-dt/t.tau),slow=1-Math.exp(-dt/650);
    this.exposure*=Math.exp(-dt/8000);
    this.last=time;
    let current=null,top=null,rotation=null;
    for(const p of people){
      let s=this.track.get(p.id);
      if(!s){
        s={id:p.id,slot:p.slot,last:-INF,seen:-INF,contact:-INF,frag:-INF,other:null,
           hp:p.hp,fast:0,slow:0,score:0,raw:0,prev:0,high:-INF};
        this.track.set(p.id,s);
      }
      const fresh=time-s.last>1000;
      if(!p.util||fresh||!s.p?.util)s.utilitySince=time;
      const involved=p.id===hurtBy||p.id===injured;
      if(involved||p.id===killer||(!fresh&&s.hp-p.hp>=8)){
        s.contact=time;
        s.other=p.id===hurtBy?injured:p.id===injured?hurtBy:p.id===killer?victim:null;
      }
      if(p.id===killer)s.frag=time;
      s.last=time;s.hp=p.hp;s.slot=p.slot;s.p=p;
      // A rising imminent kill score is allowed to outrun its moving average.
      // Engagement carries more weight when the kill score is still low.
      const lead=t.lead*(1-.58*clamp(p.k/.40,0,1));
      let raw=(.93-lead)*p.k+lead*p.e+.07*p.t;
      if(p.util)raw*=.46;
      if(!p.ready && !p.util && p.dist>220)raw*=.65;
      if(p.id===hurtBy)raw+=.035;
      if(p.id===injured && p.k<.10)raw*=.87;
      s.prev=fresh?raw:s.raw;s.raw=raw;
      s.fast=fresh?raw:s.fast+(raw-s.fast)*fast;
      s.slow=fresh?raw:s.slow+(raw-s.slow)*slow;
      const rising=clamp(s.fast-s.slow,0,.18);
      s.score=.48*raw+.52*s.fast+t.trend*rising;
      if(raw>.19||p.k>.14)s.high=time;
      if(s.id===this.current)current=s;
      if(!top||cmp(s,top))top=s;
    }
    if(this.track.size>24)for(const [id,c] of this.track)if(time-c.last>3000)this.track.delete(id);
    const age=time-this.entered;
    const pick=(s,reason,remaining=0)=>{
      const id=s?.id??this.current;
      if(id!==this.current){
        if(this.current){
          this.previous=this.current;this.leftAt=time;
          const old=this.track.get(this.current);if(old)old.seen=time;
          this.exposure+=1;
        }
        this.current=id;this.entered=time;this.release=null;
        this.votes=null;this.throwEnd=-INF;
        this.wasUtil=!!s?.p.util;
        if(reason.startsWith('UTILITY'))this.lastUtil=time;
      }
      if(s)s.seen=time;
      this.snap={id,reason,remaining:Math.max(0,Math.round(remaining)),
         lead:top.id,leadScore:top.score,score:s?.score??0,
         pending:this.votes,confirmedMs:this.votes?time-this.since:0};
      return this.snap;
    };
    const keep=(why,rem=0)=>{this.votes=null;return pick(current,why,rem);};
    if(!this.current)return pick(top,'INITIAL_LOCK');
    if(!current){
      const prior=this.track.get(this.current);
      if(!prior || (time-prior.last>dt+1 && this.release===null))return pick(top,'TARGET_ELIMINATED');
      if(this.release===null)this.release=time;
      const urgent=top.p.k>=.18||top.raw>=.245||top.id===hurtBy;
      const deathCap=ms(o.postDeathHoldMs,1800,0,3000);
      const maxDead=ms(o.cameraDeathMs,t.dead,0,1600);
      const grace=urgent?Math.min(t.urgentDead,maxDead):maxDead;
      const cut=Math.min(this.release+deathCap,Math.max(this.release+grace,this.entered+Math.min(1500,min)));
      if(time<cut)return keep('POST_DEATH_HOLD',cut-time);
      // A forced handoff may return to the previous POV if it is the only
      // convincing live action. Otherwise prefer a fresh, comparable view.
      if(o.antiPingpongEnabled!==false && this.previous===top.id &&
         time-this.leftAt<=Math.min(3000,cool) && top.id!==hurtBy){
        let other=null;
        for(const p of people){
          const alt=this.track.get(p.id);
          if(alt!==top && (!other||cmp(alt,other)))other=alt;
        }
        if(other && (top.score<.16||top.score-other.score<t.returnGap))
          return pick(other,'POST_DEATH_REFRAME');
      }
      return pick(top,'POST_DEATH_SWITCH');
    }
    this.release=null;
    if(this.wasUtil&&!current.p.util)this.throwEnd=time+ms(o.utilityThrowGraceMs,2200,0,5000);
    this.wasUtil=current.p.util;
    const pressure=clamp(this.exposure-1.55,0,2);
    const recent=time-current.contact;
    const contactLock=recent<Math.min(hold,ms(o.postCombatHoldMs,2200,0,6000));
    const postFrag=time-current.frag<Math.min(hold+250,ms(o.postKillHoldMs,2200,0,6000));
    const shield=contactLock||postFrag;
    const higher=top.id!==current.id;
    const gap=top.score-current.score;
    const pair=top.p.team!==current.p.team &&
      ((current.other===top.id && recent<1000) ||
       (current.p.peer===top.id&&top.p.peer===current.id&&
        (current.p.duel>.40||top.p.duel>.55||current.p.dist<320)));
    const isReturn=s=>o.antiPingpongEnabled!==false && s.id===this.previous && time-this.leftAt<cool;
    // Calm rotations are optional and lose priority whenever a fight is developing.
    if(age>=Math.max(normal,idle)&&top.raw<.075&&top.score<.085&&
       !shield&&time>=this.throwEnd&&o.idleSwitchEnabled!==false){
      let best=-INF;
      for(const p of people){
        const c=this.track.get(p.id);
        if(c===current||isReturn(c))continue;
        const util=o.utilityPriorityEnabled!==false && p.util && time-c.utilitySince>=ms(o.utilityDwellMs,650,0,9000) &&
          time-this.lastUtil>=ms(o.utilitySwitchCooldownMs,7000,0,60000)&&time-c.seen>=ms(o.utilityRevisitCooldownMs,14000,0,90000);
        const rank=c.score+(util?ms(o.utilityWeight,.22,0,.4)*.42:0)+.03*clamp((time-c.seen)/20000,0,1);
        if(rank>best){rotation=c;c.utilFocus=util;best=rank;}
      }
      if(rotation)return pick(rotation,rotation.utilFocus?'UTILITY_IDLE_ROTATION':'IDLE_ROTATION');
    }
    if(!higher)return keep(shield?'CONTACT_HOLD':'HOLDING_POV',shield?hold-recent:0);
    if(isReturn(top))return keep('RETURN_LOCK',cool-(time-this.leftAt));
    if(pair&&shield&&current.other===top.id)return keep('DUEL_AB_LOCK',hold-recent);
    const burst=top.p.k>=t.urgent && top.raw-current.raw>=.15 && gap>=.13;
    const confirmedFire=top.id===hurtBy && current.id!==injured && top.p.k>.10 && gap>.08;
    const strong=burst||confirmedFire;
    const warm=top.raw>=.135||top.p.k>=.11;
    const needed=strong?min:warm?Math.max(min,normal-750):normal;
    const hard=needed+Math.round(pressure*(strong?0:380));
    const duelTax=pair&&o.antiPingpongEnabled!==false ? t.pair : 0;
    const fighting=current.raw>=.13||time-current.high<375;
    // Let a persistent long-horizon lead pre-position the camera in calm play.
    const ahead=!strong && !shield && !fighting && current.raw<.066 &&
       top.fast>=.078 && top.p.e>.18 && top.p.k>.042 && age>=normal;
    const marginNow=margin*(strong ? .78 : ahead ? t.early : warm ? 1 : 1.12)+duelTax+
       (shield?(fighting ? .14 : .075):fighting ? .037 : 0)+pressure*.042;
    const allowed=gap>=marginNow && top.raw>=Math.max(.065,margin*(ahead?t.early:.95)) && top.raw>=current.raw+.012;
    if(!allowed)return keep(shield?'CONTACT_HOLD':pair?'DUEL_AB_LOCK':'MARGIN_HOLD',shield?hold-recent:0);
    if((postFrag||contactLock)&&recent<Math.min(375,hold))return keep('CONTACT_HOLD',hold-recent);
    if(time<this.throwEnd&&!warm)return keep('UTILITY_HOLD_LOCK',this.throwEnd-time);
    // Accumulate confirmation while locked, so a sustained lead can cut on expiry.
    if(this.votes!==top.id){this.votes=top.id;this.since=time;}
    if(age<hard)return pick(current,'HARD_HOLD_LOCK',hard-age);
    const wait=strong?0:ahead?250:warm?t.confirm:t.confirm+125;
    if(time-this.since<wait)return pick(current,'CONFIRMING_SWITCH',wait-(time-this.since));
    return pick(top,strong?'DUAL_FIGHT_SWITCH':ahead?'DUAL_EARLY_SWITCH':warm?'DUAL_SPIKE_SWITCH':'DUAL_PRIORITY_SWITCH');
  }
}
