"""Score two previous benchmarks and a periodic probability panel without training."""
from train import *
import pandas as pd
from sklearn.metrics import average_precision_score,roc_auc_score
conf={k:Path(v) for k,v in read(root/'local-paths.json').items()}
log=out/'evaluation';lock=read(log/'lock.json')
assert lock['sha256']==digest(out/'fusion.json') and lock['calibrationHash']==digest(log/'calibration.json')
assert all(digest(root/'cache'/(k+'.npz'))==v for k,v in lock['cache'].items())
model=read(out/'fusion.json')
cal=read(log/'calibration.json')
d=dataset('test')
prior=pd.read_csv(conf['bench']/'scores.csv',float_precision='round_trip')
# The static native test uses the archived JS parser features. Recover those exact features where
# the same tick also belongs to the Python periodic stream. Both time grids keep their original inputs.
def native_copy():
 with np.load(conf['data']/'native/test.npz',allow_pickle=False) as z:
  keys={(str(demo)[:-4],int(t)):i for i,(demo,t) in enumerate(zip(z['demo'],z['tick']))}
  f=np.nonzero(d['native'])[0]
  order=np.array([keys[d['demo'][i],int(d['tick'][i])] for i in f])
  a={key:val[f].copy() for key,val in d.items()}
  assert len(f)==len(order)==len(keys)==5599
  assert np.array_equal(z['alive'][order],a['alive']) and np.array_equal(z['y'][order],a['y'][:,:,1])
  archived=z['X'][order];match=np.all(archived==a['X'][:,:,18:38],axis=(1,2))
  dif=np.flatnonzero(~match)
  print('native frames needing original features:',len(dif))
  assert (a['period'][dif]>0).all()
  if len(dif):
   frames=[]
   for i in dif:
    x=a['X'][i]
    frames.append(dict(features=archived[i].ravel().tolist(),teamIds=z['team'][order[i]].tolist(),aliveMask=a['alive'][i].tolist(),legacy=[v[4:13].tolist() if v[3] else None for v in x],history=x[:,13:18].tolist()))
   file=root/'cache/native-replay.bin'
   subprocess.run(['node','encode.mjs',str(file)],input=json.dumps(frames,allow_nan=False).encode(),check=True)
   enc=np.fromfile(file,dtype='<f4').reshape(len(frames),10,104)
   assert np.array_equal(enc[:,:,0],a['alive'][dif])
   a['original'][dif]=enc[:,:,1]
   # Retain exact original forest outputs (the 8-D features used by JS were double precision).
   a['X'][dif,:,:2]=enc[:,:,2:4];a['X'][dif,:,18:]=enc[:,:,20:]
  assert np.array_equal(archived,a['X'][:,:,18:38])
  return a
def rows(a):
 i,j=np.nonzero(a['alive'])
 pred=predict(a,model['joint'])
 return pd.DataFrame(dict(demo=a['demo'][i]+'.dem',map=a['map'][i],tick=a['tick'][i],slot=j+1,
    period=a['period'][i],available=a['X'][i,j,3].astype(bool),y_event=a['y'][i,j,0],y_kill=a['y'][i,j,1],
    legacy=np.where(a['X'][i,j,3]>0,a['X'][i,j,2],np.nan),original=a['original'][i,j],tuned=a['X'][i,j,0],
    fusion_event=pred[i,j,0],fusion_kill=pred[i,j,1]))
def stats(df,y,model,p):
 groups=df.groupby(['demo','tick'],sort=False)
 ids=groups.ngroup().to_numpy(); slots=df.slot.values-1
 a=np.full((groups.ngroups,10),-np.inf)
 a[ids,slots]=p
 values=df['y_'+y].to_numpy()
 b=np.zeros_like(a);b[ids,slots]=values
 include=(groups.size().to_numpy()>=2)&(b.sum(axis=1)>0)
 idx=np.argsort(-a,axis=1,kind='stable')[include,:2]
 hits=b[include][np.arange(len(idx))[:,None],idx]
 return dict(model=model,frames=len(a),rankFrames=len(hits),samples=len(df),positive=int(values.sum()),hits=int(hits[:,0].sum()),top1=float(hits[:,0].mean()),top2=float(hits.max(axis=1).mean()),auc=float(roc_auc_score(values,p)),ap=float(average_precision_score(values,p)),
  brier=float(((p-values)**2).mean()),logLoss=float(ce(values,p)),meanProb=float(p.mean()),prevalence=float(values.mean()))
