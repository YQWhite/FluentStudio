from pathlib import Path
import subprocess,hashlib,json,concurrent.futures as cf
root=Path(__file__).resolve().parents[2]
out=root/'package'
def read(p):return json.loads(p.read_text(encoding='utf8'))
def sha(f):return hashlib.sha256(f.read_bytes()).hexdigest()
def run(n):
 f=root/'work'/(n+'.log')
 with f.open('w') as stream:
  subprocess.run(['node',str(out/'repro/replay.mjs'),n],check=True,stdout=stream,stderr=subprocess.STDOUT)
 print(f.read_text().splitlines()[-1],flush=True)
if __name__=='__main__':
 d=read(out/'evaluation/runtime-lock.json')
 for f,h in d['hashes'].items():assert sha(out/f)==h
 inputs=sorted(d['tests'],key=lambda n:-(root/'cache'/(n+'.frames.gz')).stat().st_size)
 with cf.ThreadPoolExecutor(max_workers=5) as pool:list(pool.map(run,inputs))
