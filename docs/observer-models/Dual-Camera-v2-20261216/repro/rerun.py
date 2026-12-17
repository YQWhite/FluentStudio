"""Replay from the optional archived anonymous snapshots to an empty destination.
No writes to the published package, source checkout, or input archive.
"""
from pathlib import Path
import argparse,hashlib,json,shutil,subprocess,sys,gzip
if not __debug__:raise SystemExit('Verification needs assertions, omit -O')
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('destination',type=Path,help='New directory for a self-contained run')
parser.add_argument('--select',action='store_true',help='Regenerate development traces on 14+1 recordings and repeat final 72-configuration search')
parser.add_argument('--workers',type=int,default=5,choices=range(1,9),help='Parallel test groups, 1 to 8')
parser.add_argument('--prepare',action='store_true',help='Build a fresh working directory and confirm snapshot hashes only')
args=parser.parse_args()
pkg=Path(__file__).resolve().parents[1];root=pkg.parent;ev=pkg/'evaluation';out=args.destination.resolve()
if out.exists() or pkg in out.parents:raise SystemExit('Choose a new output directory outside package/')
def sha(f):return hashlib.sha256(f.read_bytes()).hexdigest()
def read(p):return json.loads(p.read_text('utf-8-sig'))
def validate(base,index):
 for line in index.read_text('utf-8-sig').splitlines():
  digest,rel=line.split('  ',1)
  src=(base/rel).resolve()
  if base not in src.parents or not src.is_file() or sha(src)!=digest:
   raise SystemExit('Missing or changed file: '+rel+'. Use the complete offline archive.')
  yield src
inputs=list(validate(root,ev/'inputs.sha256'))
if (pkg/'SHA256SUMS.txt').is_file():list(validate(pkg,pkg/'SHA256SUMS.txt'))
new=out/'package';ne=new/'evaluation'
out.mkdir(parents=True,exist_ok=False)
for f in inputs:
 dst=out/f.relative_to(root)
 dst.parent.mkdir(parents=True,exist_ok=True)
 shutil.copyfile(f,dst)
for f in ['repro','server','observer-assets','example','tests']:
 shutil.copytree(pkg/f,new/f,ignore=shutil.ignore_patterns('*.pyc','__pycache__'))
shutil.copytree(ev/'previous',ne/'previous')
for f in ['inputs.sha256','selection.json','development.json','runtime-lock.json','lead.csv','paired.csv']:shutil.copyfile(ev/f,ne/f)
def run(*cmd):subprocess.run([str(x) for x in cmd],cwd=new,check=True)
def py(f,*cmd):run(sys.executable,'-B',new/'repro'/f,*cmd)
def node(f,*cmd):run('node',new/'repro'/f,*cmd)
if args.select and not args.prepare:
 py('traces.py')
 node('search.mjs')
 result=read(ne/'development.json'); saved=read(ev/'development.json')
 assert result['finished']==saved['finished'] and result['chosen']==saved['chosen']
 # Platform zlib versions can produce different checksums for equivalent trace contents.
 for k in result['hashes']:
  for f in ('outcomes','source'):assert result['hashes'][k][f]==saved['hashes'][k][f]
 assert read(ne/'selection.json')==read(ev/'selection.json')
 if sha(ne/'development.json')!=sha(ev/'development.json'):
  shutil.copyfile(ne/'development.json',out/'recomputed-development.json')
  shutil.copyfile(ev/'development.json',ne/'development.json')
py('build.py')
for rel,digest in read(ne/'runtime-lock.json')['hashes'].items():assert sha(new/rel)==digest,rel
run('node',new/'example/camera-demo.mjs')
if args.prepare:
 print('OK. Prepared and verified the replay workspace at',out)
 raise SystemExit()
node('replay.mjs','demo06')
run(sys.executable,'-B','-c',"import sys;sys.path.insert(0,'repro');from freeze import check;check()")
py('run_replay.py',args.workers)
py('summarize.py')
py('verify.py')
for f in ('timeline.csv.gz','kills.csv','switches.csv'):
 def expand(p):return gzip.decompress(p.read_bytes()) if p.suffix=='.gz' else p.read_bytes()
 assert expand(ne/f)==expand(ev/f),f
py('build_review.py')
py('audit_review.py')
print('OK. Three previous paths, V2 camera path, all switches and kills exactly match the archive. Results:',ne)
