import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { defaults } from '../shared/model.mjs';
import { dataSourceDefaults, expandSourceUrl, validateDataSource, readAvatarJson } from '../shared/data-source.mjs';
import { buildMatchImport, changedMatchData, validateMatchData } from '../server/match-data-import.mjs';
import { createDataSource } from '../server/data-source.mjs';
import { mergeTournamentDocument, validateTournaments } from '../shared/tournaments.mjs';
import { startServer } from '../server/index.mjs';

const id = index => '76561198000000' + String(index).padStart(3, '0');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aP1cAAAAASUVORK5CYII=', 'base64');
const document = () => ({ format: 'fluent-match-data', version: 1, matchId: 'match-1',
  settings: { event: '测试联赛', stage: '决赛', broadcast: { title: '即将开始', subtitle: '直播测试' }, matchRules: { bestOf: 3 } },
  players: Array.from({ length: 12 }, (_, index) => ({ steamId: id(index + 1), name: 'PLAYER ' + (index + 1), isCoach: [5, 11].includes(index) })),
  teams: { A: { id: 'team-feed-a', name: 'ALPHA', short: 'ALP', side: 'CT', series: 1, roster: [1, 2, 3, 4, 5].map(id), coachSteamId: id(6) },
    B: { id: 'team-feed-b', name: 'BRAVO', short: 'BRV', side: 'T', series: 0, roster: [7, 8, 9, 10, 11].map(id), coachSteamId: id(12) } },
  veto: [{ map: 'Ancient', pickerKey: 'A', state: 'live', score: '8 : 7' }, { map: 'Mirage', pickerKey: 'B' }, { map: 'Nuke', pickerKey: 'decider' }] });

test('following a pulled tournament schedule keeps the local UI configuration', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-schedule-settings-'));
  const feed = { format: 'fluent-tournament-data', version: 1, tournamentId: 'cup', name: 'Remote Cup', broadcastMatchId: 'match-1',
    stages: [{ id: 'stage-1', name: 'Final' }], teams: [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }],
    matches: ['match-1', 'match-2'].map(id => ({ id, stageId: 'stage-1', teamAId: 'a', teamBId: 'b', bestOf: 3 })) };
  const provider = http.createServer((_request, response) => { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(feed)); });
  provider.listen(0, '127.0.0.1'); await once(provider, 'listening');
  const service = await startServer({ port: 0, dataDir: path.join(directory, 'client') });
  t.after(async () => {
    await service.close();
    await new Promise((resolve, reject) => provider.close(error => error ? reject(error) : resolve()));
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('fluent-schedule-settings-'));
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const canvas = structuredClone(defaults.canvas);
  canvas.nodes.scoreboard = { x: 0.37, y: 0.18 };
  const local = { canvas, output: { ...defaults.output, safeArea: 32 }, visible: { ...defaults.visible, radar: false },
    broadcast: { ...defaults.broadcast, title: 'Local broadcast', sponsorLogo: '/assets/logos/g2.webp' } };
  const saved = await fetch(`http://127.0.0.1:${service.port}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(local) });
  assert.equal(saved.status, 200, await saved.text());
  const created = await fetch(`http://127.0.0.1:${service.port}/api/layouts`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Local spare layout' }) });
  assert.equal(created.status, 200, await created.text());
  const before = structuredClone(service.getSettings());
  assert.equal(before.layoutLibrary.items.length, 2);
  const styles = settings => Object.fromEntries(['canvas', 'output', 'visible', 'focus', 'radar', 'media', 'logic', 'studio', 'sponsors'].map(key => [key, settings[key]]));
  const assertLocal = () => {
    const after = service.getSettings();
    assert.deepEqual(styles(after), styles(before));
    assert.equal(after.broadcast.title, before.broadcast.title);
    assert.equal(after.broadcast.sponsorLogo, before.broadcast.sponsorLogo);
    assert.equal(after.layoutLibrary.activeId, before.layoutLibrary.activeId);
    assert.deepEqual(after.layoutLibrary.items.map(item => item.id), before.layoutLibrary.items.map(item => item.id));
    for (const item of before.layoutLibrary.items) {
      const current = after.layoutLibrary.items.find(row => row.id === item.id);
      if (item.id === before.layoutLibrary.activeId) assert.deepEqual(styles(current.configuration), styles(item.configuration));
      else assert.deepEqual(current, item);
    }
  };
  service.dataSource.configure({ ...dataSourceDefaults, sourceType: 'tournament', tournamentId: 'cup', url: `http://127.0.0.1:${provider.address().port}/schedule`, followBroadcastMatch: true });
  const result = await service.dataSource.pull();
  assert.equal(result.phase, 'success', result.error);
  assertLocal();
  assert.equal(service.tournaments.binding().matchId, 'match-1');
  feed.broadcastMatchId = 'match-2';
  feed.name = 'Updated Remote Cup';
  const refreshed = await service.dataSource.pull({ force: false });
  assert.equal(refreshed.phase, 'success', refreshed.error);
  assertLocal();
  assert.equal(service.tournaments.binding().matchId, 'match-2');
  assert.equal(service.getSettings().event, feed.name);
});