def model_scores(df,task,model,calibrate=False):
 if model=='fusion':return df['fusion_'+task].to_numpy(np.float64)
 p=df[model].to_numpy(np.float64)
 if not calibrate:return p
 x,y=cal[model][int(task=='kill')]
 p=np.clip(p,1e-6,1-1e-6)
 return expit(x*(np.log(p)-np.log1p(-p))+y)
def evaluate(panel,df,task,subset='common',calibrate=False):
 if subset=='common':df=df[df.available].copy()
 if panel in ('kill112','event192') and subset=='common':
  old=prior[(prior.task==panel)&prior.legacy.notna()].copy()
  merged=old.merge(df,on=['demo','map','slot','tick'],validate='one_to_one',suffixes=('_b',''))
  assert len(merged)==len(df)==len(old)
  assert np.array_equal(merged.y,merged['y_'+task])
  for k,k2 in [('legacy_b','legacy'),('original_b','original'),('candidate','tuned')]:
   assert np.allclose(merged[k],merged[k2],rtol=0,atol=1e-7),(panel,k,float(np.max(abs(merged[k]-merged[k2]))))
  # preserve full precision for exact legacy tie breaking in both earlier panels
  df=merged; df['legacy']=df['legacy_b']
 models=['legacy','original','tuned','fusion'] if subset=='common' else ['original','tuned','fusion']
 scores=[]
 for scope,group in [('all',[('all',df)]),('map',df.groupby('map')),('demo',df.groupby('demo'))]:
  for key,sub in group:
   for name in models:
    prob=model_scores(sub,task,name,calibrate)
    a=stats(sub,task,name,prob)
    if panel in ('kill112','event192') and subset=='common' and name!='fusion' and scope=='all':
     ref=read(conf['bench']/'results.json')[panel]['all']['candidate' if name=='tuned' else name]
     assert ref['top1']==a['hits'] and ref['top2']==round(a['top2']*a['rankFrames'])
    scores.append(dict(panel=panel,scope=scope,group=key,subset=subset,label=task,calibratedBaseline=calibrate,**a))
 return scores
if __name__=='__main__':
 import subprocess
 with threadpool_limits(limits=1):
  nat=rows(native_copy()); uni=rows({k:v[d['period']>0] for k,v in d.items()})
  assert len(nat)==41018
  assert (uni.fusion_event>=uni.fusion_kill).all()
  assert not uni[['fusion_event','fusion_kill']].isna().any().any()
  allscores=[]
  for panel,df,task in [('kill112',nat,'kill'),('event192',uni[uni.period==2],'event'),('uniform64',uni,'event'),('uniform64',uni,'kill')]:
   for subset in ['common','full']:
    allscores.extend(evaluate(panel,df,task,subset,panel=='uniform64'))
  top=[k for k in allscores if k['scope']=='all']
  print(pd.DataFrame(top)[['panel','subset','label','model','rankFrames','hits','top1','top2','auc','ap','brier','logLoss']].round(5).to_string(index=False))
  save(log/'results.json',top)
  pd.DataFrame(allscores).to_csv(log/'metrics.csv',index=False,lineterminator='\n')
  for tag,df in [('periodic',uni),('native',nat)]:
   cols=['demo','map','tick','slot','available','legacy','original','tuned','fusion_kill','fusion_event','y_kill']
   if tag=='periodic':cols+=['period','y_event']
   df[cols].to_csv(log/(tag+'-predictions.csv.gz'),compression={'method':'gzip','compresslevel':5,'mtime':0},float_format='%.10g',index=False,lineterminator='\n')
