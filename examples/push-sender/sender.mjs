import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

// Director-side integration sample. It sends fictional fixtures, never the user's running CS2 data.
const root=path.dirname(fileURLToPath(import.meta.url));
const kind=process.argv[2]||'gsi',repeat=process.argv.includes('--repeat');
if(!['gsi','kills','results','all'].includes(kind))throw new Error('Use gsi, kills, results or all');
const token=process.env.API_TOKEN;
if(!token||token.length<24||token==='replace-with-your-own-random-token')throw new Error('Set API_TOKEN in .env first');
const matchId=process.env.MATCH_ID||'demo-match-001',sessionId=randomUUID();let sequence=0;
const interval=Number(process.env.INTERVAL_SECONDS||3);
if(!Number.isInteger(interval)||interval<1||interval>3600)throw new Error('INTERVAL_SECONDS must be 1–3600');
const origin=value=>{const url=new URL(value);if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new Error('Use an HTTP/HTTPS API origin');return url.origin;};
const liveOrigin=origin(process.env.LIVE_API_ORIGIN||'http://127.0.0.1:32211');
const resultsOrigin=origin(process.env.RESULT_API_ORIGIN||'http://127.0.0.1:32210');
async function send(type) {
  const file=type==='gsi'?'gsi.example.json':type==='kills'?'kill.example.json':'match-result.example.json';
  const payload=JSON.parse(fs.readFileSync(path.join(root,file),'utf8'));payload.matchId=matchId;
  let id,endpoint;
  if(type==='results'){
    payload.reportId=randomUUID();payload.map.id=payload.reportId;id=payload.reportId;
    endpoint=resultsOrigin+'/api/matches/'+encodeURIComponent(matchId)+'/results';
  }else{
    payload.messageId=randomUUID();payload.sessionId=sessionId;payload.sequence=++sequence;payload.capturedAt=new Date().toISOString();id=payload.messageId;
    if(type==='gsi')payload.gsi.provider.timestamp=Math.floor(Date.now()/1000);
    else{payload.kill.id='hlae-example-'+Date.now()+'-'+sequence;payload.kill.occurredAt=payload.capturedAt;}
    endpoint=liveOrigin+'/api/matches/'+encodeURIComponent(matchId)+'/live/'+type;
  }
  const response=await fetch(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,'Idempotency-Key':id},body:JSON.stringify(payload)});
  if(!response.ok){const body=await response.text();throw new Error(type+' HTTP '+response.status+': '+body.slice(0,200));}
  await response.body?.cancel();console.log(type+' accepted: HTTP '+response.status+' · matchId='+matchId+' · id='+id);
}
do{for(const type of kind==='all'?['gsi','kills','results']:[kind])await send(type);if(repeat)await delay(interval*1000);}while(repeat);