test('feed baselines are scoped by account, workspace and source and preserve local edits on return and restart', async t => {
  for (const sourceType of ['match', 'tournament']) await t.test(sourceType, async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-source-scopes-'));
    let owner = 'a', workspace = ''; const settings = new Map();
    const key = () => JSON.stringify([owner, workspace]);
    const getSettings = () => { if (!settings.has(key())) settings.set(key(), structuredClone(defaults)); return settings.get(key()); };
    const feed = sourceType === 'match' ? document() : { format: 'fluent-tournament-data', version: 1, tournamentId: 'cup', name: 'Provider Cup',
      teams: [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }], matches: [{ id: 'm', teamAId: 'a', teamBId: 'b' }] };
    if (sourceType === 'match') feed.players[0].avatar = 'https://example.org/a.png';
    const make = () => createDataSource({ directory, uploadDir: path.join(directory, 'uploads'), identity: () => owner, scope: () => workspace,
      now: () => 10000, getSettings, applySettings: value => settings.set(key(), value),
      importTournament: async input => {
        const current = getSettings(), prior = current.tournaments.items.find(row => row.id === input.tournamentId);
        const cup = mergeTournamentDocument(prior, input);
        current.tournaments = validateTournaments({ version: 1, items: [cup] });
        return { tournamentId: cup.id };
      }, fetchImpl: async url => url.endsWith('.png') ? new Response(png) : Response.json(feed) });
    let source = make();
    t.after(() => { source.close(); fs.rmSync(directory, { recursive: true, force: true }); });
    for (owner of ['a', 'b']) {
      workspace = ''; source.snapshot();
      source.configure({ ...dataSourceDefaults, enabled: true, sourceType, tournamentId: sourceType === 'tournament' ? 'cup' : '', url: 'https://example.org/feed' });
      for (workspace of ['', 'team']) {
        const state = await source.pull({ force: false });
        assert.equal(state.phase, 'success', state.error);
        const current = getSettings();
        if (sourceType === 'match') { assert.equal(current.library.players.length, 12); assert.match(current.library.players[0].avatar, /^\/uploads\//);
          current.library.players[0].avatar = `/assets/local-${owner}-${workspace}.png`; current.event = `Manual ${owner}/${workspace}`; current.veto[0].score = '12 : 11'; }
        else { assert.equal(current.tournaments.items[0].teams.length, 2); assert.equal(current.tournaments.items[0].matches.length, 1); current.tournaments.items[0].name = `Manual ${owner}/${workspace}`; }
      }
    }
    source.close(); source = make();
    for (owner of ['a', 'b']) for (workspace of ['', 'team']) {
      const state = await source.pull({ force: false }); assert.equal(state.phase, 'success', state.error);
      const current = getSettings();
      assert.equal(sourceType === 'match' ? current.event : current.tournaments.items[0].name, `Manual ${owner}/${workspace}`);
      if (sourceType === 'match') { assert.equal(current.veto[0].score, '12 : 11'); assert.equal(current.library.players[0].avatar, `/assets/local-${owner}-${workspace}.png`); }
    }
    // A different endpoint needs its own full baseline even if its fields happen to be identical.
    source.configure({ ...source.snapshot().config, url: 'https://other.example.org/feed' });
    assert.equal((await source.pull({ force: false })).phase, 'success');
    assert.equal(sourceType === 'match' ? getSettings().event : getSettings().tournaments.items[0].name,
      sourceType === 'match' ? feed.settings.event : feed.name);
    // Explicit same-scope restores invalidate the baseline; the next automatic pull is complete.
    source.invalidate(); settings.set(key(), structuredClone(defaults));
    assert.equal((await source.pull({ force: false })).phase, 'success');
    assert.equal(sourceType === 'match' ? getSettings().library.players.length : getSettings().tournaments.items[0].matches.length, sourceType === 'match' ? 12 : 1);
  });
});
test('switching workspace during a feed request discards both match and tournament results', async t => {
  for (const sourceType of ['match', 'tournament']) await t.test(sourceType, async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-source-scope-flight-'));
    let workspace = '', entered, release, writes = 0;
    const started = new Promise(resolve => { entered = resolve; }), gate = new Promise(resolve => { release = resolve; });
    const source = createDataSource({ directory, uploadDir: directory, scope: () => workspace, getSettings: () => structuredClone(defaults),
      applySettings: () => writes++, importTournament: () => { writes++; return {}; },
      fetchImpl: async () => { entered(); await gate; return Response.json(sourceType === 'match' ? document() : { format: 'fluent-tournament-data', version: 1, tournamentId: 'cup' }); } });
    t.after(() => { source.close(); fs.rmSync(directory, { recursive: true, force: true }); });
    source.configure({ ...dataSourceDefaults, sourceType, url: 'https://example.org/feed' });
    const pending = source.pull({ force: false }); await started; workspace = 'team'; source.snapshot(); release(); await pending;
    assert.equal(writes, 0); assert.equal(source.snapshot().busy, false);
    assert.equal(source.snapshot().lastSuccess, 0);
  });
});

