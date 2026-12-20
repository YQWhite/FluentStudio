import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

// Independent sample receiver. Nothing here is mounted on Fluent Studio's production cloud API.
export function createReceiver({ token, dataDir = './data' } = {}) {
  if (typeof token !== 'string' || token.length < 24 || token === 'replace-with-your-own-random-token')
    throw new Error('Set RESULT_API_TOKEN to a random secret of at least 24 characters');
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(dataDir, 'results.sqlite'));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS matches (match_id TEXT PRIMARY KEY, event TEXT, stage TEXT, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS reports (report_id TEXT PRIMARY KEY, match_id TEXT NOT NULL REFERENCES matches(match_id),
      map_name TEXT NOT NULL, finished_at TEXT NOT NULL, payload TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS reports_match ON reports(match_id);
    CREATE TABLE IF NOT EXISTS player_stats (report_id TEXT NOT NULL REFERENCES reports(report_id) ON DELETE CASCADE,
      match_id TEXT NOT NULL, steam_id TEXT NOT NULL, team_slot TEXT NOT NULL, team_id TEXT NOT NULL, name TEXT NOT NULL,
      kills INTEGER, deaths INTEGER, assists INTEGER, adr REAL, headshots INTEGER, kast REAL, player_json TEXT NOT NULL,
      PRIMARY KEY(report_id, steam_id));
    CREATE INDEX IF NOT EXISTS players_match ON player_stats(match_id, team_slot);`);
  const readReport = db.prepare('SELECT match_id FROM reports WHERE report_id=?');
  const matchStatement = db.prepare(`INSERT INTO matches(match_id,event,stage,updated_at) VALUES(?,?,?,?)
    ON CONFLICT(match_id) DO UPDATE SET event=excluded.event,stage=excluded.stage,updated_at=excluded.updated_at`);
  const reportStatement = db.prepare(`INSERT INTO reports(report_id,match_id,map_name,finished_at,payload) VALUES(?,?,?,?,?)
    ON CONFLICT(report_id) DO UPDATE SET payload=excluded.payload,finished_at=excluded.finished_at`);
  const deletePlayers = db.prepare('DELETE FROM player_stats WHERE report_id=?');
  const insertPlayer = db.prepare('INSERT INTO player_stats VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)');
  const app = express(); app.disable('x-powered-by');
  app.get('/healthz', (_req,res) => res.json({ ok: true }));
  app.use('/api', (req,res,next) => {
    const expected = Buffer.from('Bearer '+token), supplied = Buffer.from(req.headers.authorization || '');
    if (expected.length !== supplied.length || !timingSafeEqual(expected,supplied)) return res.status(401).json({ ok:false,error:'Unauthorized' });
    res.set('Cache-Control','no-store'); next();
  });
  app.use(express.json({ limit: '8mb', strict: true }));
  app.post('/api/matches/:matchId/results', (req,res,next) => {
    const p = req.body, id = req.params.matchId;
    const invalid = () => res.status(400).json({ ok:false,error:'Invalid fluent-match-result payload' });
    if (typeof id !== 'string' || !id.trim() || id.length > 160 || /[\u0000-\u001f\u007f]/.test(id) ||
      !p || p.format !== 'fluent-match-result' || p.version !== 1 || p.matchId !== id ||
      typeof p.reportId !== 'string' || !/^[a-f0-9-]{36}$/.test(p.reportId) || p.map?.id !== p.reportId ||
      req.headers['idempotency-key'] !== p.reportId || typeof p.map?.name !== 'string' ||
      !Number.isFinite(Date.parse(p.map.finishedAt)) || !Array.isArray(p.teams) || p.teams.length !== 2 ||
      !Array.isArray(p.rounds) || p.rounds.length > 256) return invalid();
    const seen = new Set(), teams = new Set();
    for (const team of p.teams) {
      if (!team || !['A','B'].includes(team.slot) || teams.has(team.slot) || typeof team.id !== 'string' ||
          !Array.isArray(team.players) || team.players.length > 64) return invalid();
      teams.add(team.slot);
      for (const player of team.players) {
        if (!player || !/^7656119\d{10}$/.test(player.steamId) || seen.has(player.steamId) || player.team !== team.slot ||
            typeof player.name !== 'string' || !player.stats || typeof player.stats !== 'object') return invalid();
        seen.add(player.steamId);
      }
    }
    const existing = readReport.get(p.reportId);
    if (existing && existing.match_id !== id) return res.status(409).json({ ok:false,error:'reportId belongs to another matchId' });
    const stat = v => typeof v === 'number' && Number.isFinite(v) ? v : null;
    try {
      db.exec('BEGIN IMMEDIATE');
      matchStatement.run(id, p.competition?.event || '', p.competition?.stage || '', new Date().toISOString());
      reportStatement.run(p.reportId,id,p.map.name,p.map.finishedAt,JSON.stringify(p));
      deletePlayers.run(p.reportId);
      for (const team of p.teams) for (const player of team.players) {
        const s=player.stats;
        insertPlayer.run(p.reportId,id,player.steamId,team.slot,team.id,player.name,
          stat(s.kills),stat(s.deaths),stat(s.assists),stat(s.adr),stat(s.headshots),stat(s.kastPercent),JSON.stringify(player));
      }
      db.exec('COMMIT');
      res.status(existing ? 200 : 201).json({ ok:true,matchId:id,reportId:p.reportId });
    } catch (error) { db.exec('ROLLBACK'); next(error); }
  });
  app.get('/api/matches/:matchId/results', (req,res) => {
    const rows=db.prepare('SELECT payload FROM reports WHERE match_id=? ORDER BY finished_at,report_id').all(req.params.matchId);
    res.json({ ok:true,matchId:req.params.matchId,reports:rows.map(row=>JSON.parse(row.payload)) });
  });
  app.use((error,_req,res,_next) => {
    const status = error.type === 'entity.too.large' ? 413 : error.type === 'entity.parse.failed' ? 400 : 500;
    res.status(status).json({ ok:false,error:'Request could not be accepted' });
  });
  return { app, close: () => db.close() };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const receiver=createReceiver({ token:process.env.RESULT_API_TOKEN,dataDir:process.env.DATA_DIR || './data' });
  const server=receiver.app.listen(Number(process.env.PORT || 32210),process.env.HOST || '127.0.0.1',()=>console.log('Match result API listening'));
  for (const signal of ['SIGINT','SIGTERM']) process.on(signal,()=>server.close(()=>{receiver.close();process.exit(0);}));
}
