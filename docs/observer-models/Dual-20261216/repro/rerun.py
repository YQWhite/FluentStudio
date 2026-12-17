"""Run in a fresh directory using only files from the optional local reproducibility archive."""
import argparse,hashlib,json,shutil,subprocess,sys
from pathlib import Path
if not __debug__: raise SystemExit('Use Python without -O')
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('destination',type=Path,help='A new, non-existing directory')
parser.add_argument('--fit',action='store_true',help='rebuild the two score combiners and require an identical checkpoint')
parser.add_argument('--ablation',action='store_true',help='rerun the three input-removal checks')
parser.add_argument('--replay',action='store_true',help='run all 111,218 frames with all three predictors')
args=parser.parse_args()
package=Path(__file__).resolve().parents[1]
base=package.parent.parent
target=args.destination.resolve()
if target.exists() or package in target.parents:
    raise SystemExit('Choose a new directory outside package/')
def digest(p):
    with p.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def verify(root,listfile):
    for line in listfile.read_text('utf-8-sig').splitlines():
        checksum,rel=line.split('  ',1)
        src=(root/rel).resolve()
        if root not in src.parents or not src.is_file() or digest(src)!=checksum:
            raise SystemExit('Missing or changed file: '+rel+' (requires full offline archive)')
        yield src
inputs=list(verify(base,package/'evaluation/inputs.sha256'))
list(verify(package,package/'SHA256SUMS.txt'))
target.mkdir(parents=True,exist_ok=False)
for src in inputs:
    to=target/src.relative_to(base)
    to.parent.mkdir(parents=True,exist_ok=True)
    shutil.copyfile(src,to)
new=target/'FluentStudio-Dual-20261216/package'
for sub in ['server','repro','example','tests']:
    shutil.copytree(package/sub,new/sub,ignore=shutil.ignore_patterns('__pycache__','*.pyc'))
ev=new/'evaluation';ev.mkdir()
ck=Path('observer-assets/models/checkpoints/yuzi_dual_112_192.json')
(new/ck).parent.mkdir(parents=True)
for f in ['protocol.json','runtime-lock.json']:
    shutil.copyfile(package/'evaluation'/f,ev/f)
def execute(script):
    subprocess.run([sys.executable,'-B',str(new/'repro'/script)],cwd=new,check=True)
if args.fit:
    execute('fit.py')
    assert digest(new/ck)==digest(package/ck),'Weights differ, keep the published version and check numerical dependencies'
else:
    for f in ['locked.json','baseline-calibration.json']:
        shutil.copyfile(package/'evaluation'/f,ev/f)
    shutil.copyfile(package/ck,new/ck)
execute('compare.py')
def get(p):return json.loads(p.read_text('utf8'))
assert get(ev/'compare.json')==get(package/'evaluation/compare.json')
if args.ablation:
    execute('ablation.py')
    assert get(ev/'ablation.json')==get(package/'evaluation/ablation.json')
if args.replay:
    execute('run_replay.py')
    execute('replay_report.py')
    import gzip
    for f in ['kills.csv','timeline.csv.gz']:
        def expand(x):
            data=x.read_bytes()
            return gzip.decompress(data) if x.suffix=='.gz' else data
        assert expand(ev/f)==expand(package/'evaluation'/f),f
    execute('verify_results.py')
print('OK. Results in',ev)
