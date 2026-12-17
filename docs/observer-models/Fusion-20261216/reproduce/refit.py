"""Frozen expert features + multi-task neural heads. Training reads train and validation only."""
from pathlib import Path
import os, json, hashlib
import numpy as np
from scipy.special import expit
from sklearn.linear_model import LogisticRegression
from threadpoolctl import threadpool_limits
root=Path(__file__).resolve().parent
import argparse,sys
parser=argparse.ArgumentParser(description='Refit on the prepared 22 local recordings, into a new folder')
parser.add_argument('data',type=Path,help='Extracted FusionMatrices folder with cache/ and plan.json')
parser.add_argument('destination',type=Path,help='New output path')
args=parser.parse_args()
root=args.data.resolve()
out=args.destination.resolve()
out.mkdir(parents=True,exist_ok=False)
(out/'evaluation').mkdir()
(out/'evaluation/plan.json').write_bytes((root/'plan.json').read_bytes())
def read(f):return json.loads(f.read_text(encoding='utf8'))
def digest(f):return hashlib.sha256(f.read_bytes()).hexdigest()
def save(p,v):p.write_text(json.dumps(v,allow_nan=False,ensure_ascii=False,separators=(',',':'))+'\n',encoding='utf8')
plan=read(out/'evaluation/plan.json')
def dataset(split):
 if split not in ('train','validation'):raise ValueError('Holdout must stay separate')
 blocks=[]
 for k in plan['splits'][split]:
  with np.load(root/'cache'/(k+'.npz'),allow_pickle=False) as f:
   b={v:f[v] for v in f.files if v!='map'}
   b.update(demo=np.repeat(k,len(b['tick'])),map=np.repeat(f['map'],len(b['tick'])))
   blocks.append(b)
 d={k:np.concatenate([b[k] for b in blocks]) for k in blocks[0]}
 assert d['X'].shape[1:]==(10,102)
 assert np.all(d['y'][:,:,1]<=d['y'][:,:,0]) and np.all(d['y'][:,:,0]<=d['alive'])
 assert np.isfinite(d['X']).all()
 return d
def ce(y,p):
 p=np.clip(p.astype(np.float64),1e-8,1.-1e-8)
 return -np.mean(y*np.log(p)+(1.-y)*np.log1p(-p),axis=0)
def activation(x):return np.where(x>0,x,x*.10)
def forward(x,w):
 a=activation(x@w[0]+w[1])
 b=activation(a@w[2]+w[3])
 logits=b@w[4]+w[5]+x@w[6]
 c=expit(logits)
 probs=np.column_stack((c[:,0],c[:,0]*c[:,1]))
 return a,b,c,probs
def backward(x,w,a,b,d):
 g4=b.T@d;g5=d.sum(axis=0);g6=x.T@d
 db=(d@w[4].T)*np.where(b>0,np.float32(1),np.float32(.1))
 g2=a.T@db;g3=db.sum(axis=0)
 da=(db@w[2].T)*np.where(a>0,np.float32(1),np.float32(.1))
 return [x.T@da,da.sum(axis=0),g2,g3,g4,g5,g6]
def normalize(x,mean,std):return np.clip((x-mean)/std,-7.,7.).astype(np.float32)
def predict(d,m):
 mask=d['alive'].astype(bool)
 x=normalize(d['X'][mask],np.asarray(m['mean'],dtype='f4'),np.asarray(m['std'],dtype='f4'))
 ps=np.zeros((len(x),2),dtype=np.float64)
 for member in m['members']:
  w=[np.asarray(t,dtype=np.float32) for t in member['params']]
  for k in range(0,len(x),8192):
   ps[k:k+8192]+=forward(x[k:k+8192],w)[3]/len(m['members'])
 res=np.zeros((*mask.shape,2),dtype=np.float64)
 res[mask]=ps
 assert np.isfinite(res).all() and (res[:,:,1]<=res[:,:,0]).all() and (res>=0).all() and (res<=1).all()
 return res
