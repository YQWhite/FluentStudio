"""Paired tests with fixed rosters, exact native features and labels, no training."""
import sys,json,subprocess,hashlib
import numpy as np,pandas as pd
from sklearn.metrics import roc_auc_score,average_precision_score
from fit import ROOT,DIR,EV,read,sha,dump,data,inputs,ce,scale,apply
native_path=ROOT.parent/'FluentStudio-Training-20261216/native/test.npz'
bench_path=ROOT.parent/'Director-Model-Comparison-20261216/scores.csv'
lock=read(EV/'locked.json')
checkpoint=DIR/'observer-assets/models/checkpoints/yuzi_dual_112_192.json'
assert lock['checkpointSha256']==sha(checkpoint)
assert lock['protocolSha256']==sha(EV/'protocol.json')
assert lock['calibrationSha256']==sha(EV/'baseline-calibration.json')
for f,digest in read(EV/'runtime-lock.json')['hashes'].items():assert sha(DIR/f)==digest
calib=read(EV/'baseline-calibration.json')
d=data('test')
def infer(d):
 x=inputs(d)
 a=d['alive']
 buf=np.concatenate([a[:,:,None].astype('f4'),x[:,:,:37]],axis=-1).astype('<f4')
 raw=subprocess.check_output(['node',str(DIR/'repro/batch.mjs')],input=buf.tobytes(order='C'))
 p=np.frombuffer(raw,dtype='<f8').reshape(len(x),10,3)
 assert np.isfinite(p).all() and (p>=0).all() and (p<=1).all()
 assert (p[:,:,0]>=p[:,:,1]).all() and not p[~a].any()
 # independent NumPy implementation on a deterministic sample
 ii=np.arange(0,len(x),41)
 gates=read(checkpoint)['yuzibeiDual']
 sel=x[ii][a[ii]]
 k=apply(sel,gates['kill']);e=np.maximum(k,apply(sel,gates['engagement']))
 assert np.allclose(p[ii][a[ii]][:,:2],np.column_stack([e,k]),rtol=0,atol=1e-12)
 return p
def slice_data(d,mask):return {k:v[mask].copy() for k,v in d.items()}
bench=pd.read_csv(bench_path,float_precision='round_trip').sort_values(['demo','tick','slot'])
def align(d,mode):
 ref=bench[bench.task==mode]
 eligible=d['alive'] if mode=='kill112' else d['alive']&(d['X'][:,:,3]>0)
 i,j=np.where(eligible)
 assert np.array_equal(ref.tick,d['tick'][i]) and np.array_equal(ref.slot,j+1)
 assert np.array_equal(ref.demo,d['demo'][i]+'.dem')
 assert np.array_equal(ref.y,d['y'][i,j,int(mode=='kill112')])
 assert np.array_equal(ref.legacy.notna(),d['X'][i,j,3]>0)
 assert np.max(np.abs(d['X'][i,j,2]-ref.legacy.fillna(0)))<3e-8
 return ref
native=slice_data(d,d['native']==1)
ref=align(native,'kill112')
with np.load(native_path,allow_pickle=False) as z:
 assert np.array_equal(z['tick'],native['tick']) and np.array_equal(z['alive'],native['alive'])
 diff=np.where(np.any(z['X']!=native['X'][:,:,18:38],axis=(1,2)))[0]
 assert np.array_equal(np.where(np.any(z['X']!=native['X'][:,:,18:38],axis=(0,1)))[0],[11])
 assert len(diff)==6 and np.all(native['period'][diff]>0)
 native['X'][:,:,18:38]=z['X']
