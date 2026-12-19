import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startServer } from '../server/index.mjs';
import { defaults } from '../shared/model.mjs';
import { CinematicPredictor, normalizeZone } from '../server/observer/cinematic-predictor.mjs';
import { LEGACY_TEST_CINEMATICS } from '../server/observer/legacy-test-cinematics.mjs';
import { removableDefaultTestIds } from '../server/observer/default-camera-cleanup.mjs';

const library = JSON.parse(await fs.readFile(new URL('../observer-assets/data/cinematics.json', import.meta.url), 'utf8'));
const stock = () => LEGACY_TEST_CINEMATICS.map(zone => normalizeZone(structuredClone(zone)));

test('cleanup matches only untouched default tests and preserves modified copies and custom references', () => {
  assert.equal(removableDefaultTestIds(stock()).size, 10);
  assert.equal(removableDefaultTestIds(library.cinematics).size, 0);
  assert.equal(library.cinematics.filter(zone => zone.source === 'hlae-recorded').length, 12);
  assert.equal(library.cinematics.filter(zone => zone.source === 'mulnx-campacks').length, 62);
  for (const change of [zone => { zone.name = 'My camera'; }, zone => { zone.enabled = false; },
    zone => { zone.cameras[0].waypoints[0].x += 1; }, zone => { zone.trigger.radius += 1; },
    zone => { zone.cameras.push(structuredClone(zone.cameras[0])); }]) {
    const zones = stock();
    change(zones[0]);
    assert.equal(removableDefaultTestIds(zones).has(zones[0].id), false);
  }
  const zones = stock();
  zones.push({ ...structuredClone(zones[0]), id: 'user-camera', source: 'user-zone',
    chainRules: [{ targetZoneId: zones[0].id }], suppressionRules: [{ targetZoneIds: [zones[1].id] }] });
  const ids = removableDefaultTestIds(zones);
  assert.equal(ids.size, 8);
  assert.ok(!ids.has(zones[0].id) && !ids.has(zones[1].id));
});

test('fallback and old schema migration never add default test cameras', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fluent-no-test-cameras-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'cinematics.json');
  assert.equal(new CinematicPredictor(filename, { readOnly: true }).cinematics.length, 0);
  for (const schemaVersion of [1, 2, 3, 4]) {
    const zone = stock()[0];
    await fs.writeFile(filename, JSON.stringify({ schemaVersion, settings: {}, cinematics: [zone] }));
    const engine = new CinematicPredictor(filename, { readOnly: true });
    assert.equal(engine.cinematics.length, 1);
    assert.equal(engine.cinematics[0].id, zone.id, 'existing tests need consent before removal');
  }
});

