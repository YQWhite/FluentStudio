import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import syncFs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { defaults } from '../shared/model.mjs';
import { resultPushDefaults, validateResultPush, resultPushUrl } from '../shared/result-push.mjs';
import { MatchReportCollector } from '../server/match-report.mjs';
import { createResultPush } from '../server/result-push.mjs';
import { createTournamentManager } from '../server/tournaments.mjs';
import { startServer } from '../server/index.mjs';
import { createReceiver } from '../examples/result-receiver/receiver.mjs';

const A = '76561198000000001', B = '76561198000000002';
const config = () => {
  const settings = structuredClone(defaults);
  settings.teams.A = { ...settings.teams.A, poolId: 'team-alpha', roster: [A], side: 'CT', name: 'Alpha', series: 0 };
  settings.teams.B = { ...settings.teams.B, poolId: 'team-beta', roster: [B], side: 'T', name: 'Beta', series: 0 };
  settings.library.players = [{ steamId: A, name: 'Alias A', realName: 'Player A', country: 'CN', cameraUrl: 'https://secret.example/private' }];
  return settings;
};
function sample(round, phase, { kills = round-1, deaths = round-1, damage = 0, headshots = 0, swap = false, final = false } = {}) {
  const aSide = swap ? 'T' : 'CT', bSide = swap ? 'CT' : 'T';
  const raw = { auth: { token: 'must-not-upload' }, provider: { appid: 730 }, allplayers: {
    [A]: { name: 'Game A', team: aSide, match_stats: { kills, deaths: 0, assists: 0, mvps: kills, score: kills*2 },
      state: { health: 100, armor: 100, helmet: true, money: 3000, equip_value: 4500, round_kills: damage ? 1 : 0, round_killhs: headshots, round_totaldmg: damage },
      weapons: { weapon_0: { name: 'weapon_ak47', type: 'Rifle', state: 'active', ammo_clip: 20, ammo_reserve: 60 } } },
    [B]: { name: 'Game B', team: bSide, match_stats: { kills: 0, deaths, assists: 0, mvps: 0, score: 0 },
      state: { health: phase === 'over' || final ? 0 : 100, round_kills: 0, round_killhs: 0, round_totaldmg: 0 } },
  } };
  const score = { [aSide]: kills, [bSide]: 0 };
  const frame = { map: 'de_mirage', round, roundIndex: round-1, mapPhase: final ? 'gameover' : 'live',
    phase: final ? 'gameover' : phase, roundState: phase, score, teamSides: { A: aSide, B: bSide },
    receivedAt: round*1000 + (phase === 'freezetime' ? 0 : phase === 'live' ? 100 : 500),
    players: Object.entries(raw.allplayers).map(([id,p]) => ({ id, name: p.name, team: p.team, teamKnown: true, hp: p.state.health })),
    results: final ? { durationMs: 5000, rounds: Array.from({ length: kills }, (_,i) => ({ round: i+1, winner: 'A', side: i ? 'T' : 'CT', reason: 'ct_win_elimination' })),
      economy: Array.from({ length: kills },(_,i) => ({ round: i+1,A:4500,B:4000 })), players: [
        { id: A, name: 'Game A', team: 'A', kills, deaths: 0, assists: 0 }, { id: B, name: 'Game B', team: 'B', kills: 0, deaths, assists: 0 },
      ] } : undefined };
  return { frame, raw };
}
function collect(engine, settings = config(), id = 'match-1') {
  let last;
  for (let round = 1; round <= 2; round++) {
    const swap = round === 2;
    for (const phase of ['freezetime', 'live']) {
      const x = sample(round, phase, { swap }); engine.observe(x.frame, settings, x.raw, id, x.frame.receivedAt);
    }
    engine.event({ id: 'kill-'+round, attacker: { id: A }, victim: { id: B }, assist: null,
      weapon: 'ak47', headshot: round === 1, time: round*1000+200, wallbang: true }, sample(round,'live',{swap}).frame, 'hlae');
    const x = sample(round, 'over', { swap, kills: round, deaths: round, damage: 100, headshots: round === 1 ? 1 : 0, final: round === 2 });
    last = engine.observe(x.frame, settings, x.raw, id, x.frame.receivedAt);
  }
  return last;
}
test('local BO3 archival is independent of automatic delivery and outbound IDs', async t => {
  for (const enabled of [false, true]) for (const idMode of ['loaded', 'manual', 'empty']) {
    await t.test(`${enabled ? 'automatic' : 'disabled'} / ${idMode}`, async t => {
      const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fluent-results-binding-'));
      let settings = config(); const delivered = [];
      const manager = createTournamentManager({ directory: path.join(directory, 'tournaments'), uploadDir: directory,
        getSettings: () => settings, applySettings: value => { settings = value; } });
      const service = createResultPush({ directory: path.join(directory, 'results'), now: () => 10000,
        getPulledMatch: () => manager.binding(), onReport: (report, binding) => manager.onReport(report, binding),
        fetchImpl: async (_url, options) => { const payload = JSON.parse(options.body); delivered.push(payload);
          return Response.json({ ok: true, matchId: payload.matchId, reportId: payload.reportId }); } });
      t.after(async () => { manager.close(); service.close(); await fs.rm(directory, { recursive: true, force: true }); });
      const next = { ...resultPushDefaults, enabled, url: 'https://example.org/{matchId}', usePulledMatchId: idMode === 'loaded',
        matchId: idMode === 'manual' ? 'provider-901' : '' };
      if (enabled && idMode === 'empty') { assert.throws(() => service.configure(next), /有效的比赛 ID/); return; }
      manager.save({ id: 'cup', teams: [{ id: 'a', roster: [A] }, { id: 'b', roster: [B] }, { id: 'c' }], matches: [
        { id: 'semi-1', teamAId: 'a', teamBId: 'b', bestOf: 3 },
        { id: 'final', sourceA: { matchId: 'semi-1', outcome: 'winner' }, teamBId: 'c' } ] });
      manager.load('cup', 'semi-1'); service.configure(next);
      for (const map of ['de_mirage', 'de_nuke']) {
        collect({ observe(m, s, r) { service.observe({ ...m, map }, s, r); }, event() {} }, settings);
        const final = sample(2, 'over', { kills: 2, deaths: 2, final: true, swap: true });
        service.observe({ ...final.frame, map }, settings, final.raw);
      }
      const cup = settings.tournaments.items[0];
      assert.equal(cup.matches[0].mapResults.length, 2);
      assert.equal(cup.matches[0].scoreA, 2); assert.equal(cup.matches[0].status, 'finished');
      assert.equal(cup.matches[1].teamAId, 'a'); assert.equal(service.snapshot().reports.length, 2);
      assert.equal(delivered.length, 0, 'capturing never waits for external delivery');
      if (idMode === 'empty') {
        await assert.rejects(service.send(), /比赛 ID/);
        service.configure({ ...next, matchId: 'later-provider-id' });
      }
      for (const report of service.snapshot().reports) await service.send(report.reportId);
      assert.deepEqual(delivered.map(r => r.matchId), Array(2).fill(idMode === 'loaded' ? 'semi-1' : idMode === 'manual' ? 'provider-901' : 'later-provider-id'));
      assert.equal(JSON.stringify(delivered).includes('loaded-match'), false, 'private local bindings never leave the queue');
      assert.equal(settings.tournaments.items[0].matches[0].mapResults.length, 2, 'delivery and retries do not archive again');
    });
  }
});
test('a final receipt save failure releases the queue and retries local persistence before delivery', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fluent-results-final-save-'));
  const calls = [];
  const service = createResultPush({ directory, now: () => 10000, fetchImpl: async (_url, options) => {
    const payload = JSON.parse(options.body); calls.push({ payload, key: options.headers['Idempotency-Key'] });
    return Response.json({ ok: true, matchId: payload.matchId, reportId: payload.reportId }); } });
  t.after(async () => { service.close(); await fs.rm(directory, { recursive: true, force: true }); });
  service.configure({ ...resultPushDefaults, url: 'https://example.org/results', usePulledMatchId: false, matchId: 'fixture' });
  collect({ observe: (m, s, r) => service.observe(m, s, r), event() {} });
  const id = service.snapshot().reports[0].reportId, rename = syncFs.renameSync; let writes = 0;
  const mock = t.mock.method(syncFs, 'renameSync', (from, to) => {
    if (to.endsWith(id + '.json') && ++writes === 2) throw new Error('simulated disk lock');
    return rename(from, to);
  });
  await assert.rejects(service.send(id), /simulated disk lock/);
  let state = service.snapshot();
  assert.equal(state.busy, false); assert.equal(state.reports[0].phase, 'sent');
  assert.equal(state.reports[0].persistencePending, true); assert.match(state.reports[0].error, /远端已接收/);
  collect({ observe: (m, s, r) => service.observe({ ...m, map: 'de_nuke' }, s, r), event() {} });
  const next = service.snapshot().reports[0].reportId;
  assert.notEqual(next, id); await service.send(next);
  assert.equal(calls.length, 2, 'a later report can still be sent');
  await service.send(id);
  assert.equal(calls.length, 2, 'an acknowledged report only repairs its local receipt');
  assert.equal(service.snapshot().reports.find(r => r.reportId === id).persistencePending, false);
  assert.equal(calls[0].key, id); mock.mock.restore();
});

