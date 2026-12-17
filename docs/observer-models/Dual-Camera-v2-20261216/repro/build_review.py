"""Construct the offline comparison page. Every trace is a consecutive slice of the frozen log."""
from pathlib import Path
from collections import defaultdict, Counter
import csv,gzip,json
pkg=Path(__file__).resolve().parents[1];ev=pkg/'evaluation'
def read(file):return json.loads((ev/file).read_text('utf8'))
def rows(file):
 p=ev/file; op=gzip.open if p.suffix=='.gz' else open
 with op(p,'rt',encoding='utf8',newline='') as stream:yield from csv.DictReader(stream)
names=read('runtime-lock.json')['groups'];demos=list(read('runtime-lock.json')['test'])
labels={
 'ACTIVE_FIGHT_COMMIT':'继续跟拍当前交战','HARD_HOLD_LOCK':'最短停留保护','HOLDING_POV':'保持视角','MARGIN_HOLD':'领先幅度不足',
 'DUEL_AB_LOCK':'对决锁定','POST_COMBAT_HOLD':'交战后停留','CONFIRMING_SWITCH':'确认候选','UTILITY_HOLD_LOCK':'保留道具视角',
 'POST_DEATH_HOLD':'死亡过渡','RETURN_LOCK':'防止立即回切','CONTACT_HOLD':'交战保护','CONFIRMING_UTILITY_SWITCH':'确认道具视角',
 'POST_DEATH_SWITCH':'死亡后交接','HIGH_PROB_SPIKE':'预测分数急升','AI_PREDICTED_KILL':'预判击杀','IDLE_ROTATION':'平静期轮换',
 'INITIAL_LOCK':'片段初始视角','DUAL_FIGHT_SWITCH':'紧急交战切入','DUEL_OVERRIDE':'高优先级对决','UTILITY_SETUP_FOCUS':'准备投掷',
 'CONFIRMING_DUEL_FLIP':'确认对决换侧','DUAL_EARLY_SWITCH':'提前转入潜在交战','LIVE_FIGHT_SWITCH':'切入进行中的交战',
 'POST_COMBAT_BREAK_LIVE_FIGHT':'新交战打断停留','UTILITY_IDLE_ROTATION':'平静期道具视角','DUAL_SPIKE_SWITCH':'持续强势切入',
 'DUEL_ASYMMETRIC_FLIP':'对决优势反转','UTILITY_BREAK_LIVE_FIGHT':'新交战打断道具视角','DUAL_PRIORITY_SWITCH':'常规优势切换','POST_DEATH_REFRAME':'死亡后避免回切'
}
keys=list(labels)
data=[];frames={}
for row in rows('timeline.csv.gz'):
 slots=[];reasons=[];mask=int(row['aliveMask'])
 for m in names:
  n=int(row[m])
  slots.append(chr(64+n+(0 if (mask&(1<<(n-1))) else 10)))
  reasons.append(chr(65+keys.index(row[m+'Reason'])))
 frames[row['demo'],int(row['tick'])]=(row['segment'],slots,reasons)
for i,r in enumerate(rows('kills.csv')):
 d=r['demo']; tick=int(r['preTick']);st=[frames[d,tick-l*8] for l in reversed(range(25))]
 assert len(set(t[0] for t in st))==1
 tr=[''.join(t[1][j] for t in st) for j in range(4)]
 why=[''.join(t[2][j] for t in st) for j in range(4)]
 for j,m in enumerate(names):
  for k,lag in [('',0),('_earlyHalf',4),('_early',8),('_early1500',12)]:
   assert ((ord(tr[j][24-lag])-65)%10)+1==int(r[m+k])
  assert labels[r[m+'_reason']]==list(labels.values())[ord(why[j][-1])-65]
 ages=[int(float(r[m+'_ageMs'])/125) for m in names]
 data.append([demos.index(d),int(r['round']),tick,int(r['killTick']),int(r['attacker']),int(r['victim']),tr,why,ages])
summary=read('summary.json')
stats=defaultdict(dict)
for r in rows('comparison.csv'):
 stats[r['scope']][r['model']]={k:float(r[k]) for k in ('kills','killer','either','early','stay','stay1500','cutsPerMin','cuts','short','returns','dead','frames','meanMs')}
for r in rows('lead.csv'):
 j=names.index(r['model']);t=24-int(r['leadMs'])//125
 assert sum((ord(d[6][j][t])-65)%10+1==d[4] for d in data)==int(r['killer'])
 assert sum(all((ord(x)-65)%10+1==d[4] for x in d[6][j][t:]) for d in data)==int(r['continuous'])
 assert sum((ord(d[6][j][t])-65)%10+1 in (d[4],d[5]) for d in data)==int(r['either'])
maps=[summary['demos'][d]['map'][3:] for d in demos]
payload=dict(names=names,demos=demos,maps=maps,states=list(labels.values()),stats=stats,events=data)
raw=json.dumps(payload,ensure_ascii=False,separators=(',',':'))
assert len(data)==1211 and '<' not in raw
html=(pkg/'repro/review.template.html').read_text('utf-8-sig')
assert html.count('@@PAYLOAD@@')==1
dest=pkg/'review.html'
dest.write_text(html.replace('@@PAYLOAD@@',raw),encoding='utf8',newline='\n')
print('Generated',dest.name,dest.stat().st_size,'bytes;',len(data),'events. All 300 lead-curve counts match.')
