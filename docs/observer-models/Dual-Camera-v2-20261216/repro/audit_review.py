"""Read the standalone project report back, audit its structure and embedded data, no browser needed."""
from html.parser import HTMLParser
from pathlib import Path
from collections import Counter
import json,re,subprocess
class CheckHTML(HTMLParser):
 def __init__(self):
  super().__init__()
  self.counts=Counter()
  self.ids=set();self.stack=[]
 def handle_starttag(self,tag,attrs):
  a=dict(attrs);self.counts[tag]+=1
  if 'id' in a:
   assert a['id'] not in self.ids
   self.ids.add(a['id'])
  if tag not in {'input','meta','br','hr','link','img','source','path0'}:self.stack.append(tag)
  assert not a.get('src') and not a.get('href')
 def handle_endtag(self,tag):
  assert self.stack.pop()==tag,tag
doc=(Path(__file__).resolve().parents[1]/'review.html').read_text('utf8')
assert len(doc.encode())>=30720 and '@@PAYLOAD@@' not in doc
p=CheckHTML();p.feed(doc);p.close()
assert not p.stack and p.counts['script']==2 and p.counts['section']==2 and p.counts['style']==1
js=re.search('<script>(.*?)</script>',doc,re.S)[1]
assert all(x in p.ids for x in re.findall(r"by\('([^']+)'\)",js))
assert not re.search(r'fetch\(|XMLHttpRequest|document.cookie|localStorage|https?://(?!www.w3.org)',doc)
subprocess.run(['node','--check','-'],input=js.encode('utf8'),check=True)
db=json.loads(re.search('<script type="application/json" id="records">(.*?)</script>',doc,re.S)[1])
assert len(db['events'])==1211 and len(db['states'])==30 and db['names']==['original','tuned','dual','adaptive']
assert all(len(a[6])==len(a[7])==4 and all(len(b)==25 for b in a[6]+a[7]) for a in db['events'])
for n,scope in enumerate(['All']+db['demos']):
 events=[r for r in db['events'] if n==0 or r[0]==n-1]
 for j,key in enumerate(db['names']):
  st=db['stats'][scope][key]
  assert len(events)==st['kills']
  def slot(r,i):return (ord(r[6][j][i])-65)%10+1
  assert sum(slot(r,-1)==r[4] for r in events)==st['killer']
  assert sum(slot(r,16)==r[4] for r in events)==st['early']
  assert sum(slot(r,-1) in r[4:6] for r in events)==st['either']
  assert sum(slot(r,-1)==r[4] and r[8][j]>=8 for r in events)==st['stay']
  assert sum(slot(r,-1)==r[4] and r[8][j]>=12 for r in events)==st['stay1500']
print('OK',len(doc.encode('utf8')),'bytes,',sum(p.counts.values()),'static elements,',len(p.ids),'unique IDs.')
print('Validated markup nesting, script syntax, embedded 1,211-event tracks, 32 model/scope records, 25 observation points per event. No browser rendering.')
