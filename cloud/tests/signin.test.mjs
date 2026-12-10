import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.mjs';
import { openDb } from '../db.mjs';
import { initCheckin, checkinDay, checkinStatus, dailyCheckin } from '../signin.mjs';
import { startUsage, accountState, changePolicy, tierCapabilities } from '../entitlements.mjs';
import { createApi } from '../api.mjs';
import { createSession } from '../auth.mjs';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-checkin-')), cfg = config({ dataDir: dir, cookieSecure: false }), db = openDb(dir);
  const databases = [db];
  initCheckin(db); t.after(() => { databases.forEach(connection => connection.close()); fs.rmSync(dir, { recursive: true, force: true }); });
  return { db, cfg, databases };
}
function addUser(db, tier = 'personal', now = 100000) {
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO users(id,login_id,email,nickname,password_hash,tier,cycle_anchor_ms,created_at,password_changed_at) VALUES(?,?,?,?,?,?,?,?,?)').run(id, id, id+'@test.invalid', '签到选手', 'unused', tier, now, now, now);
  return id;
}
test('UTC+8 daily calendar boundary resets exactly at midnight, independent of server timezone', () => {
  const midnight = Date.parse('2026-11-15T00:00:00+08:00');
  assert.deepEqual(checkinDay(midnight-1), { dayKey: '2026-11-14', nextResetAt: midnight });
  assert.deepEqual(checkinDay(midnight), { dayKey: '2026-11-15', nextResetAt: midnight+86400000 });
});
test('personal daily checkin grants server policy once per day and never creates a lease; repetition is idempotent', (t) => {
  const { db } = fixture(t), user = addUser(db), now = Date.parse('2026-11-14T16:00:00Z');
  const first = dailyCheckin(db, user, 'website', now);
  assert.equal(first.credited, true); assert.equal(first.usage.remainingSeconds, 1800); assert.equal(first.checkin.checkedIn, true);
  assert.equal(first.usage.prepaidSeconds, 1800); assert.equal(first.usage.cycleRemainingSeconds, 0);
  assert.equal(first.checkin.receivedSeconds, 1800); assert.equal(first.usage.leaseId, null);
  assert.equal(dailyCheckin(db, user, 'desktop', now+1).credited, false);
  assert.equal(accountState(db, user, 'desktop', now+100000).usage.remainingSeconds, 1800);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leases').get().n, 0);
  changePolicy(db, { personalCheckinSeconds: 900 }, 'test', now+100000);
  const next = dailyCheckin(db, user, 'website', now+86400000);
  assert.equal(next.usage.remainingSeconds, 2700); assert.equal(next.checkin.receivedSeconds, 900);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit WHERE action='account.checkin'").get().n, 2);
});
test('checkin settles active usage first without changing lease owner, deadline or desktop token', (t) => {
  const { db } = fixture(t), user = addUser(db);
  db.prepare('UPDATE users SET credit_ms=10000 WHERE id=?').run(user);
  const before = startUsage(db, user, 'desktop', 'device-one', 100000);
  const after = dailyCheckin(db, user, 'website', 101500);
  const lease = db.prepare('SELECT * FROM leases WHERE id=?').get(before.usage.leaseId);
  assert.equal(lease.used_ms, 1500); assert.equal(lease.session_hash, 'desktop');
  assert.equal(lease.expires_at, before.usage.leaseExpiresAt); assert.equal(lease.stopped_at, null);
  assert.equal(after.usage.remainingSeconds, 1808.5); assert.equal(after.usage.leaseId, null);
  assert.equal(accountState(db, user, 'desktop', 102500).usage.remainingSeconds, 1807.5);
});
test('disabled and paid users cannot claim, expired paid tier is normalized before eligibility, paid canvas follows tier', (t) => {
  const { db } = fixture(t);
  for (const tier of ['professional','developer','flagship']) {
    const id = addUser(db, tier); assert.equal(tierCapabilities(tier).canvas, true);
    assert.throws(() => dailyCheckin(db, id, 's', 100000), /个人版/);
  }
  const disabled = addUser(db); db.prepare('UPDATE users SET disabled=1 WHERE id=?').run(disabled);
  assert.throws(() => dailyCheckin(db, disabled, 's', 100000), /停用/);
  const expired = addUser(db, 'developer'); db.prepare('UPDATE users SET tier_expires_at=99999 WHERE id=?').run(expired);
  const state = dailyCheckin(db, expired, 's', 100000);
  assert.equal(state.user.tier, 'personal'); assert.equal(state.capabilities.canvas, false); assert.equal(state.credited, true);
  assert.equal(checkinStatus(db, expired, 100001).checkedIn, true);
});
test('2.5.2 policy migration settles the old quota and preserves cycle use, anchor and purchased credit',t=>{
  const {db}=fixture(t),id=addUser(db,'developer',100000);
  changePolicy(db,{developerQuotaSeconds:21600},'old-policy',100000);
  db.prepare('UPDATE users SET credit_ms=123000,cycle_used_ms=1234000 WHERE id=?').run(id);
  const lease=startUsage(db,id,'desktop','device-one',100000).usage.leaseId;
  changePolicy(db,{developerQuotaSeconds:3600,developerPeriodSeconds:86400},'system:2.5.2-policy',105000);
  const row=db.prepare('SELECT * FROM users WHERE id=?').get(id),active=db.prepare('SELECT * FROM leases WHERE id=?').get(lease);
  assert.equal(row.cycle_used_ms,1239000);assert.equal(row.cycle_anchor_ms,100000);assert.equal(row.credit_ms,123000);assert.equal(active.used_ms,5000);
  const state=accountState(db,id,'desktop',105000);
  assert.equal(state.usage.remainingSeconds,2484);assert.equal(state.usage.prepaidSeconds,123);assert.equal(state.usage.cycleRemainingSeconds,2361);
});
test('parallel authenticated API checkins have one durable user/day reward across database connections', async (t) => {
  const { db, cfg, databases } = fixture(t), user = addUser(db), token = createSession(db, user);
  const otherDb = openDb(cfg.dataDir); databases.push(otherDb);
  const services = [createApi({ db, config: cfg }), createApi({ db: otherDb, config: cfg })];
  const servers = await Promise.all(services.map((service) => new Promise((resolve) => { const server = service.app.listen(0, '127.0.0.1', () => resolve(server)); })));
  t.after(async () => { await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve)))); services.forEach(service => service.close()); });
  const results = await Promise.all(Array.from({length:12}, async (_, i) => {
    const response = await fetch(`http://127.0.0.1:${servers[i%2].address().port}/v1/checkin`, { method:'POST', headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'}, body:'{}' });
    assert.equal(response.status, 200); return response.json();
  }));
  assert.equal(results.filter(row => row.credited).length, 1);
  assert.equal(db.prepare('SELECT credit_ms FROM users WHERE id=?').get(user).credit_ms, 1800000);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM daily_checkins WHERE user_id=?').get(user).n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leases').get().n, 0);
});
