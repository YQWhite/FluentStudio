from pathlib import Path
import json,gzip,hashlib,sys,shutil
root=Path.cwd()
src,save,run,data,bench=map(Path,sys.argv[1:])
paths={k:str(p) for k,p in dict(src=src,save=save,run=run,data=data,bench=bench).items()}
def digest(f):return hashlib.sha256(f.read_bytes()).hexdigest()
def load(f):return json.loads(f.read_text(encoding='utf-8-sig'))
def dump(f,v):f.write_text(json.dumps(v,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
for k in ['cache','deliver','deliver/runtime','deliver/runtime/director_core','deliver/evaluation','deliver/reproduce']:(root/k).mkdir(exist_ok=True,parents=True)
dump(root/'local-paths.json',paths)
rt=root/'deliver/runtime'
modeldir=run/'models'
manifest=load(data/'manifest.json')
selection=load(run/'selection.json')
m=run/'pinned/server/observer/models'
wt=src/'server/worker'
assert manifest['commit']==selection['revision']
for file in ['features.mjs','demo-training-worker.mjs']:
 assert digest(m/file)==manifest['contractSha256LF'][file]
old=modeldir/'fluent_kill_transformer.json';new=modeldir/'FluentStudio-20261216-112t.json'
assert selection['baseline']==digest(old) and selection['candidate']==digest(new)
assert all(load(old)['weights'][k]==v for k,v in load(new)['weights'].items() if not k.startswith('head_fc'))
for entry in (data/'SHA256SUMS.txt').read_text().splitlines():
 h,f=entry.split('  ');assert digest(data/f)==h
for file in ['__init__.py','legacy.py','config.py','model_format.py']:
 shutil.copyfile(wt/'director_core'/file,rt/'director_core'/file)
code=(wt/'train_from_demos.py').read_text(encoding='utf8')
(rt/'snapshot_v2.py').write_text('"""Yuzibei archive 2026-12-15, snapshot adapter from train_from_demos.py."""\nfrom __future__ import annotations\nimport math\nfrom typing import Any, Optional\nfrom . import director_core as d\n'+code[code.index('WEAPON_TYPES ='):code.index('def collect_training_demo_rows')],encoding='utf8')
(rt/'__init__.py').write_text('"""Frame adapter for the dual prediction model."""\n')
shutil.copyfile(m/'features.mjs',rt/'features.mjs')
worker=(m/'demo-training-worker.mjs').read_text(encoding='utf8')
(rt/'encoder.mjs').write_text('// Frozen encoder from YQWhite/FluentStudio at '+selection['revision']+' (server/observer/models/demo-training-worker.mjs).\nimport {MAX_PLAYERS, NUM_FEATURES} from "./features.mjs";\n'+worker[worker.index('function erf('):worker.index('function validationRows(')].split('// 多份录像')[0]+'\nexport {encode,linearVec,gelu,sigmoid};\n',encoding='utf8')
trees=json.loads(gzip.decompress((src/'final/candidate.json.gz').read_bytes()))
assert len(trees['trees'])==120
artifact={'forest':trees,'transformer':{k:v for k,v in load(new).items() if k!='metadata'}}
(root/'cache/experts.json').write_text(json.dumps(artifact,separators=(',',':')),encoding='utf8')
(root/'cache/old_head.json').write_text(json.dumps({k:v for k,v in load(old)['weights'].items() if k.startswith('head_fc')},separators=(',',':')),encoding='utf8')
inv=load(save/'native-sources.json')
snames={}
for split in ['train','validation','test']:
 snames[split]=[d['file'][:-4] for d in load(data/'native'/(split+'.json'))['demos']]
sets=[set().union(*(load(save/(k+'-audit.json'))['players'] for k in names)) for names in snames.values()]
assert sum(map(len,sets))==len(set().union(*sets))==92
assert sorted(sum(snames.values(),[]))==sorted(x['key'] for x in inv)
plan=dict(splits=snames,uniquePlayers=92,playerOverlap=0,modelHashes={'forestGz':digest(src/'final/candidate.json.gz'),'tuned':digest(new),'original':digest(old)},fluentCommit=selection['revision'],sampling='Uniform 64 tick (complete 192 tick label window), every other step at 128 ticks for the original event benchmark, plus original native 112-tick kill benchmark frames. Never use future events for input.',fit='Freeze both experts. Joint two-head MLP on periodic rows, optional listwise loss on native kill groups. Validation-only selection by sum of per-head normalized log loss on periodic rows. Compare to direct scores and separately calibrated baselines. No tuning on test.',targets=['engagement in (t,t+192]','opposing team kill in (t,t+112]'])
dump(root/'deliver/evaluation/plan.json',plan)
print(snames,plan['modelHashes'])
