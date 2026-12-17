"""Replay only missing parts. Each part contains complete reset-to-reset segments."""
import concurrent.futures as cf,subprocess,sys,hashlib,json,os
from pathlib import Path
pkg=Path(__file__).resolve().parents[1];root=pkg.parent;ev=pkg/'evaluation'
read=lambda f:json.loads(f.read_text('utf-8-sig'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def work(spec):
 name,idx,n=spec
 a=root/'work'/(name+'.part'+str(idx)+'.json')
 b=a.with_suffix('.csv')
 if a.exists() and b.exists():
  prev=read(a);assert prev['parts']==n and prev['part']==idx
  with b.open('rb') as fp:assert sum(1 for _ in fp)==prev['frames']+1
  print('Found',name,idx,prev['frames'],flush=True)
  return
 assert not a.exists() and not b.exists(),'Use a fresh workspace for incomplete files'
 subprocess.run(['node',str(pkg/'repro/replay.mjs'),name,str(idx),str(n)],check=True)
if __name__=='__main__':
 protocol=read(ev/'runtime-lock.json')
 for f,v in protocol['hashes'].items():assert sha(pkg/f)==v,f
 for f,v in protocol['baselines'].items():assert sha(root/'work'/f)==v
 parts=[]
 for d,meta in protocol['test'].items():
  size=(root/'cache'/(d+'.frames.gz')).stat().st_size
  n=3 if d=='demo17' else 1
  for i in range(n):parts.append((size/n,d,i,n))
 order=[s[1:] for s in sorted(parts,reverse=True)]
 with cf.ThreadPoolExecutor(max_workers=min(8,max(1,int(sys.argv[1]) if len(sys.argv)>1 else 5))) as ex:
  list(ex.map(work,order))
 print('Completed all',len(parts),'groups of segments',flush=True)
