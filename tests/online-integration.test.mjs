import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { io } from 'socket.io-client';
import unzipper from 'unzipper';
import { freeFixture } from '../cloud/tests/helpers/open-source.mjs';
import { startServer } from '../server/index.mjs';
import { demoFrame } from '../server/demo.mjs';
import { gsiFromMatch } from '../shared/gsi-fields.mjs';
const { createAccountBridge } = createRequire(import.meta.url)('../server/account-bridge.cjs');

test('guest broadcast and configuration remain live through optional cloud login, pairing identity and logout', async t => {
  const h = await freeFixture(t), user = await h.user('personal'), dataDir = path.join(h.directory, 'desktop');
  const bridge = createAccountBridge({ config: { apiUrl: h.origin, replayEnabled: true }, dataDir, testOnlyAllowHttp: true,
    safeStorage: { isEncryptionAvailable: () => true, encryptString: text => Buffer.from(Buffer.from(text).toString('base64')), decryptString: bytes => Buffer.from(bytes.toString(), 'base64').toString() } });
  await bridge.initialize();
  const main = await startServer({ port: 0, dataDir, accountBridge: bridge });
  t.after(() => main.close()); const origin = 'http://127.0.0.1:' + main.port;
  async function local(route, body, method = body === undefined ? 'GET' : 'POST') {
    const response = await fetch(origin + route, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    assert.equal(response.status, 200, route); return response.json();
  }
  assert.equal((await local('/api/account')).user, null);
  await local('/api/settings', { announcement: { title: 'Guest broadcast' } }, 'PATCH');
  const settings = await local('/api/settings');
  const match = demoFrame(100, 'normal', settings.teams, settings.matchRules);
  const ids = new Map(match.players.map((player, index) => [player.id, String(76561198000000001n + BigInt(index))]));
  match.observed = ids.get(match.observed); match.players = match.players.map(player => ({ ...player, id: ids.get(player.id) }));
  const raw = gsiFromMatch(match); raw.auth = { token: fs.readFileSync(path.join(dataDir, 'gsi-token'), 'utf8').trim() };
  const socket = io(origin, { auth: { scope: 'control' }, forceNew: true }); t.after(() => socket.close()); await once(socket, 'connect');
  const received = once(socket, 'match'); await local('/gsi', raw); const [frame] = await received;
  assert.equal(frame.players.length, 10); assert.equal((await local('/api/state')).status.connected, true);
  const credentials = h.db.prepare('SELECT login_id FROM users WHERE id=?').get(user.id);
  await bridge.perform('login', { loginId: credentials.login_id, password: user.password });
  const account = await local('/api/account'); assert.equal(account.user.id, user.id); assert.equal('usage' in account, false); assert.equal('tier' in account.user, false);
  assert.equal(bridge.replayIdentity().ticket.payload.user, user.id);
  assert.equal((await bridge.cloudRequest('/v1/sync/state')).enabled, false);
  assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM leases').get().n, 0);
  const exported = await fetch(origin + '/api/config/export'); assert.equal(exported.status, 200);
  const zip = await unzipper.Open.buffer(Buffer.from(await exported.arrayBuffer())), exportedSettings = JSON.parse((await zip.files.find(file => file.path === 'settings.json').buffer()).toString());
  assert.equal(exportedSettings.announcement.title, 'Guest broadcast'); assert.ok(!JSON.stringify(exportedSettings).includes(user.token));
  await bridge.perform('logout'); assert.equal(bridge.snapshot().user, null);
  assert.equal(socket.connected, true); assert.equal((await local('/api/state')).status.connected, true);
  await local('/api/settings', { announcement: { title: 'Guest after logout' } }, 'PATCH');
  assert.equal((await local('/api/settings')).announcement.title, 'Guest after logout');
  assert.throws(() => bridge.cloudRequest('/v1/sync/state'), error => error.status === 401);
  assert.equal((await fetch(origin + '/api/settings', { method: 'PATCH', headers: { Origin: 'https://foreign.invalid', 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
});
