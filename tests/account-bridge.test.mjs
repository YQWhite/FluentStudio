import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { startServer } from '../server/index.mjs';
const { createAccountBridge } = createRequire(import.meta.url)('../server/account-bridge.cjs');
async function fixture(t, { replayEnabled = false, role = 'main' } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-optional-account-'));
  const calls = [], changes = [], states = [], keys = crypto.generateKeyPairSync('ed25519'), pendingId = 's'.repeat(43);
  let online = true, revoked = false, ssoReady = false, heldMe;
  const user = { id: 'fixture-user', nickname: 'Fixture', loginId: 'fixture', email: 'fixture@example.invalid', registrationId: 'fixture-sso', tier: 'personal' };
  const cloud = http.createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    const input = body ? JSON.parse(body) : {};
    calls.push({ route: req.url, method: req.method, modern: req.headers['x-fluent-client'], token: req.headers.authorization, input });
    res.setHeader('Content-Type', 'application/json');
    const json = data => res.end(JSON.stringify(data));
    if (!online) { res.statusCode = 503; return json({ error: 'Fixture offline' }); }
    if (req.url === '/v1/auth/login') return json({ token: 'fixture-native-only-token', user });
    if (req.url === '/v1/auth/sso/desktop/start') return json({ id: pendingId, code: '1234567', url: 'https://fluent.shamirocloud.cn/api/auth/sso/desktop?id=' + pendingId, expiresAt: Date.now() + 600000 });
    if (req.url === '/v1/auth/sso/desktop/poll') return json(ssoReady ? { token: 'fixture-native-only-token', user } : { pending: true });
    if (revoked) { res.statusCode = 401; return json({ error: 'Login expired' }); }
    if (req.url === '/v1/me') {
      if (req.method === 'PATCH') Object.assign(user, input);
      const value = structuredClone(user), held = heldMe; heldMe = undefined;
      if (held) { held.enter(); await held.wait; }
      return json({ user: value, usage: { allowed: false, remainingSeconds: 0 } });
    }
    if (req.url === '/v1/desktop/identity') {
      const payload = { type: 'fluent-lan-v1', user: user.id, device: input.deviceId, role: input.role, key: input.replayKey, expires: Date.now() + 86400000 };
      return json({ publicKey: keys.publicKey.export({ type: 'spki', format: 'pem' }), replayTicket: { payload, signature: crypto.sign(null, Buffer.from(JSON.stringify(payload)), keys.privateKey).toString('base64') } });
    }
    if (req.url === '/v1/auth/logout') return json({ ok: true });
    if (req.url === '/v1/sync/state') return json({ enabled: false });
    res.statusCode = 404; json({ error: 'Fixture route missing' });
  });
  await new Promise(resolve => cloud.listen(0, '127.0.0.1', resolve));
  const safeStorage = { isEncryptionAvailable: () => true, encryptString: text => Buffer.from('fixture-wrapped:' + Buffer.from(text).toString('base64')), decryptString: bytes => Buffer.from(bytes.toString().slice('fixture-wrapped:'.length), 'base64').toString() };
  const config = { apiUrl: 'http://127.0.0.1:' + cloud.address().port, replayEnabled, role };
  const bridge = createAccountBridge({ config, dataDir: directory, safeStorage, testOnlyAllowHttp: true, onAccountChange: id => changes.push(id), onStateChange: () => states.push(bridge.snapshot()) });
  await bridge.initialize();
  t.after(async () => { await bridge.close(); cloud.closeAllConnections(); await new Promise(resolve => cloud.close(resolve)); assert.equal(path.dirname(directory), os.tmpdir()); fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  return { directory, bridge, config, safeStorage, calls, changes, states, online(value) { online = value; }, revoke() { revoked = true; }, completeSso() { ssoReady = true; }, holdNextRefresh() { let enter, release; const entered = new Promise(resolve => { enter = resolve; }), wait = new Promise(resolve => { release = resolve; }); heldMe = { enter, wait }; return { entered, release }; } };
}
test('local output, settings, canvas and simulation work without an account or cloud request', async t => {
  const f = await fixture(t), server = await startServer({ port: 0, dataDir: f.directory, accountBridge: f.bridge });
  t.after(() => server.close()); const origin = 'http://127.0.0.1:' + server.port;
  assert.equal(f.bridge.snapshot().user, null); assert.equal(f.bridge.isAllowed(), true); assert.equal(f.bridge.isEditorAllowed(), true); assert.ok(f.bridge.observerIdentity());
  assert.equal((await fetch(origin + '/api/state')).status, 200);
  const settings = await fetch(origin + '/api/settings').then(r => r.json());
  const saved = await fetch(origin + '/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ canvas: settings.canvas, announcement: { title: 'Guest saved' } }) });
  assert.equal(saved.status, 200); assert.equal((await saved.json()).announcement.title, 'Guest saved');
  assert.equal((await fetch(origin + '/api/mode', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'demo' }) })).status, 200);
  assert.equal((await fetch(origin + '/api/tournaments')).status, 200);
  assert.equal(f.calls.length, 0);
});
test('login stores credentials natively, exposes no tier or timer, and never calls a billing endpoint', async t => {
  const f = await fixture(t); await f.bridge.perform('login', { loginId: 'fixture', password: 'fixture-only-password' });
  const state = f.bridge.snapshot(); assert.equal(state.user.id, 'fixture-user');
  assert.equal('tier' in state.user, false); assert.equal('usage' in state, false); assert.equal('usageEnabled' in state, false);
  assert.ok(!JSON.stringify(state).includes('fixture-native-only-token'));
  assert.ok(!fs.readFileSync(path.join(f.directory, 'account-session.bin'), 'utf8').includes('fixture-native-only-token'));
  assert.deepEqual(f.changes, ['fixture-user']); assert.ok(f.calls.every(call => call.modern === 'open-source'));
  assert.ok(f.calls.every(call => !/usage|startup|settle|ui\/key/.test(call.route)));
  await f.bridge.cloudRequest('/v1/sync/state'); assert.equal(f.calls.at(-1).token, 'Bearer fixture-native-only-token');
  f.online(false); await assert.rejects(f.bridge.cloudRequest('/v1/sync/state'), /Fixture offline/);
  assert.equal(f.bridge.isAllowed(), true); assert.equal(f.bridge.isEditorAllowed(), true);
});
test('logout and expired cloud identity do not disable local functionality', async t => {
  const f = await fixture(t); await f.bridge.perform('login', {}); f.revoke();
  await assert.rejects(f.bridge.cloudRequest('/v1/sync/state'), /Login expired/);
  assert.equal(f.bridge.snapshot().user, null); assert.equal(f.bridge.isAllowed(), true);
  assert.equal(fs.existsSync(path.join(f.directory, 'account-session.bin')), false);
  await f.bridge.perform('logout'); assert.equal(f.bridge.isAllowed(), true);
});
test('SSO retains challenge handoff, cancellation and native-only token exchange', async t => {
  const f = await fixture(t), handoff = await f.bridge.perform('sso-begin');
  assert.equal(handoff.code, '1234567'); assert.ok(handoff.expiresInMs > 500000); assert.equal('verifier' in handoff, false);
  assert.deepEqual(await f.bridge.perform('sso-poll'), { pending: true });
  f.completeSso(); assert.deepEqual(await f.bridge.perform('sso-poll'), { pending: false });
  assert.equal(f.bridge.snapshot().user.registrationId, 'fixture-sso');
  const start = f.calls.find(call => call.route.endsWith('/start')), poll = f.calls.find(call => call.route.endsWith('/poll'));
  assert.equal(start.input.challenge, crypto.createHash('sha256').update(poll.input.verifier).digest('base64url'));
  await f.bridge.perform('sso-begin'); await f.bridge.perform('sso-cancel');
  await assert.rejects(f.bridge.perform('sso-poll'), /已过期/);
});
test('pairing uses an authenticated device identity without a desktop budget', async t => {
  const f = await fixture(t, { replayEnabled: true, role: 'replay' }); await f.bridge.perform('login', {});
  const identity = f.bridge.replayIdentity(); assert.equal(identity.ticket.payload.role, 'replay');
  assert.equal(identity.ticket.payload.user, 'fixture-user');
  assert.ok(crypto.verify(null, Buffer.from(JSON.stringify(identity.ticket.payload)), identity.signingKey, Buffer.from(identity.ticket.signature, 'base64')));
  assert.equal(f.bridge.snapshot().deviceRole, 'replay'); assert.ok(!f.calls.some(call => call.route.includes('/desktop/startup')));
  await f.bridge.perform('logout'); assert.equal(f.bridge.replayIdentity(), null); assert.equal(f.bridge.isAllowed(), true);
});
test('restored identity still uses encrypted storage and cloud route restrictions', async t => {
  const f = await fixture(t); await f.bridge.perform('login', {});
  const restored = createAccountBridge({ config: f.config, dataDir: f.directory, safeStorage: f.safeStorage, testOnlyAllowHttp: true });
  t.after(() => restored.close()); await restored.initialize(); assert.equal(restored.snapshot().user.id, 'fixture-user');
  assert.throws(() => restored.cloudRequest('/v1/admin/users'), /未知同步接口/);
  await assert.rejects(restored.perform('start'), /未知账号操作/);
  await assert.rejects(restored.perform('redeem', { code: 'unused' }), /未知账号操作/);
});

