"""Build anonymous, causal 8 Hz frames. Labels live in a separate file and are never sent to the observer."""
from pathlib import Path
import sys,os,json,gzip,hashlib,math,bisect,collections
from concurrent.futures import ProcessPoolExecutor
from demoparser2 import DemoParser
root=Path(__file__).resolve().parents[2]
cache=root/'cache'
def get(f):return json.loads(f.read_text(encoding='utf8'))
def export(args):
 item,split=args;name=item['key']
 path=Path(item['files'][0])
 with path.open('rb') as fp:assert hashlib.file_digest(fp,'sha256').hexdigest()==item['sha256']
 parser=DemoParser(str(path));mp=parser.parse_header()['map_name']
 start=int(parser.parse_event('round_announce_match_start').tick.iloc[-1])
 starts=sorted(set(int(x) for x in parser.parse_event('round_freeze_end').tick if x>start))
 ends=sorted(set(int(x) for x in parser.parse_event('round_end').tick if x>start))
 segments=[]
 for r,lo in enumerate(starts):
  hi=next((t for t in ends if t>lo),None)
  if not hi or (r+1<len(starts) and hi>=starts[r+1]):continue
  segments.append([r+1,lo,hi])
 events=[];outcomes=[]
 for kind in ('player_hurt','player_death'):
  for ev in parser.parse_event(kind,player=['team_num']).to_dict('records'):
   t=int(ev['tick'])
   if not(t>start+128 and ev['attacker_steamid'] and ev['user_steamid'] and ev['attacker_steamid']!=ev['user_steamid'] and {ev['attacker_team_num'],ev['user_team_num']}=={2,3}):continue
   events.append((t,str(ev['attacker_steamid']),str(ev['user_steamid']),kind=='player_death',str(ev.get('weapon') or ''),int(ev.get('dmg_health') or 0)))
 events.sort();etime=[e[0] for e in events]
 total=miss=0
 tmp=cache/(name+'.frames.pending')
 with gzip.open(tmp,'wt',encoding='utf8',compresslevel=2) as file:
  # Batches share the original tick grid. One row every 8 ticks during each live round.
  ticks=[t for _,lo,hi in segments for t in range(lo-8,hi,8)]
  df=parser.parse_ticks(['X','Y','Z','pitch','yaw','health','armor','active_weapon_name','flash_duration','team_num','is_alive','is_scoped','is_bomb_planted','is_freeze_period'],ticks=ticks)
  by=collections.defaultdict(dict)
  for p in df.itertuples(index=False):by[int(p.tick)][str(p.steamid)]=p
  def player(p,b,j):
   return [str(j+1),'CT' if p.team_num==3 else 'T',int(p.health),int(p.armor),p.X,p.Y,p.Z,p.pitch,p.yaw,
    8*(p.X-b.X),8*(p.Y-b.Y),8*(p.Z-b.Z),8*((p.yaw-b.yaw+180)%360-180),8*(p.pitch-b.pitch),p.active_weapon_name if isinstance(p.active_weapon_name,str) else '',bool(p.is_scoped),p.flash_duration,bool(p.is_alive and p.health>0)]
  for r,lo,hi in segments:
   prev=None;slotmap={}
   for t in range(lo,hi,8):
    curr=by.get(t,{});before=by.get(t-8,{})
    if len(curr)!=10 or any(p.team_num not in (2,3) or p.is_freeze_period for p in curr.values()) or not set(curr)<=set(before):
     miss+=1;continue
    ids=sorted(curr,key=lambda sid:(-int(curr[sid].team_num),sid))
    if [curr[i].team_num for i in ids]!=[3]*5+[2]*5:miss+=1;continue
    try:
     ps=[player(curr[i],before[i],j) for j,i in enumerate(ids)]
     if not all(math.isfinite(v) for p in ps for v in [*p[2:14],p[16]]):miss+=1;continue
    except (ValueError,TypeError):miss+=1;continue
    if not any(p[17] for p in ps[:5]) or not any(p[17] for p in ps[5:]):miss+=1;continue
    reset=prev is None or t!=prev+8 or ids!=prevIds
    slotmap={i:str(j+1) for j,i in enumerate(ids)}
    e=[]
    for et,a,v,death,w,dmg in events[bisect.bisect_right(etime,max(lo-1,t-8)):bisect.bisect_right(etime,t)]:
     if a in slotmap and v in slotmap:e.append([et,slotmap[a],slotmap[v],int(death),w,dmg])
    # Attach future outcomes only to a separate evaluation file.
    for et,a,v,death,_,_ in events[bisect.bisect_right(etime,t):bisect.bisect_right(etime,min(t+8,hi))]:
     if death and a in slotmap and v in slotmap:outcomes.append([r,t,et,slotmap[a],slotmap[v]])
    file.write(json.dumps([t,r,mp,reset,any(p.is_bomb_planted for p in curr.values()),ps,e],allow_nan=False,separators=(',',':'))+'\n')
    prev=t;prevIds=ids;total+=1
 expected=sum(any(lo<t<=hi for _,lo,hi in segments) for t,_,_,death,*_ in events if death)
 (cache/(name+'.outcomes.json')).write_text(json.dumps(dict(map=mp,split=split,rounds=len(segments),frames=total,excludedFrames=miss,liveKills=expected,events=outcomes)))
 assert len(outcomes)<=expected
 tmp.replace(cache/(name+'.frames.gz'))
 print(name,'rounds',len(segments),'frames',total,'aligned events',len(outcomes),'of',expected,flush=True)
if __name__=='__main__':
 s=Path(sys.argv[1]);protocol=get(root/'package/evaluation/protocol.json')
 raw=get(s/'native-sources.json')
 split={k:a for a in ('validation','test') for k in protocol['split'][a]}
 work=[(x,split[x['key']]) for x in raw if x['key'] in split and not (cache/(x['key']+'.frames.gz')).exists()]
 with ProcessPoolExecutor(max_workers=3) as pool:list(pool.map(export,work))