test('request placeholders respect the chosen timezone, encode variables and reject unknown/unsafe templates', () => {
  const context = { now: new Date('2026-12-13T23:04:05.123Z'), timeZone: 'Asia/Shanghai', matchId: '决赛 & 1', steamId: id(1) };
  const url = new URL(expandSourceUrl('https://example.org/{date}/{dateCompact}?time={time}&unix={timestamp}&ms={timestampMs}&id={matchId}&steam={steamId}&weekday={weekday}', context));
  assert.equal(url.pathname, '/2026-12-14/20261214'); assert.equal(url.searchParams.get('time'), '07:04:05');
  assert.equal(url.searchParams.get('id'), context.matchId); assert.equal(url.searchParams.get('weekday'), '1'); assert.equal(url.searchParams.get('ms'), '1797203045123');
  assert.throws(() => expandSourceUrl('https://example.org/{unknown}'));
  assert.throws(() => expandSourceUrl('file:///C:/test.json'));
  assert.throws(() => expandSourceUrl('https://user:pass@example.org/data'));
  assert.throws(() => validateDataSource({ ...dataSourceDefaults, url: null }));
  assert.throws(() => readAvatarJson({}, '__proto__.avatar'));
  assert.equal(readAvatarJson({ data: { avatar: 'https://example.org/one.png' } }, 'data.avatar'), 'https://example.org/one.png');
});

test('the feed upserts both teams, all players and coaches, clears only imported legacy overrides and preserves unrelated profiles', () => {
  const settings = structuredClone(defaults);
  settings.library.players.push({ steamId: id(99), name: 'KEEP', realName: '', country: '', avatar: '' });
  settings.players[id(1)] = { name: 'OLD', avatar: '/assets/logos/g2.webp' };
  const result = buildMatchImport(settings, validateMatchData(document())).settings;
  assert.equal(result.library.players.length, 13); assert.equal(result.library.teams.length, 2);
  assert.equal(result.broadcast.coaches.A.steamId, id(6)); assert.equal(result.teams.A.roster.length, 6);
  assert.equal(result.library.players.find(player => player.steamId === id(6)).isCoach, true);
  assert.equal(result.players[id(1)].name, undefined); assert.equal(result.players[id(1)].avatar, '/assets/logos/g2.webp');
  assert.equal(result.library.players.find(player => player.steamId === id(99)).name, 'KEEP');
  const invalid = document(); invalid.teams.B.roster.push(id(1)); assert.throws(() => buildMatchImport(settings, invalid));
  assert.throws(() => validateMatchData(JSON.parse('{"format":"fluent-match-data","version":1,"settings":{"__proto__":{}}}')));
});

