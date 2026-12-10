import crypto from 'node:crypto';
import { tx, audit } from './db.mjs';
import { policy, stateInTransaction } from './entitlements.mjs';

const conflictWindow = 24 * 60 * 60 * 1000;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const fail = (status, message) => Object.assign(new Error(message), { status });

export function initDesktopUsage(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS desktop_usage (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE,
    device_id TEXT NOT NULL, issued_at INTEGER NOT NULL, budget_ms INTEGER, cycle_anchor_ms INTEGER, cycle_ms INTEGER NOT NULL,
    used_ms INTEGER NOT NULL DEFAULT 0, closed_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS desktop_usage_user_open ON desktop_usage(user_id, closed_at, issued_at);
  CREATE TABLE IF NOT EXISTS replay_devices (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE,
    device_id TEXT NOT NULL, lease_id TEXT NOT NULL, renewed_at INTEGER NOT NULL
  );`);
}

export function authorizeReplayDevice(db, userId, sessionHash, input, now = Date.now()) {
  const deviceId = checkedDevice(input.deviceId);
  return tx(db, () => {
    const state = stateInTransaction(db, userId, sessionHash, now);
    if (!state.usage.allowed && !(state.usage.reason === 'concurrent_session' &&
        (state.usage.unlimited || state.usage.remainingSeconds > 0))) return state;
    const active = db.prepare('SELECT * FROM replay_devices WHERE user_id=?').get(userId);
    if (active && active.device_id !== deviceId && now - active.renewed_at < conflictWindow) {
      state.usage = { ...state.usage, allowed: false, reason: 'concurrent_session' };
      return state;
    }
    const id = crypto.randomUUID();
    db.prepare(`INSERT INTO replay_devices(user_id,device_id,lease_id,renewed_at) VALUES (?,?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET device_id=excluded.device_id,lease_id=excluded.lease_id,renewed_at=excluded.renewed_at`)
      .run(userId, deviceId, id, now);
    return { ...state, usage: { ...state.usage, allowed: true, reason: null }, desktopGrant: { id, budgetMs: null } };
  });
}

// 释放时同时匹配设备和授权编号，避免迟到的退出请求删除刚续发的授权。
export function releaseReplayDevice(db, userId, input) {
  const deviceId = checkedDevice(input.deviceId);
  if (typeof input.grant?.id !== 'string' || !uuid.test(input.grant.id)) throw fail(400, '副机授权无效');
  db.prepare('DELETE FROM replay_devices WHERE user_id=? AND device_id=? AND lease_id=?').run(userId, deviceId, input.grant.id);
  return { ok: true };
}

// 每笔本地授权只结算一次，扣费时长受服务端经过时间和发放时预算约束。
function settle(db, userId, deviceId, grant, now) {
  if (!grant || typeof grant.id !== 'string' || !uuid.test(grant.id) ||
      !Number.isSafeInteger(grant.usedMs) || grant.usedMs < 0) throw fail(400, '本地用量记录无效');
  const row = db.prepare('SELECT * FROM desktop_usage WHERE id=? AND user_id=? AND device_id=?').get(grant.id, userId, deviceId);
  if (!row || row.closed_at !== null) return;
  const runtime = Math.min(grant.usedMs, Math.max(0, now - row.issued_at));
  const used = Math.min(runtime, row.budget_ms ?? Infinity);
  if (row.budget_ms !== null) {
    const user = db.prepare('SELECT tier,credit_ms,cycle_anchor_ms,cycle_used_ms FROM users WHERE id=?').get(userId);
    const cycle = user.tier === 'developer' && row.cycle_anchor_ms === user.cycle_anchor_ms;
    const fromCycle = cycle ? Math.min(used, Math.max(0, policy(db).developerQuotaSeconds * 1000 - user.cycle_used_ms)) : 0;
    // A previous developer cycle has already reset. Its used quota is never charged to prepaid time.
    const fromCredit = Math.min(user.credit_ms, Math.max(0, used - (cycle ? fromCycle : row.cycle_ms)));
    db.prepare('UPDATE users SET cycle_used_ms=cycle_used_ms+?, credit_ms=credit_ms-? WHERE id=?').run(fromCycle, fromCredit, userId);
  }
  db.prepare('UPDATE desktop_usage SET used_ms=?,closed_at=? WHERE id=?').run(used, now, row.id);
  if (used) audit(db, userId, 'usage.desktop_settle', row.id, { usedMs: used }, null, now);
}

function checkedDevice(deviceId) {
  if (typeof deviceId !== 'string' || !uuid.test(deviceId)) throw fail(400, '无效的设备标识');
  return deviceId;
}

// 先结算客户端补报的用量，再关闭同设备的旧在线租约，按更新后的余额发放本地预算。
export function authorizeDesktop(db, userId, sessionHash, input, now = Date.now()) {
  const deviceId = checkedDevice(input.deviceId);
  const pending = input.pending ?? [];
  if (!Array.isArray(pending) || pending.length > 32) throw fail(400, '本地用量记录无效');
  return tx(db, () => {
    stateInTransaction(db, userId, sessionHash, now);
    for (const grant of pending) settle(db, userId, deviceId, grant, now);
    const state = stateInTransaction(db, userId, sessionHash, now);
    if (state.usage.leaseId) {
      db.prepare('UPDATE leases SET stopped_at=? WHERE id=? AND device_id=? AND stopped_at IS NULL')
        .run(now, state.usage.leaseId, deviceId);
    }
    const current = stateInTransaction(db, userId, sessionHash, now);
    const otherLegacy = db.prepare('SELECT 1 FROM leases WHERE user_id=? AND stopped_at IS NULL').get(userId);
    const otherDesktop = db.prepare('SELECT 1 FROM desktop_usage WHERE user_id=? AND closed_at IS NULL AND device_id<>? AND issued_at>? AND (budget_ms IS NULL OR budget_ms>0)').get(userId, deviceId, now - conflictWindow);
    if (otherLegacy || otherDesktop) {
      current.usage.allowed = false;
      current.usage.reason = 'concurrent_session';
      return current;
    }
    const id = crypto.randomUUID();
    // At most one outstanding authorization for this installation. A lost
    // startup response must not leave a second session blocking another device.
    db.prepare('UPDATE desktop_usage SET closed_at=? WHERE user_id=? AND device_id=? AND closed_at IS NULL')
      .run(now, userId, deviceId);
    const budget = current.usage.unlimited ? null : Math.floor(current.usage.remainingSeconds * 1000);
    const user = db.prepare('SELECT cycle_anchor_ms FROM users WHERE id=?').get(userId);
    db.prepare('INSERT INTO desktop_usage(id,user_id,device_id,issued_at,budget_ms,cycle_anchor_ms,cycle_ms) VALUES (?,?,?,?,?,?,?)')
      .run(id, userId, deviceId, now, budget, user.cycle_anchor_ms, Math.round(current.usage.cycleRemainingSeconds * 1000));
    return { ...current, desktopGrant: { id, budgetMs: budget } };
  });
}

export function settleDesktop(db, userId, sessionHash, { deviceId, grant }, now = Date.now()) {
  checkedDevice(deviceId);
  return tx(db, () => {
    stateInTransaction(db, userId, sessionHash, now);
    settle(db, userId, deviceId, grant, now);
    return { ok: true };
  });
}
