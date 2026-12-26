import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { config } from '../config.mjs';
import { openDb, tx } from '../db.mjs';
import { totp, base32Encode, verifyTotp, hashPassword, verifyPassword, sha256, keyedHash, decrypt } from '../crypto.mjs';
import { DEFAULT_POLICY, policy, accountState, startUsage, heartbeat, stopUsage, changePolicy, generateCdks, redeemCdk } from '../entitlements.mjs';
import { createSession } from '../auth.mjs';
import { createApi } from '../api.mjs';
import { createAdmin } from '../admin.mjs';
import { publishUi } from '../ui-bundle.mjs';
import { createMailer } from '../mail.mjs';
import { signClientPayload } from '../client-content.mjs';

function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-cloud-test-'));
  const cfg = config({ dataDir, cookieSecure: false, adminOrigin: 'http://127.0.0.1' });
  const db = openDb(dataDir);
  t.after(() => { db.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  return { cfg, db, dataDir };
}
function addUser(db, { id = crypto.randomUUID(), tier = 'personal', credit = 0, anchor = 100000, expiry = null } = {}) {
  db.prepare('INSERT INTO users(id,login_id,email,nickname,password_hash,tier,tier_expires_at,credit_ms,cycle_anchor_ms,created_at,password_changed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, `u-${id}`, `${id}@example.test`, '显示昵称', 'unused', tier, expiry, credit * 1000, anchor, anchor, anchor);
  return id;
}
test('replay directory verifies account and code before releasing a LAN or reverse public connection', async t => {
  const { cfg, db } = fixture(t);
  const api = createApi({ config: cfg, db });
  t.after(() => api.close());
  const call = await listen(api.app, t);
  const owner = addUser(db), other = addUser(db);
  const sessions = new Map([owner, other].map(user => [user, createSession(db, user)]));
  const client = (role, user = owner) => {
    const { publicKey } = crypto.generateKeyPairSync('x25519');
    const device = crypto.randomUUID();
    const ticket = signClientPayload(cfg, { type: 'fluent-lan-v1', user, role, device,
      key: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'), expires: Date.now() + 60000 });
    const instance = crypto.randomUUID();
    return {
      device,
      send(ip, addresses, data = {}, session = user) {
        return call('/v1/desktop/replay-network', {
          action: 'status', instance, ticket, name: role, interfaces: addresses.map(([ip, mask = '255.255.255.0']) => ({ ip, mask })), ...data,
        }, { Authorization: 'Bearer ' + sessions.get(session), 'X-Forwarded-For': ip });
      },
    };
  };
  const main = client('main'), replay = client('replay'), stranger = client('replay', other);
  const egress = '8.8.4.4';
  const announce = await main.send(egress, [['192.168.11.2']]);
  assert.equal(announce.response.status, 200);
  assert.match(announce.data.code, /^\d{6}$/);
  assert.equal((await main.send(egress, [['192.168.11.2']], {}, other)).response.status, 403);
  assert.deepEqual((await stranger.send(egress, [['192.168.11.6']])).data.devices, []);
  assert.deepEqual((await replay.send(egress, [['192.168.99.4']])).data.devices, []);
  const sub = [['192.168.11.3']];
  const found = (await replay.send(egress, sub)).data;
  assert.deepEqual(found.devices, [{ id: main.device, name: 'main', mode: 'lan' }]);
  assert.equal(found.compatibility.compatible, true);
  const wrong = String((Number(announce.data.code) + 1) % 1000000).padStart(6, '0');
  assert.equal((await replay.send(egress, sub, { action: 'join', device: main.device, code: wrong })).response.status, 403);
  const joined = (await replay.send(egress, sub, { action: 'join', device: main.device, code: announce.data.code })).data.plan;
  assert.deepEqual(joined.addresses, ['192.168.11.2']);
  const paired = (await main.send(egress, [['192.168.11.2']])).data.plan;
  assert.equal(paired.id, joined.id);
  assert.equal(paired.peerDevice, replay.device);
  assert.deepEqual(paired.addresses, ['192.168.11.3']);
  await main.send(egress, [], { action: 'leave' });
  assert.deepEqual((await replay.send(egress, sub)).data.devices, []);
  const remote = (await main.send(egress, [['192.168.11.2']], { mode: 'p2p' })).data;
  const publicSub = '1.0.0.1';
  const publicJoin = (await replay.send(publicSub, [[publicSub, '255.255.255.255']],
    { action: 'join', device: main.device, code: remote.code })).data.plan;
  const reverse = (await main.send(egress, [['192.168.11.2']], { mode: 'p2p' })).data.plan;
  assert.equal(reverse.publicBind, undefined);
  assert.equal(reverse.publicPeer, publicSub);
  assert.equal(publicJoin.publicBind, publicSub);
  assert.equal(publicJoin.publicPeer, undefined);
  assert.equal(publicJoin.secret, reverse.secret);
  assert.notEqual(publicJoin.id, joined.id);
});
// 给每个集成测试分配独立地址，并跳过浏览器禁止访问的端口。
async function listen(app, t) {
  const fetchForbiddenPorts = new Set([1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6697, 10080]);
  let server;
  do {
    server = await new Promise((resolve) => { const candidate = app.listen(0, '127.0.0.1', () => resolve(candidate)); });
    if (!fetchForbiddenPorts.has(server.address().port)) break;
    await new Promise((resolve) => server.close(resolve));
  } while (true);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  return async (route, body, headers = {}, method = body === undefined ? 'GET' : 'POST') => {
    const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    let data;
    if (response.headers.get('Content-Type')?.startsWith('application/octet-stream')) data = Buffer.from(await response.arrayBuffer());
    else { const text = await response.text(); try { data = JSON.parse(text); } catch { data = text; } }
    return { response, data };
  };
}
test('RFC6238 TOTP vectors, drift allowance and replay prevention', () => {
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  const vectors = [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130']];
  for (const [time, expected] of vectors) assert.equal(totp(secret, time * 1000, { digits: 8 }), expected);
  const now = 150000;
  assert.equal(verifyTotp(secret, totp(secret, now), now), 5);
  assert.equal(verifyTotp(secret, totp(secret, now), now, 5), null);
  assert.equal(verifyTotp(secret, totp(secret, now - 30000), now), 4);
  assert.equal(verifyTotp(secret, totp(secret, now - 60000), now), null);
});
test('passwords use salted scrypt and reject wrong credentials', async () => {
  const a = await hashPassword('a-very-strong-test-password');
  const b = await hashPassword('a-very-strong-test-password');
  assert.notEqual(a, b);
  assert.equal(await verifyPassword('a-very-strong-test-password', a), true);
  assert.equal(await verifyPassword('wrong-password', a), false);
  await assert.rejects(() => hashPassword('short'));
});


test('logged-in idle accounts and entitlement polling never create leases or consume credit', (t) => {
  const { db } = fixture(t);
  for (const tier of ['personal', 'professional', 'developer', 'flagship']) {
    const id = addUser(db, { tier, credit: 120.75 });
    const token = createSession(db, id, 100000);
    const sessionHash = sha256(token);
    const initial = accountState(db, id, sessionHash, 100000);
    assert.equal(initial.usage.allowed, true);
    assert.equal(initial.usage.leaseId, null);
    assert.equal(initial.usage.leaseExpiresAt, null);
    for (const now of [100001, 101000, 10000000, 100000000]) {
      const current = accountState(db, id, sessionHash, now);
      assert.equal(current.usage.allowed, true);
      assert.equal(current.usage.leaseId, null);
      assert.equal(current.usage.sessionUsedSeconds, 0);
      assert.equal(current.usage.remainingSeconds, initial.usage.remainingSeconds);
    }
    const row = db.prepare('SELECT credit_ms,cycle_used_ms FROM users WHERE id=?').get(id);
    assert.equal(row.credit_ms, 120750);
    assert.equal(row.cycle_used_ms, 0);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leases').get().n, 0);
});







test('registration verification, login separation, reset and session revocation through API', async (t) => {
  const { cfg, db } = fixture(t);
  const inbox = [];
  const service = createApi({ db, config: cfg, mail: { transport: { sendMail: async (value) => { inbox.push(value); }, verify: async () => true } } });
  t.after(() => service.close());
  const call = await listen(service.app, t);
  const password = 'test-password-with-12-chars';
  let r = await call('/v1/auth/register', { loginId: 'player_one', email: 'player@example.test', nickname: '不同的昵称', password });
  assert.equal(r.response.status, 200);
  const verifyCode = /验证码是：(\d{6})/.exec(inbox.find((m) => m.subject.includes('注册验证')).text)[1];
  r = await call('/v1/auth/verify', { email: 'player@example.test', code: 'invalid' });
  assert.equal(r.response.status, 400);
  r = await call('/v1/auth/verify', { email: 'player@example.test', code: verifyCode });
  assert.equal(r.response.status, 200);
  const token = r.data.token;
  assert.equal(r.data.user.loginId, 'player_one');
  assert.equal(r.data.user.nickname, '不同的昵称');
  const auth = { Authorization: `Bearer ${token}` };
  r = await call('/v1/me', undefined, auth);
  assert.equal(r.data.usage.allowed, true);
  assert.equal(r.data.usage.remainingSeconds, null);
  r = await call('/v1/auth/login', { loginId: '不同的昵称', password });
  assert.equal(r.response.status, 401);
  r = await call('/v1/auth/login', { loginId: 'player@example.test', password });
  assert.equal(r.response.status, 200);
  const secondToken = r.data.token;
  await call('/v1/auth/forgot', { email: 'player@example.test' });
  const resetCode = /验证码是：(\d{6})/.exec(inbox.find((m) => m.subject.includes('密码重置验证')).text)[1];
  r = await call('/v1/auth/reset', { email: 'player@example.test', code: resetCode, password: 'a-new-password-long-enough' });
  assert.equal(r.response.status, 200);
  assert.equal((await call('/v1/me', undefined, auth)).response.status, 401);
  assert.equal((await call('/v1/me', undefined, { Authorization: `Bearer ${secondToken}` })).response.status, 401);
  assert.equal((await call('/v1/auth/login', { loginId: 'player_one', password })).response.status, 401);
  assert.equal((await call('/v1/auth/login', { loginId: 'player_one', password: 'a-new-password-long-enough' })).response.status, 200);
});
test('admin setup is one-time with email+TOTP, secrets encrypted, recovery single-use and CSRF mandatory', async (t) => {
  const { cfg, db } = fixture(t), inbox = [];
  const service = createAdmin({ db, config: cfg, mail: { transport: { sendMail: async (value) => { inbox.push(value); }, verify: async () => true } } });
  t.after(() => service.close());
  const call = await listen(service.app, t);
  const headers = { Origin: cfg.adminOrigin };
  const password = 'admin-test-password-long';
  assert.equal((await call('/api/setup/prepare', { setupToken: 'wrong', email: 'admin@example.test', password }, headers)).response.status, 403);
  const prepared = await call('/api/setup/prepare', { setupToken: fs.readFileSync(cfg.setupPath, 'utf8'), email: 'admin@example.test', password }, headers);
  assert.equal(prepared.response.status, 200);
  assert.ok(prepared.data.otpauth.startsWith('otpauth://'));
  assert.ok(prepared.data.qr.startsWith('data:image/png'));
  const emailCode = /验证码：(\d{6})/.exec(inbox.find((m) => m.subject.includes('管理员邮箱验证')).text)[1];
  const finished = await call('/api/setup/complete', { setupId: prepared.data.setupId, code: totp(prepared.data.secret), emailCode }, headers);
  assert.equal(finished.response.status, 200);
  assert.equal(finished.data.recoveryCodes.length, 10);
  const stored = db.prepare('SELECT * FROM admins').get();
  assert.notEqual(stored.totp_secret, prepared.data.secret);
  assert.equal(decrypt(cfg.key, stored.totp_secret), prepared.data.secret);
  assert.equal(fs.existsSync(cfg.setupPath), false);
  const repeated = await call('/api/setup/complete', { setupId: prepared.data.setupId, code: totp(prepared.data.secret), emailCode }, headers);
  assert.equal(repeated.response.status, 409);
  const replay = await call('/api/auth/login', { email: 'admin@example.test', password, code: totp(prepared.data.secret) }, headers);
  assert.equal(replay.response.status, 401);
  const login = await call('/api/auth/login', { email: 'admin@example.test', password, code: finished.data.recoveryCodes[0] }, headers);
  assert.equal(login.response.status, 200);
  const cookie = login.response.headers.get('set-cookie').split(';')[0];
  const authenticated = { ...headers, Cookie: cookie };
  assert.equal((await call('/api/session', undefined, authenticated)).data.email, 'admin@example.test');
  assert.equal((await call('/api/policy', { sessionDays: 45 }, authenticated, 'PATCH')).response.status, 403);
  assert.equal((await call('/api/policy', { sessionDays: 45 }, { ...authenticated, 'X-CSRF-Token': login.data.csrf }, 'PATCH')).response.status, 200);
  const recoveryReplay = await call('/api/auth/login', { email: 'admin@example.test', password, code: finished.data.recoveryCodes[0] }, headers);
  assert.equal(recoveryReplay.response.status, 401);
  assert.equal((await call('/api/cdks', { kind: 'time', count: 1, seconds: 60 }, { ...authenticated, Origin: 'https://evil.example', 'X-CSRF-Token': login.data.csrf })).response.status, 403);
  await call('/api/auth/forgot', { email: 'admin@example.test' }, headers);
  const resetMail = inbox.findLast((m) => m.subject.includes('密码重置验证'));
  const resetCode = /验证码是：(\d{6})/.exec(resetMail.text)[1];
  const newPassword = 'admin-new-password-long';
  assert.equal((await call('/api/auth/reset', { email: 'admin@example.test', emailCode: resetCode, code: 'invalid', password: newPassword }, headers)).response.status, 400);
  assert.equal((await call('/api/auth/reset', { email: 'admin@example.test', emailCode: resetCode, code: finished.data.recoveryCodes[1], password: newPassword }, headers)).response.status, 200);
  assert.equal((await call('/api/session', undefined, authenticated)).response.status, 401);
  assert.equal((await call('/api/auth/login', { email: 'admin@example.test', password: newPassword, code: finished.data.recoveryCodes[2] }, headers)).response.status, 200);
});
test('protected UI encryption and Ed25519 manifest validation', (t) => {
  const { cfg } = fixture(t);
  const file = path.join(cfg.dataDir, 'ui.bundle.gz');
  const packed = zlib.gzipSync(Buffer.from(JSON.stringify({ version: '2.2.0', files: [{ path: 'index.html', data: Buffer.from('<h1>protected</h1>').toString('base64') }] })));
  fs.writeFileSync(file, packed);
  const result = publishUi(cfg, file);
  assert.equal(result.version, '2.2.0');
  const meta = JSON.parse(fs.readFileSync(path.join(cfg.dataDir, 'ui/2.2.0/meta.json')));
  const encrypted = fs.readFileSync(path.join(cfg.dataDir, 'ui/2.2.0/bundle.enc'));
  assert.equal(sha256(encrypted), meta.payload.sha256);
  assert.ok(crypto.verify(null, Buffer.from(JSON.stringify(meta.payload)), fs.readFileSync(cfg.publicPath), Buffer.from(meta.signature, 'base64')));
  const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(decrypt(cfg.key, meta.encryptedKey), 'base64'), Buffer.from(meta.payload.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(meta.payload.tag, 'base64'));
  assert.deepEqual(Buffer.concat([decipher.update(encrypted), decipher.final()]), packed);
});
test('public prefetch exposes only signed manifest and ciphertext; legacy UI key requires login without a billing lease', async (t) => {
  const { cfg, db } = fixture(t);
  const filename = path.join(cfg.dataDir, 'public-ui.bundle.gz');
  const original = zlib.gzipSync(Buffer.from(JSON.stringify({ version: '2.2.1', files: [{ path: 'index.html', data: Buffer.from('<h1>cloud protected UI</h1>').toString('base64') }] })));
  fs.writeFileSync(filename, original);
  publishUi(cfg, filename);
  const service = createApi({ db, config: cfg }); t.after(() => service.close());
  const call = await listen(service.app, t);
  const manifest = await call('/v1/client/ui/manifest?version=2.2.1');
  assert.equal(manifest.response.status, 200);
  assert.deepEqual(Object.keys(manifest.data).sort(), ['payload', 'signature']);
  assert.equal(manifest.data.encryptedKey, undefined);
  assert.equal(manifest.data.key, undefined);
  assert.equal(manifest.data.payload.version, '2.2.1');
  assert.ok(crypto.verify(null, Buffer.from(JSON.stringify(manifest.data.payload)), fs.readFileSync(cfg.publicPath), Buffer.from(manifest.data.signature, 'base64')));
  const cipher = await call('/v1/client/ui/bundle?version=2.2.1');
  assert.equal(cipher.response.status, 200);
  assert.ok(Buffer.isBuffer(cipher.data));
  assert.equal(sha256(cipher.data), manifest.data.payload.sha256);
  assert.notDeepEqual(cipher.data, original);
  assert.equal(cipher.data.includes(Buffer.from('cloud protected UI')), false);
  assert.equal((await call('/v1/client/ui/manifest?version=..%2F..%2Fmaster.key')).response.status, 400);
  assert.equal((await call('/v1/client/ui/bundle?version=..%2F..%2Fmaster.key')).response.status, 400);
  assert.equal((await call('/v1/client/ui/manifest?version=2.2.1&version=2.2.0')).response.status, 400);
  assert.equal((await call('/v1/ui/key', { version: '2.2.1' })).response.status, 401);
  assert.equal((await call('/v1/client/ui/key', { version: '2.2.1' })).response.status, 401);
  const id = addUser(db, { credit: 120, anchor: Date.now() });
  const auth = { Authorization: `Bearer ${createSession(db, id)}` };
  assert.equal((await call('/v1/ui/key', { version: '2.2.1', leaseId: 'fake-lease' }, auth)).response.status, 200);
  assert.equal((await call('/v1/client/ui/key', { version: '2.2.1' }, auth)).response.status, 404);
  const started = await call('/v1/usage/start', { deviceId: 'prefetch-device' }, auth);
  const leaseId = started.data.usage.leaseId;
  assert.ok(leaseId);
  const keyResponse = await call('/v1/ui/key', { version: '2.2.1', leaseId }, auth);
  assert.equal(keyResponse.response.status, 200);
  assert.deepEqual(Object.keys(keyResponse.data), ['key']);
  const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(keyResponse.data.key, 'base64'), Buffer.from(manifest.data.payload.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(manifest.data.payload.tag, 'base64'));
  assert.deepEqual(Buffer.concat([decipher.update(cipher.data), decipher.final()]), original);
  await call('/v1/usage/stop', { leaseId }, auth);
  assert.equal((await call('/v1/ui/key', { version: '2.2.1', leaseId }, auth)).response.status, 200);
  assert.equal((await call('/v1/ui/bundle?version=2.2.1', undefined, { ...auth, 'X-Fluent-Lease': leaseId })).response.status, 200);
  assert.equal((await call('/v1/client/ui/manifest?version=2.2.1')).response.status, 200);
});
test('legacy canvas assets are available to every signed-in account without consuming balances', async (t) => {
  const { cfg, db } = fixture(t);
  const file = path.join(cfg.dataDir, 'editor-ui.bundle.gz');
  const original = zlib.gzipSync(Buffer.from(JSON.stringify({ version: '2.8.5', files: [{ path: 'index.html', data: Buffer.from('editor fixture').toString('base64') }] })));
  fs.writeFileSync(file, original); publishUi(cfg, file);
  const service = createApi({ db, config: cfg }); t.after(() => service.close());
  const call = await listen(service.app, t), route = '/v1/client/ui/editor-key';
  assert.equal((await call(route, { version: '2.8.5' })).response.status, 401);
  const personal = addUser(db, { tier: 'personal', credit: 1800, anchor: Date.now() });
  assert.equal((await call(route, { version: '2.8.5' }, { Authorization: `Bearer ${createSession(db, personal)}` })).response.status, 200);
  for (const tier of ['professional', 'developer', 'flagship']) {
    const id = addUser(db, { tier, credit: 0, anchor: Date.now() }), token = createSession(db, id), auth = { Authorization: `Bearer ${token}` };
    const before = db.prepare('SELECT credit_ms,cycle_used_ms FROM users WHERE id=?').get(id);
    const result = await call(route, { version: '2.8.5' }, auth);
    assert.equal(result.response.status, 200); assert.deepEqual(Object.keys(result.data), ['key']);
    const meta = JSON.parse(fs.readFileSync(path.join(cfg.dataDir, 'ui/2.8.5/meta.json'), 'utf8'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(result.data.key, 'base64'), Buffer.from(meta.payload.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(meta.payload.tag, 'base64'));
    assert.deepEqual(Buffer.concat([decipher.update(fs.readFileSync(path.join(cfg.dataDir, 'ui/2.8.5/bundle.enc'))), decipher.final()]), original);
    assert.equal((await call('/v1/ui/key', { version: '2.8.5' }, auth)).response.status, 200, 'output asset key still requires a live lease');
    assert.deepEqual(db.prepare('SELECT credit_ms,cycle_used_ms FROM users WHERE id=?').get(id), before);
    db.prepare('UPDATE users SET tier_expires_at=? WHERE id=?').run(Date.now() - 1, id);
    assert.equal((await call(route, { version: '2.8.5' }, auth)).response.status, 200, 'expired paid tier is denied');
    db.prepare('UPDATE users SET disabled=1 WHERE id=?').run(id);
    assert.equal((await call(route, { version: '2.8.5' }, auth)).response.status, 403, 'disabled account is denied');
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leases').get().n, 0);
});
test('SMTP outbox persists failures with retry and erases delivered OTP bodies', async (t) => {
  const { db } = fixture(t);
  let fail = true;
  const mail = createMailer(db, { logger: { error() {} }, transport: { sendMail: async () => { if (fail) throw Object.assign(new Error('test'), { code: 'ECONNECTION' }); } } });
  t.after(() => mail.close());
  const id = mail.enqueue('a@example.test', 'test', 'secret OTP body');
  await mail.drain();
  let row = db.prepare('SELECT * FROM mail_queue WHERE id=?').get(id);
  assert.equal(row.attempts, 1); assert.equal(row.sent_at, null); assert.equal(row.last_error, 'ECONNECTION');
  assert.ok(row.next_at > Date.now());
  fail = false; db.prepare('UPDATE mail_queue SET next_at=0 WHERE id=?').run(id);
  await mail.drain(); row = db.prepare('SELECT * FROM mail_queue WHERE id=?').get(id);
  assert.ok(row.sent_at); assert.equal(row.text_body, '[已发送；正文已清除]');
});