test('post-match reports group stable teams across side swaps and preserve exact and observed player data', () => {
  const report = collect(new MatchReportCollector());
  assert.equal(report.matchId, 'match-1'); assert.equal(report.teams.length, 2);
  const player = report.teams[0].players[0];
  assert.equal(player.name, 'Alias A'); assert.equal(player.team, 'A');
  assert.equal(player.stats.kills, 2); assert.equal(player.stats.damage, 200); assert.equal(player.stats.adr, 100);
  assert.equal(player.stats.headshots, 1); assert.equal(player.stats.headshotPercent, 50);
  assert.equal(player.stats.kastPercent, 100); assert.equal(player.stats.openingKills, 2);
  assert.equal(player.stats.mvps, 2); assert.equal(player.stats.hltvRating, null);
  assert.equal(report.teams[1].players[0].stats.kastPercent, 0);
  assert.deepEqual(report.rounds.map(r => r.players.find(p => p.steamId === A).side), ['CT', 'T']);
  assert.equal(report.coverage.completeMap, true);
  assert.equal(JSON.stringify(report).includes('must-not-upload'), false);
  assert.equal(JSON.stringify(report).includes('secret.example'), false);
  assert.equal(report.map.score.A, 2); assert.equal(report.map.winner, 'A');
});

test('late attachment and omitted end counters never invent full-map damage, headshots, KAST or ratings', () => {
  const engine = new MatchReportCollector();
  const x = sample(2, 'over', { kills: 2, deaths: 2, final: true });
  delete x.raw.allplayers[A].match_stats.mvps;
  delete x.raw.allplayers[B].match_stats.assists;
  const report = engine.observe(x.frame, config(), x.raw, 'late');
  const p = report.teams[0].players[0];
  assert.equal(p.stats.kills, 2); assert.equal(p.stats.mvps, null);
  assert.equal(p.stats.adr, null); assert.equal(p.stats.damage, null); assert.equal(p.stats.headshots, null);
  assert.equal(p.stats.kastPercent, null); assert.equal(p.stats.weaponKills, null);
  assert.equal(report.teams[1].players[0].stats.assists, null, 'normalizer defaults are not actual observed counters');
  assert.equal(report.coverage.completeMap, false);
  assert.equal(engine.observe(x.frame, config(), x.raw, 'late'), null, 'repeated end frames are latched');
});

