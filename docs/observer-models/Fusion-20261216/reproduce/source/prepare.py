from pathlib import Path
import sys,hashlib,bisect,json,subprocess,os
import numpy as np
from demoparser2 import DemoParser
from deliver.runtime.frame import prepare_frame
root=Path(__file__).resolve().parent
def load(p):return json.loads(Path(p).read_text(encoding='utf-8-sig'))
conf={k:Path(v) for k,v in load('local-paths.json').items()}
plan=load('deliver/evaluation/plan.json')
sources={s['key']:s for s in load(conf['save']/'native-sources.json')}
def get_label(seq,sid,t,h):
 a=seq.get(sid,());i=bisect.bisect_right(a,t)
 return int(i<len(a) and a[i]<=t+h)
def extract(key):
 from collections import defaultdict,Counter
 split=next(k for k,v in plan['splits'].items() if key in v)
 target=root/'cache'/(key+'.npz')
 if target.exists():return
 src=sources[key];f=Path(src['files'][0])
 with f.open('rb') as fp:assert hashlib.file_digest(fp,'sha256').hexdigest()==src['sha256']
 parser=DemoParser(str(f));map_name=parser.parse_header()['map_name']
 with np.load(conf['data']/'native'/(split+'.npz'),allow_pickle=False) as z:
  mask=z['demo']==key+'.dem';arr={k:z[k][mask] for k in ['tick','map','X','y','alive','team']}
 assert set(arr['map'])=={map_name}
 native={int(t):i for i,t in enumerate(arr['tick'])}
 starts=sorted(set(int(v) for v in parser.parse_event('round_freeze_end').tick))
 ends=sorted(set(int(v) for v in parser.parse_event('round_end').tick))
 match=int(parser.parse_event('round_announce_match_start').tick.iloc[-1])
 periodic={}
 for i,lo in enumerate(starts):
  hi=next((v for v in ends if v>lo),None)
  if lo<=match or not hi or i+1<len(starts) and hi>=starts[i+1]:continue
  for t in range(lo+64,hi-192+1,64):periodic[t]=2 if (t-lo)%128==0 else 1
 samples=set(periodic)|set(native)
 ticks=sorted(samples|{t-8 for t in samples})
 df=parser.parse_ticks(['X','Y','Z','pitch','yaw','health','armor','active_weapon_name','flash_duration','team_num','is_alive','is_scoped','is_bomb_planted','is_freeze_period'],ticks=ticks)
 by=defaultdict(dict)
 for p in df.to_dict('records'):by[int(p['tick'])][str(p['steamid'])]=p
 events=[];attacks=defaultdict(list);kills=defaultdict(list)
 for event in ['player_hurt','player_death']:
  for rec in parser.parse_event(event,player=['team_num']).to_dict('records'):
   a=str(rec['attacker_steamid']);v=str(rec['user_steamid']);t=int(rec['tick'])
   events.append((t,a,v,event[7:]));attacks[a].append(t)
   if event=='player_death' and t>match+128 and a!=v and {rec['attacker_team_num'],rec['user_team_num']}=={2,3}:kills[a].append(t)
 for lst in [*attacks.values(),*kills.values()]:lst.sort()
 events.sort();event_ticks=[e[0] for e in events]
 inputs=[];rows=[];reject=Counter()
 for t in sorted(samples):
  raw=by[t];prev=by[t-8]
  def discard(reason):
   assert t not in native,(key,t,reason)
   reject[reason]+=1
  if len(raw)!=10 or any(p['team_num'] not in (2,3) or not np.isfinite(p['health']) for p in raw.values()):discard('roster');continue
  order=sorted(raw,key=lambda sid:(-int(raw[sid]['team_num']),sid));players=[raw[sid] for sid in order]
  alive=[int(bool(p['is_alive']) and p['health']>0) for p in players]
  if [p['team_num'] for p in players]!=[3]*5+[2]*5 or any(p['is_freeze_period'] for p in players) or not sum(alive[:5]) or not sum(alive[5:]):discard('sides');continue
  ri=bisect.bisect_right(starts,t)-1;lo=starts[ri];hi=next(e for e in ends if e>lo)
  assert lo<=t<hi
  recent=events[bisect.bisect_left(event_ticks,max(t-102,lo)):bisect.bisect_right(event_ticks,t)]
  try:frame=prepare_frame(players,list(prev.values()),map_name,t,lo,recent,ri+1)
  except ValueError as e:discard(str(e));continue
  k=[int(alive[j] and get_label(kills,sid,t,min(112,hi-t))) for j,sid in enumerate(order)]
  e=[int(alive[j] and get_label(attacks,sid,t,min(192,hi-t))) for j,sid in enumerate(order)]
  assert all(v<=w for v,w in zip(k,e))
  if t in native:
   i=native[t]
   assert alive==arr['alive'][i].tolist() and k==arr['y'][i].tolist()
   if t not in periodic:
    frame=dict(features=arr['X'][i].ravel().tolist(),teamIds=arr['team'][i].tolist(),aliveMask=alive,legacy=frame['legacy'],history=frame['history'])
  if t in periodic and not (root/'cache'/(key+'.example.json')).exists() and any(k) and sum(alive)>5:
   (root/'cache'/(key+'.example.json')).write_text(json.dumps(dict(frame=frame,tick=t),allow_nan=False),encoding='utf8')
  rows.append([t,ri+1,int(t in native),periodic.get(t,0),alive,e,k])
  inputs.append(frame)
 assert sum(row[2] for row in rows)==len(native)
 binary=root/'cache'/(key+'.bin')
 subprocess.run(['node','encode.mjs',str(binary)],input=json.dumps(inputs,allow_nan=False,separators=(',',':')).encode(),check=True)
 encoded=np.fromfile(binary,dtype='<f4').reshape(len(rows),10,104)
 ts,rd,n,p,alive,e,k=zip(*rows)
 assert np.isfinite(encoded).all() and np.array_equal(np.asarray(alive),encoded[:,:,0])
 tmp=root/'cache'/(key+'.processing.npz')
 np.savez_compressed(tmp,X=encoded[:,:,2:],original=encoded[:,:,1],alive=encoded[:,:,0].astype('u1'),tick=np.array(ts,dtype='i4'),rnd=np.array(rd,dtype='i2'),native=np.array(n,dtype='u1'),period=np.array(p,dtype='u1'),y=np.stack([e,k],axis=-1).astype('u1'),map=np.asarray(map_name))
 with np.load(tmp) as z:assert z['X'].shape==(len(rows),10,102)
 assert tmp.parent==target.parent==root/'cache' and not target.exists()
 tmp.rename(target)
 print(split,key,len(rows),'period',sum(i>0 for i in p),'native',sum(n),'rejected',dict(reject),flush=True)
if __name__=='__main__':
 from concurrent.futures import ProcessPoolExecutor
 keys=[k for group in ('validation','train','test') for k in plan['splits'][group]]
 with ProcessPoolExecutor(max_workers=3) as pool:list(pool.map(extract,keys))
