"""Join each completed segment against the frozen baseline and outcomes only after inference."""
from pathlib import Path
from collections import Counter,defaultdict
import csv,json,gzip,hashlib,io,math,statistics,sys
if not __debug__:raise SystemExit('Assertions are required. Do not use -O.')
pkg=Path(__file__).resolve().parents[1]
root=pkg.parent; work=root/'work';cache=root/'cache';ev=pkg/'evaluation';old=ev/'previous'
def read(f):return json.loads(f.read_text('utf-8-sig'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
lock=read(ev/'runtime-lock.json')
models=lock['groups']
def write(p,x):p.write_text(json.dumps(x,indent=2,ensure_ascii=False)+'\n',encoding='utf8')
def csvfile(p,x):
 with p.open('w',newline='',encoding='utf8') as stream:
  w=csv.DictWriter(stream,fieldnames=list(x[0]),lineterminator='\n');w.writeheader();w.writerows(x)
def add(target,source):
 for k,v in source.items():target[k]+=v
def make_stats(group,model,c):
 s=dict(scope=group,model=model,**c)
 for k in ['killer','either','earlyHalf','early','stayHalf','stay','dead','last250','lateOnly','victimOnly']:
  s[k+'Pct']=round(100*c[k]/c['kills'],6)
 s['early1500Pct']=round(100*c['early1500']/c['n1500'],6)
 s['stay1500Pct']=round(100*c['stay1500']/c['n1500'],6)
 s['cutsPerMin']=round(c['cuts']*480/(c['frames']-c['segments']),6)
 s['meanMs']=round(c['totalMs']/c['frames'],6)
 s['shortPct']=round(100*c['short']/c['cuts'],5)
 s['deadFramePct']=round(100*c['deadFrames']/c['frames'],5)
 s['returnPct']=round(100*c['returns']/c['cuts'],5)
 return s
def main():
 for rel,h in lock['hashes'].items():assert sha(pkg/rel)==h,rel
 oldframes=csv.DictReader(gzip.open(old/'timeline.csv.gz','rt',encoding='utf8'))
 oldkills=csv.DictReader((old/'kills.csv').open(encoding='utf8'))
 outrows=[];timings=[];actions=[];events=[];game_stats={}
 full={m:Counter() for m in models}
 totals=Counter()
 timeline=io.StringIO(newline='');writer=None
 for demo,meta in lock['test'].items():
  key=cache/(demo+'.outcomes.json')
  assert sha(key)==meta['labels']
  info=read(key)
  assert info['split']=='test'
  n=3 if demo=='demo17' else 1
  frames=[];times=[0.]*len(models);checked=0
  for i in range(n):
   file=work/(demo+'.part'+str(i))
   stats=read(Path(str(file)+'.json'))
   assert stats['part']==i and stats['name']==demo and stats['parts']==n
   with Path(str(file)+'.csv').open(encoding='utf8') as stream:data=list(csv.DictReader(stream))
   assert stats['frames']==len(data) and all((int(r['segment'])-1)%n==i for r in data)
   checked+=stats['validated'];times=[a+b for a,b in zip(times,stats['elapsed'])]
   timings.append(stats);frames.extend(data)
  frames.sort(key=lambda r:int(r['tick']))
  assert len(frames)==info['frames']
  assert sum(int(r['aliveMask']).bit_count() for r in frames)==checked
  totals.update(frames=len(frames),matchedScores=checked,rounds=info['rounds'],excludedFrames=info['excludedFrames'],
    kills=len(info['events']),liveKills=info['liveKills'])
  idx={};start={};previous={};last={};reasons={};seg=0
  per={m:Counter() for m in models}
  for j,m in enumerate(models):per[m].update(frames=len(frames),totalMs=times[j])
  for r in frames:
   pre=next(oldframes)
   t=int(r['tick']);reset=int(r['reset']);assert t not in idx
   if reset:seg+=1
   else:assert t-8 in idx and frames[idx[t-8]]['round']==r['round']
   assert seg==int(r['segment'])
   idx[t]=len(idx)
   assert pre['demo']==demo and all(r[k]==pre[k] for k in ('tick','reset','round','segment',*models[:3]))
   row={'demo':demo,'map':info['map'],**r}
   if writer is None:
    writer=csv.DictWriter(timeline,fieldnames=list(row.keys()),lineterminator='\n');writer.writeheader()
   writer.writerow(row)
   for m in models:
    who=int(r[m]);c=per[m];reason=r[m+'Reason']
    assert 1<=who<=10
    if reset:
     c['segments']+=1;start[m]=t;previous[m]=who;last[m]=None;reasons[m]=reason
    elif previous[m]!=who:
     length=t-start[m];recent=last[m]==who and length<=192
     c.update(cuts=1,short=int(length<96),shortOne=int(length<64),returns=int(recent))
     actions.append(dict(demo=demo,map=info['map'],round=r['round'],tick=t,model=m,
      fromSlot=previous[m],toSlot=who,reason=reason,priorMs=length*1000/64,returnWithin3s=int(recent)))
     start[m]=t;last[m]=previous[m];previous[m]=who;reasons[m]=reason
    c['deadFrames']+=int(not int(r['aliveMask'])&(1<<(who-1)))
    r[m+'Age']=t-start[m];r[m+'Open']=reasons[m]
  totals.update(segments=seg)
  for rnd,t,kill,att,vic in info['events']:
   oldrow=next(oldkills)
   assert int(oldrow['early'])==1 and oldrow['demo']==demo
   a=int(att);b=int(vic)
   assert [int(oldrow[j]) for j in ['round','preTick','killTick','attacker','victim']]==[rnd,t,kill,a,b]
   r=frames[idx[t]];assert a!=b and int(r['round'])==rnd and 0<kill-t<=8
   event=dict(demo=demo,map=info['map'],round=rnd,preTick=t,killTick=kill,attacker=a,victim=b)
   for col,lag in [('last250',16),('earlyHalf',32),('early',64),('early1500',96)]:
    valid=t-lag in idx and frames[idx[t-lag]]['segment']==r['segment']
    assert lag>64 or valid
    for m in models:
     prior=int(frames[idx[t-lag]][m]) if valid else 0
     event[m+'_'+col]=prior
     per[m][col]+=int(prior==a)
     if lag==96:per[m]['n1500']+=int(valid)
   for m in models:
    who=int(r[m]);age=r[m+'Age'];match=who==a
    if m!='adaptive':assert int(oldrow[m])==who and int(oldrow[m+'Early'])==event[m+'_early']
    dead=int(not int(r['aliveMask'])&(1<<(who-1)))
    c=per[m]
    c.update(kills=1,killer=int(match),either=int(who in (a,b)),victimOnly=int(who==b),dead=dead,
      stayHalf=int(match and age>=32),stay=int(match and age>=64),stay1500=int(match and age>=96),
      lateOnly=int(match and age<16))
    event.update({m:who,m+'_ageMs':age*1000/64,m+'_reason':r[m+'Reason'],m+'_enter':r[m+'Open'],m+'_dead':dead})
   events.append(event)
  game_stats[demo]=dict(map=info['map'],liveKills=info['liveKills'],frames=len(frames),scores=checked,segments=seg)
  for m in models:
   rec=make_stats(demo,m,per[m]); rec['map']=info['map'];outrows.append(rec)
   add(full[m],per[m])
  print(demo,info['map'],len(info['events']),*[per[m]['killer'] for m in models])
 assert next(oldframes,None) is None and next(oldkills,None) is None
 base=read(old/'replay.json')
 for m in models[:3]:
  c=full[m];s=base[m]
  assert (c['killer'],c['either'],c['early'],c['cuts'])==(s['onKiller'],s['either'],s['earlyKiller'],s['switches'])
 summary={m:make_stats('All',m,full[m]) for m in models}
 for m in models:summary[m]['map']='all'
 assert totals['frames']==111218 and totals['kills']==1211 and totals['segments']==176
 print('verified',dict(totals))
 for m in models:
  print(m,{k:summary[m][k] for k in ['killer','either','earlyHalf','early','stayHalf','stay','dead','cuts','short','returns','cutsPerMin','meanMs']})
 csvfile(ev/'comparison.csv',list(summary.values())+outrows)
 csvfile(ev/'switches.csv',actions);csvfile(ev/'kills.csv',events)
 (ev/'timeline.csv.gz').write_bytes(gzip.compress(timeline.getvalue().encode(),compresslevel=7,mtime=0))
 write(ev/'summary.json',dict(totals=totals,demos=game_stats,models=summary))
 write(ev/'timing.json',timings)
if __name__=='__main__':main()