test('long offline queues survive restart and continue beyond the first five failures', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fluent-results-offline-'));
  let clock = 10000, online = false, calls = 0;
  const options = { directory, now: () => clock, getPulledMatch: () => ({ matchId: 'offline-match', signature: 'source' }),
    fetchImpl: async (_url, request) => {
      calls++;
      if (!online) throw new TypeError('fetch failed');
      const report = JSON.parse(request.body);
      return Response.json({ ok: true, matchId: report.matchId, reportId: report.reportId });
    } };
  let service = createResultPush(options);
  t.after(async () => { service.close(); await fs.rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });
  service.configure({ ...resultPushDefaults, enabled: true, url: 'https://example.org/{matchId}/results' });
  collect({ observe: (m,s,r) => service.observe(m,s,r), event: (e,m,source) => service.event(e,m,source) });
  const id = service.snapshot().reports[0].reportId;
  for (let attempt = 1; attempt <= 6; attempt++) {
    const state = await service.send(id, { automatic: true });
    assert.equal(state.reports[0].attempts, attempt);
    assert.ok(state.reports[0].nextRetryAt > clock);
  }
  const retryAt = service.snapshot().reports[0].nextRetryAt;
  assert.equal(retryAt, clock + 300000);
  service.close();
  service = createResultPush({ ...options, getPulledMatch: () => ({ matchId: '', signature: 'source' }) });
  assert.equal(service.snapshot().effectiveMatchId, 'offline-match', 'pulled ID survives a process restart');
  clock = retryAt; online = true;
  for (let i = 0; i < 30 && service.snapshot().reports[0].phase !== 'sent'; i++) await delay(100);
  assert.equal(service.snapshot().reports[0].phase, 'sent');
  assert.equal(calls, 7);
  const final = sample(2, 'over', { kills: 2, deaths: 2, final: true, swap: true });
  service.observe(final.frame, config(), final.raw);
  assert.equal(service.snapshot().reports.length, 1, 'reconnected final frames do not duplicate an archived map');
});

