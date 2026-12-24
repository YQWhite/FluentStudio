import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
import { io } from 'socket.io-client';
import { startServer } from '../server/index.mjs';
import { createStudioField, getStudioValue } from '../shared/studio-fields.mjs';

const { createAccountBridge } = createRequire(import.meta.url)('../server/account-bridge.cjs');
const bootstrapDir = path.resolve('client/bootstrap');
const version = '2.2.1';
const privateMarker = 'ONLY_AUTHORIZED_HUD_FIXTURE_7f02';
const managementMarker = 'RESIDENT_MANAGEMENT_FIXTURE_2026';
const authToken = 'fixture-native-only-token-d94e';
const file = (name, value) => ({ path: name, data: Buffer.from(value).toString('base64') });
async function eventually(check, message, timeout = 4500) {
  const until = Date.now() + timeout;
  while (Date.now() < until) { const value = await check(); if (value) return value; await delay(50); }
  assert.fail(message);
}
// 用和客户端相同的格式封装模拟界面，让测试覆盖真实的校验和解包。
function seal(files) {
  const key = crypto.randomBytes(32), iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const bytes = Buffer.concat([cipher.update(zlib.gzipSync(Buffer.from(JSON.stringify({ version, files })))), cipher.final()]);
  const payload = { version, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), size: bytes.length };
  return { bytes, key, payload };
}
// 同时启动模拟云端和本机服务，分别控制账号、用量和网络状态。
async function harness(options = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-account-bridge-'));
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const privateUi = seal([file('index.html', `<!doctype html><html>${privateMarker}</html>`), file(options.badPath ? '../escape.js' : 'assets/private-ui.js', `window.__privateHUD = '${privateMarker}';`), file('assets/listen-cue.wav', fs.readFileSync(new URL('../public/assets/audio/listen-in-connect.wav', import.meta.url)))]);
  const publicUi = seal([file('index.html', `<!doctype html><html><body>${managementMarker}<script src="/assets/management.js"></script></body></html>`), file('assets/management.js', 'window.__residentManagement = true;')]);
  const residentPath = path.join(temp, 'management.enc'); fs.writeFileSync(residentPath, publicUi.bytes);
  const localUi = { path: residentPath, metadata: { ...publicUi.payload, key: publicUi.key.toString('base64') } };
  const signature = crypto.sign(null, Buffer.from(JSON.stringify(privateUi.payload)), privateKey).toString('base64');
  const user = { id: 'test-user', loginId: 'fixture-user', email: 'fixture@example.invalid', nickname: 'Fixture Nickname', tier: 'personal' };
  const policy = { heartbeatSeconds: 5, leaseSeconds: 15, developerQuotaSeconds: 12345, developerPeriodSeconds: 54321 };
  let credit = options.credit ?? 500, lease = null, lastUsed = 0, cloudUnavailable = false, sessionRevoked = false;
  let sso;
  const calls = [], authorizationChanges = [];
  const desktopGrants = new Map();
  const settleDesktop = (grant) => {
    if (!grant || !desktopGrants.has(grant.id)) return;
    desktopGrants.delete(grant.id);
    if (user.tier !== 'flagship') credit = Math.max(0, credit - grant.usedMs / 1000);
  };
  function settle() {
    if (!lease) return;
    const now = Date.now(), elapsed = Math.max(0, Math.min(now, lease.expires) - lease.last);
    if (user.tier !== 'flagship') credit = Math.max(0, credit - elapsed / 1000);
    lease.used += elapsed / 1000; lease.last += elapsed; lastUsed = lease.used;
    if (now >= lease.expires || (user.tier !== 'flagship' && credit <= 0)) lease = null;
  }
  function usage() {
    settle(); const serverNow = Date.now();
    return { allowed: credit > 0 || user.tier === 'flagship', unlimited: user.tier === 'flagship', remainingSeconds: user.tier === 'flagship' ? null : credit, totalSeconds: user.tier === 'flagship' ? null : credit + lastUsed, sessionUsedSeconds: lastUsed, resetAt: user.tier === 'developer' ? serverNow + policy.developerPeriodSeconds * 1000 : null, leaseId: lease?.id || null, leaseExpiresAt: lease?.expires || null, serverNow };
  }
  const data = () => ({ user, usage: usage(), policy });
  const cloud = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://test.invalid'); let body = '';
    for await (const part of req) body += part;
    const input = body ? JSON.parse(body) : {};
    calls.push({ route: url.pathname, input, authorization: req.headers.authorization });
    res.setHeader('Content-Type', 'application/json');
    const json = (value, status = 200) => { res.statusCode = status; res.end(JSON.stringify(value)); };
    if (cloudUnavailable) return json({ error: 'Fixture cloud unavailable' }, 503);
    if (url.pathname === '/v1/client/ui/manifest' || url.pathname === '/v1/ui/manifest') return json({ payload: privateUi.payload, signature: options.badSignature ? Buffer.alloc(64).toString('base64') : signature });
    if (url.pathname === '/v1/client/ui/bundle' || url.pathname === '/v1/ui/bundle') {
      res.setHeader('Content-Type', 'application/octet-stream');
      return res.end(options.badHash ? Buffer.concat([privateUi.bytes.subarray(0, -1), Buffer.from([privateUi.bytes.at(-1) ^ 1])]) : privateUi.bytes);
    }
    if (url.pathname === '/v1/auth/login' || url.pathname === '/v1/auth/verify') return json({ token: authToken, user });
    if (url.pathname === '/v1/auth/sso/desktop/start' && options.ssoClockOffset !== undefined) {
      const id = crypto.randomBytes(32).toString('base64url');
      const serverTime = Date.now() + options.ssoClockOffset;
      sso = { id, challenge: input.challenge };
      res.setHeader('Date', new Date(serverTime).toUTCString());
      return json({ id, code: '1234567', expiresAt: serverTime + (options.ssoExpired ? -5000 : 600000),
        url: 'https://' + (options.ssoHost || 'fluent.shamirocloud.cn') + '/api/auth/sso/desktop?id=' + id });
    }
    if (url.pathname === '/v1/auth/sso/desktop/poll' && sso) {
      if (input.id !== sso.id || crypto.createHash('sha256').update(input.verifier).digest('base64url') !== sso.challenge)
        return json({ error: 'invalid challenge' }, 403);
      return json({ token: authToken, user: { ...user, registrationId: 'fixture-sub' } });
    }
    if (req.headers.authorization !== `Bearer ${authToken}` || sessionRevoked) return json({ error: 'Missing or revoked native credentials' }, 401);
    if (url.pathname === '/v1/me') return json(data());
    if (url.pathname === '/v1/desktop/startup') {
      for (const grant of input.pending) settleDesktop(grant);
      const desktopGrant = { id: crypto.randomUUID(), budgetMs: user.tier === 'flagship' ? null : Math.floor(credit * 1000) };
      desktopGrants.set(desktopGrant.id, true);
      return json({ ...data(), desktopGrant, key: credit > 0 || user.tier === 'flagship' ? privateUi.key.toString('base64') : undefined });
    }
    if (url.pathname === '/v1/desktop/settle') { settleDesktop(input.grant); return json({ ok: true }); }
    if (url.pathname === '/v1/usage/start') {
      settle();
      if (credit <= 0 && user.tier !== 'flagship') return json({ ...data(), usage: { ...usage(), allowed: false, reason: 'No fixture credit' } });
      const now = Date.now(); lastUsed = 0;
      lease = { id: crypto.randomUUID(), last: now, used: 0, expires: now + Math.min(options.leaseMilliseconds ?? 15000, user.tier === 'flagship' ? Infinity : credit * 1000) };
      return json(data());
    }
    if (url.pathname === '/v1/usage/heartbeat') {
      settle(); if (!lease || input.leaseId !== lease.id) return json({ ...data(), usage: { ...usage(), allowed: false, reason: 'lease_expired' } });
      lease.expires = Date.now() + Math.min(options.leaseMilliseconds ?? 15000, user.tier === 'flagship' ? Infinity : credit * 1000);
      return json(data());
    }
    if (url.pathname === '/v1/usage/stop') { settle(); lease = null; return json(data()); }
    if (url.pathname === '/v1/auth/logout') return json({ ok: true });
    if (url.pathname === '/v1/redeem') { settle(); credit = 12987; return json(data()); }
    if (url.pathname === '/v1/ui/key') {
      settle(); if (!lease || lease.id !== input.leaseId) return json({ error: 'Lease required' }, 403);
      return json({ key: options.badKey ? crypto.randomBytes(32).toString('base64') : privateUi.key.toString('base64') });
    }
    if (url.pathname === '/v1/client/ui/editor-key') {
      if (!['professional', 'developer', 'flagship'].includes(user.tier)) return json({ error: 'Paid plan required', code: 'canvas_unavailable' }, 403);
      return json({ key: privateUi.key.toString('base64') });
    }
    return json({ error: 'Unknown fixture route' }, 404);
  });
  await new Promise((resolve) => cloud.listen(0, '127.0.0.1', resolve));
  const localKey = crypto.randomBytes(32);
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString(value) { const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', localKey, iv); const bytes = Buffer.concat([cipher.update(value), cipher.final()]); return Buffer.concat([iv, bytes, cipher.getAuthTag()]); },
    decryptString(value) { const decipher = crypto.createDecipheriv('aes-256-gcm', localKey, value.subarray(0, 12)); decipher.setAuthTag(value.subarray(-16)); return Buffer.concat([decipher.update(value.subarray(12, -16)), decipher.final()]).toString('utf8'); },
  };
  const config = { apiUrl: `http://127.0.0.1:${cloud.address().port}`, publicKey: publicKey.export({ type: 'spki', format: 'pem' }), uiVersion: version, startupAuthorization: options.startupAuthorization };
  const settings = { config, dataDir: path.join(temp, 'account'), bootstrapDir, safeStorage, localUi, testOnlyAllowHttp: true, onAuthorizationChange: (allowed) => authorizationChanges.push(allowed) };
  const bridge = createAccountBridge(settings);
  const distDir = path.join(temp, 'dist'); fs.mkdirSync(distDir); fs.writeFileSync(path.join(distDir, 'fallback.txt'), 'SOURCE_FALLBACK_MUST_NOT_LEAK');
  let service;
  try { service = await startServer({ port: 0, dataDir: path.join(temp, 'local'), distDir, accountBridge: bridge }); await bridge.initialize(); }
  catch (error) { await bridge.close(); await new Promise((resolve) => cloud.close(resolve)); fs.rmSync(temp, { recursive: true, force: true }); throw error; }
  const base = `http://127.0.0.1:${service.port}`;
  const api = (action, body, method = 'POST') => fetch(`${base}/api/account/${action}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  return {
    bridge, config, settings, temp, base, service, calls, authorizationChanges, api,
    count(route) { return calls.filter((item) => item.route === route).length; },
    update({ credit: nextCredit, tier, policy: nextPolicy } = {}) { settle(); if (nextCredit !== undefined) credit = nextCredit; if (tier) user.tier = tier; if (nextPolicy) Object.assign(policy, nextPolicy); },
    cloudDown() { cloudUnavailable = true; }, cloudUp() { cloudUnavailable = false; }, revokeSession() { sessionRevoked = true; },
    async close() { await service.close(); await new Promise((resolve) => cloud.close(resolve)); fs.rmSync(temp, { recursive: true, force: true }); },
  };
}
async function connectSocket(base, scope) {
  const socket = io(base, { autoConnect: false, auth: scope ? { scope } : {}, transports: ['websocket'], reconnection: false, timeout: 1000 });
  const ready = new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', (error) => { socket.disconnect(); reject(error); }); });
  socket.connect(); await ready; return socket;
}
const login = (h) => h.api('login', { loginId: 'fixture-user', password: 'fixture-password' });

test('desktop SSO opens and completes when local and server clocks differ in either direction', async () => {
  for (const ssoClockOffset of [-3600000, 3600000]) {
    const h = await harness({ ssoClockOffset });
    try {
      const handoff = await h.bridge.perform('sso-begin');
      assert.match(handoff.url, /^https:\/\/fluent\.shamirocloud\.cn\/api\/auth\/sso\/desktop\?id=/);
      assert.equal(handoff.code, '1234567');
      assert.ok(handoff.expiresInMs > 590000 && handoff.expiresInMs <= 600000);
      assert.deepEqual(await h.bridge.perform('sso-poll'), { pending: false });
      assert.equal(h.count('/v1/auth/sso/desktop/poll'), 1);
    } finally { await h.close(); }
  }
});

test('desktop SSO rejects expired handoffs and third-party confirmation pages', async () => {
  for (const [invalid, expected] of [[{ ssoExpired: true }, /过期/], [{ ssoHost: 'example.test' }, /无效/]]) {
    const h = await harness({ ssoClockOffset: 3600000, ...invalid });
    try {
      await assert.rejects(h.bridge.perform('sso-begin'), expected);
      assert.equal(h.count('/v1/auth/sso/desktop/poll'), 0);
    } finally { await h.close(); }
  }
});

test('the Observer recorder route is flagship-only and does not start the main broadcast output', async () => {
  const h = await harness();
  try {
    const loadHud = () => fetch(h.base + '/observer-hud');
    assert.equal((await loadHud()).status, 403);
    h.update({ tier: 'developer' });
    assert.equal((await login(h)).status, 200);
    assert.equal((await loadHud()).status, 403);
    assert.equal((await h.api('logout')).status, 200);
    h.update({ tier: 'flagship' });
    assert.equal((await login(h)).status, 200);
    const page = await loadHud();
    assert.equal(page.status, 200);
    assert.match(await page.text(), new RegExp(managementMarker));
    assert.match(await (await fetch(h.base + '/overlay')).text(), /output-wait/);
    assert.equal(h.count('/v1/usage/start'), 0);
    await h.api('logout');
    assert.equal((await loadHud()).status, 403);
  } finally { await h.close(); }
});

test('resident management and control socket stay available logged out while private output is locked', async () => {
  const h = await harness(); let control;
  try {
    assert.equal((await (await fetch(h.base + '/api/account')).json()).user, null);
    assert.equal((await fetch(h.base + '/api/settings')).status, 200);
    assert.equal((await fetch(h.base + '/api/health')).status, 200);
    assert.equal((await fetch(h.base + '/api/state')).status, 403);
    assert.equal((await fetch(h.base + '/fallback.txt')).status, 404);
    assert.equal((await fetch(h.base + '/gsi', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
    const html = await (await fetch(h.base)).text(); assert.match(html, new RegExp(managementMarker)); assert.doesNotMatch(html, new RegExp(privateMarker));
    assert.equal(await (await fetch(h.base + '/account')).text(), html);
    for (const route of ['/preview', '/overlay']) assert.match(await (await fetch(h.base + route)).text(), /output-wait/, 'real render routes stay blank while stopped');
    assert.match(await (await fetch(h.base + '/assets/management.js')).text(), /__residentManagement/);
    assert.equal((await fetch(h.base + '/assets/private-ui.js')).status, 404);
    control = await connectSocket(h.base, 'control'); assert.equal(control.connected, true);
    await assert.rejects(connectSocket(h.base, 'output'), /授权/);
    await eventually(() => h.count('/v1/client/ui/bundle') === 1, 'Encrypted cloud UI was not prefetched');
    assert.equal(h.count('/v1/ui/key'), 0); assert.equal(h.count('/v1/usage/start'), 0);
  } finally { control?.disconnect(); await h.close(); }
});
test('full configuration export/import stays available while usage is off but never bypasses locked game output', async () => {
  const h = await harness();
  try {
    await login(h);
    assert.equal(h.bridge.snapshot().usageEnabled, false);
    const exported = await fetch(h.base + '/api/config/export');
    assert.equal(exported.status, 200);
    assert.equal(exported.headers.get('content-disposition'), 'attachment; filename="FluentStudio-Configuration.fluentconfig"');
    const bytes = Buffer.from(await exported.arrayBuffer()); assert.equal(bytes.subarray(0, 2).toString(), 'PK');
    const imported = await fetch(h.base + '/api/config/import', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes });
    assert.equal(imported.status, 200); assert.equal((await imported.json()).ok, true);
    assert.equal(h.bridge.snapshot().usageEnabled, false); assert.equal(h.count('/v1/usage/start'), 0);
    assert.equal((await fetch(h.base + '/api/state')).status, 403);
  } finally { await h.close(); }
});
test('login, verify and redeem keep resident UI and never start billing; manual start loads private cloud assets', async () => {
  const h = await harness();
  try {
    const rootBefore = await (await fetch(h.base)).text();
    const response = await login(h); assert.equal(response.status, 200);
    const account = await response.json(); assert.equal(account.user.nickname, 'Fixture Nickname'); assert.equal(account.usageEnabled, false); assert.equal(account.usage.allowed, false); assert.equal(account.usage.leaseId, null);
    assert.doesNotMatch(JSON.stringify(account), new RegExp(authToken));
    const remaining = account.usage.remainingSeconds; await delay(400);
    assert.equal((await (await fetch(h.base + '/api/account')).json()).usage.remainingSeconds, remaining);
    assert.equal(h.count('/v1/usage/start'), 0); assert.equal(h.count('/v1/ui/key'), 0);
    assert.equal(await (await fetch(h.base)).text(), rootBefore);
    const redeem = await h.api('redeem', { code: 'FIXTURE-SINGLE-USE' }); assert.equal(redeem.status, 200);
    const afterRedeem = await redeem.json(); assert.equal(afterRedeem.usage.remainingSeconds, 12987); assert.equal(afterRedeem.usageEnabled, false); assert.equal(h.count('/v1/usage/start'), 0);
    const verify = await h.api('verify', { email: 'fixture@example.invalid', code: '123456' }); assert.equal(verify.status, 200); assert.equal((await verify.json()).usageEnabled, false); assert.equal(h.count('/v1/usage/start'), 0);
    const started = await h.api('start'); assert.equal(started.status, 200); const running = await started.json(); assert.equal(running.usageEnabled, true); assert.ok(running.usage.leaseId);
    assert.equal(h.bridge.isAllowed(), true); assert.equal(h.count('/v1/usage/start'), 1); assert.equal(h.count('/v1/ui/key'), 1);
    assert.equal(await (await fetch(h.base)).text(), rootBefore, 'Starting output must not replace the management document');
    assert.match(await (await fetch(h.base + '/assets/private-ui.js')).text(), new RegExp(privateMarker));
    const cue = await fetch(h.base + '/assets/listen-cue.wav');
    assert.equal(cue.status, 200); assert.equal(cue.headers.get('content-type'), 'audio/wav');
    assert.deepEqual(Buffer.from(await cue.arrayBuffer()), fs.readFileSync(new URL('../public/assets/audio/listen-in-connect.wav', import.meta.url)));
    assert.equal((await fetch(h.base + '/api/state')).status, 200);
    const disk = fs.readFileSync(path.join(h.temp, 'account', 'account-session.bin')); assert.equal(disk.includes(Buffer.from(authToken)), false);
    const cached = fs.readdirSync(path.join(h.temp, 'account', 'ui-cache')); assert.equal(cached.length, 1); assert.match(cached[0], /^[a-f0-9]{64}\.enc$/);
    assert.equal(fs.readFileSync(path.join(h.temp, 'account', 'ui-cache', cached[0])).includes(Buffer.from(privateMarker)), false);
  } finally { await h.close(); }
});
test('zero-credit login and redeem remain stopped until user explicitly starts', async () => {
  const h = await harness({ credit: 0 });
  try {
    assert.equal((await login(h)).status, 200);
    const refused = await h.api('start'); assert.equal(refused.status, 200); assert.equal((await refused.json()).usageEnabled, false);
    const redeemed = await h.api('redeem', { code: 'FIXTURE' }); assert.equal(redeemed.status, 200); assert.equal((await redeemed.json()).usageEnabled, false);
    assert.equal(h.count('/v1/ui/key'), 0);
    assert.equal((await (await h.api('start')).json()).usageEnabled, true);
  } finally { await h.close(); }
});
for (const [name, option] of [['invalid signature', 'badSignature'], ['tampered ciphertext hash', 'badHash'], ['invalid AES-GCM key', 'badKey'], ['unsafe archive path', 'badPath']]) {
  test(`manual start fails closed on ${name} while login and management survive`, async () => {
    const h = await harness({ [option]: true });
    try {
      const authenticated = await login(h); assert.equal(authenticated.status, 200); assert.equal((await authenticated.json()).usageEnabled, false);
      const started = await h.api('start'); assert.equal(started.status, 503); const state = await started.json(); assert.equal(state.usageEnabled, false); assert.ok(state.error);
      assert.equal(h.bridge.isAllowed(), false); assert.equal((await fetch(h.base + '/api/state')).status, 403);
      assert.match(await (await fetch(h.base)).text(), new RegExp(managementMarker)); assert.equal((await fetch(h.base + '/assets/private-ui.js')).status, 404);
      if (option === 'badSignature' || option === 'badHash') {
        assert.equal(h.count('/v1/usage/start'), 0, 'Ciphertext verification/download must complete before billing starts');
        assert.equal(h.count('/v1/usage/stop'), 0);
      } else assert.ok(h.count('/v1/usage/stop') >= 1);
    } finally { await h.close(); }
  });
}
test('stop and logout disconnect output sockets while preserving the resident control connection and idle balance', async () => {
  const h = await harness(); let control, output;
  try {
    control = await connectSocket(h.base, 'control'); await login(h); await h.api('start'); output = await connectSocket(h.base, 'output');
    const disconnected = new Promise((resolve) => output.once('disconnect', resolve));
    const stop = await h.api('stop'); assert.equal(stop.status, 200); const stopped = await stop.json(); await disconnected;
    assert.equal(stopped.usageEnabled, false); assert.equal(stopped.usage.leaseId, null); assert.equal(control.connected, true);
    const balance = stopped.usage.remainingSeconds; await delay(2500);
    const idle = await (await fetch(h.base + '/api/account')).json(); assert.equal(idle.usage.remainingSeconds, balance); assert.equal(idle.usageEnabled, false);
    assert.equal((await fetch(h.base + '/api/settings')).status, 200); assert.equal((await fetch(h.base + '/api/state')).status, 403);
    assert.equal((await fetch(h.base + '/assets/private-ui.js')).status, 404, 'Stopping immediately makes cached private code inaccessible');
    await h.api('logout'); assert.equal(control.connected, true); assert.equal(h.bridge.snapshot().user, null);
    assert.equal(fs.existsSync(path.join(h.temp, 'account', 'account-session.bin')), false);
    assert.deepEqual(h.authorizationChanges, [true, false]);
  } finally { output?.disconnect(); control?.disconnect(); await h.close(); }
});
test('credential restoration never starts or resumes a metered lease', async () => {
  const h = await harness(); let restored;
  try {
    await login(h); await h.api('start'); const starts = h.count('/v1/usage/start');
    const stops = h.count('/v1/usage/stop');
    restored = createAccountBridge(h.settings); await restored.initialize();
    assert.ok(restored.snapshot().user); assert.equal(restored.snapshot().usageEnabled, false); assert.equal(restored.snapshot().usage.leaseId, null); assert.equal(h.count('/v1/usage/start'), starts);
    assert.equal(h.count('/v1/usage/stop'), stops + 1, 'Restoration settles a previously active owned lease instead of resuming billing');
    const balance = restored.snapshot().usage.remainingSeconds; await delay(300); assert.equal(restored.snapshot().usage.remainingSeconds, balance);
  } finally { await restored?.close(); await h.close(); }
});
test('server plan, credit and policy changes arrive automatically while stopped and while running', async () => {
  const h = await harness();
  try {
    await login(h); h.update({ tier: 'developer', credit: 321, policy: { developerQuotaSeconds: 777, developerPeriodSeconds: 4567 } });
    const stopped = await eventually(() => { const x = h.bridge.snapshot(); return x.user?.tier === 'developer' && x.usage.remainingSeconds === 321 && x.policy.developerQuotaSeconds === 777 ? x : null; }, 'Off-state account did not poll server changes');
    assert.equal(stopped.usageEnabled, false); assert.equal(h.count('/v1/usage/start'), 0);
    await h.api('start'); h.update({ tier: 'flagship', policy: { developerQuotaSeconds: 888, developerPeriodSeconds: 6789 } });
    const running = await eventually(() => { const x = h.bridge.snapshot(); return x.user?.tier === 'flagship' && x.usage.unlimited && x.policy.developerQuotaSeconds === 888 ? x : null; }, 'Active account did not poll server changes');
    assert.equal(running.usageEnabled, true); assert.equal(running.policy.developerPeriodSeconds, 6789);
  } finally { await h.close(); }
});
test('all paid plans refresh canvas permission automatically while personal remains restricted independently of regular HUD', async () => {
  const h = await harness();
  const canvas = { version: 1, nodes: {}, groups: [], elements: [] };
  const patch = (body) => fetch(h.base + '/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  async function denied() {
    const preview = await fetch(h.base + '/preview?editor=1');
    assert.equal(preview.status, 403); assert.equal((await preview.json()).code, 'PAID_PLAN_REQUIRED');
    const mutation = await patch({ canvas });
    assert.equal(mutation.status, 403); assert.equal((await mutation.json()).code, 'PAID_PLAN_REQUIRED');
  }
  try {
    await denied();
    assert.equal(h.count('/v1/usage/start'), 0);
    await login(h); await denied();
    await h.api('start'); const leaseId = h.bridge.snapshot().usage.leaseId;
    assert.ok(leaseId); assert.equal(h.count('/v1/usage/start'), 1);
    for (const tier of ['personal', 'professional', 'developer', 'flagship']) {
      if (h.bridge.snapshot().user.tier !== tier) {
        h.update({ tier });
        await eventually(() => h.bridge.snapshot().user?.tier === tier, `Server refresh did not apply ${tier} plan`);
      }
      if (tier === 'personal') await denied();
      else {
        const editor = await fetch(h.base + '/preview?editor=1'); assert.equal(editor.status, 200); assert.match(await editor.text(), new RegExp(managementMarker));
        const saved = await patch({ canvas }); assert.equal(saved.status, 200); assert.deepEqual((await saved.json()).canvas, canvas);
      }
      assert.equal(h.bridge.isAllowed(), true, `${tier} still has regular HUD authorization`);
      assert.equal((await fetch(h.base + '/preview')).status, 200);
      assert.equal((await fetch(h.base + '/assets/private-ui.js')).status, 200);
      assert.equal((await fetch(h.base + '/api/state')).status, 200);
      const regular = await patch({ stage: `Allowed regular settings: ${tier}` });
      assert.equal(regular.status, 200); assert.equal((await regular.json()).stage, `Allowed regular settings: ${tier}`);
      assert.equal(h.bridge.snapshot().usage.leaseId, leaseId);
    }
    assert.equal(h.bridge.snapshot().usage.leaseId, leaseId); assert.equal(h.count('/v1/usage/start'), 1);
    h.update({ tier: 'personal' });
    await eventually(() => h.bridge.snapshot().user?.tier === 'personal', 'Automatic server refresh did not remove paid canvas permission');
    await denied();
    assert.equal((await fetch(h.base + '/api/state')).status, 200);
    assert.equal((await patch({ stage: 'HUD remains usable after downgrade' })).status, 200);
    assert.equal(h.bridge.snapshot().usage.leaseId, leaseId); assert.equal(h.count('/v1/usage/start'), 1, 'Plan changes must not start extra billing leases');
    h.update({ tier: 'developer' });
    await eventually(() => h.bridge.snapshot().user?.tier === 'developer', 'Second paid update did not arrive');
      await h.api('stop');
      const editor = await fetch(h.base + '/preview?editor=1'); assert.equal(editor.status, 200, 'Paid canvas editing stays available while output and metering are stopped');
      const saved = await patch({ canvas }); assert.equal(saved.status, 200, 'Canvas configuration remains editable while output is stopped');
      const regularPreview = await fetch(h.base + '/preview'); assert.match(await regularPreview.text(), /output-wait/);
      assert.equal((await fetch(h.base + '/api/state')).status, 403, 'Live match data remains unavailable with output off');
      assert.equal(h.bridge.snapshot().user.tier, 'developer'); assert.equal(h.bridge.snapshot().usageEnabled, false);
      assert.equal(h.bridge.snapshot().usage.leaseId, null); assert.equal(h.count('/v1/usage/start'), 1);
  } finally { await h.close(); }
});
test('paid editor loads encrypted assets without billing and leaves the simulated clock to its local preview', async () => {
  const h = await harness(); let editorSocket, outputSocket;
  try {
    h.update({ tier: 'professional' }); await login(h);
    const balance = h.bridge.snapshot().usage.remainingSeconds;
    const settings = await fetch(h.base + '/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stage: '可在停用时编辑' }) });
    assert.equal(settings.status, 200); assert.equal((await settings.json()).stage, '可在停用时编辑');
    const editor = await fetch(h.base + '/preview?editor=1'); assert.equal(editor.status, 200);
    assert.match(await (await fetch(h.base + '/assets/private-ui.js')).text(), new RegExp(privateMarker));
    assert.equal(h.count('/v1/client/ui/editor-key'), 1); assert.equal(h.count('/v1/usage/start'), 0);
    assert.equal(h.bridge.snapshot().usage.leaseId, null); assert.equal(h.bridge.snapshot().usage.remainingSeconds, balance);
    editorSocket = await connectSocket(h.base, 'editor');
    const received = [], raw = [];
    editorSocket.on('match', value => received.push(value));
    editorSocket.on('gsi', value => raw.push(value));
    await delay(180);
    assert.equal(received.length, 0, 'The server must not compete with the preview simulation clock');
    const token = /"token" "([^"]+)"/.exec(h.service.getGsiConfig())?.[1]; assert.ok(token);
    await fetch(h.base + '/api/mode', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'live' }) });
    await fetch(h.base + '/gsi', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ auth: { token }, provider: { steamid: '76561198000000000' }, map: { name: 'de_dust2', phase: 'live', round: 1, team_ct: { score: 0 }, team_t: { score: 0 } }, round: { phase: 'live' }, player: { steamid: '76561198000000000', name: 'REAL_GSI_MUST_STAY_PRIVATE', team: 'CT', state: { health: 100, armor: 100 }, weapons: {} }, allplayers: { '76561198000000000': { name: 'REAL_GSI_MUST_STAY_PRIVATE', team: 'CT', state: { health: 100, armor: 100 }, match_stats: {}, weapons: {} } } }) });
    await delay(180);
    assert.equal(received.length, 0); assert.equal(raw.length, 0, 'The editor receives neither live nor competing synthetic GSI');
    assert.ok(received.every(value => value.players.every(player => !player.name.includes('REAL_GSI'))), 'Editor preview never receives live GSI while output is off');
    assert.equal((await fetch(h.base + '/api/state')).status, 403);
    await assert.rejects(connectSocket(h.base, 'output'), /授权/);
    const stopped = await h.api('stop'); assert.equal((await stopped.json()).usageEnabled, false);
    await eventually(() => editorSocket.connected, 'Stopping HUD output must preserve canvas editor connection');
    outputSocket?.disconnect();
  } finally { outputSocket?.disconnect(); editorSocket?.disconnect(); await h.close(); }
});
test('cloud outage includes me and heartbeat; monotonic expiry disables output but retains management', async () => {
  const h = await harness({ leaseMilliseconds: 650 });
  try {
    h.update({ tier: 'flagship' });
    await login(h); await h.api('start'); assert.equal(h.bridge.isAllowed(), true); assert.equal(h.bridge.snapshot().usage.unlimited, true);
    h.cloudDown(); await delay(1100);
    assert.equal(h.bridge.isAllowed(), false); assert.equal(h.bridge.snapshot().usageEnabled, false); assert.equal((await fetch(h.base + '/api/state')).status, 403);
    assert.equal((await fetch(h.base + '/api/settings')).status, 200); assert.match(await (await fetch(h.base)).text(), new RegExp(managementMarker));
  } finally { await h.close(); }
});

test('startup authorization survives a cloud outage, toggles locally, and reconciles usage once on restart', async () => {
  const h = await harness({ startupAuthorization: true, credit: 30, leaseMilliseconds: 500 });
  let restored, output;
  try {
    assert.equal((await login(h)).status, 200);
    assert.equal(h.count('/v1/desktop/startup'), 1);
    assert.equal(h.bridge.snapshot().usageEnabled, false);
    const calls = h.calls.length;
    h.cloudDown();
    assert.equal((await (await h.api('start')).json()).usageEnabled, true);
    output = await connectSocket(h.base, 'output');
    await delay(2400);
    assert.equal(h.calls.length, calls);
    assert.equal(output.connected, true);
    assert.equal((await fetch(h.base + '/api/state')).status, 200);
    const stopped = await (await h.api('stop')).json();
    assert.equal(stopped.usageEnabled, false);
    assert.ok(stopped.usage.remainingSeconds < 28);
    await delay(400);
    assert.equal(h.bridge.snapshot().usage.remainingSeconds, stopped.usage.remainingSeconds);
    assert.equal((await (await h.api('start')).json()).usageEnabled, true);
    assert.equal(h.calls.length, calls);
    await h.bridge.close();
    assert.equal(h.count('/v1/desktop/settle'), 1);
    h.cloudUp();
    restored = createAccountBridge(h.settings);
    await restored.initialize();
    const resumed = restored.snapshot();
    assert.equal(resumed.usageEnabled, false);
    assert.ok(resumed.usage.remainingSeconds <= stopped.usage.remainingSeconds);
    assert.ok(resumed.usage.remainingSeconds > 25);
    assert.equal(h.count('/v1/desktop/startup'), 2);
    assert.equal(h.count('/v1/me'), 0);
    assert.equal(h.count('/v1/usage/heartbeat'), 0);
  } finally { output?.disconnect(); await restored?.close(); await h.close(); }
});

test('an offline desktop still stops when its finite grant is consumed', async () => {
  const h = await harness({ startupAuthorization: true, credit: 0.6 });
  try {
    await login(h);
    h.cloudDown();
    assert.equal((await (await h.api('start')).json()).usageEnabled, true);
    await eventually(() => !h.bridge.isAllowed(), 'Expired local time did not stop output');
    assert.equal((await fetch(h.base + '/api/state')).status, 403);
    assert.equal(h.bridge.snapshot().usage.reason, 'time_exhausted');
  } finally { await h.close(); }
});

test('Studio definitions require an enabled paid plan while existing page values remain usable for personal accounts', async () => {
  const existing = createStudioField('text', { id: 'field_existing_control', label: '已安装的页面控件', defaultValue: 'Original' });
  for (const tier of ['personal', 'professional', 'developer', 'flagship']) {
    const h = await harness();
    const patch = body => fetch(h.base + '/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    try {
      // A saved UI can already contain controls before this account fills their values.
      h.service.importUserConfiguration({ ...h.service.getSettings(), studio: { version: 1, fields: [existing], values: {} } });
      h.update({ tier }); await login(h); await h.api('start');
      assert.equal(h.bridge.snapshot().usageEnabled, true, tier);
      const lease = h.bridge.snapshot().usage.leaseId;
      const changed = { ...existing, label: '编辑控件定义：' + tier };
      const definitions = await patch({ studio: { version: 1, fields: [changed], values: {} } });
      if (tier === 'personal') {
        assert.equal(definitions.status, 403); assert.equal((await definitions.json()).code, 'PAID_PLAN_REQUIRED');
        const saved = await (await fetch(h.base + '/api/settings')).json(); assert.equal(saved.studio.fields[0].label, existing.label);
      } else {
        assert.equal(definitions.status, 200); assert.equal((await definitions.json()).studio.fields[0].label, changed.label);
      }
      const pageValue = await patch({ studio: { values: { field_existing_control: 'Page value: ' + tier } } });
      assert.equal(pageValue.status, 200, tier + ' may fill existing controls'); assert.equal(getStudioValue(await pageValue.json(), existing.id), 'Page value: ' + tier);
      const canvas = await patch({ canvas: { version: 1, nodes: {}, groups: [], elements: [] } });
      assert.equal(canvas.status, tier === 'personal' ? 403 : 200, tier + ' retains its existing canvas permission');
      assert.equal(h.bridge.snapshot().usage.leaseId, lease); assert.equal(h.count('/v1/usage/start'), 1, 'Settings edits never create another billing lease');
      await h.api('stop');
      const stoppedDefinitions = await patch({ studio: { version: 1, fields: [changed], values: {} } }); assert.equal(stoppedDefinitions.status, tier === 'personal' ? 403 : 200); if (tier === 'personal') assert.equal((await stoppedDefinitions.json()).code, 'PAID_PLAN_REQUIRED');
      const stoppedValue = await patch({ studio: { values: { field_existing_control: 'Config remains editable while output is stopped' } } }); assert.equal(stoppedValue.status, 200); assert.equal(getStudioValue(await stoppedValue.json(), existing.id), 'Config remains editable while output is stopped');
      assert.equal(h.count('/v1/usage/start'), 1);
    } finally { await h.close(); }
  }
});
test('revoked login and exhausted balance automatically disable active output on account refresh', async () => {
  for (const revoke of [false, true]) {
    const h = await harness(); let output;
    try {
      await login(h); await h.api('start'); output = await connectSocket(h.base, 'output');
      if (revoke) h.revokeSession(); else h.update({ credit: 0 });
      await eventually(() => !h.bridge.isAllowed(), 'Revocation/exhaustion did not close the active gate');
      await eventually(() => !output.connected, 'Output socket stayed connected after revocation/exhaustion');
      assert.equal((await fetch(h.base + '/api/state')).status, 403); assert.equal((await fetch(h.base + '/api/settings')).status, 200);
    } finally { output?.disconnect(); await h.close(); }
  }
});
test('remaining fractional seconds close the actual native gate at exhaustion', async () => {
  const h = await harness({ credit: 0.35 });
  try { await login(h); await h.api('start'); assert.equal(h.bridge.isAllowed(), true); h.cloudDown(); await delay(650); assert.equal(h.bridge.isAllowed(), false); }
  finally { await h.close(); }
});
test('production requires HTTPS while source server preserves explicit development mode', async () => {
  const h = await harness();
  try { assert.throws(() => createAccountBridge({ config: h.config, dataDir: path.join(h.temp, 'bad-http'), bootstrapDir }), /HTTPS/); }
  finally { await h.close(); }
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-development-')), dev = await startServer({ port: 0, dataDir });
  try { const base = `http://127.0.0.1:${dev.port}`; assert.equal((await fetch(base + '/api/settings')).status, 200); assert.equal((await (await fetch(base + '/api/account')).json()).development, true); }
  finally { await dev.close(); fs.rmSync(dataDir, { recursive: true, force: true }); }
});