def fit_one(split,sets,cfg):
 x,y,xv,yv,rx,ry,alive=sets;seed=cfg['seed'];reg=cfg['rank'];dim=cfg['hidden']
 rng=np.random.default_rng(seed)
 def init(a,b,f=1.):return rng.normal(0,f*np.sqrt(2./a),(a,b)).astype('f4')
 def z(n):return np.zeros(n,dtype='f4')
 base=y.mean(0,dtype=np.float64)
 coef=np.array([base[0],base[1]/base[0]])
 bias=np.log(coef/(1-coef)).astype('f4')
 w=[init(x.shape[1],dim),z(dim),init(dim,24),z(24),init(24,2,.1),bias,z((x.shape[1],2))]
 u=[np.zeros_like(a) for a in w];v=[np.zeros_like(a) for a in w]
 epochs=18;batch=768
 best=None;trace=[];step=0
 entropy=ce(yv,np.broadcast_to(yv.mean(0),(len(yv),2)))
 for epoch in range(1,epochs+1):
  order=rng.permutation(len(x));ro=rng.permutation(len(rx))
  for ib,offset in enumerate(range(0,len(x),batch)):
   ii=order[offset:offset+batch];xb=x[ii];yb=y[ii]
   a,b,c,p=forward(xb,w)
   # Joint likelihood of engagement + conditional kill, with a second marginal kill term.
   dz=np.column_stack((c[:,0]-yb[:,0],c[:,1]*yb[:,0]-yb[:,1]))
   dz+=1.35*((p[:,1]-yb[:,1])/np.maximum(1.-p[:,1],1e-6))[:,None]*(1.-c)
   grads=backward(xb,w,a,b,dz/len(ii))
   if reg:
    jj=ro[(np.arange(32)+ib*32)%len(ro)]
    xx=rx[jj].reshape(-1,x.shape[1]);ax,bx,cx,px=forward(xx,w)
    pr=np.clip(px[:,1].reshape(-1,10),1e-7,1-1e-7)
    # Listwise next-kill ranking on the original positive frames. No sampling flags in the inputs.
    logits=np.where(alive[jj],np.log(pr)-np.log1p(-pr),-1e5)
    sm=np.exp(logits-logits.max(axis=1,keepdims=True));sm/=sm.sum(axis=1,keepdims=True)
    delta=((sm-ry[jj])/(1-pr)).reshape(-1,1)*(1.-cx)*(reg/len(jj))
    grad2=backward(xx,w,ax,bx,delta)
    for g,h in zip(grads,grad2):g+=h
   step+=1
   lr=.00017+.00133*(1+np.cos(np.pi*(epoch-1)/epochs))/2
   for i,g in enumerate(grads):
    np.clip(g,-1,1,out=g)
    u[i]*=.9;u[i]+=.1*g
    v[i]*=.999;v[i]+=.001*g*g
    if i in (0,2,4,6):w[i]*=(1-lr*.015)
    w[i]-=(lr/(1.-.9**step))*u[i]/(np.sqrt(v[i]/(1.-.999**step))+1e-8)
  losses=ce(yv,forward(xv,w)[3])
  objective=float((losses/entropy).mean())
  trace.append(dict(epoch=epoch,engagementLogLoss=float(losses[0]),killLogLoss=float(losses[1]),validationObjective=objective))
  if best is None or objective<best['validationObjective']:
   best={**trace[-1],**cfg,'params':[t.tolist() for t in w]}
  if epoch in (1,6,12,18):print('seed',seed,'epoch',epoch,'val BCE',losses.round(6),'best',best['epoch'],flush=True)
 save(out/'evaluation'/('history-'+str(seed)+'.json'),trace)
 return best
