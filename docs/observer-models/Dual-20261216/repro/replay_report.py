from fit import ROOT,DIR,EV,sha,read,dump
import pandas as pd,numpy as np, re, json, math
def replay():
 d=read(EV/'runtime-lock.json')
 for f,h in d['hashes'].items():assert sha(DIR/f)==h
 names=['original','tuned','dual']
 rows=[];pairs=[];frames=[]
 for demo in d['tests']:
  p=read(ROOT/'cache'/(demo+'.outcomes.json'))
  df=pd.read_csv(ROOT/'work'/(demo+'.timeline.csv'))
  assert p['split']=='test' and len(df)==p['frames']
  assert (df.tick.diff().dropna()>0).all() and not df.tick.duplicated().any()
  assert df[names].ge(1).all().all() and df[names].le(10).all().all()
  assert df.reset.iat[0] and np.all(df['reset'].values[1:]|((df.tick.diff()==8)&(df['round'].diff()==0)).values[1:])
  df['segment']=df.reset.cumsum()
  timeline=df.set_index('tick')
  events=[]
  for rnd,t,kill,a,v in p['events']:
   z=timeline.loc[t]
   assert z['round']==rnd and 0<kill-t<=8
   early=t-64
   ahead=early in timeline.index and timeline.loc[early,'segment']==z.segment
   e=dict(demo=demo,map=p['map'],round=rnd,preTick=t,killTick=kill,attacker=int(a),victim=int(v),early=int(ahead))
   for name in names:
    e[name]=int(z[name])
    e[name+'Early']=int(timeline.loc[early,name]) if ahead else 0
   events.append(e)
  assert len(events)>0
  pairs.extend(events);ev=pd.DataFrame(events)
  df.insert(0,'demo',demo);frames.append(df)
  timing=(ROOT/'work'/(demo+'.log')).read_text().strip().splitlines()[-1]
  assert 'frames OK' in timing
  times=list(map(float,re.findall(r"'(\d+\.\d+)'",timing)))
  assert len(times)==3
  for name,ms in zip(names,times):
   changes=int(((df[name]!=df[name].shift(1))&df.reset.eq(0)).sum())
   rows.append(dict(demo=demo,map=p['map'],model=name,rounds=p['rounds'],frames=len(df),excludedFrames=p['excludedFrames'],segments=int(df.reset.sum()),liveKills=p['liveKills'],kills=len(ev),unavailable=p['liveKills']-len(ev),onKiller=int((ev[name]==ev.attacker).sum()),either=int(((ev[name]==ev.attacker)|(ev[name]==ev.victim)).sum()),earlyN=int(ev.early.sum()),earlyKiller=int((ev[name+'Early']==ev.attacker).sum()),switches=changes,totalMs=ms*len(df)))
 raw=pd.DataFrame(rows)
 full=raw.groupby('model',as_index=False).sum(numeric_only=True)
 full['demo']='Total';full['map']='all'
 table=pd.concat([full,raw],ignore_index=True)
 table['killerRate']=table.onKiller/table.kills
 table['eitherRate']=table.either/table.kills
 table['earlyRate']=table.earlyKiller/table.earlyN
 table['switchesPerMin']=table.switches*480/(table.frames-table.segments)
 table['msPerFrame']=table.totalMs/table.frames
 table.to_csv(EV/'replay.csv',index=False,lineterminator='\n')
 pd.DataFrame(pairs).to_csv(EV/'kills.csv',index=False,lineterminator='\n')
 pd.concat(frames,ignore_index=True).to_csv(EV/'timeline.csv.gz',index=False,lineterminator='\n',compression={'method':'gzip','mtime':0})
 summary=table[table.demo=='Total'].set_index('model').to_dict(orient='index')
 for ref in names[:2]:
  events=pd.DataFrame(pairs);a=(events[ref]==events.attacker);b=(events.dual==events.attacker)
  summary[ref]['onlyDual']=int((b&~a).sum());summary[ref]['onlyBaseline']=int((~b&a).sum())
  loo=[float((b[i].mean()-a[i].mean())*100) for n in d['tests'] if (i:=events.demo!=n).any()]
  summary[ref]['loo']=[min(loo),max(loo)]
 dump(EV/'replay.json',summary)
 print(table.head(3).T.to_string())
 print(table.pivot(index='demo',columns='model',values='onKiller').to_string())
if __name__=='__main__':replay()
