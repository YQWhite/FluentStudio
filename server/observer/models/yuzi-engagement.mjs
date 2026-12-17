// Port of the finite, read-only game snapshot path used by demo-v2-live.1.
// No local identity lookup, input injection, calls to a game process, or network.
import table from './yuzi-items.mjs';
const clamp=(x,a=0,b=1)=>Math.max(a,Math.min(b,x));
const RAD=Math.PI/180, cosLimit=Math.cos(70*RAD);
const aliases=new Map(Object.entries(table.WEAPON_GSI_NAMES).map(([a,b])=>[b,a]));
const typeKeys=Object.keys(table.WEAPON_TYPES);
for(const key of typeKeys) {
  const id='weapon_'+key.toLowerCase().replaceAll('-','_').replaceAll(' ','_');
  if(!aliases.has(id)) aliases.set(id,key);
}
const profileCache=new Map();
function item(raw) {
  if(profileCache.has(raw))return profileCache.get(raw);
  const title=aliases.get(raw)||raw, low=title.toLowerCase();
  const type=/knife|bayonet|karambit|talon|kukri|stiletto|ursus|navaja|falchion|bowie|huntsman|butterfly|skeleton|nomad|paracord|survival|classic|shadow daggers/.test(low)?'Knife':
   /grenade|flash|smoke|molotov|incendiary|decoy|he /.test(low)?'Grenade':
    table.WEAPON_TYPES[typeKeys.find(k=>low.includes(k.toLowerCase()))]||'Rifle';
  const key=Object.hasOwn(table.WEAPON_GSI_NAMES,title)?table.WEAPON_GSI_NAMES[title]:'weapon_'+low.replaceAll('-','_').replaceAll(' ','_');
  const a=table.NAME_POWER[key]??table.TYPE_POWER[type]??5;
  const ready=!table.UTILITY_TYPES.includes(type)&&!/^weapon_(knife|c4|taser)/.test(key);
  const dist=table.NAME_RANGE[key]??table.TYPE_RANGE[type]??900;
  const res={a,ready,dist:Math.max(250,ready?dist:Math.min(400,dist))};
  if(profileCache.size<512)profileCache.set(raw,res);
  return res;
}
function toSnapshot(p,id,i,recent,team){
  const pitch=Number(p.pitch)*RAD,yaw=Number(p.yaw)*RAD,c=Math.cos(pitch);
  const x=Number(p.x??p.X), y=Number(p.y??p.Y), z=Number(p.z??p.Z);
  const h=Math.trunc(Number(p.health)), ar=Math.trunc(Number(p.armor??p.armor_value??0));
  if(![x,y,z,h,ar,pitch,yaw].every(Number.isFinite)||h<1||h>100)return null;
  const f=[c*Math.cos(yaw),c*Math.sin(yaw),-Math.sin(pitch)];
  return {id,i,team,x,y,z,h,ar,f,len:Math.sqrt(f[0]**2+f[1]**2+f[2]**2),
    recent:recent>0,item:item(String(p.weapon||p.active_weapon_name||''))};
}
function aim(p,x,y,z,d){
  if(d<1e-6||p.len<1e-6)return 0;
  const u=(p.f[0]*x+p.f[1]*y+p.f[2]*z)/(p.len*d);
  return clamp((u-cosLimit)/(1-cosLimit));
}
export function candidates(players,alive,teams,map,history){
  const roster=[];
  for(let i=0;i<players.length;i++){
    if(!alive[i])continue;
    const p=toSnapshot(players[i],String(players[i].steamid??i),i,history[i][1],teams[i]);
    if(!p)return null;
    roster.push(p);
  }
  const limit=String(map??'').split('/').at(-1).toLowerCase()==='de_nuke'?900:300;
  const result=Array(10).fill(null);
  for(const p of roster){
    let top=0;
    for(const q of roster){
      if(q.team===p.team || q.id===p.id)continue;
      const dx=q.x-p.x, dy=q.y-p.y, dz=q.z-p.z;
      if(Math.abs(dz)>limit)continue;
      const d=Math.sqrt(dx*dx+dy*dy+dz*dz);
      if(d>p.item.dist)continue;
      const floor=d<260?.55:0;
      const a=Math.max(floor,aim(p,dx,dy,dz,d)),b=Math.max(floor,aim(q,-dx,-dy,-dz,d));
      const z=.030*(p.h-q.h)+.006*(p.ar-q.ar)+.80*((p.item.a-q.item.a)/Math.max(6,(p.item.a+q.item.a)/2))+
        1.20*(a-b)+(p.item.ready===q.item.ready?0:p.item.ready?.25:-.35);
      const win=clamp(1/(1+Math.exp(-z)),.02,.98);
      const awareness=.55+.45*(.6*Math.max(a,b)+.4*Math.min(a,b));
      const urgent=1+.5*(1-Math.min(p.h,q.h)/100)+(p.recent?.10:0)+(q.recent?.12:0);
      const score=Math.max(0,1-d/p.item.dist)**.55*awareness*urgent*(.25+.75*win)*(p.item.ready?1:.55);
      if(score>top){
        top=score;
        result[p.i]=[score,a,b,win,clamp((100-q.h)/100),clamp((100-p.h)/100),clamp(1-d/1500),+q.recent,+(p.h>=q.h)];
      }
    }
  }
  return result;
}

