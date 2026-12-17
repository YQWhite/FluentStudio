from train import *
import subprocess,pandas as pd
conf={k:Path(v) for k,v in read(root/'local-paths.json').items()}
cache=root/'cache'; ev=out/'evaluation'
assert digest(out/'fusion.json')==read(ev/'lock.json')['sha256']
models=read(out/'fusion.json')
ds=dataset('test')
period=(ds['period']>0)
keep=period[:,None]&(ds['alive']>0)
ds['X'][keep].astype('<f4').tofile(cache/'validation-vectors.f32')
subprocess.run(['node','check.mjs'],check=True)
scores=np.fromfile(cache/'output.f64',dtype='<f8').reshape(-1,2)
ps=predict(ds,models['joint'])[keep]
assert scores.shape==ps.shape
err=np.abs(ps-scores)
assert (scores[:,0]>=scores[:,1]).all() and (scores>=0).all() and (scores<=1).all()
assert err.max()<2e-5,err.max()
print('Max float drift',err.max(),'samples',len(ps),flush=True)
conf_files={s['key']:s for s in read(conf['save']/'native-sources.json')}
cases=[]
for file in sorted(cache.glob('demo*.example.json')):
 k=file.stem.split('.')[0];d=read(file)
 with np.load(cache/(k+'.npz'),allow_pickle=False) as z:
  ix=np.flatnonzero(z['tick']==d['tick']);assert len(ix)==1
  ref=predict(dict(alive=z['alive'][ix],X=z['X'][ix]),models['joint'])[0]
  cases.append((k,d,ref,z['alive'][ix][0]))
raw=subprocess.check_output(['node','deliver/runtime/fusion.mjs','--stdin'],input=''.join(json.dumps(d['frame'])+'\n' for k,d,ref,mask in cases).encode())
res=list(map(json.loads,raw.splitlines()))
assert len(res)==len(cases)==22
errs=[];n0=0;n1=0
for (key,d,ref,mask),batch in zip(cases,res):
 assert len(batch)==10 and [i['alive'] for i in batch]==list(mask)
 a=np.array([[v['pEngage'],v['pKill']] for v in batch])
 assert np.all(a[mask==0]==0) and (a[:,0]>=a[:,1]).all()
 errs.append(float(np.max(abs(a-ref))))
 n0+=int((mask==0).sum());n1+=sum(v['alive'] and not v['legacyAvailable'] for v in batch)
assert max(errs)<2e-5
print('22 examples max drift',max(errs),'dead masks',n0,'no candidate',n1,flush=True)
ex=read(out/'example.json')
demo=conf_files['demo06']['files'][0]
q=json.loads(subprocess.check_output([os.sys.executable,'-B','deliver/demo.py',demo,str(ex['tick'])]))
assert q['predictions']==read(out/'example-output.json') and q['tick']==ex['tick']
df=pd.read_csv(ev/'periodic-predictions.csv.gz')
assert np.max(np.abs(scores-df[['fusion_event','fusion_kill']].to_numpy()))<2e-5
report=dict(modelSha256=digest(out/'fusion.json'),jsVsPythonScoredSlots=len(scores),maxProbabilityDrift=float(err.max()),exampleFrames=len(cases),exampleMaxAbsDrift=max(errs),demoReadback='pass',deadSlotCount=n0,aliveWithoutLegacy=n1,invalidOrder=0,invalidNumbers=0)
save(ev/'runtime-check.json',report)
print(report)
