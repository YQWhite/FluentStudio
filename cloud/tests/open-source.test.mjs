import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { freeFixture } from './helpers/open-source.mjs';
import { accountState, changePolicy } from '../entitlements.mjs';
import { authorizeDesktop, authorizeReplayDevice, settleDesktop } from '../desktop-usage.mjs';

test('all historical account groups have the same free access without changing balances, deadlines or ledgers', async t => {
  const h = await freeFixture(t);
  for (const tier of ['personal', 'professional', 'developer', 'flagship']) {
    const user = await h.user(tier), before = h.db.prepare('SELECT * FROM users WHERE id=?').get(user.id);
    for (const now of [Date.now(), Date.now() + 400 * 86400000]) { const state = accountState(h.db, user.id, '', now); assert.equal(state.usage.allowed, true); assert.equal(state.usage.unlimited, true); assert.equal(state.capabilities.canvas, true); assert.equal('tier' in state.user, false); }
    assert.deepEqual(h.db.prepare('SELECT * FROM users WHERE id=?').get(user.id), before);
  }
  assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM leases').get().n, 0);
  assert.throws(() => changePolicy(h.db, { developerQuotaSeconds: 3600 }, 'fixture'), error => error.status === 400);
});
test('new clients receive identity without version or usage fields while released clients retain a non-metered wire contract', async t => {
  const h = await freeFixture(t), user = await h.user();
  assert.equal((await h.request('/v1/me')).status, 401);
  const modern = await h.request('/v1/me', undefined, { ...user.headers, 'X-Fluent-Client': 'open-source' });
  assert.equal(modern.status, 200); assert.equal(modern.data.openSource, true); assert.equal('usage' in modern.data, false); assert.equal('tier' in modern.data.user, false);
  const legacy = await h.request('/v1/me', undefined, user.headers); assert.equal(legacy.data.usage.unlimited, true); assert.ok(legacy.data.usage.leaseId);
  const plans = await h.request('/v1/plans'); assert.deepEqual(plans.data.plans, []);
});
test('retired redemption and checkin endpoints cannot grant a tier, record time or send reward mail', async t => {
  const h = await freeFixture(t), user = await h.user(), before = h.db.prepare('SELECT * FROM users WHERE id=?').get(user.id);
  for (const route of ['/v1/redeem', '/v1/checkin']) { assert.equal((await h.request(route, {})).status, 401); assert.equal((await h.request(route, {}, user.headers)).status, 410); }
  assert.deepEqual(h.db.prepare('SELECT * FROM users WHERE id=?').get(user.id), before); assert.equal(h.inbox.length, 0);
});
test('legacy desktop responses are unlimited acknowledgments and never create usage records', async t => {
  const h = await freeFixture(t), user = await h.user(), input = { deviceId: crypto.randomUUID() };
  const first = authorizeDesktop(h.db, user.id, '', input), second = authorizeReplayDevice(h.db, user.id, '', { deviceId: crypto.randomUUID() });
  assert.equal(first.desktopGrant.budgetMs, null); assert.equal(second.desktopGrant.budgetMs, null); assert.equal(first.usage.allowed, true); assert.equal(second.usage.allowed, true);
  settleDesktop(h.db, user.id, '', { deviceId: input.deviceId, grant: { id: first.desktopGrant.id, usedMs: 86400000 } });
  assert.equal(h.db.prepare('SELECT credit_ms FROM users WHERE id=?').get(user.id).credit_ms, 0); assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM leases').get().n, 0);
  assert.equal(h.db.prepare("SELECT name FROM sqlite_schema WHERE name='desktop_usage'").get(), undefined);
});
test('free device pairing still validates cloud identity and signed peer credentials', async t => {
  const h = await freeFixture(t), user = await h.user(), keys = crypto.generateKeyPairSync('x25519');
  const input = { deviceId: crypto.randomUUID(), role: 'main', replayKey: keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url') };
  assert.equal((await h.request('/v1/desktop/identity', input)).status, 401);
  const response = await h.request('/v1/desktop/identity', input, user.headers); assert.equal(response.status, 200); assert.equal(response.data.replayTicket.payload.user, user.id);
  assert.ok(crypto.verify(null, Buffer.from(JSON.stringify(response.data.replayTicket.payload)), response.data.publicKey, Buffer.from(response.data.replayTicket.signature, 'base64')));
  assert.equal((await h.request('/v1/desktop/identity', { ...input, deviceId: '../invalid' }, user.headers)).status, 400);
  assert.equal((await h.request('/v1/desktop/identity', { ...input, replayKey: 'invalid' }, user.headers)).status, 400);
  assert.equal((await h.request('/v1/sync/state')).status, 401); assert.equal((await h.request('/v1/sync/state', undefined, user.headers)).status, 200);
});
test('administrator views expose accounts and login policy without billing controls, retaining CSRF and revocation', async t => {
  const h = await freeFixture(t, { admin: true }), user = await h.user(), headers = h.administrator();
  assert.equal((await h.request('/api/summary')).status, 401);
  const summary = await h.request('/api/summary', undefined, headers); assert.equal(summary.status, 200); assert.equal(summary.data.users, 1); assert.equal('tiers' in summary.data, false); assert.equal('usedSeconds' in summary.data, false);
  assert.equal((await h.request('/api/users/' + user.id, { tier: 'flagship' }, headers, 'PATCH')).status, 400);
  assert.equal((await h.request('/api/policy', { sessionDays: 45 }, { ...headers, 'X-CSRF-Token': 'invalid' }, 'PATCH')).status, 403);
  assert.equal((await h.request('/api/policy', { sessionDays: 45 }, headers, 'PATCH')).status, 200);
  const saved = await h.request('/api/users/' + user.id, { nickname: 'Updated', disabled: true }, headers, 'PATCH'); assert.equal(saved.status, 200); assert.equal(saved.data.disabled, true);
  assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id=?').get(user.id).n, 0);
  assert.equal((await h.request('/api/usage', undefined, headers)).status, 410);
});