// Past observations only. Event age uses game time for Demo replay and the injected clock for live frames.
export class RecentEvents {
  constructor(){this.clear();}
  clear(){this.key=null;this.list=[];this.now=-Infinity;this.hp=new Map();}
  update(frame,players,alive,ms){
    const key=JSON.stringify([frame.source,frame.map,frame.roundEpoch,frame.round]);
    const t=Number.isFinite(frame.tick)?frame.tick:
      (String(frame.source||'').startsWith('demo:')&&Number.isFinite(frame.elapsedSec)?Math.round(frame.elapsedSec*64):Math.round(ms*.064));
    if(key!==this.key||t<this.now||t-this.now>102)this.clear();
    this.key=key;this.now=t;
    const ids=players.map(p=>String(p.steamid));
    this.list=this.list.filter(e=>e.t>=t-102&&e.t<=t);
    const append=(e,death)=>{
      if(!e)return;
      const a=String(e.attackerSteamId??''),v=String(e.victimSteamId??'');
      const et=Number.isFinite(e.tick)&&Number.isFinite(frame.tick)?e.tick:t;
      if(et>t||et<t-102||(!ids.includes(a)&&!ids.includes(v)))return;
      this.list.push({t:et,a,v,death});
    };
    if(Array.isArray(frame.pastEvents)){
      for(const e of frame.pastEvents.slice(-128))append(e,e?.kind==='death');
    }else{
      append(frame.recentHurt,false);append(frame.recentKill,true);
      for(let i=0;i<players.length;i++){
        if(this.hp.get(ids[i])>players[i].health&&!this.list.some(ev=>ev.t===t&&ev.v===ids[i]))
          this.list.push({t,a:'',v:ids[i],death:false});
      }
    }
    this.hp=new Map(players.map((p,i)=>[ids[i],Number(p.health)]));
    if(this.list.length>256)this.list=this.list.slice(-256);
    const hist=Array.from({length:10},()=>[0,0,0,0,0]);
    for(const e of this.list){
      const i=ids.indexOf(e.a),j=ids.indexOf(e.v),r=(103-(t-e.t))/103;
      if(i>=0){
        hist[i][0]=Math.max(hist[i][0],r);
        if(e.death)hist[i][2]=Math.max(hist[i][2],r);
        if(j>=0&&alive[j])hist[i][3]=Math.max(hist[i][3],r);
      }
      if(j>=0){
        hist[j][1]=Math.max(hist[j][1],r);
        if(i>=0&&alive[i])hist[j][4]=Math.max(hist[j][4],r);
      }
    }
    return hist;
  }
}
