"""Offline audit. Only NumPy and the bundled files are required. No source demos are opened."""
from pathlib import Path
from collections import Counter, defaultdict
import csv, gzip, hashlib, json, math, itertools
import numpy as np
if not __debug__:
    raise SystemExit('Run without -O, this checker needs assertions.')
root = Path(__file__).resolve().parents[1]
ev = root/'evaluation'
read = lambda rel: json.loads((ev/rel).read_text('utf-8-sig'))
sha = lambda path: hashlib.sha256(path.read_bytes()).hexdigest()
run = read('runtime-lock.json')
plan = read('protocol.json')
frozen = read('locked.json')
tests = run['tests']
names = ['original','tuned','dual']
assert tests == plan['split']['test'] and len(tests)==7
for rel,digest in run['hashes'].items():
    assert sha(root/rel)==digest, rel
assert sha(ev/'protocol.json')==frozen['protocolSha256']
assert sha(ev/'baseline-calibration.json')==frozen['calibrationSha256']
assert sha(root/'repro/fit.py')==frozen['trainingCode']
assert sha(root/'observer-assets/models/checkpoints/yuzi_dual_112_192.json')==frozen['checkpointSha256']
sums = root/'SHA256SUMS.txt'
if sums.exists():
    for line in sums.read_text('utf-8-sig').splitlines():
        digest,rel=line.split('  ',1)
        p=(root/rel).resolve()
        assert root in p.parents and sha(p)==digest, rel
print('Verified model, policy, runtime and evaluation locks.')
def close(x,y):
    assert math.isclose(x,y,rel_tol=1e-10,abs_tol=2e-12),(x,y)
def areas(label,score):
    # Average precision and ROC area at distinct score thresholds, with ties grouped.
    i=np.argsort(-score,kind='stable')
    ends=np.r_[score[i][:-1]!=score[i][1:],True]
    tp=np.r_[0,np.cumsum(label[i],dtype=float)[ends]]
    seen=np.r_[0,np.arange(1,len(i)+1,dtype=float)[ends]]
    fp=seen-tp
    ap=np.sum(np.diff(tp)/tp[-1]*tp[1:]/seen[1:])
    auc=np.sum(np.diff(fp)/fp[-1]*(tp[1:]+tp[:-1])/(2*tp[-1]))
    return auc,ap
def load(name):
    with np.load(ev/(name+'-paired.npz'),allow_pickle=False) as data:
        d={k:data[k] for k in data.files}
    assert set(d['demo'])==set(tests)
    assert np.all((d['dualEvent']>=d['dualKill'])&(d['dualEvent']<=1)&(d['dualKill']>=0))
    return d
compare=read('compare.json')
calibration=read('baseline-calibration.json')
results={}
def audit_rows(task,d):
    common='common' in task.lower()
    kill=task.endswith('112')
    keep=np.ones(len(d['slot']),bool)
    if common:keep &= d['hasForest'].astype(bool)
    if task=='common192':keep &= d['period']==2
    demo,tick,slot=(d[c][keep] for c in ('demo','tick','slot'))
    first=np.r_[True,(demo[1:]!=demo[:-1])|(tick[1:]!=tick[:-1])]
    idx=np.flatnonzero(first)
    assert np.all(first[1:]|(slot[1:]>slot[:-1]))
    truth=d['yKill' if kill else 'yEvent'][keep].astype(bool)
    n=np.diff(np.r_[idx,len(demo)])
    good=(n>=2)&np.logical_or.reduceat(truth,idx)
    ids=np.cumsum(first)-1
    sub=demo[idx][good]
    out=results[task]={}
    for name,ref in compare[task].items():
        k=('dualKill' if kill else 'dualEvent') if name=='dual' else name
        sc=d[k][keep].astype(float)
        assert np.isfinite(sc).all()
        ranks=np.lexsort((slot,-sc,ids))
        top=truth[ranks[idx[good]]]
        two=top|truth[ranks[idx[good]+1]]
        assert (len(truth),truth.sum(),good.sum(),top.sum(),two.sum())==(
            ref['slots'],ref['positive'],ref['eligible'],ref['top1'],ref['top2']),task
        close(top.mean(),ref['top1Rate']);close(two.mean(),ref['top2Rate'])
        auc,ap=areas(truth,sc)
        close(auc,ref['auc']);close(ap,ref['ap'])
        if 'brier' in ref:
            if name!='dual':
                a,b=calibration['common' if common else 'live']['legacy' if name=='forest' else name][int(kill)]
                p=np.clip(sc,1e-6,1-1e-6)
                sc=1/(1+np.exp(-a*np.log(p/(1-p))-b))
            close(np.mean((sc-truth)**2),ref['brier'])
            p=np.clip(sc,1e-10,1-1e-10)
            close(-np.mean(np.where(truth,np.log(p),np.log1p(-p))),ref['logLoss'])
        out[name]=np.array([(top[sub==t].sum(),(sub==t).sum()) for t in tests])
    print(task, 'Top-1 /',int(good.sum()),{k:int(v[:,0].sum()) for k,v in out.items()})