ix=native['alive']
assert np.sum(np.abs(native['original'][ix]-ref.original)>1e-6)==44
native['original'][ix]=ref.original.values
native['X'][:,:,0][ix]=ref.candidate.values
periodic=slice_data(d,d['period']>0)
event=slice_data(d,d['period']==2)
ref=align(event,'event192')
ix=event['alive']&(event['X'][:,:,3]>0)
assert np.array_equal(event['original'][ix],ref.original.values) and np.array_equal(event['X'][:,:,0][ix],ref.candidate.values)
native['outputs']=infer(native);periodic['outputs']=infer(periodic)
tbl=[];demos=[];mapping={}
def compare(group,ds,target,common,uniform=False):
 mask=ds['alive'].copy()
 if common:mask&=ds['X'][:,:,3]>0
 y=ds['y'][:,:,target].astype(int)
 eligible=(mask.sum(1)>=2)&(y*mask).any(1)
 v=y[mask];desc=dict(task=group,eligible=int(eligible.sum()),slots=len(v),positive=int(v.sum()))
 models={'original':ds['original'],'tuned':ds['X'][:,:,0],'dual':ds['outputs'][:,:,target]}
 if common:models['forest']=ds['X'][:,:,2]
 if target==1:models['priority']=ds['outputs'][:,:,2]
 out={};hits={}
 for name,score in models.items():
  p=np.asarray(score[mask],dtype='f8')
  idx=np.argsort(-np.where(mask,score,-np.inf),axis=1,kind='stable')
  hit=np.take_along_axis(y,idx,axis=1)
  h1=hit[:,0].astype(bool);h2=hit[:,:2].any(1)
  hits[name]=h1
  record=dict(**desc,model=name,top1=int(h1[eligible].sum()),top1Rate=float(h1[eligible].mean()),top2=int(h2[eligible].sum()),top2Rate=float(h2[eligible].mean()),auc=float(roc_auc_score(v,p)),ap=float(average_precision_score(v,p)))
  if uniform and name!='priority':
   pp=scale(p,calib['common' if common else 'live']['legacy' if name=='forest' else name][target]) if name!='dual' else p
   record.update(logLoss=ce(v,pp),brier=float(np.mean((pp-v)**2)),meanScore=float(pp.mean()),actualRate=float(v.mean()))
   if name in ('tuned','original') and target==1:record.update(rawLoss=ce(v,p),rawBrier=float(np.mean((p-v)**2)))
  for unit in ['demo','map']:
   for key in sorted(set(ds[unit])):
    sub=eligible&(ds[unit]==key)
    demos.append(dict(task=group,unit=unit,id=str(key),model=name,n=int(sub.sum()),top1=int(h1[sub].sum()),top2=int(h2[sub].sum()),top1Rate=float(h1[sub].mean()),top2Rate=float(h2[sub].mean())))
  tbl.append(record);out[name]=record
 for name in ('original','tuned'):
  a=hits[name];b=hits['dual']
  loo=[float((b[s].mean()-a[s].mean())*100) for din in set(ds['demo']) if (s:=eligible&(ds['demo']!=din)).any()]
  out[name].update(dualOnly=int((~a&b&eligible).sum()),baselineOnly=int((a&~b&eligible).sum()),minLOO=min(loo),maxLOO=max(loo))
 mapping[group]=out
 print(group,desc['eligible'],[(k,v['top1'],round(v['top1Rate']*100,2),round(v['auc'],4)) for k,v in out.items()],flush=True)
compare('native112',native,1,False)
compare('common112',native,1,True)
compare('common192',slice_data(periodic,periodic['period']==2),0,True)
compare('uniform112',periodic,1,False,True)
compare('uniform192',periodic,0,False,True)
compare('uniformCommon192',periodic,0,True,True)
for name,stats in [('native112',(4790,2531,2618)),('common112',(4665,2475,2552)),('common192',(1636,939,954))]:
 assert (mapping[name]['original']['eligible'],mapping[name]['original']['top1'],mapping[name]['tuned']['top1'])==stats
assert mapping['common192']['forest']['top1']==955 and mapping['common112']['forest']['top1']==2399
dump(EV/'compare.json',mapping)
pd.DataFrame(tbl).to_csv(EV/'compare.csv',index=False,float_format='%.10g',lineterminator='\n')
pd.DataFrame(demos).to_csv(EV/'by-demo-map.csv',index=False,float_format='%.10g',lineterminator='\n')
for name,ds in [('native',native),('uniform',periodic)]:
 take=ds['alive'];f,s=np.where(take)
 np.savez_compressed(EV/(name+'-paired.npz'),demo=ds['demo'][f],tick=ds['tick'][f],slot=(s+1).astype('u1'),hasForest=ds['X'][f,s,3].astype('u1'),yKill=ds['y'][f,s,1],yEvent=ds['y'][f,s,0],forest=ds['X'][f,s,2],tuned=ds['X'][f,s,0],original=ds['original'][f,s],dualEvent=ds['outputs'][f,s,0],dualKill=ds['outputs'][f,s,1],priority=ds['outputs'][f,s,2],period=ds['period'][f])
print('saved',len(tbl),'model rows',len(demos),'scopes')

