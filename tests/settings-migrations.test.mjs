import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaults, merge, validateSettings } from '../shared/model.mjs';
import { migrateSettings, SETTINGS_SCHEMA_VERSION } from '../shared/settings-migrations.mjs';
import { createCanvasElement } from '../shared/canvas-elements.mjs';
import { startServer } from '../server/index.mjs';

const steamId = '76561198000000001';
const player = { steamId, name: 'Persistent Name', realName: 'Real Name', country: 'HK', avatar: '/uploads/player.webp', portrait: '/uploads/portrait.png', cameraUrl: 'https://vdo.ninja/?view=persistent', cameraEnabled: true, futurePlayer: { arbitrary: true } };
function full() {
  const settings = structuredClone(defaults);
  settings.schemaVersion = SETTINGS_SCHEMA_VERSION; settings.event = 'MY EVENT'; settings.futureGlobal = { value: [1, 2, 3] };
  settings.library = { players: [structuredClone(player)], teams: [{ id: 'team-owned', name: 'OWNED', short: 'OWN', logo: '/uploads/team.png', color: '#123456', roster: [steamId], futureTeam: 'kept' }], futureLibrary: 'kept' };
  settings.players = { [steamId]: { name: 'Legacy Alias', avatar: '/uploads/old.webp', futureOverride: 'kept' } };
  settings.teams.A.roster = [steamId]; settings.teams.A.poolId = 'team-owned'; settings.teams.A.futureTeamOption = true;
  settings.canvas.elements = [createCanvasElement('text', { id: 'custom_keep', text: 'Keep text', fontFamily: 'custom', fontAsset: '/uploads/' + 'a'.repeat(64) + '.woff2' })];
  settings.canvas.nodes = { scoreboard: { x: 0.25, scale: 1.5, deleted: true }, 'focus.name': { prefix: 'NAME ', typography: { fontSize: 24 }, css: 'color:#ffff00;' }, custom_keep: { x: 0.4, y: 0.2 } };
  settings.canvas.groups = [{ id: 'kept_group', name: 'User Group', nodes: ['scoreboard', 'custom_keep'] }];
  return settings;
}
test('current LTS settings are idempotent and retain assets, fonts, SteamID strings and unknown future fields', () => {
  const original = full(); const result = migrateSettings(original);
  assert.equal(result.changed, false); assert.equal(result.readOnly, false);
  assert.deepEqual(result.settings, original);
  assert.deepEqual(migrateSettings(result.settings).settings, original);
  assert.deepEqual(original, full(), 'Migration never mutates its input');
});
test('one invalid field is repaired without discarding unrelated match, library, camera, canvas or future data', () => {
  const original = full(); original.radar.fps = 1000;
  const result = migrateSettings(original); assert.equal(result.settings.radar.fps, defaults.radar.fps);
  for (const key of ['library', 'canvas', 'players', 'teams', 'event', 'futureGlobal']) assert.deepEqual(result.settings[key], original[key]);
  assert.deepEqual(result.issues.map((issue) => issue.path), ['radar.fps']);
  validateSettings(result.settings);
});
test('library and canvas invalid fields are independently repaired while valid row data and overrides survive', () => {
  const original = full(); original.library.players[0].cameraUrl = 'javascript:bad'; original.library.players[0].avatar = '../../bad.png';
  original.canvas.nodes['focus.name'].typography.fontSize = 999;
  original.canvas.nodes['focus.name'].typography.align = 'right'; original.canvas.nodes['focus.name'].x = 999;
  original.canvas.elements[0].fontSize = 999; original.canvas.elements[0].width = 500;
  const result = migrateSettings(original);
  const kept = result.settings.library.players[0]; assert.equal(kept.steamId, steamId); assert.equal(kept.name, player.name); assert.equal(kept.portrait, player.portrait);
  assert.equal(kept.avatar, ''); assert.equal(kept.cameraUrl, ''); assert.deepEqual(kept.futurePlayer, player.futurePlayer);
  assert.equal(result.settings.canvas.nodes['focus.name'].prefix, 'NAME '); assert.equal(result.settings.canvas.nodes['focus.name'].typography.align, 'right');
  assert.equal(result.settings.canvas.nodes['focus.name'].typography.fontSize, undefined);
  assert.equal(result.settings.canvas.nodes['focus.name'].x, undefined); assert.equal(result.settings.canvas.elements.length, 1);
  assert.equal(result.settings.canvas.elements[0].width, 500); assert.equal(result.settings.canvas.elements[0].text, 'Keep text');
  assert.equal(result.settings.canvas.elements[0].fontAsset, original.canvas.elements[0].fontAsset);
  assert.ok(Object.keys(result.settings).some((key) => key.startsWith('_fluentMigrationPreserved')));
  validateSettings(result.settings);
});
test('legacy object libraries and single sponsor migrate without converting SteamIDs to numbers', () => {
  const source = { event: 'OLD', library: { players: { [steamId]: { ...player, steamId: undefined } }, teams: {} }, broadcast: { sponsorLogo: '/uploads/sponsor.png' } };
  const result = migrateSettings(source);
  assert.equal(result.settings.schemaVersion, SETTINGS_SCHEMA_VERSION); assert.equal(result.settings.library.players[0].steamId, steamId);
  assert.equal(typeof result.settings.library.players[0].steamId, 'string');
  assert.equal(result.settings.sponsors.items[0].image, '/uploads/sponsor.png'); assert.equal(result.settings.event, 'OLD');
  assert.equal(migrateSettings(result.settings).changed, false);
});
test('valid counterpart dimensions and side are retained when a paired field needs repair', () => {
  const result = migrateSettings({ output: { width: -1, height: 2160 }, teams: { A: { side: 'bad' }, B: { side: 'CT' } } });
  assert.equal(result.settings.output.height, 2160); assert.equal(result.settings.output.width, 3840);
  assert.equal(result.settings.teams.B.side, 'CT'); assert.equal(result.settings.teams.A.side, 'T');
});
test('future schema or unsupported future canvas type is read-only and preserves all source data in input', () => {
  const source = full(); source.schemaVersion = 99; source.futureGlobal.next = true;
  const result = migrateSettings(source); assert.equal(result.readOnly, true); assert.equal(result.settings.schemaVersion, 99);
  assert.deepEqual(result.settings.futureGlobal, source.futureGlobal);
  const newerCanvas = full(); newerCanvas.canvas.elements.push({ id: 'custom_future', type: 'future-effect', source: 'keep-for-newer-release' });
  assert.equal(migrateSettings(newerCanvas).readOnly, true);
  assert.equal(newerCanvas.canvas.elements.length, 2);
});
test('startup backs up exact original bytes before migration and persists repaired settings once', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-migrate-disk-'));
  const file = path.join(dataDir, 'settings.json'); const source = full(); delete source.schemaVersion; source.radar.fps = 1000;
  const bytes = Buffer.from(JSON.stringify(source)); fs.writeFileSync(file, bytes);
  let service;
  try {
    service = await startServer({ port: 0, dataDir });
    const origin = `http://127.0.0.1:${service.port}`;
    const state = await (await fetch(origin + '/api/settings/compatibility')).json();
    assert.equal(state.readOnly, false); assert.ok(state.backup);
    assert.deepEqual(fs.readFileSync(path.join(dataDir, state.backup)), bytes);
    const loaded = await (await fetch(origin + '/api/settings')).json(); assert.equal(loaded.radar.fps, 30); assert.deepEqual(loaded.canvas, source.canvas);
    await service.close(); service = await startServer({ port: 0, dataDir });
    assert.equal(fs.readdirSync(dataDir).filter((name) => name.startsWith('settings.backup-')).length, 1);
  } finally { await service?.close(); fs.rmSync(dataDir, { recursive: true, force: true }); }
});
test('future settings and malformed JSON are never overwritten by mutations or GSI auto-sync', async () => {
  for (const bytes of [Buffer.from(JSON.stringify({ ...full(), schemaVersion: 9 })), Buffer.from('{ broken original bytes')]) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-future-readonly-')); const file = path.join(dataDir, 'settings.json'); fs.writeFileSync(file, bytes);
    let service;
    try {
      service = await startServer({ port: 0, dataDir }); const origin = `http://127.0.0.1:${service.port}`;
      assert.equal((await (await fetch(origin + '/api/health')).json()).settingsReadOnly, true);
      const response = await fetch(origin + '/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event: 'MUST NOT WRITE' }) });
      assert.equal(response.status, 409); assert.equal((await response.json()).code, 'SETTINGS_READ_ONLY');
      const cfg = await (await fetch(origin + '/api/gsi-config')).text(); const token = /"token" "([a-f0-9]+)"/.exec(cfg)[1];
      assert.equal((await fetch(origin + '/gsi', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ auth: { token }, provider: {}, map: { name: 'de_mirage' } }) })).status, 200);
      assert.deepEqual(fs.readFileSync(file), bytes);
      assert.equal(fs.readdirSync(dataDir).some((name) => name.startsWith('settings.backup-')), false);
    } finally { await service?.close(); fs.rmSync(dataDir, { recursive: true, force: true }); }
  }
});
