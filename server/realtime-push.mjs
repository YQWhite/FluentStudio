import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { validateRealtimePush, realtimeGsi } from '../shared/realtime-push.mjs';
import { resultPushUrl } from '../shared/result-push.mjs';
import { resolveTeams } from '../shared/match-rules.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const iso = value => new Date(value).toISOString();
const status = () => ({ phase:'idle', error:'', lastAttempt:0, lastSuccess:0, sent:0 });
const MAX_BYTES = 4 * 1024 * 1024;

export function createRealtimePush({ directory, identity=()=> 'development', canWrite=()=>true,
  getPulledMatch=()=>({matchId:'',signature:''}), fetchImpl=fetch, now=Date.now, timerMilliseconds=250 }={}) {
  let owner, folder, config, pulled, records=[], latest=null, generation=0, closed=false;
  let sessionId=randomUUID(), sequence=0, nextGsiAt=0, nextKillAt=0, gsiAbort=null, killAbort=null, gsiState=status(), killState=status(), captureError='';
  fs.mkdirSync(directory,{recursive:true});
  function atomic(filename,value) {
    const temporary=filename+'.'+randomUUID()+'.tmp';
    try { fs.writeFileSync(temporary,JSON.stringify(value),{flag:'wx',mode:0o600});fs.renameSync(temporary,filename); }
    finally { fs.rmSync(temporary,{force:true}); }
  }
  const save = record => atomic(path.join(folder,record.payload.messageId+'.json'),record);
  function cancel() { generation++;gsiAbort?.abort();killAbort?.abort();gsiAbort=killAbort=null; }
  function ensureOwner() {
    const next=String(identity()||'signed-out');if(owner===next)return;
    cancel();owner=next;folder=path.join(directory,hash(owner));fs.mkdirSync(folder,{recursive:true});
    config=validateRealtimePush({});pulled=null;records=[];latest=null;nextGsiAt=nextKillAt=0;gsiState=status();killState=status();captureError='';sessionId=randomUUID();sequence=0;
    try{config=validateRealtimePush(JSON.parse(fs.readFileSync(path.join(folder,'config.json'),'utf8')));}catch{}
    try{pulled=JSON.parse(fs.readFileSync(path.join(folder,'pulled-match.json'),'utf8'));}catch{}
    for(const name of fs.readdirSync(folder).filter(name=>/^[a-f0-9-]{36}\.json$/.test(name))) {
      try {
        const record=JSON.parse(fs.readFileSync(path.join(folder,name),'utf8'));
        if(record.payload?.format!=='fluent-match-live'||record.payload.type!=='kill'||record.payload.messageId+'.json'!==name||typeof record.target!=='string')continue;
        records.push(record);
      } catch{}
    }
    records.sort((a,b)=>a.createdAt-b.createdAt);
  }
  function effectiveMatchId() {
    if(!config.usePulledMatchId)return config.matchId;
    const source=getPulledMatch()||{},signature=hash(String(source.signature||''));
    if(typeof source.matchId==='string'&&source.matchId.trim()&&source.matchId.length<=160&&!/[\x00-\x1f\x7f]/.test(source.matchId)) {
      if(pulled?.signature!==signature||pulled?.matchId!==source.matchId){pulled={signature,matchId:source.matchId};atomic(path.join(folder,'pulled-match.json'),pulled);}
      return source.matchId.trim();
    }
    return pulled?.signature===signature&&typeof pulled.matchId==='string'?pulled.matchId.trim():'';
  }
  const bindingSignature=()=>hash(String(getPulledMatch()?.signature||''));
  function snapshot() {
    ensureOwner();
    return {owner,config:structuredClone(config),effectiveMatchId:effectiveMatchId(),captureError,
      gsi:{...gsiState,busy:!!gsiAbort,lastCapturedAt:latest?.at||0},
      kills:{...killState,busy:!!killAbort,pending:records.filter(r=>r.phase!=='sent'&&r.target===config.kills.url).length,
        paused:records.filter(r=>r.phase!=='sent'&&r.target!==config.kills.url).length,
        failed:records.filter(r=>r.phase==='error'&&r.target===config.kills.url).length}};
  }
  function configure(input) {
    ensureOwner();if(!canWrite())throw new Error('当前无法修改实时推送设置');
    const next=validateRealtimePush(input);atomic(path.join(folder,'config.json'),next);cancel();config=next;
    latest=null;nextGsiAt=nextKillAt=0;gsiState={...gsiState,phase:'idle',error:''};killState={...killState,phase:'idle',error:''};captureError='';
    return snapshot();
  }
  function context(match,settings,matchId,at,tournamentId='') {
    const teams=resolveTeams(settings,match);
    return {format:'fluent-match-live',version:1,matchId,...(tournamentId&&{tournamentId}),sessionId,sequence:++sequence,messageId:randomUUID(),capturedAt:iso(at),
      competition:{event:settings.event,stage:settings.stage},
      map:{name:match.map,round:match.round,roundIndex:match.roundIndex,phase:match.mapPhase,roundPhase:match.roundState,state:match.phase},
      teams:['A','B'].map(slot=>{const team=teams[slot];return {slot,id:team.poolId||slot,name:team.name,short:team.short,side:team.side,
        score:match.score?.[team.side]??0,players:match.players.filter(p=>p.team===team.side&&p.teamKnown!==false).map(p=>p.id)};})};
  }
  async function post(url,payload,source,controller) {
    const body=JSON.stringify(payload);if(Buffer.byteLength(body)>MAX_BYTES)throw new Error('实时推送数据超过 4 MiB');
    const response=await fetchImpl(resultPushUrl(url,payload.matchId),{method:'POST',redirect:'manual',
      signal:AbortSignal.any([controller.signal,AbortSignal.timeout(source.timeoutSeconds*1000)]),
      headers:{'Content-Type':'application/json',Accept:'application/json','Idempotency-Key':payload.messageId,
        ...(source.token&&{Authorization:'Bearer '+source.token})},body});
    await response.body?.cancel();
    if(!response.ok)throw Object.assign(new Error(`实时服务器返回 HTTP ${response.status}`),{retryable:response.status===429||response.status>=500});
  }
  const current=(account,epoch)=>!closed&&owner===account&&String(identity()||'signed-out')===account&&generation===epoch;
  const errorText=error=>['TimeoutError','AbortError'].includes(error.name)?'实时推送超时，请检查网络或接收服务':error.message||'实时数据推送失败';
  async function sendGsi() {
    ensureOwner();if(closed||owner==='signed-out'||!canWrite()||!config.gsi.enabled||gsiAbort||!latest||now()<nextGsiAt)return;
    if(now()-latest.at>15000){gsiState={...gsiState,phase:'stale',error:''};return;}
    if(!latest.matchId||latest.matchId!==effectiveMatchId()||latest.binding!==bindingSignature()){gsiState={...gsiState,phase:'waiting',error:''};return;}
    const source=structuredClone(config),sample=latest,account=owner,epoch=generation,controller=new AbortController();
    const payload={...context(sample.match,sample.settings,sample.matchId,sample.at,sample.tournamentId),type:'gsi',intervalSeconds:source.gsi.intervalSeconds,gsi:realtimeGsi(sample.raw)};
    gsiAbort=controller;nextGsiAt=now()+source.gsi.intervalSeconds*1000;gsiState={...gsiState,phase:'sending',error:'',lastAttempt:now()};
    try{await post(source.gsi.url,payload,source,controller);if(current(account,epoch))gsiState={...gsiState,phase:'sent',lastSuccess:now(),sent:gsiState.sent+1};}
    catch(error){if(current(account,epoch))gsiState={...gsiState,phase:'error',error:errorText(error)};}
    finally{if(gsiAbort===controller)gsiAbort=null;}
  }
  async function sendKill() {
    ensureOwner();if(closed||owner==='signed-out'||!canWrite()||!config.kills.enabled||killAbort||now()<nextKillAt)return;
    const record=records.find(r=>r.phase!=='sent'&&r.target===config.kills.url&&r.requested&&r.nextRetryAt<=now());if(!record)return;
    if(!record.payload.matchId) {
      const id=effectiveMatchId();
      if(!id){killState={...killState,phase:'waiting',error:'请先设置或拉取有效的比赛 ID'};return;}
      if(!config.usePulledMatchId||record.bindingSignature!==bindingSignature()) {
        record.phase='error';record.requested=false;record.error='待发击杀的比赛来源已变化，已停止自动绑定';save(record);
        killState={...killState,phase:'error',error:record.error};return;
      }
      record.payload.matchId=id;
    }
    const source=structuredClone(config),account=owner,epoch=generation,controller=new AbortController();
    record.attempts++;record.phase='pending';save(record);killAbort=controller;killState={...killState,phase:'sending',error:'',lastAttempt:now()};
    try {
      await post(record.target,record.payload,source,controller);if(!current(account,epoch))return;
      record.phase='sent';record.requested=false;record.error='';record.deliveredAt=now();
      nextKillAt=0;
      killState={...killState,phase:'sent',lastSuccess:now(),sent:killState.sent+1};
    } catch(error) {
      if(!current(account,epoch))return;
      record.phase='error';record.error=errorText(error);killState={...killState,phase:'error',error:record.error};
      const retryable=error.retryable===true||['TypeError','TimeoutError','AbortError'].includes(error.name);
      record.requested=source.kills.retryOnFailure&&retryable;
      record.nextRetryAt=record.requested?now()+Math.min(300000,2000*2**Math.min(8,record.attempts-1)):0;
      if(retryable)nextKillAt=now()+Math.min(300000,2000*2**Math.min(8,record.attempts-1));
    } finally {
      try { if(current(account,epoch))save(record); }
      finally { if(killAbort===controller)killAbort=null; }
    }
    // Keep a finite dedup archive of delivered kills; pending/error kills are never pruned.
    const sent=records.filter(r=>r.phase==='sent');
    for(const old of sent.slice(0,Math.max(0,sent.length-4096))) {
      fs.rmSync(path.join(folder,old.payload.messageId+'.json'),{force:true});records=records.filter(r=>r!==old);
    }
    queueMicrotask(()=>void tick());
  }
  async function tick() {
    if(closed)return;
    try{ensureOwner();await Promise.all([sendGsi(),sendKill()]);}catch(error){captureError='实时推送记录保存失败：'+error.message;}
  }
  function observe(match,settings,raw) {
    ensureOwner();if(closed||owner==='signed-out'||!canWrite()||!config.gsi.enabled)return;
    latest={match,settings,raw,at:now(),matchId:effectiveMatchId(),binding:bindingSignature(),tournamentId:config.usePulledMatchId?getPulledMatch()?.tournamentId||'':''};
  }
  function event(event,match,settings,source) {
    ensureOwner();if(closed||owner==='signed-out'||!canWrite()||!config.kills.enabled||source!=='hlae')return;
    const matchId=effectiveMatchId();
    const eventKey=hash(JSON.stringify([bindingSignature(),matchId,match.map,event.id]));if(records.some(r=>r.eventKey===eventKey))return;
    const base=context(match,settings,matchId,event.time||now(),config.usePulledMatchId?getPulledMatch()?.tournamentId||'':''),teams=resolveTeams(settings,match);
    const player=p=>{
      if(!p)return null;
      const known=match.players.find(value=>value.id===p.id)?.teamKnown!==false;
      return {steamId:p.id,name:settings.players?.[p.id]?.name||settings.library.players.find(v=>v.steamId===p.id)?.name||p.name,
        side:known?p.team:null,team:!known?null:p.team===teams.A.side?'A':p.team===teams.B.side?'B':null};
    };
    const payload={...base,type:'kill',kill:{id:event.id,source:'hlae',occurredAt:iso(event.time||now()),round:match.round,
      attacker:player(event.attacker),victim:player(event.victim),assist:player(event.assist),weapon:event.weapon,
      ...Object.fromEntries(['headshot','wallbang','noScope','throughSmoke','attackerBlind','flashAssist','airborne'].map(key=>[key,event[key]===true]))}};
    const record={payload,eventKey,bindingSignature:bindingSignature(),target:config.kills.url,createdAt:now(),phase:'pending',attempts:0,error:'',requested:true,nextRetryAt:now()};
    save(record);records.push(record);captureError='';void tick();
  }
  function retryKills() {
    ensureOwner();if(!canWrite())throw new Error('当前无法重试实时推送');
    nextKillAt=0;
    for(const record of records.filter(r=>r.phase!=='sent'&&r.target===config.kills.url)){
      record.requested=true;record.nextRetryAt=now();record.attempts=0;save(record);
    }
    void tick();return snapshot();
  }
  const timer=setInterval(()=>void tick(),timerMilliseconds);timer.unref?.();ensureOwner();
  return {snapshot,configure,tick,retryKills,
    observe(...args){try{observe(...args);}catch(error){captureError='实时状态采集失败：'+error.message;}},
    event(...args){try{event(...args);}catch(error){captureError='实时击杀保存失败：'+error.message;}},
    reset(){cancel();latest=null;nextGsiAt=0;gsiState={...gsiState,phase:'idle',error:''};sessionId=randomUUID();sequence=0;},
    suspend(){cancel();latest=null;},
    close(){closed=true;clearInterval(timer);cancel();},
  };
}