test('all account tiers receive the main-screen prompt; consent, ownership, restart and keep are enforced', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fluent-camera-cleanup-'));
  const user = { id: 'camera-owner', tier: 'personal' };
  const bridge = { snapshot: () => ({ user }), isEditorAllowed: () => true, isResident: () => true,
    isAllowed: () => true, mount() {}, close: async () => {} };
  const custom = { ...stock()[0], id: 'my-recording', name: 'Custom camera', source: 'hlae-recorded' };
  const changed = stock()[1]; changed.name = 'Edited default';
  const observer = { version: 1, strategy: { manualSuppressEnabled: true }, onboarded: true,
    cinematicEnabled: true, campacksLibraryDecision: 'campacks-80-20261216',
    cinematics: { ...library, settings: { ...library.settings, defaultLookaheadSec: 2.5 },
      cinematics: [...library.cinematics, ...stock().filter(zone => zone.id !== changed.id), changed, custom] } };
  await fs.writeFile(path.join(directory, 'settings.json'), JSON.stringify({ ...defaults,
    _observerConfigOwner: user.id, configurationExtras: { version: 1, observer } }));
  let service;
  const start = async () => { service = await startServer({ dataDir: directory, accountBridge: bridge,
    observerResourcesDir: path.resolve('observer-assets'), port: 0 }); };
  t.after(async () => { await service?.close(); await fs.rm(directory, { recursive: true, force: true }); });
  await start();
  const request = async (body) => {
    const response = await fetch(`http://127.0.0.1:${service.port}/api/camera-test-cleanup`, body ? {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    } : {});
    return { status: response.status, value: await response.json() };
  };
  for (const tier of ['personal', 'professional', 'developer', 'flagship']) {
    user.tier = tier;
    const result = (await request()).value;
    assert.equal(result.available, true, tier);
    assert.equal(result.count, 9, tier);
  }
  user.tier = 'personal';
  const pending = (await request()).value;
  const before = JSON.parse(await fs.readFile(path.join(directory, 'settings.json'), 'utf8')).configurationExtras.observer;
  assert.equal(before.cinematics.cinematics.length, 85, 'GET must never delete tests');
  assert.equal((await request({ ...pending, choice: 'delete', account: 'wrong-account' })).status, 409);
  assert.equal((await request({ ...pending, choice: 'delete', version: 'wrong-version' })).status, 400);
  const deleted = (await request({ ...pending, choice: 'delete' })).value;
  assert.equal(deleted.removed, 9);
  assert.equal(deleted.available, false);
  const after = JSON.parse(await fs.readFile(path.join(directory, 'settings.json'), 'utf8')).configurationExtras.observer;
  assert.deepEqual(after, { ...before, cinematics: { ...before.cinematics,
    cinematics: before.cinematics.cinematics.filter(zone => !removableDefaultTestIds(before.cinematics.cinematics).has(zone.id)) } });
  assert.equal(after.cinematics.cinematics.filter(zone => zone.source === 'hlae-recorded').length, 13);
  assert.equal(after.cinematics.cinematics.filter(zone => zone.source === 'mulnx-campacks').length, 62);
  assert.equal((await request({ ...pending, choice: 'delete' })).value.removed, 0, 'repeat clicks are idempotent');
  await service.close(); await start();
  assert.equal((await request()).value.available, false, 'decision survives restart');
  user.id = 'new-personal-user';
  const foreign = (await request()).value;
  assert.equal(foreign.available, true, 'a different account still receives its own prompt');
  assert.equal(foreign.count, 0);
  assert.equal((await request({ ...foreign, choice: 'delete' })).value.removed, 0);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(directory, 'settings.json'), 'utf8')).configurationExtras.observer,
    after, 'a different account cannot change the owner configuration');
  user.id = 'camera-owner';
  user.tier = 'flagship';
  const snapshot = await fetch(`http://127.0.0.1:${service.port}/api/observer/status`).then(response => response.json());
  assert.equal(snapshot.cinematics.cinematics.length, 76, 'runtime reflects persisted cleanup');
  // A fresh configuration has its own prompt even when no test cameras remain.
  const second = await fs.mkdtemp(path.join(os.tmpdir(), 'fluent-camera-keep-'));
  await fs.writeFile(path.join(second, 'settings.json'), JSON.stringify({ ...defaults,
    _observerConfigOwner: user.id, configurationExtras: { version: 1, observer } }));
  const other = await startServer({ dataDir: second, accountBridge: bridge, observerResourcesDir: path.resolve('observer-assets'), port: 0 });
  try {
    const endpoint = `http://127.0.0.1:${other.port}/api/camera-test-cleanup`;
    const status = await fetch(endpoint).then(response => response.json());
    assert.equal(status.available, true);
    const result = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...status, choice: 'keep' }) }).then(response => response.json());
    assert.equal(result.available, false);
    assert.equal(result.removed, 0);
    assert.equal((await fetch(`http://127.0.0.1:${other.port}/api/observer/status`).then(response => response.json())).cinematics.cinematics.length, 85);
  } finally { await other.close(); await fs.rm(second, { recursive: true, force: true }); }
});