native=load('native');uniform=load('uniform')
for task in compare:
    audit_rows(task,native if task in ('native112','common112') else uniform)
print('All row counts, positives, Top-1/2, ROC AUC, AP, calibrated losses and Brier scores matched.')
stats=read('replay.json')
timeline={}
counts=Counter()
previous={}
with gzip.open(ev/'timeline.csv.gz','rt',encoding='utf8',newline='') as f:
    for row in csv.DictReader(f):
        demo=row['demo']; tick=int(row['tick']); seg=int(row['segment'])
        assert demo in tests and (demo,tick) not in timeline
        cams=tuple(int(row[m]) for m in names)
        assert all(1<=v<=10 for v in cams)
        if int(row['reset']):
            counts['segments']+=1
            assert seg==previous.get(demo,0)+1
        else:
            oldseg,oldround,past=timeline[demo,tick-8]
            assert oldseg==seg and oldround==row['round']
            for i,m in enumerate(names):counts[m]+=int(cams[i]!=past[i])
        previous[demo]=seg
        timeline[demo,tick]=(seg,row['round'],cams)
with open(ev/'kills.csv',encoding='utf8',newline='') as f:
    kills=list(csv.DictReader(f))
events={m:defaultdict(Counter) for m in names}
for k in kills:
    t=int(k['preTick']);att=int(k['attacker']);vic=int(k['victim']);demo=k['demo']
    assert att!=vic and 0<int(k['killTick'])-t<=8
    seg,rnd,cams=timeline[demo,t]
    assert rnd==k['round']
    earlier=timeline.get((demo,t-64))
    hasEarly=bool(earlier and earlier[0]==seg)
    assert hasEarly==bool(int(k['early']))
    for i,m in enumerate(names):
        assert int(k[m])==cams[i]
        assert int(k[m+'Early'])==(earlier[2][i] if hasEarly else 0)
        tally=events[m][demo]
        tally.update(kills=1,onKiller=int(cams[i]==att),either=int(cams[i] in (att,vic)),
                     earlyN=int(hasEarly),earlyKiller=int(hasEarly and earlier[2][i]==att))
results['onKiller']={}
for m in names:
    ref=stats[m]
    assert len(timeline)==ref['frames'] and counts['segments']==ref['segments'] and counts[m]==ref['switches']
    total=sum(events[m].values(),Counter())
    for key in ['kills','onKiller','either','earlyN','earlyKiller']:assert total[key]==ref[key]
    close(total['onKiller']/total['kills'],ref['killerRate'])
    close(total['either']/total['kills'],ref['eitherRate'])
    close(total['earlyKiller']/total['earlyN'],ref['earlyRate'])
    close(counts[m]*480/(len(timeline)-counts['segments']),ref['switchesPerMin'])
    results['onKiller'][m]=np.array([(events[m][t]['onKiller'],events[m][t]['kills']) for t in tests])
    print(m,'frames',len(timeline),'switches',counts[m],dict(total))
# Enumerate all 7^7 ordered cluster resamples by their unique multiplicity vectors.
N=len(tests)
freq=np.array([np.bincount(m,minlength=N) for m in itertools.combinations_with_replacement(range(N),N)])
weights=np.array([math.factorial(N)//math.prod(math.factorial(int(x)) for x in f) for f in freq])
assert int(weights.sum())==N**N
def limits(d,n):
    y=100*(freq@d)/(freq@n)
    order=y.argsort()
    cdf=np.cumsum(weights[order])/weights.sum()
    return y[order[np.searchsorted(cdf,[.025,.975])]]
print('Descriptive paired resampling, 7 demos, 823543 ordered draws, percentile 2.5 / 97.5, pp')
for task in ['native112','common192','onKiller']:
    rec=results[task]
    for m in names[:2]:
        d=rec['dual'][:,0]-rec[m][:,0]
        n=rec[m][:,1]
        lo,hi=limits(d,n)
        delta=100*d.sum()/n.sum()
        loo=100*(d.sum()-d)/(n.sum()-n)
        target=stats[m]['loo'] if task=='onKiller' else [compare[task][m][key] for key in ('minLOO','maxLOO')]
        close(loo.min(),target[0]);close(loo.max(),target[1])
        print(f'{task:12} dual vs {m:8} {delta:+.3f} [{lo:+.3f}, {hi:+.3f}], leave-one-out [{loo.min():+.3f}, {loo.max():+.3f}]')
print('OK')
