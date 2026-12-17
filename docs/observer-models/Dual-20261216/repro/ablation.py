"""Contribution checks only. Refit with frozen hyperparameters. No deployment checkpoint is created."""
from fit import *
from sklearn.metrics import roc_auc_score,average_precision_score
def run():
 lock=read(EV/'locked.json')
 targets=['engagement','kill']
 current=[i for i in range(40)]
 withoutForestProb=[i for i in current if i not in (1,38)]
 withoutLegacy=[i for i in current if i not in (*range(1,12),38)]
 withoutTuned=[i for i in current if i not in (0,37)]
 tr=data('train')
 ix=tr['alive']&(tr['period'][:,None]>0)
 X=inputs(tr)[ix];y=tr['y'][ix]
 fitted={}
 for name,ind in [('noForestScore',withoutForestProb),('noLegacyInputs',withoutLegacy),('noTunedScore',withoutTuned)]:
  pair=[]
  for j,choice in enumerate(lock['selection']):
   clf=HistGradientBoostingClassifier(max_iter=choice['iteration'],max_leaf_nodes=choice['leaves'],learning_rate=.065,l2_regularization=2.,min_samples_leaf=90,random_state=2412,early_stopping=False,max_bins=127,max_depth=6)
   clf.fit(X[:,ind],y[:,j]);pair.append(clf)
  print('frozen reference:',name,flush=True)
  fitted[name]=(ind,pair)
 tt=data('test')
 b=tt['native']==1
 arr=np.load(EV/'native-paired.npz',allow_pickle=False)
 with np.load(ROOT.parent/'FluentStudio-Training-20261216/native/test.npz',allow_pickle=False) as nf:
  native_x=tt['X'][b].copy();native_x[:,:,18:38]=nf['X']
  native_x[:,:,0][tt['alive'][b]]=arr['tuned']
 ablate={}
 for group,i,mask,j in [('native112',b,False,1),('common192',tt['period']==2,True,0),('uniform112',tt['period']>0,False,1),('uniform192',tt['period']>0,False,0)]:
  test={'alive':tt['alive'][i],'X':native_x if group=='native112' else tt['X'][i]}
  sample=test['alive'].copy()
  if mask:sample&=test['X'][:,:,3]>0
  yy=tt['y'][i,:,j]
  feats=inputs(test)[sample]
  valid=(sample.sum(1)>=2)&((sample*yy).sum(1)>0)
  result={}
  for name,(ind,clfs) in fitted.items():
   probs=clfs[j].predict_proba(feats[:,ind])[:,1]
   if j==0:probs=np.maximum(probs,clfs[1].predict_proba(feats[:,ind])[:,1])
   pred=np.full(sample.shape,-1.0);pred[sample]=probs
   chosen=np.argmax(pred,axis=1)
   hits=yy[np.arange(len(yy)),chosen][valid]
   result[name]={'top1':int(hits.sum()),'top1Rate':float(hits.mean()),'auc':float(roc_auc_score(yy[sample],probs)),'ap':float(average_precision_score(yy[sample],probs))}
  ablate[group]=result
  print(group,[(k,round(r['top1Rate']*100,2)) for k,r in result.items()],flush=True)
 dump(EV/'ablation.json',ablate)
if __name__=='__main__':
 with threadpool_limits(limits=3):run()
