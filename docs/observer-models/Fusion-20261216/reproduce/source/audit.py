from train import *
import subprocess, pandas as pd
ev=out/'evaluation'
conf={k:Path(v) for k,v in read(root/'local-paths.json').items()}
info={m['key']:m for m in read(conf['save']/'native-sources.json')}
demo='demo19';tick=10890
q=json.loads(subprocess.check_output([os.sys.executable,'-B','deliver/demo.py',info[demo]['files'][0],str(tick)]))
rows=q['predictions']
d=pd.read_csv(ev/'periodic-predictions.csv.gz')
sub=d[(d.demo==demo+'.dem')&(d.tick==tick)].sort_values('slot')
assert sub.slot.tolist()==[r['slot'] for r in rows if r['alive']]
assert sum(not r['alive'] for r in rows)==4
assert all(r['pEngage']==r['pKill']==0 for r in rows if not r['alive'])
assert np.allclose(sub[['fusion_event','fusion_kill']].to_numpy(),[[r['pEngage'],r['pKill']] for r in rows if r['alive']],atol=1e-6,rtol=0)
save(ev/'mask-check.json',dict(demo=demo,tick=tick,alive=len(sub),masked=10-len(sub),deadScoresAreZero=True,liveMatchEvaluation=True))
def paired(df,task,opponent):
 df=df.loc[df.available].reset_index(drop=True)
 assert not df.duplicated(['demo','tick','slot']).any()
 g=df.groupby(['demo','tick'])
 count=g.size();n=g['y_'+task].sum()
 valid=(count>=2)&(n>0)
 def choose(name):return df.sort_values(['demo','tick',name,'slot'],ascending=[True,True,False,True]).groupby(['demo','tick'])['y_'+task].first()[valid]
 new=choose('fusion_'+task);old=choose(opponent)
 diff=new-old
 return dict(count=len(new),hits=int(new.sum()),baseline=opponent,baselineHits=int(old.sum()),gained=int((diff>0).sum()),lost=int((diff<0).sum()),deltaPoints=float(diff.mean()*100),dropOneDemo={k:float(diff.drop(index=k,level=0).mean()*100) for k in df.demo.unique()})
gains=dict(kill=paired(pd.read_csv(ev/'native-predictions.csv.gz'),'kill','tuned'),event=paired(d[d.period==2],'event','legacy'))
print(gains)
assert gains['kill']['hits']==2674 and gains['event']['hits']==1016
save(ev/'paired.json',gains)
# Reliability by score on the fixed, non-event-conditioned sample.
cal=read(ev/'calibration.json')
from scipy.special import expit
reliability=[]
for task in ['event','kill']:
 for name in ['legacy','original','tuned','fusion']:
  u=d.loc[d.available]
  if name=='fusion':p=u['fusion_'+task].to_numpy()
  else:
   slope,intercept=cal[name][task=='kill']
   raw=np.clip(u[name].to_numpy(),1e-6,1-1e-6)
   p=expit(slope*(np.log(raw)-np.log1p(-raw))+intercept)
  y=u['y_'+task].to_numpy()
  bins=[0,.01,.025,.05,.1,.2,.4,.6,.8,1.000001]
  for lo,hi in zip(bins,bins[1:]):
   use=(p>=lo)&(p<hi)
   if not use.any():continue
   reliability.append(dict(task=task,model=name,low=lo,high=min(hi,1),count=int(use.sum()),score=float(p[use].mean()),rate=float(y[use].mean())))
pd.DataFrame(reliability).to_csv(ev/'calibration-bins.csv',index=False,lineterminator='\n')
print('mask validation',len(sub))
