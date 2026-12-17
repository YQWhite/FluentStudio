"""Standalone audit and paired sensitivity checks using the standard library only."""
from pathlib import Path
from collections import Counter,defaultdict
import gzip,csv,json,hashlib,math,statistics,sys,itertools
if not __debug__:raise SystemExit('Please omit the -O flag for verification')
pkg=Path(__file__).resolve().parents[1];ev=pkg/'evaluation'
def read(file):return json.loads(file.read_text('utf-8-sig'))
def digest(file):return hashlib.sha256(file.read_bytes()).hexdigest()
def rows(p):
 op=gzip.open if p.suffix=='.gz' else open
 with op(p,'rt',encoding='utf8',newline='') as f:yield from csv.DictReader(f)
def export(file,rec):
 with file.open('w',encoding='utf8',newline='') as f:
  w=csv.DictWriter(f,fieldnames=list(rec[0]),lineterminator='\n');w.writeheader();w.writerows(rec)
def check(a,b):assert math.isclose(a,b,abs_tol=.000001),(a,b)
def verify():
 lock=read(ev/'runtime-lock.json')
 for f,h in lock['hashes'].items():assert digest(pkg/f)==h,f
 if (pkg/'SHA256SUMS.txt').exists():
  for s in (pkg/'SHA256SUMS.txt').read_text('utf8').splitlines():
   h,r=s.split('  ',1); f=(pkg/r).resolve(); assert pkg in f.parents and digest(f)==h,r
 models=lock['groups'];demos=list(lock['test']);summary=read(ev/'summary.json')
 S={(r['scope'],r['model']):r for r in rows(ev/'comparison.csv')}
 frames={};cuts=defaultdict(list);counts=defaultdict(Counter);seg=defaultdict(int)
 baseline=rows(ev/'previous/timeline.csv.gz');changes=rows(ev/'switches.csv')
 locations=defaultdict(list);last={};previous={};start={};playerChecks=0
 for r in rows(ev/'timeline.csv.gz'):
  old=next(baseline)
  assert all(r[k]==old[k] for k in old)
  d=r['demo'];t=int(r['tick']);mask=int(r['aliveMask']);reset=bool(int(r['reset']))
  assert (d,t) not in frames and d in demos
  playerChecks+=mask.bit_count()
  if reset:seg[d]+=1
  else:assert (d,t-8) in frames and frames[d,t-8][0]==seg[d]
  assert int(r['segment'])==seg[d]
  pov=[int(r[m]) for m in models]
  frames[d,t]=(seg[d],pov,mask)
  for j,m in enumerate(models):
   c=counts[d,m];v=pov[j]
   assert 1<=v<=10
   c.update(frames=1,segments=int(reset),deadFrames=int((mask>>(v-1))&1==0))
   if reset:
    start[m]=t;previous[m]=None;last[m]=v
   elif last[m]!=v:
    action=next(changes);duration=(t-start[m])*1000/64
    assert d==action['demo'] and t==int(action['tick']) and m==action['model'] and action['reason']==r[m+'Reason']
    assert (last[m],v,duration)==(int(action['fromSlot']),int(action['toSlot']),float(action['priorMs']))
    returning=previous[m]==v and duration<=3000
    assert int(action['returnWithin3s'])==returning
    cuts[m].append(duration);c.update(cuts=1,shortOne=int(duration<1000),short=int(duration<1500),returns=int(returning))
    previous[m],last[m],start[m]=last[m],v,t
   locations[d,t].append(t-start[m])
 assert next(baseline,None) is None and next(changes,None) is None
 assert playerChecks==summary['totals']['matchedScores']
 print('Locked files match. Three prior camera paths match on all',len(frames),'frames. Live slot comparisons:',playerChecks)
 ref=rows(ev/'previous/kills.csv')
 horizon=defaultdict(Counter)
 byEvent={}; gains=defaultdict(Counter)
 for i,r in enumerate(rows(ev/'kills.csv')):
  old=next(ref); d=r['demo'];t=int(r['preTick']);a=int(r['attacker']);b=int(r['victim'])
  for k in ['demo','round','map','preTick','killTick','attacker','victim',*models[:3]]:assert old[k]==r[k]
  assert 0<int(r['killTick'])-t<=8 and a!=b
  group,cams,mask=frames[d,t]
  assert all(mask&(1<<(x-1)) for x in (a,b))
  byEvent[i]={}
  for j,m in enumerate(models):
   v=cams[j];c=counts[d,m]; hit=v==a; inPair=v in (a,b)
   assert int(r[m])==v and float(r[m+'_ageMs'])==locations[d,t][j]*1000/64
   dead=int((mask>>(v-1))&1==0);assert int(r[m+'_dead'])==dead
   c.update(kills=1,killer=hit,either=inPair,victimOnly=v==b,lateOnly=hit and locations[d,t][j]<16,dead=dead)
   follow=True;result={'killer':hit,'either':inPair}
   for k in range(25):
    key=(d,t-k*8)
    if key not in frames or frames[key][0]!=group:break
    now=frames[key][1][j];follow=follow and now==a
    horizon[m,k].update(count=1,hit=now==a,any=now in (a,b),hold=follow)
    if k in (2,4,8,12):
     field={2:'last250',4:'earlyHalf',8:'early',12:'early1500'}[k]
     assert int(r[m+'_'+field])==now
     c[field]+=now==a;result[field]=now==a
     if k==8 and m!='adaptive':assert int(old[m+'Early'])==now
     if k==12:c['n1500']+=1
     if k>=4:
      hold={4:'stayHalf',8:'stay',12:'stay1500'}[k]
      c[hold]+=follow;result[hold]=follow
   byEvent[i][m]=result
  for m in models[:-1]:
   for met in byEvent[i]['adaptive']:
    new=byEvent[i]['adaptive'][met];prior=byEvent[i][m][met]
    gains[m,met].update(onlyNew=new and not prior,onlyOld=prior and not new)
 assert next(ref,None) is None
 assert len(byEvent)==summary['totals']['kills']
 curves=[];timings=read(ev/'timing.json')
 for j,m in enumerate(models):
  combined=Counter()
  for d in demos:
   c=counts[d,m];combined.update(c)
   for field,v in c.items():assert int(S[d,m][field])==v,(d,m,field,v)
   assert sum(p['frames'] for p in timings if p['name']==d)==c['frames']
   check(sum(p['elapsed'][j] for p in timings if p['name']==d),float(S[d,m]['totalMs']))
  r=summary['models'][m]
  for field,v in combined.items():assert v==r[field]==int(S['All',m][field]),(m,field)
  check(r['cutsPerMin'],combined['cuts']*480/(combined['frames']-combined['segments']))
  for field in ('killer','either','early','earlyHalf','stay','stayHalf','dead','last250','lateOnly','victimOnly','early1500','stay1500'):
   check(100*combined[field]/combined['kills'],r[field+'Pct'])
  for k in range(25):
   rec=horizon[m,k]
   curves.append(dict(model=m,leadMs=k*125,n=rec['count'],killer=rec['hit'],either=rec['any'],continuous=rec['hold']))
  print(m,combined['killer'],'killer,',combined['early'],'one second earlier,',combined['stay'],'uninterrupted second,',combined['short'],'short shots, median completed shot ms',statistics.median(cuts[m]))
 # Exact enumeration of multinomial weights for all 7^7 paired, per-recording resamples.
 n=len(demos);multi=[]
 for draw in itertools.combinations_with_replacement(range(n),n):
  draws=Counter(draw)
  multi.append((draw,math.factorial(n)//math.prod(math.factorial(q) for q in draws.values())))
 assert sum(w for _,w in multi)==n**n
 paired=[]
 for m in models[:-1]:
  for field in ('killer','either','earlyHalf','early','stayHalf','stay','early1500','stay1500'):
   den=[counts[d,m]['kills'] for d in demos]
   diff=[counts[d,'adaptive'][field]-counts[d,m][field] for d in demos]
   assert sum(diff)==gains[m,field]['onlyNew']-gains[m,field]['onlyOld']
   def rate(seq):return 100*sum(diff[k] for k in seq)/sum(den[k] for k in seq)
   loo=[rate([j for j in range(n) if j!=i]) for i in range(n)]
   z=sorted((rate(a),b) for a,b in multi)
   def percentile(q):
    acc=0
    for v,w in z:
     acc+=w
     if acc>=q*n**n:return v
   p=dict(baseline=m,metric=field,**gains[m,field],gain=sum(diff),deltaPP=rate(range(n)),low=percentile(.025),high=percentile(.975),
          minLOO=min(loo),maxLOO=max(loo),better=sum(x>0 for x in diff),same=diff.count(0))
   paired.append(p)
   if field in ['killer','early','stay','either','stay1500']:
    print('%-9s %-10s %+6.2f pp [%+.2f, %+.2f], better on %d/%d recordings'%(m,field,p['deltaPP'],p['low'],p['high'],p['better'],n))
 for name,rec in [('paired.csv',paired),('lead.csv',curves)]:
  if '--generate' in sys.argv:
   assert not (ev/name).exists()
   export(ev/name,rec)
  else:assert list(rows(ev/name))==[{k:str(x) for k,x in r.items()} for r in rec]
 print('OK')
if __name__=='__main__':verify()