def train():
 tr=dataset('train');va=dataset('validation')
 def periodic(d):return (d['period'][:,None]>0)&(d['alive']==1)
 ix=periodic(tr);vi=periodic(va)
 train=tr['X'][ix]
 mu=train.mean(0,dtype=np.float64).astype('f4')
 sd=np.maximum(train.std(0,dtype=np.float64),.035).astype('f4')
 x=normalize(train,mu,sd);xv=normalize(va['X'][vi],mu,sd)
 y=tr['y'][ix].astype('f4');yv=va['y'][vi].astype('f4')
 # Do not duplicate native rows already used by periodic training.
 pos=(tr['native']==1)&(tr['period']==0)&(tr['y'][:,:,1].sum(1)>0)
 rx=normalize(tr['X'][pos],mu,sd)
 ry=tr['y'][pos,:,1].astype('f4');ry/=ry.sum(axis=1,keepdims=True)
 sets=(x,y,xv,yv,rx,ry,tr['alive'][pos].astype(bool))
 meta={'fitPeriodicPlayers':len(x),'fitPeriodicFrames':int((tr['period']>0).sum()),'fitPositiveSlots':y.sum(0).astype(int).tolist(),'validationSlots':len(xv),'additionalRankingFrames':len(rx),'trainDemos':len(plan['splits']['train']),'validationDemos':len(plan['splits']['validation'])}
 print('training set',meta,flush=True)
 m={'mean':mu.tolist(),'std':sd.tolist(),'members':[]}
 for cfg in [dict(seed=42,rank=0.,hidden=48),dict(seed=123,rank=.08,hidden=64),dict(seed=2026,rank=.18,hidden=64)]:
  m['members'].append(fit_one('train',sets,cfg))
 assert len(m['members'])==3
 experts=read(root/'cache/experts.json')
 meta['features']=['fluent_p','fluent_logit','forest_p','candidate_available','rule_score',*experts['forest']['features'],'dealt_recency','received_recency','kill_recency','dealt_to_living_recency','received_from_living_recency',*experts['transformer']['feature_names'],*['encoder_'+str(i) for i in range(64)]]
 assert len(meta['features'])==102
 export={'format':'yuzibei-fluent-dual-v1','tickrate':64,'windows':{'engagement':192,'kill':112},'experts':experts,'joint':m,'meta':meta}
 save(out/'fusion.json',export)
 # Independently rescale each one-score reference for both tasks using periodic TRAIN candidates only.
 common=ix&(tr['X'][:,:,3]>0)
 yy=tr['y'][common]
 calib={}
 for name,v in [('legacy',tr['X'][:,:,2]),('original',tr['original']),('tuned',tr['X'][:,:,0])]:
  prob=np.clip(v[common].astype(np.float64),1e-6,1-1e-6)
  logit=(np.log(prob)-np.log1p(-prob)).reshape(-1,1)
  vals=[]
  for t in [0,1]:
   lr=LogisticRegression(C=10,solver='lbfgs',tol=1e-10,max_iter=300).fit(logit,yy[:,t])
   assert lr.coef_[0,0]>0
   vals.append([float(lr.coef_[0,0]),float(lr.intercept_[0])])
  calib[name]=vals
 save(out/'evaluation/calibration.json',calib)
 val=predict(va,m)
 save(out/'evaluation/lock.json',dict(sha256=digest(out/'fusion.json'),calibrationHash=digest(out/'evaluation/calibration.json'),epochs=[a['epoch'] for a in m['members']],validationLogLoss=ce(yv,val[vi]).tolist(),cache={k:digest(root/'cache'/(k+'.npz')) for split in ('train','validation') for k in plan['splits'][split]}))
 print('locked',digest(out/'fusion.json'),'validation CE',ce(yv,val[vi]),flush=True)
if __name__=='__main__':
 checksums=read(root/'inputs.json')
 for key in ['experts.json']+[k+'.npz' for sp in ('train','validation') for k in plan['splits'][sp]]:
  if digest(root/'cache'/key)!=checksums[key]:raise ValueError('Input mismatch: '+key)
 with threadpool_limits(limits=1):train()