test('push configuration and URL placeholders validate IDs, headers, schemes and timeouts', () => {
  assert.equal(new URL(resultPushUrl('https://example.org/{matchId}/results', '比赛 / 1')).pathname, '/%E6%AF%94%E8%B5%9B%20%2F%201/results');
  assert.throws(() => validateResultPush({ ...resultPushDefaults, enabled: true }));
  assert.throws(() => validateResultPush({ ...resultPushDefaults, token: 'bad\r\nHeader:x' }));
  assert.throws(() => resultPushUrl('file:///private', 'id'));
  assert.throws(() => resultPushUrl('https://user:pass@example.org', 'id'));
  assert.throws(() => resultPushUrl('https://example.org/{steamId}', 'id'));
});

test('a newly pulled fixture ID never relabels the map that is still playing', () => {
  const engine = new MatchReportCollector(), settings = config();
  for (const phase of ['freezetime','live','over']) {
    const x=sample(1,phase,{kills:phase==='over'?1:0,deaths:phase==='over'?1:0,final:phase==='over'});
    const binding = { tournamentId: 'cup', matchId: phase === 'freezetime' ? 'local-current' : 'local-next', signature: phase };
    const result=engine.observe(x.frame,settings,x.raw,phase==='freezetime'?'current-fixture':'next-fixture', x.frame.receivedAt, binding);
    if(result) {
      assert.equal(result.matchId,'current-fixture');
      assert.deepEqual(engine.binding(), { tournamentId: 'cup', matchId: 'local-current', signature: 'freezetime' });
      assert.equal(Object.hasOwn(result, 'localBinding'), false);
    }
  }
});