test('automatic refresh applies only changed provider fields and keeps locally advancing BP scores', () => {
  const first = document(), current = buildMatchImport(structuredClone(defaults), first).settings;
  current.veto[0].score = '10 : 8';
  const second = structuredClone(first); second.settings.event = '新赛事标题'; second.updatedAt = new Date().toISOString();
  const delta = changedMatchData(first, second), result = buildMatchImport(current, delta).settings;
  assert.equal(result.event, '新赛事标题'); assert.equal(result.veto[0].score, '10 : 8'); assert.equal(delta.veto, undefined); assert.equal(delta.players, undefined);
  second.veto[0].score = '13 : 8'; assert.equal(buildMatchImport(current, changedMatchData(first, second)).settings.veto[0].score, '13 : 8');
});

test('explicit veto order is sorted before application and repeated order is rejected', () => {
  const source = document(); source.veto[0].order = 3; source.veto[1].order = 1; source.veto[2].order = 2;
  const result = buildMatchImport(structuredClone(defaults), validateMatchData(source)).settings;
  assert.deepEqual(result.veto.map(row => row.map), ['Mirage', 'Nuke', 'Ancient']);
  source.veto[0].order = 1; assert.throws(() => validateMatchData(source), /order/);
});

test('real API pulls external JSON and avatar JSON, saves verified local images, and keeps settings intact on image failure', async t => {
  let body = document(), badImage = false; const requests = [];
  const remote = http.createServer((req, res) => {
    requests.push(req.url);
    if (req.url.startsWith('/feed')) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body)); }
    else if (req.url.startsWith('/avatar')) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ data: { avatar: '/image.png' } })); }
    else { res.setHeader('Content-Type', 'image/png'); res.end(badImage ? 'not-an-image' : png); }
  });
  remote.listen(0, '127.0.0.1'); await once(remote, 'listening');
  const root = 'http://127.0.0.1:' + remote.address().port, directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-data-source-'));
  body.players[0].avatarJsonUrl = ''; body.players[0].avatar = root + '/image.png';
  let service = await startServer({ port: 0, dataDir: directory, distDir: path.join(directory, 'dist') });
  t.after(async () => { await service.close(); await new Promise(resolve => remote.close(resolve)); fs.rmSync(directory, { recursive: true, force: true }); });
  const call = async (route, method = 'GET', value) => {
    const response = await fetch('http://127.0.0.1:' + service.port + '/api/' + route, { method, headers: { 'Content-Type': 'application/json' }, ...(value === undefined ? {} : { body: JSON.stringify(value) }) });
    return { status: response.status, body: await response.json() };
  };
  const config = { ...dataSourceDefaults, url: root + '/feed?date={date}&id={matchId}', matchId: 'match-1', avatarJsonUrl: root + '/avatar?steam={steamId}', avatarJsonPath: 'data.avatar' };
  assert.equal((await call('data-source', 'PUT', config)).status, 200);
  const result = await call('data-source/pull', 'POST', {}); assert.equal(result.body.phase, 'success', result.body.error);
  const saved = (await call('settings')).body;
  assert.equal(saved.library.players.length, 12); assert.equal(saved.broadcast.coaches.B.steamId, id(12));
  assert.match(saved.library.players[0].avatar, /^\/uploads\/[a-f0-9]{24}\.png$/);
  assert.ok(fs.readFileSync(path.join(directory, saved.library.players[0].avatar)).equals(png));
  assert.ok(requests.some(value => value.includes('/avatar?steam=' + id(12))));
  const before = fs.readFileSync(path.join(directory, 'settings.json'));
  badImage = true; body.settings.event = 'SHOULD NOT APPLY';
  const failed = await call('data-source/pull', 'POST', {}); assert.equal(failed.body.phase, 'error'); assert.match(failed.body.error, /图片/);
  assert.ok(fs.readFileSync(path.join(directory, 'settings.json')).equals(before));
  await service.close(); service = await startServer({ port: 0, dataDir: directory, distDir: path.join(directory, 'dist') });
  assert.equal((await call('data-source')).body.config.url, config.url);
});

