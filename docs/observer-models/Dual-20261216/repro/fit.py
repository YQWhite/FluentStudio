"""Train a lightweight, conditional, two-horizon late fusion on frozen expert outputs.
The evaluation split is unavailable to fit(). Histograms are fitted to training frames only.
"""
from pathlib import Path
import numpy as np
from scipy.special import expit,logit
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.linear_model import LogisticRegression
from threadpoolctl import threadpool_limits
import json, hashlib, gzip, os, sys
DIR=Path(__file__).resolve().parent.parent
ROOT=DIR.parent
EV=DIR/'evaluation'
def read(f):return json.loads(Path(f).read_text(encoding='utf-8-sig'))
def sha(f):return hashlib.sha256(Path(f).read_bytes()).hexdigest()
def dump(p,v,flat=False):
 p.write_text(json.dumps(v,ensure_ascii=False,allow_nan=False,separators=(',',':') if flat else None,indent=None if flat else 2)+'\n',encoding='utf8')
plan=read(EV/'protocol.json')
def data(split):
 groups=[]
 for name in plan['split'][split]:
  p=ROOT/'cache'/(name+'.npz')
  assert sha(p)==plan['cache'][name],name
  with np.load(p,allow_pickle=False) as z:
   groups.append(dict(X=z['X'][:,:,:38].copy(),tick=z['tick'],rnd=z['rnd'],native=z['native'],period=z['period'],y=z['y'],alive=z['alive'].astype(bool),original=z['original'],demo=np.repeat(name,len(z['tick'])),map=np.repeat(z['map'],len(z['tick']))))
 d={k:np.concatenate([b[k] for b in groups]) for k in groups[0]}
 assert np.isfinite(d['X']).all() and np.all(d['y'][:,:,1]<=d['y'][:,:,0]) and np.all(d['y'][:,:,0]<=d['alive'])
 return d
def inputs(d):
 x=d['X']
 # The probability and the feature vector of the two models. Context uses the current frame only.
 def best_other(a):
  i=np.argmax(a,axis=1); v=np.partition(a,-2,axis=1)
  return np.where(np.arange(10)[None,:]==i[:,None],v[:,-2:-1],v[:,-1:])
 return np.concatenate([x[:,:,[0]],x[:,:,2:],best_other(x[:,:,0])[:,:,None],best_other(x[:,:,2])[:,:,None],d['alive'].sum(axis=1).astype('f4')[:,None,None]*np.ones((1,10,1),dtype='f4')],axis=2)
def scale(p,ab):
 return expit(ab[0]*logit(np.clip(p.astype(float),1e-6,1-1e-6))+ab[1])
def platt(p,y):
 x=logit(np.clip(p.astype(float),1e-6,1-1e-6))[:,None]
 a=LogisticRegression(C=10,max_iter=400,tol=1e-10).fit(x,y)
 assert a.coef_[0,0]>0
 return [float(a.coef_[0,0]), float(a.intercept_[0])]
def ce(y,p):
 p=np.clip(p,1e-10,1-1e-10)
 return float(-np.mean(np.where(y,np.log(p),np.log1p(-p))))
def serialize(est,n):
 trees=[]
 for row in est._predictors[:n]:
  nodes=row[0].nodes
  t=[]
  for a in nodes:
   if a['is_leaf']:t.append([float(a['value'])])
   else:t.append([int(a['feature_idx']),float(a['num_threshold']),int(a['left']),int(a['right'])])
  trees.append(t)
 return dict(bias=float(est._baseline_prediction[0,0]),trees=trees)
def apply(x,model):
 result=np.full(len(x),model['bias'],dtype=np.float64)
 for t in model['trees']:
  def sub(n,idx):
   a=t[n]
   if len(a)==1:result[idx]+=a[0];return
   yes=x[idx,a[0]]<=a[1]
   sub(a[2],idx[yes]);sub(a[3],idx[~yes])
  sub(0,np.arange(len(x)))
 return expit(result)