test('the documented SQLite receiver stores grouped player stats, is idempotent and authenticates reads', async t => {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'fluent-result-receiver-'));
  const token='fixture-token-with-at-least-24-characters';
  const receiver=createReceiver({token,dataDir:directory});
  const server=receiver.app.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));receiver.close();await fs.rm(directory,{recursive:true,force:true,maxRetries:20,retryDelay:100});});
  const report=collect(new MatchReportCollector());
  const endpoint=`http://127.0.0.1:${server.address().port}/api/matches/${report.matchId}/results`;
  assert.equal((await fetch(endpoint)).status,401);
  const headers={Authorization:'Bearer '+token,'Content-Type':'application/json','Idempotency-Key':report.reportId};
  for(const expected of [201,200]){
    const response=await fetch(endpoint,{method:'POST',headers,body:JSON.stringify(report)});
    assert.equal(response.status,expected);assert.equal((await response.json()).reportId,report.reportId);
  }
  const stored=await fetch(endpoint,{headers}).then(r=>r.json());
  assert.equal(stored.reports.length,1);assert.deepEqual(stored.reports[0],report);
  const invalid=structuredClone(report);invalid.teams[1].players[0].steamId=A;
  assert.equal((await fetch(endpoint,{method:'POST',headers,body:JSON.stringify(invalid)})).status,400);
  const {DatabaseSync}=await import('node:sqlite');const db=new DatabaseSync(path.join(directory,'results.sqlite'));
  const row=db.prepare('SELECT kills,deaths,team_slot FROM player_stats WHERE steam_id=?').get(A);
  assert.deepEqual({...row},{kills:2,deaths:0,team_slot:'A'});db.close();
});

test('delivery is durable and idempotent, validates the receipt, isolates accounts and cancels stale requests', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fluent-results-'));
  let owner = 'first', fail = true, resolvePending, entered;
  const calls = [];
  const fetchImpl = async (url, options) => {
    const payload = JSON.parse(options.body); calls.push({ url, options, payload });
    if (resolvePending) { entered(); await resolvePending.promise; }
    if (fail) return new Response('failure', { status: 503 });
    return Response.json({ ok: true, matchId: payload.matchId, reportId: payload.reportId });
  };
  let service = createResultPush({ directory, identity: () => owner, fetchImpl });
  t.after(async () => { service.close(); await fs.rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });
  service.configure({ ...resultPushDefaults, url: 'https://example.org/{matchId}/results', token: 'private-token',
    usePulledMatchId: false, matchId: 'match-1', retryOnFailure: false });
  const collectorFacade = { observe: (m,s,r) => service.observe(m,s,r), event: (e,m,source) => service.event(e,m,source) };
  collect(collectorFacade);
  let state = service.snapshot(); const id = state.reports[0].reportId;
  assert.equal(state.reports.length, 1); assert.equal(calls.length, 0, 'disabled auto push does not send');
  state = await service.send(id); assert.equal(state.reports[0].phase, 'error');
  assert.match(state.reports[0].error, /503/); assert.equal(calls[0].options.redirect, 'manual');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer private-token');
  assert.equal(calls[0].options.headers['Idempotency-Key'], id);
  assert.equal(calls[0].options.body.includes('private-token'), false);
  service.close(); service = createResultPush({ directory, identity: () => owner, fetchImpl });
  assert.equal(service.snapshot().reports[0].reportId, id);
  fail = false; state = await service.send(id); assert.equal(state.reports[0].phase, 'sent');
  await service.send(id); assert.equal(calls[2].payload.reportId, calls[1].payload.reportId);
  owner = 'other'; assert.equal(service.snapshot().reports.length, 0); assert.equal(service.snapshot().config.url, '');
  owner = 'first'; service.snapshot();
  resolvePending = Promise.withResolvers(); const pendingStarted = new Promise(resolve => { entered = resolve; });
  const pending = service.send(id); await pendingStarted;
  owner = 'other'; service.snapshot(); resolvePending.resolve(); await pending;
  assert.equal(service.snapshot().reports.length, 0);
});

