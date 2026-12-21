import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

// Website-side sample. It is independent of Fluent Studio's account/update services.
export function createLiveReceiver({ token, dataDir='./data' }={}) {
  if(typeof token!=='string'||token.length<24||token==='replace-with-your-own-random-token')throw new Error('Set LIVE_API_TOKEN to a random secret of at least 24 characters');
  fs.mkdirSync(dataDir,{recursive:true,mode:0o700});const db=new DatabaseSync(path.join(dataDir,'live.sqlite'));
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS snapshots(match_id TEXT PRIMARY KEY,session_id TEXT NOT NULL,sequence INTEGER NOT NULL,
      message_id TEXT UNIQUE NOT NULL,captured_at INTEGER NOT NULL,received_at INTEGER NOT NULL,payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS kills(ordinal INTEGER PRIMARY KEY AUTOINCREMENT,message_id TEXT UNIQUE NOT NULL,
      match_id TEXT NOT NULL,event_id TEXT NOT NULL,received_at INTEGER NOT NULL,payload TEXT NOT NULL,UNIQUE(match_id,event_id));
    CREATE INDEX IF NOT EXISTS kills_match ON kills(match_id,ordinal);`);
  const app=express();app.disable('x-powered-by');app.get('/healthz',(_req,res)=>res.json({ok:true,service:'fluent-match-live'}));
  app.use('/api',(req,res,next)=>{
    const expected=Buffer.from('Bearer '+token),supplied=Buffer.from(req.headers.authorization||'');
    if(expected.length!==supplied.length||!timingSafeEqual(expected,supplied))return res.status(401).json({ok:false,error:'Unauthorized'});
    res.set('Cache-Control','no-store');next();
  });
  app.use(express.json({limit:'4mb',strict:true}));
  const uuid=value=>typeof value==='string'&&/^[a-f0-9-]{36}$/i.test(value);
  const matchId=value=>typeof value==='string'&&!!value.trim()&&value.length<=160&&!/[\x00-\x1f\x7f]/.test(value);
  const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
  function valid(payload,id,type,key) {
    if(!matchId(id)||!object(payload)||payload.format!=='fluent-match-live'||payload.version!==1||payload.type!==type||payload.matchId!==id||
      !uuid(payload.messageId)||key!==payload.messageId||!uuid(payload.sessionId)||!Number.isSafeInteger(payload.sequence)||payload.sequence<1||
      !Number.isFinite(Date.parse(payload.capturedAt))||typeof payload.map?.name!=='string'||payload.map.name.length>80||
      !Array.isArray(payload.teams)||payload.teams.length!==2)return false;
    const slots=new Set(),sides=new Set();
    for(const team of payload.teams){
      if(!team||!['A','B'].includes(team.slot)||slots.has(team.slot)||!['CT','T'].includes(team.side)||sides.has(team.side)||
        typeof team.name!=='string'||!Number.isFinite(team.score)||!Array.isArray(team.players)||team.players.length>128||
        team.players.some(id=>typeof id!=='string'||id.length>64))return false;
      slots.add(team.slot);sides.add(team.side);
    }
    if(type==='gsi')return object(payload.gsi)&&!Object.hasOwn(payload.gsi,'auth')&&!Object.hasOwn(payload,'auth')&&Number.isInteger(payload.intervalSeconds)&&payload.intervalSeconds>=1&&payload.intervalSeconds<=3600;
    const kill=payload.kill,player=p=>object(p)&&/^7656119\d{10}$/.test(p.steamId)&&typeof p.name==='string'&&(p.side===null&&p.team===null||['CT','T'].includes(p.side)&&['A','B'].includes(p.team));
    return object(kill)&&typeof kill.id==='string'&&kill.id.length>0&&kill.id.length<=160&&kill.source==='hlae'&&
      player(kill.attacker)&&player(kill.victim)&&(kill.assist===null||player(kill.assist))&&typeof kill.weapon==='string'&&/^[a-z0-9_]{1,40}$/.test(kill.weapon)&&
      Number.isFinite(Date.parse(kill.occurredAt))&&['headshot','wallbang','noScope','throughSmoke','attackerBlind','flashAssist','airborne'].every(key=>typeof kill[key]==='boolean');
  }
  app.post('/api/matches/:matchId/live/gsi',(req,res,next)=>{
    const p=req.body,id=req.params.matchId;if(!valid(p,id,'gsi',req.headers['idempotency-key']))return res.status(400).json({ok:false,error:'Invalid GSI snapshot'});
    try{
      const old=db.prepare('SELECT * FROM snapshots WHERE match_id=?').get(id);
      if(old&&(old.session_id===p.sessionId?p.sequence<=old.sequence:Date.parse(p.capturedAt)<old.captured_at))return res.status(204).end();
      const collision=db.prepare('SELECT match_id FROM snapshots WHERE message_id=?').get(p.messageId);
      if(collision&&collision.match_id!==id)return res.status(409).json({ok:false,error:'Message belongs to another match'});
      db.prepare(`INSERT INTO snapshots VALUES(?,?,?,?,?,?,?) ON CONFLICT(match_id) DO UPDATE SET
        session_id=excluded.session_id,sequence=excluded.sequence,message_id=excluded.message_id,captured_at=excluded.captured_at,
        received_at=excluded.received_at,payload=excluded.payload`).run(id,p.sessionId,p.sequence,p.messageId,Date.parse(p.capturedAt),Date.now(),JSON.stringify(p));
      res.status(204).end();
    }catch(error){next(error);}
  });
  app.post('/api/matches/:matchId/live/kills',(req,res,next)=>{
    const p=req.body,id=req.params.matchId;if(!valid(p,id,'kill',req.headers['idempotency-key']))return res.status(400).json({ok:false,error:'Invalid kill event'});
    try{
      const collision=db.prepare('SELECT match_id,event_id FROM kills WHERE message_id=?').get(p.messageId);
      if(collision&&(collision.match_id!==id||collision.event_id!==p.kill.id))return res.status(409).json({ok:false,error:'Message belongs to another event'});
      db.prepare('INSERT INTO kills(message_id,match_id,event_id,received_at,payload) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING')
        .run(p.messageId,id,p.kill.id,Date.now(),JSON.stringify(p));res.status(204).end();
    }catch(error){next(error);}
  });
  app.get('/api/matches/:matchId/live',(req,res)=>{
    const row=db.prepare('SELECT payload,received_at FROM snapshots WHERE match_id=?').get(req.params.matchId);
    const kills=db.prepare('SELECT ordinal,received_at,payload FROM kills WHERE match_id=? ORDER BY ordinal DESC LIMIT 20').all(req.params.matchId).reverse();
    const snapshot=row?JSON.parse(row.payload):null;
    res.json({ok:true,matchId:req.params.matchId,receivedAt:row?new Date(row.received_at).toISOString():null,
      gsiConnected:!!row&&Date.now()-row.received_at<=Math.max(15000,snapshot.intervalSeconds*2000+5000),snapshot,
      kills:kills.map(k=>({cursor:k.ordinal,receivedAt:new Date(k.received_at).toISOString(),payload:JSON.parse(k.payload)}))});
  });
  app.get('/api/matches/:matchId/live/kills',(req,res)=>{
    const after=Number(req.query.after||0),limit=Number(req.query.limit||100);
    if(!Number.isSafeInteger(after)||after<0||!Number.isInteger(limit)||limit<1||limit>200)return res.status(400).json({ok:false,error:'Invalid cursor or limit'});
    const rows=db.prepare('SELECT ordinal,received_at,payload FROM kills WHERE match_id=? AND ordinal>? ORDER BY ordinal LIMIT ?').all(req.params.matchId,after,limit);
    res.json({ok:true,matchId:req.params.matchId,cursor:rows.at(-1)?.ordinal||after,
      events:rows.map(row=>({cursor:row.ordinal,receivedAt:new Date(row.received_at).toISOString(),payload:JSON.parse(row.payload)}))});
  });
  app.use((error,_req,res,_next)=>res.status(error.type==='entity.too.large'?413:error.type==='entity.parse.failed'?400:500).json({ok:false,error:'Request could not be accepted'}));
  return{app,close:()=>db.close()};
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
  const receiver=createLiveReceiver({token:process.env.LIVE_API_TOKEN,dataDir:process.env.DATA_DIR||'./data'});
  const server=receiver.app.listen(Number(process.env.PORT||32211),process.env.HOST||'127.0.0.1',()=>console.log('Live match API listening'));
  for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>server.close(()=>{receiver.close();process.exit(0);}));
}