def fit():
 assert not (EV/'locked.json').exists(),'Use a fresh output to retrain'
 tr,va=map(data,['train','validation'])
 mask=lambda d:d['alive']&(d['period'][:,None]>0)
 train=mask(tr); valid=mask(va)
 X=inputs(tr)[train]; V=inputs(va)[valid]
 Y=tr['y'][train]; vy=va['y'][valid]
 assert X.shape[1]==40 and len(Y)==192536 and len(vy)==12187
 old=ROOT/'work/forest.json.gz'
 tuned=ROOT/'work/FluentStudio-20261216-112t.json'
 assert sha(old)==plan['models']['forestGz'] and sha(tuned)==plan['models']['tuned']
 forest=json.loads(gzip.decompress(old.read_bytes()))
 src=read(tuned)
 assert len(forest['trees'])==120
 calib={}
 for subset,ix in [('live',train),('common',train&(tr['X'][:,:,3]>0))]:
  calib[subset]={}
  for name,p in [('legacy',tr['X'][:,:,2]),('original',tr['original']),('tuned',tr['X'][:,:,0])]:
   if name=='legacy' and subset=='live':continue
   calib[subset][name]=[platt(p[ix],tr['y'][:,:,target][ix]) for target in [0,1]]
 dump(EV/'baseline-calibration.json',calib)
 names=['fluentTuned','yuzibeiForest','eligible','legacyRule']+forest['features']+['recentDealt','recentReceived','recentKill','dealtToAlive','receivedFromAlive']+src['feature_names']+['otherFluent','otherForest','aliveCount']
 assert len(names)==X.shape[1]
 history=[];chosen=[];gates=[]
 for h,label in enumerate(['engagement','kill']):
  best=1e12; selected=None
  # The same fixed grid is used for both horizons. Select the earliest minimum on exact ties.
  for leaves in (9,17):
   learner=HistGradientBoostingClassifier(max_iter=240,max_leaf_nodes=leaves,learning_rate=.065,l2_regularization=2.,min_samples_leaf=90,random_state=2412,early_stopping=False,max_bins=127,max_depth=6)
   learner.fit(X,Y[:,h])
   for epoch,p in enumerate(learner.staged_predict_proba(V),1):
    if epoch%10!=0:continue
    loss=ce(vy[:,h],p[:,1])
    entry=dict(target=label,leaves=leaves,iteration=epoch,validationLogLoss=loss)
    history.append(entry)
    if (loss,leaves,epoch)<(best,999,999) and loss<best:
     best=loss;selected=entry;gate=serialize(learner,epoch);exact=p[:,1].copy()
   print(label,leaves,'validation best',selected,flush=True)
  check=apply(V,gate);assert np.max(np.abs(exact-check))<1e-11
  chosen.append(selected);gates.append(gate)
  counts={k:0 for k in range(X.shape[1])}
  for tree in gate['trees']:
   for node in tree:
    if len(node)==4:counts[node[0]]+=1
  assert counts[0]>0 and counts[1]>0
  selected['fluentSplits']=counts[0];selected['forestSplits']=counts[1]
 # Base calibration reverses the calibrated kill score into the native strategy confidence scale.
 dual=dict(version=1,schema='yuzi-fluent-late-v1',names=names,windows={'engagement':192,'kill':112},tickrate=64,forest=forest,engagement=gates[0],kill=gates[1],nativeScale=calib['live']['tuned'][1],base=plan['models']['tuned'],source=plan['models']['forestGz'])
 # Retain original transformer weights. No path, player identifier, or demo names in the exported checkpoint.
 src['metadata']=dict(name='YuziCup × FluentStudio · Dual 112/192',trained_at='2026-12-16',samples=int(np.sum(tr['period']>0)),training_backend='dual-late-v1',demos=[],history=[])
 src['yuzibeiDual']=dual
 dest=DIR/'observer-assets/models/checkpoints/yuzi_dual_112_192.json'
 dump(dest,src,True)
 assert dest.stat().st_size<8*1024**2
 dump(EV/'validation-history.json',history)
 dump(EV/'locked.json',dict(checkpointSha256=sha(dest),selection=chosen,trainFrames=int((tr['period']>0).sum()),trainAlive=len(Y),trainPositive=Y.sum(axis=0).tolist(),validationAlive=len(vy),validationPositive=vy.sum(axis=0).tolist(),protocolSha256=sha(EV/'protocol.json'),calibrationSha256=sha(EV/'baseline-calibration.json'),trainingCode=sha(Path(__file__))))
 print('locked',sha(dest),dest.stat().st_size,flush=True)
if __name__=='__main__':
 with threadpool_limits(limits=4):fit()