test('a periodic identity refresh completes before queued profile changes', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const f = await fixture(t); await f.bridge.perform('login', {});
  const held = f.holdNextRefresh(); t.mock.timers.tick(60000); await held.entered;
  const updated = f.bridge.perform('profile', { nickname: 'Changed profile' });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.calls.filter(call => call.method === 'PATCH').length, 0, 'profile mutation waits for the older read');
  } finally { held.release(); }
  await updated;
  assert.equal(f.bridge.snapshot().user.nickname, 'Changed profile');
  assert.equal(f.states.at(-1).user.nickname, 'Changed profile');
});

test('cloud failures and recovery notify the renderer without changing the account context', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const f = await fixture(t); await f.bridge.perform('login', {});
  const until = async predicate => { for (let count = 0; count < 200; count++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); } assert.fail('Account state did not update'); };
  f.online(false); t.mock.timers.tick(60000); await until(() => !!f.states.at(-1)?.error);
  assert.equal(f.states.at(-1).error, 'Fixture offline');
  f.online(true); t.mock.timers.tick(60000); await until(() => !f.states.at(-1)?.error);
  assert.equal(f.states.at(-1).user.id, 'fixture-user');
  assert.deepEqual(f.changes, ['fixture-user'], 'recovery must not reset the workspace or cloud sync');
});

test('refresh keeps current website profile fields and does not switch configuration ownership', async t => {
  const f = await fixture(t); await f.bridge.perform('login', {});
  const avatar = 'https://profile.shamirocloud.cn/media/avatar/fixture';
  await f.bridge._test.request('/v1/me', { nickname: 'Updated website name', avatar }, 'PATCH');
  const state = await f.bridge.perform('refresh');
  assert.equal(state.user.nickname, 'Updated website name'); assert.equal(state.user.avatar, avatar);
  assert.equal(f.states.at(-1).user.avatar, avatar); assert.deepEqual(f.changes, ['fixture-user']);
  await f.bridge.perform('logout'); await f.bridge.perform('refresh'); assert.equal(f.bridge.snapshot().user, null);
});
