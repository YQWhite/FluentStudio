import concurrent.futures as cf,subprocess,sys,json,time
from pathlib import Path
pkg=Path(__file__).resolve().parents[1]; root=pkg.parent
spl=json.loads((pkg/'evaluation/previous/protocol.json').read_text('utf8'))['split']
def make(d):
 if (root/f'work/{d}.signals.gz').exists():return
 subprocess.run(['node',str(pkg/'repro/trace.mjs'),d],check=True)
with cf.ThreadPoolExecutor(max_workers=5) as pool:
 list(pool.map(make,spl['validation']+spl['train']))