test('an in-flight feed is discarded if the account changes', async t => {
  let owner = 'a', release, entered;
  const waiting = new Promise(resolve => { entered = resolve; }), gate = new Promise(resolve => { release = resolve; });
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-source-owner-')); let writes = 0;
  const source = createDataSource({ directory, uploadDir: path.join(directory, 'uploads'), identity: () => owner,
    getSettings: () => structuredClone(defaults), applySettings: () => writes++, fetchImpl: async () => { entered(); await gate; return new Response(JSON.stringify(document())); } });
  t.after(() => { source.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  source.configure({ ...dataSourceDefaults, url: 'https://example.org/feed' });
  const task = source.pull(); await waiting; owner = 'b'; release(); await task;
  assert.equal(writes, 0); assert.equal(source.snapshot().config.url, '');
});

test('the saved automatic interval fetches changed provider data while keeping live BP progress', { timeout: 6000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-source-timer-'));
  let current = structuredClone(defaults), remote = document(), clock = Date.now(), wrote;
  let pending = new Promise(resolve => { wrote = resolve; });
  const source = createDataSource({ directory, uploadDir: path.join(directory, 'uploads'), now: () => clock,
    getSettings: () => current, applySettings: value => { current = value; wrote(); },
    fetchImpl: async () => new Response(JSON.stringify(remote)) });
  t.after(() => { source.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  source.configure({ ...dataSourceDefaults, enabled: true, url: 'https://example.org/feed' });
  await pending; await new Promise(resolve => setImmediate(resolve));
  assert.equal(source.snapshot().phase, 'success'); assert.equal(current.library.players.length, 12);
  current.veto[0].score = '11 : 10'; remote.settings.event = '自动更新的赛事'; clock += 61000;
  pending = new Promise(resolve => { wrote = resolve; }); await pending;
  assert.equal(current.event, '自动更新的赛事'); assert.equal(current.veto[0].score, '11 : 10');
});

test('remote content fingerprints preserve local avatars, overrides and team logos across forced pulls and restarts', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-source-images-'));
  let current = structuredClone(defaults), image = png;
  const feed = { format: 'fluent-match-data', version: 1, players: [{ steamId: id(1), name: 'Player', avatar: 'https://example.org/a.png' }],
    teams: { A: { id: 'team-one', name: 'Team', logo: 'https://example.org/a.png' } } };
  const make = () => createDataSource({ directory, uploadDir: path.join(directory, 'uploads'), getSettings: () => current, applySettings: value => { current = value; },
    fetchImpl: async url => new Response(url.includes('/feed') ? JSON.stringify(feed) : image) });
  let source = make(); t.after(() => { source.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  source.configure({ ...dataSourceDefaults, url: 'https://example.org/feed' });
  assert.equal((await source.pull()).phase, 'success');
  current.library.players[0].avatar = '/assets/local-edit.png'; current.players[id(1)] = { avatar: '/assets/override-edit.png' };
  current.teams.A.logo = '/assets/local-team.png'; current.library.teams[0].logo = '/assets/local-team.png';
  source.close(); source = make();
  assert.equal((await source.pull()).phase, 'success');
  assert.equal(current.library.players[0].avatar, '/assets/local-edit.png'); assert.equal(current.players[id(1)].avatar, '/assets/override-edit.png');
  assert.equal(current.teams.A.logo, '/assets/local-team.png');
  image = Buffer.concat([png, Buffer.from('new remote image bytes')]);
  assert.equal((await source.pull({ force: false })).phase, 'success');
  assert.match(current.library.players[0].avatar, /^\/uploads\//); assert.notEqual(current.teams.A.logo, '/assets/local-team.png');
  assert.equal(current.players[id(1)]?.avatar, undefined);
});

test('match-start pause blocks new pulls and prevents an in-flight result from replacing live settings', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-source-paused-'));
  let active = false, writes = 0, release, entered, requests = 0;
  const waiting = new Promise(resolve => { entered = resolve; }), gate = new Promise(resolve => { release = resolve; });
  const source = createDataSource({ directory, uploadDir: directory, getSettings: () => structuredClone(defaults), applySettings: () => writes++, matchActive: () => active,
    fetchImpl: async () => { requests++; entered(); await gate; return new Response(JSON.stringify(document())); } });
  t.after(() => { source.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  source.configure({ ...dataSourceDefaults, url: 'https://example.org/feed', pauseOnMatchStart: true });
  const pending = source.pull(); await waiting; active = true; release(); await pending;
  assert.equal(writes, 0); assert.equal(source.snapshot().paused, true);
  await source.pull(); assert.equal(requests, 1);
  active = false; await source.pull(); assert.equal(writes, 1);
});
