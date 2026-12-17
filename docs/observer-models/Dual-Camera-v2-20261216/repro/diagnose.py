import json,sys,numpy as np,gzip,collections
from pathlib import Path
root=Path(__file__).resolve().parents[2]
ev=root/'package/evaluation'
split=json.loads((ev/'previous/protocol.json').read_text('utf8'))['split']
def scan(keys):
 from collections import Counter
 reasons=Counter(); allrows=[]; total=Counter(); lead=[0,1,2,4,6,8,12,16,24]
 for name in keys:
  item=root/'work'/(name+'.signals.gz')
  if not item.is_file(): continue
  obj=json.load(open(root/'cache'/(name+'.outcomes.json')))
  assert obj['split'] in ('train','validation')
  rows=[json.loads(s) for s in gzip.open(item,'rt')]
  segment=0;index={}
  for i,(t,reset,cam,reason,*_) in enumerate(rows):
   if reset:segment+=1
   index[t]=(i,segment)
  for r,t,k,a,v in obj['events']:
   a=int(a);v=int(v)
   if rows[index[t][0]][2]!=a:reasons[rows[index[t][0]][3]]+=1
   for l in lead:
    if t-l*8 not in index or index[t-l*8][1]!=index[t][1]:continue
    _,_,cam,why,hr,kl,s=rows[index[t-l*8][0]]
    vec=np.array([[0]*16 if x==None else x for x in s],dtype='float64')
    y=vec[a-1,:]
    z=vec[np.arange(10)!=a-1,:]
    allrows.append([l,a==cam,cam in (a,v),s[cam-1]==None,*[a-1==np.argmax(vec[:,j]) for j in [0,1,2,11,12]],*y[[0,1,2,4,5]],*np.nanmax(z[:,[0,1,2]],axis=0)])
  total.update(frames=len(rows),kills=len(obj['events']))
 print(total, 'missed',sum(reasons.values()),reasons.most_common(8))
 if not allrows:return
 a=np.array(allrows)
 print('lead on either dead rawKill engage tuned priority ema k e t aim duel k2 e2 t2')
 for l in lead:
  print(l,' '.join('%.3f'%x for x in a[a[:,0]==l,1:].mean(axis=0)))
if __name__=='__main__':scan(split[sys.argv[1]])
