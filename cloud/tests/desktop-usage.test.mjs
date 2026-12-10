import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDb } from '../db.mjs';
import { authorizeDesktop, authorizeReplayDevice, initDesktopUsage, releaseReplayDevice, settleDesktop } from '../desktop-usage.mjs';
import { accountState } from '../entitlements.mjs';

test('desktop time stays idle until reported and reconciles once for the owning device', () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'fluent-desktop-auth-'));
  const db = openDb(folder);
  try {
    initDesktopUsage(db);
    const now = Date.now(), deviceId = randomUUID(), other = randomUUID();
    db.prepare(`INSERT INTO users (id,login_id,email,nickname,password_hash,credit_ms,
      cycle_anchor_ms,created_at,password_changed_at) VALUES ('one','one','one@example.test','One','-',60000,?,?,?)`).run(now, now, now);
    const start = authorizeDesktop(db, 'one', 'session', { deviceId }, now);
    assert.equal(start.desktopGrant.budgetMs, 60000);
    assert.equal(accountState(db, 'one', 'session', now + 8000).usage.remainingSeconds, 60);
    assert.equal(authorizeDesktop(db, 'one', 'other-session', { deviceId: other }, now + 8000).usage.reason, 'concurrent_session');
    const grant = { id: start.desktopGrant.id, usedMs: 3000 };
    settleDesktop(db, 'one', 'other-session', { deviceId: other, grant }, now + 9000);
    const after = authorizeDesktop(db, 'one', 'session', { deviceId, pending: [grant] }, now + 10000);
    assert.equal(after.desktopGrant.budgetMs, 57000);
    settleDesktop(db, 'one', 'session', { deviceId, grant }, now + 11000);
    assert.equal(accountState(db, 'one', 'session', now + 12000).usage.remainingSeconds, 57);
  } finally {
    db.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('one replay device can join beside the main device without sharing its usage grant', () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'fluent-replay-auth-'));
  const db = openDb(folder);
  try {
    initDesktopUsage(db);
    const now = Date.now(), deviceId = randomUUID(), replay = randomUUID(), other = randomUUID();
    db.prepare(`INSERT INTO users (id,login_id,email,nickname,password_hash,credit_ms,
      cycle_anchor_ms,created_at,password_changed_at) VALUES ('one','one','one@example.test','One','-',60000,?,?,?)`).run(now, now, now);
    const main = authorizeDesktop(db, 'one', 'main', { deviceId }, now).desktopGrant;
    const grant = authorizeReplayDevice(db, 'one', 'replay', { deviceId: replay }, now).desktopGrant;
    assert.equal(grant.budgetMs, null);
    assert.notEqual(grant.id, main.id);
    assert.equal(authorizeReplayDevice(db, 'one', 'other', { deviceId: other }, now).usage.reason, 'concurrent_session');
    assert.equal(authorizeDesktop(db, 'one', 'other', { deviceId: other }, now).usage.reason, 'concurrent_session');
    releaseReplayDevice(db, 'one', { deviceId: replay, grant: { ...grant, usedMs: 20000 } });
    assert.equal(accountState(db, 'one', 'main', now + 20000).usage.remainingSeconds, 60);
    assert.equal(authorizeReplayDevice(db, 'one', 'other', { deviceId: other }, now + 20000).usage.allowed, true);
  } finally {
    db.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
