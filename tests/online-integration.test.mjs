import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { io } from 'socket.io-client';
import { config } from '../cloud/config.mjs';
import { createApi } from '../cloud/api.mjs';
import { createAdmin } from '../cloud/admin.mjs';
import { publishUi } from '../cloud/ui-bundle.mjs';
import { totp } from '../cloud/crypto.mjs';
import { startServer } from '../server/index.mjs';

const { createAccountBridge, CloudError } = createRequire(import.meta.url)('../server/account-bridge.cjs');
const releaseVersion = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

// 测试使用临时端口，分别运行账号 API 和发布服务。
async function listen(app) {
  const server = await new Promise((resolve) => { const pending = app.listen(0, '127.0.0.1', () => resolve(pending)); });
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}
async function jsonRequest(base, route, body, headers = {}, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(base + route, {
    method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15000),
  });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { response, data };
}
async function eventually(check, description, timeout = 6500) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await delay(100);
  }
  assert.fail(description);
}
function encryptedStorage() {
  const key = crypto.randomBytes(32);
  return {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
    },
    decryptString(value) {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, value.subarray(0, 12));
      decipher.setAuthTag(value.subarray(12, 28));
      return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString('utf8');
    },
  };
}

test('real API, admin, email OTP, CDK, signed UI, GSI and native lease integrate end to end', { timeout: 30000 }, async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-online-integration-'));
  const cfg = config({ dataDir: path.join(temp, 'cloud'), cookieSecure: false, adminOrigin: 'http://admin.integration.invalid' });
  const inbox = [];
  const transport = { sendMail: async (mail) => { inbox.push(mail); }, verify: async () => true };
  let api, admin, apiHttp, adminHttp, bridge, local, socket;
  try {
    // Use independent SQLite connections and HTTP servers, like the separately deployed services.
    api = createApi({ config: cfg, mail: { transport } });
    admin = createAdmin({ config: cfg, mail: { transport } });
    apiHttp = await listen(api.app); adminHttp = await listen(admin.app);
    const artifact = path.resolve('build-online/cloud-ui/ui.bundle.gz');
    const graphPath = path.resolve('build-online/cloud-ui/management-graph.json');
    let packedFile = artifact, residentFiles;
    const fixtureManagement = [
      { path: 'index.html', data: Buffer.from('<!doctype html><html><body><div id="root">RESIDENT_INTEGRATION_MANAGEMENT</div><script type="module" src="/assets/management-integration.js"></script></body></html>').toString('base64') },
      { path: 'assets/management-integration.js', data: Buffer.from('window.__residentIntegration = true;').toString('base64') },
    ];
    const actualBundle = fs.existsSync(artifact) ? JSON.parse(zlib.gunzipSync(fs.readFileSync(artifact)).toString('utf8')) : null;
    const graph = fs.existsSync(graphPath) ? JSON.parse(fs.readFileSync(graphPath, 'utf8')) : null;
    if (actualBundle?.version === releaseVersion && graph?.version === releaseVersion && graph.residentFiles?.length && graph.residentFiles.every((name) => fs.existsSync(path.resolve('build-online/ui-dist', name)))) {
      residentFiles = graph.residentFiles.map((name) => ({ path: name, data: fs.readFileSync(path.resolve('build-online/ui-dist', name)).toString('base64') }));
    } else {
      packedFile = path.join(temp, 'ui.bundle.gz');
      residentFiles = fixtureManagement;
      fs.writeFileSync(packedFile, zlib.gzipSync(Buffer.from(JSON.stringify({ version: releaseVersion, files: [
        { path: 'index.html', data: Buffer.from('<!doctype html><html><body><div id="root"></div><script type="module" src="/assets/integration.js"></script></body></html>').toString('base64') },
        { path: 'assets/integration.js', data: Buffer.from('window.__integration = true;').toString('base64') },
      ] }))));
    }
    const privateBundle = JSON.parse(zlib.gunzipSync(fs.readFileSync(packedFile)).toString('utf8'));
    const privateAssetPath = '/' + privateBundle.files.find((file) => /\.js$/.test(file.path)).path;
    const residentKey = crypto.randomBytes(32), residentIv = crypto.randomBytes(12);
    const residentCipher = crypto.createCipheriv('aes-256-gcm', residentKey, residentIv);
    const residentBytes = Buffer.concat([residentCipher.update(zlib.gzipSync(Buffer.from(JSON.stringify({ version: releaseVersion, files: residentFiles })))), residentCipher.final()]);
    const residentPath = path.join(temp, 'resident-management.enc'); fs.writeFileSync(residentPath, residentBytes);
    const localUi = { path: residentPath, metadata: { version: releaseVersion, key: residentKey.toString('base64'), iv: residentIv.toString('base64'), tag: residentCipher.getAuthTag().toString('base64'), size: residentBytes.length, sha256: crypto.createHash('sha256').update(residentBytes).digest('hex') } };
    const published = publishUi(cfg, packedFile);
    t.diagnostic(`Published v${releaseVersion}: ${published.files} UI files (${published.size} encrypted bytes); matching release artifact ${packedFile === artifact ? 'used' : 'not yet built, compact fixture used'}.`);
    const storage = encryptedStorage();
    bridge = createAccountBridge({
      config: { apiUrl: apiHttp.base, uiVersion: releaseVersion, publicKey: fs.readFileSync(cfg.publicPath, 'utf8') },
      dataDir: path.join(temp, 'native-account'), bootstrapDir: path.resolve('client/bootstrap'),
      safeStorage: storage, localUi, testOnlyAllowHttp: true,
    });
    local = await startServer({ port: 0, dataDir: path.join(temp, 'native-engine'), distDir: path.join(temp, 'no-local-ui'), accountBridge: bridge });
    await bridge.initialize();
    const base = `http://127.0.0.1:${local.port}`;
    const native = (action, body, method) => jsonRequest(base, '/api/account/' + action, body, {}, method);
    const adminOrigin = { Origin: cfg.adminOrigin };
    const nativeAccount = async () => (await jsonRequest(base, '/api/account')).data;

    assert.equal((await jsonRequest(base, '/api/settings')).response.status, 200);
    assert.equal((await jsonRequest(base, '/api/state')).response.status, 403);
    const residentIndex = await (await fetch(base)).text(); assert.match(residentIndex, /id="root"/);
    const lockedPreview = await (await fetch(base + '/preview')).text();
    assert.match(lockedPreview, /output-wait\.js/, 'A disabled output preview must not expose the resident UI');
    assert.notEqual(lockedPreview, residentIndex);
    assert.equal((await fetch(base + privateAssetPath)).status, 404);
    assert.equal((await jsonRequest(apiHttp.base, `/v1/ui/manifest?version=${encodeURIComponent(releaseVersion)}`)).response.status, 401);
    assert.equal((await jsonRequest(apiHttp.base, `/v1/client/ui/manifest?version=${encodeURIComponent(releaseVersion)}`)).response.status, 200);

    const email = 'caster.integration@example.test', loginId = 'integration_caster', nickname = 'Separate display nickname';
    const password = 'Integration-Caster-Password-2026!';
    let result = await native('register', { email, loginId, nickname, password });
    assert.equal(result.response.status, 200, JSON.stringify(result.data));
    const registration = await eventually(() => inbox.find((mail) => mail.to === email && mail.subject.includes('注册验证')), 'Registration OTP email was not queued/delivered');
    const code = /验证码是：(\d{6})/.exec(registration.text)?.[1]; assert.ok(code, 'Real registration email contains the OTP');
    result = await native('verify', { email, code });
    assert.equal(result.response.status, 200, JSON.stringify(result.data));
    assert.equal(result.data.user.loginId, loginId); assert.equal(result.data.user.nickname, nickname);
    assert.equal(result.data.usage.allowed, false); assert.equal(result.data.usage.remainingSeconds, 0);
    assert.equal('token' in result.data, false, 'Native verification must not return bearer token to renderer');
    assert.equal(result.data.usageEnabled, false);
    assert.equal((await jsonRequest(base, '/api/settings')).response.status, 200);
    assert.equal((await jsonRequest(base, '/api/state')).response.status, 403);
    const userId = result.data.user.id;

    const adminEmail = 'admin.integration@example.test', adminPassword = 'Integration-Admin-Password-2026!';
    result = await jsonRequest(adminHttp.base, '/api/setup/prepare', { setupToken: 'invalid', email: adminEmail, password: adminPassword }, adminOrigin);
    assert.equal(result.response.status, 403);
    result = await jsonRequest(adminHttp.base, '/api/setup/prepare', { setupToken: fs.readFileSync(cfg.setupPath, 'utf8').trim(), email: adminEmail, password: adminPassword }, adminOrigin);
    assert.equal(result.response.status, 200, JSON.stringify(result.data));
    const prepared = result.data;
    assert.match(prepared.otpauth, /^otpauth:\/\/totp\//); assert.match(prepared.qr, /^data:image\/png/);
    const setupMail = await eventually(() => inbox.find((mail) => mail.to === adminEmail && mail.subject.includes('管理员邮箱验证')), 'Admin setup OTP email was not delivered');
    const setupEmailCode = /验证码：(\d{6})/.exec(setupMail.text)?.[1]; assert.ok(setupEmailCode);
    result = await jsonRequest(adminHttp.base, '/api/setup/complete', { setupId: prepared.setupId, emailCode: setupEmailCode, code: totp(prepared.secret) }, adminOrigin);
    assert.equal(result.response.status, 200, JSON.stringify(result.data));
    assert.equal(result.data.recoveryCodes.length, 10); assert.equal(fs.existsSync(cfg.setupPath), false);
    const recovery = result.data.recoveryCodes[0];
    result = await jsonRequest(adminHttp.base, '/api/auth/login', { email: adminEmail, password: adminPassword, code: recovery }, adminOrigin);
    assert.equal(result.response.status, 200, JSON.stringify(result.data));
    const adminHeaders = { ...adminOrigin, Cookie: result.response.headers.get('set-cookie').split(';')[0], 'X-CSRF-Token': result.data.csrf };
    assert.ok(adminHeaders['X-CSRF-Token']);
    assert.equal((await jsonRequest(adminHttp.base, '/api/session', undefined, adminHeaders)).data.email, adminEmail);
    const replay = await jsonRequest(adminHttp.base, '/api/auth/login', { email: adminEmail, password: adminPassword, code: recovery }, adminOrigin);
    assert.equal(replay.response.status, 401, 'Administrator recovery code is single-use');

    // Set server heartbeats before granting any client time, making the next real policy refresh deterministic.
    result = await jsonRequest(adminHttp.base, '/api/policy', { heartbeatSeconds: 5, leaseSeconds: 15, developerQuotaSeconds: 127, developerPeriodSeconds: 1337 }, adminHeaders, 'PATCH');
    assert.equal(result.response.status, 200, JSON.stringify(result.data));
    result = await jsonRequest(adminHttp.base, '/api/cdks', { kind: 'time', seconds: 777, count: 1 }, adminHeaders);
    assert.equal(result.response.status, 200, JSON.stringify(result.data));
    const redeemCode = result.data.codes[0]; assert.ok(redeemCode);
    await assert.rejects(() => bridge.perform('redeem', { code: 'INVALID-INTEGRATION-CODE' }), (error) => error instanceof CloudError && error.status === 400 && typeof error.data.error === 'string');
    result = await native('redeem', { code: redeemCode });
    assert.equal(result.response.status, 200, JSON.stringify(result.data));
    assert.equal(result.data.usage.allowed, false, JSON.stringify(result.data));
    assert.equal(result.data.usageEnabled, false); assert.equal(result.data.usage.leaseId, null); assert.equal(result.data.policy.heartbeatSeconds, 5);
    assert.equal('token' in result.data, false);
    assert.equal(bridge.isAllowed(), false);
    assert.equal(api.db.prepare('SELECT COUNT(*) AS n FROM leases').get().n, 0, 'Register and redeem must not create billing leases');
    const idleCredit = result.data.usage.remainingSeconds;
    await delay(2500);
    assert.equal((await nativeAccount()).usage.remainingSeconds, idleCredit);
    assert.equal(api.db.prepare('SELECT credit_ms FROM users WHERE id=?').get(userId).credit_ms, 777000);
    result = await native('start', {}); assert.equal(result.response.status, 200, JSON.stringify(result.data));
    assert.equal(result.data.usageEnabled, true); assert.ok(bridge.isAllowed());
    const leaseId = result.data.usage.leaseId; assert.ok(leaseId);
    const receipt = await eventually(() => inbox.find((mail) => mail.to === email && mail.subject.includes('兑换成功')), 'CDK redemption receipt email was not delivered');
    assert.match(receipt.text, /00:12:57/);
    assert.equal((await native('redeem', { code: redeemCode })).response.status, 400, 'Real cloud rejects second redemption');
    const renderedIndex = await (await fetch(base)).text(); assert.equal(renderedIndex, residentIndex, 'Output activation must keep the resident management UI document');
    const modulePath = /<script[^>]+src="([^"]+)"/.exec(renderedIndex)?.[1]; assert.ok(modulePath);
    const asset = await fetch(base + modulePath); assert.equal(asset.status, 200); assert.ok((await asset.arrayBuffer()).byteLength > 0);
    assert.equal((await fetch(base + privateAssetPath)).status, 200, 'Explicit start loads separately encrypted cloud-only HUD code');
    const preview = await (await fetch(base + '/preview')).text(); assert.equal(preview, renderedIndex);
    assert.equal((await jsonRequest(base, '/api/settings')).response.status, 200);
    const credentialFile = path.join(temp, 'native-account/account-session.bin');
    assert.ok(fs.existsSync(credentialFile));
    const saved = JSON.parse(storage.decryptString(fs.readFileSync(credentialFile)));
    assert.ok(saved.token); assert.equal(JSON.stringify(await nativeAccount()).includes(saved.token), false);
    assert.equal(fs.readFileSync(credentialFile).includes(Buffer.from(saved.token)), false);

    socket = io(base, { autoConnect: false, transports: ['websocket'], reconnection: false, timeout: 2000 });
    const connected = new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
    const settingsEvent = new Promise((resolve) => socket.once('settings', resolve));
    socket.connect(); await connected; assert.ok(await settingsEvent);
    const gsiConfig = await (await fetch(base + '/api/gsi-config')).text();
    const gsiToken = /"token" "([a-f0-9]+)"/.exec(gsiConfig)?.[1]; assert.ok(gsiToken);
    result = await jsonRequest(base, '/gsi', { auth: { token: gsiToken }, provider: { name: 'Integration synthetic GSI' }, map: { name: 'de_mirage', team_ct: { score: 3 }, team_t: { score: 2 } } });
    assert.equal(result.response.status, 200);
    result = await jsonRequest(base, '/api/mode', { mode: 'demo' }); assert.equal(result.response.status, 200);
    await delay(150);
    result = await jsonRequest(base, '/api/state'); assert.equal(result.response.status, 200);
    assert.equal(result.data.status.mode, 'demo'); assert.equal(result.data.match.players.length, 10);

    // Modify policy and role through the REAL independent administrator HTTP service.
    result = await jsonRequest(adminHttp.base, '/api/policy', { developerQuotaSeconds: 137, developerPeriodSeconds: 1543 }, adminHeaders, 'PATCH');
    assert.equal(result.response.status, 200, JSON.stringify(result.data));
    result = await jsonRequest(adminHttp.base, '/api/users/' + userId, { tier: 'developer', tierExpiresAt: null, creditSeconds: 0 }, adminHeaders, 'PATCH');
    assert.equal(result.response.status, 200, JSON.stringify(result.data));
    const refreshed = await eventually(async () => {
      const account = await nativeAccount();
      return account.user?.tier === 'developer' && account.policy.developerQuotaSeconds === 137 && account.policy.developerPeriodSeconds === 1543 ? account : null;
    }, 'Native heartbeat did not pick up real administrator policy/role updates within 6.5 seconds');
    assert.equal(refreshed.usage.allowed, true);
    assert.ok(refreshed.usage.remainingSeconds > 120 && refreshed.usage.remainingSeconds <= 137);
    const resetSeconds = (refreshed.usage.resetAt - refreshed.usage.serverNow) / 1000;
    assert.ok(resetSeconds > 1530 && resetSeconds <= 1543, `Reset period must come from server policy: ${resetSeconds}`);
    assert.equal(refreshed.usage.leaseId, leaseId);

    const disconnected = new Promise((resolve) => socket.once('disconnect', resolve));
    result = await native('logout', {}); assert.equal(result.response.status, 200);
    assert.equal(result.data.user, null); await disconnected;
    assert.equal((await jsonRequest(base, '/api/settings')).response.status, 200);
    assert.equal((await jsonRequest(base, '/api/state')).response.status, 403);
    assert.equal((await nativeAccount()).user, null); assert.equal(fs.existsSync(credentialFile), false);
    const dbLease = api.db.prepare('SELECT * FROM leases WHERE id=?').get(leaseId);
    assert.ok(dbLease.stopped_at); assert.ok(dbLease.used_ms >= 0);
    assert.equal(api.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id=?').get(userId).n, 0);
    const stoppedOverlay = await (await fetch(base + '/overlay')).text();
    assert.match(stoppedOverlay, /output-wait\.js/, 'Logout must stop all overlay output while retaining the management UI');
    assert.notEqual(stoppedOverlay, residentIndex);
    assert.equal((await fetch(base + privateAssetPath)).status, 404);
    t.diagnostic('Proved real registration/email verification → resident management/off-state billing lock → protected admin initialization+2FA → CDK+mail receipt/no auto-start → explicit encrypted cloud-HUD activation+GSI+socket → dynamic policy refresh → logout/lease/session revocation. SMTP delivery transport only is mocked; production and original FluentUI are untouched.');
  } finally {
    socket?.disconnect();
    if (local) await local.close(); else if (bridge) await bridge.close();
    if (apiHttp) await new Promise((resolve) => apiHttp.server.close(resolve));
    if (adminHttp) await new Promise((resolve) => adminHttp.server.close(resolve));
    if (api) { await api.mailer.drain(); api.close(); }
    if (admin) { await admin.mailer.drain(); admin.close(); }
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
