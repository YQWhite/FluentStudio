from pathlib import Path
from collections import Counter
import csv,hashlib,json
pkg=Path(__file__).resolve().parents[1];root=pkg.parent
ev=pkg/'evaluation';old=ev/'previous'
def sha(f):return hashlib.sha256(f.read_bytes()).hexdigest()
def read(f):return json.loads(f.read_text('utf-8-sig'))
def check():
 d=read(root/'cache/demo06.outcomes.json')
 sel=read(ev/'selection.json')
 assert d['split']=='validation'
 rows=list(csv.DictReader((root/'work/demo06.part0.csv').open()))
 assert len(rows)==d['frames']
 cams={};m=Counter({k:0 for k in sel['validation'] if k!='metrics'})
 for r in rows:
  t=int(r['tick']);who=int(r['adaptive'])
  if int(r['reset']): start=t;last=who;left=None
  else:
   m['intervals']+=1
   if who!=last:
    m['cuts']+=1;m['short']+=int(t-start<96);m['bounce']+=int(who==left and t-start<=192)
    start=t;left=last;last=who
  cams[t]=(who,t-start,int(r['aliveMask']),int(r['segment']))
 for _,pre,kill,a,b in d['events']:
  who,age,mask,seg=cams[pre];a=int(a);b=int(b)
  if pre-64 not in cams or cams[pre-64][3]!=seg:continue
  m.update(n=1,h=int(who==a),both=int(who in (a,b)),half=int(cams[pre-32][0]==a),early=int(cams[pre-64][0]==a),stayHalf=int(who==a and age>=32),stayEarly=int(who==a and age>=64),dead=int(not mask&(1<<(who-1))))
 print('Validation',dict(m))
 assert dict(m)=={k:v for k,v in sel['validation'].items() if k!='metrics'}
 return dict(m)
if __name__=='__main__':
 val=check()
 prev=read(old/'runtime-lock.json');plan=read(old/'protocol.json');sel=read(ev/'selection.json')
 for f,k in prev['hashes'].items():
  if f.startswith('server/'):assert sha(pkg/f.replace('/kill-predictor.mjs','/dual-v1.mjs'))==k
 model=next((pkg/'observer-assets/models/checkpoints').glob('*.json'))
 assert sha(model)==read(old/'locked.json')['checkpointSha256']
 assert sha(old/'protocol.json')==read(old/'locked.json')['protocolSha256']
 weights={f:sha(root/'work'/f) for f in ['fluent_kill_transformer.json','FluentStudio-20261216-112t.json']}
 assert list(weights.values())==[plan['models']['original'],plan['models']['tuned']]
 files=list((pkg/'server').rglob('*.mjs'))+[model,ev/'selection.json',ev/'development.json']+list(old.iterdir())+[pkg/'repro'/f for f in ('build.py','frames.mjs','replay.mjs','trace.mjs','search.mjs')]
 hashes={f.relative_to(pkg).as_posix():sha(f) for f in sorted(files)}
 data={k:{'frames':sha(root/'cache'/(k+'.frames.gz')),'labels':sha(root/'cache'/(k+'.outcomes.json'))} for k in plan['split']['test']}
 settings=dict(revision=plan['revision'],test=data,hashes=hashes,baselines=weights,selection=sel['chosen'],validation=val,
 protocol='8 Hz source timeline, one state per controller, reset each round or after gaps. No future inputs. Strictly previous frame 1..8 ticks before each opponent kill. Count killer, either, 0.5/1 second earlier and uninterrupted holds, switches, shot lengths, short shots, return cuts and dead POV. Compare previous three trajectories on every tick. No refitting after test.',
 groups=['original','tuned','dual','adaptive'])
 with (ev/'runtime-lock.json').open('x',encoding='utf8') as out: json.dump(settings,out,indent=2)
 print('Locked',len(hashes),'files;',sha(ev/'runtime-lock.json'))