test('manual failures retry even with automatic map-end push disabled', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fluent-results-retry-'));
  let time = 10000, requests = 0;
  const service = createResultPush({ directory, now: () => time, fetchImpl: async (_url, options) => {
    requests++; const data = JSON.parse(options.body);
    return requests === 1 ? new Response('', { status: 500 }) : Response.json({ ok: true, matchId: data.matchId, reportId: data.reportId });
  } });
  t.after(async () => { service.close(); await fs.rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });
  service.configure({ ...resultPushDefaults, url: 'https://example.org/results', usePulledMatchId: false, matchId: 'retry' });
  collect({ observe: (m,s,r) => service.observe(m,s,r), event: (e,m,source) => service.event(e,m,source) });
  await service.send(); time += 5000;
  for (let i=0;i<30 && requests<2;i++) await delay(100);
  assert.equal(requests, 2); assert.equal(service.snapshot().reports[0].phase, 'sent');
});

test('real GSI completion produces a downloadable grouped result and pushes it to the configured API', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fluent-results-api-'));
  const remote = http.createServer(async (req,res) => {
    const chunks=[]; for await (const c of req) chunks.push(c);
    const payload=JSON.parse(Buffer.concat(chunks));
    assert.equal(payload.matchId, 'api-match'); assert.equal(payload.teams[0].players[0].steamId, A);
    res.setHeader('Content-Type','application/json'); res.end(JSON.stringify({ ok:true, matchId:payload.matchId, reportId:payload.reportId }));
  });
  remote.listen(0,'127.0.0.1'); await once(remote,'listening');
  const service = await startServer({ dataDir: directory, port: 0 });
  t.after(async () => { await service.close(); await new Promise(resolve=>remote.close(resolve)); await fs.rm(directory,{recursive:true,force:true,maxRetries:20,retryDelay:100}); });
  const base='http://127.0.0.1:'+service.port;
  const call=async(route,method='GET',body)=> {const r=await fetch(base+route,{method,headers:{'Content-Type':'application/json'},...(body&&{body:JSON.stringify(body)})});return{status:r.status,body:await r.json()};};
  const token=(await fs.readFile(path.join(directory,'gsi-token'),'utf8')).trim();
  await call('/api/result-push','PUT',{...resultPushDefaults,url:`http://127.0.0.1:${remote.address().port}/results`,usePulledMatchId:false,matchId:'api-match'});
  for (const phase of ['freezetime','live','over']) {
    const x=sample(1,phase,{kills:phase==='over'?1:0,deaths:phase==='over'?1:0,damage:phase==='over'?100:0,headshots:phase==='over'?1:0});
    x.raw.auth.token=token;
    x.raw.map={name:'de_mirage',phase:phase==='over'?'gameover':'live',round:phase==='over'?1:0,
      team_ct:{score:phase==='over'?1:0},team_t:{score:0},round_wins:phase==='over'?{'1':'ct_win_elimination'}:{}};
    x.raw.round={phase,win_team:phase==='over'?'CT':undefined};
    assert.equal((await call('/gsi','POST',x.raw)).status,200);
  }
  const state=(await call('/api/result-push')).body;
  assert.equal(state.reports.length,1);
  const report=(await call('/api/result-push/reports/'+state.reports[0].reportId)).body;
  assert.equal(report.teams[0].players[0].stats.kills,1);
  assert.equal(report.teams[1].players[0].stats.deaths,1);
  assert.equal((await call('/api/result-push/send','POST',{reportId:report.reportId})).body.reports[0].phase,'sent');
  await call('/api/mode','POST',{mode:'demo'}); await call('/api/demo','POST',{scenario:'results'});
  await delay(120); assert.equal((await call('/api/result-push')).body.reports.length,1,'simulated results never enter delivery');
});
