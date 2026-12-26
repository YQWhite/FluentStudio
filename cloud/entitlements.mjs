// Accounts provide identity for cloud data. Local software has no paid plans or usage quota.
import { tx, audit } from './db.mjs';
export const DEFAULT_POLICY = Object.freeze({ sessionDays: 30, leaseSeconds: 60, heartbeatSeconds: 10, signupCreditSeconds: 0 });
// Historical values are accepted only by old administrative data readers, never as capabilities.
export const TIERS = [];
export const TIER_LABELS = {};
export const CDK_KINDS = [];
export function policy(db) {
  const row = db.prepare("SELECT value FROM settings WHERE key='policy'").get();
  let saved = {}; try { saved = row ? JSON.parse(row.value) : {}; } catch {}
  return { ...DEFAULT_POLICY, sessionDays: Number.isInteger(saved.sessionDays) && saved.sessionDays >= 1 && saved.sessionDays <= 365 ? saved.sessionDays : 30 };
}
export function validatePolicy(input, previous = DEFAULT_POLICY) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => key !== 'sessionDays') || !Number.isSafeInteger(input.sessionDays) || input.sessionDays < 1 || input.sessionDays > 365) throw Object.assign(new Error('仅支持设置登录有效天数（1–365）'), { status: 400 });
  return { ...previous, sessionDays: input.sessionDays };
}
export function changePolicy(db, input, actor, now = Date.now()) {
  const next = validatePolicy(input, policy(db));
  db.prepare("INSERT INTO settings(key,value) VALUES ('policy',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(next));
  audit(db, actor, 'account.policy', null, { sessionDays: next.sessionDays }, null, now); return next;
}
export function publicUser(user) {
  return { id: user.id, loginId: user.sso_sub ? user.sso_username || user.sso_sub : user.login_id, email: user.sso_sub ? user.sso_email || '' : user.email,
    nickname: user.nickname, createdAt: user.created_at, disabled: !!user.disabled, ...(user.sso_sub && { registrationId: user.sso_sub, emailVerified: !!user.sso_email_verified, avatar: user.sso_picture }) };
}
export const deliveryEmail = user => user.sso_sub ? user.sso_email_verified ? user.sso_email : null : user.email;
export const tierCapabilities = () => ({ canvas: true, observer: true, workspace: true });
export function settleUser(db, userId) {
  const user = db.prepare('SELECT * FROM users WHERE id=?').get(userId);
  if (!user) throw Object.assign(new Error('账号不存在'), { status: 404 });
  return { user, lease: null, previousLease: null };
}
export const settleLease = (db, lease) => settleUser(db, lease.user_id).user;
export function stateInTransaction(db, userId, sessionHash, now = Date.now()) {
  const { user } = settleUser(db, userId);
  return { user: publicUser(user), capabilities: tierCapabilities(), openSource: true,
    // Compatibility envelope for existing clients. No budgets, counters or billing records.
    usage: { allowed: !user.disabled, unlimited: true, remainingSeconds: null, totalSeconds: null, sessionUsedSeconds: 0,
      prepaidSeconds: 0, cycleRemainingSeconds: 0, resetAt: null, leaseId: null, leaseExpiresAt: null, serverNow: now, reason: user.disabled ? 'account_disabled' : null },
    policy: policy(db) };
}
export const accountState = (db, userId, sessionHash, now = Date.now()) => stateInTransaction(db, userId, sessionHash, now);
export function startUsage(db, userId, sessionHash, deviceId, now = Date.now()) {
  if (typeof deviceId !== 'string' || deviceId.length < 8 || deviceId.length > 200) throw Object.assign(new Error('无效的设备标识'), { status: 400 });
  const state = accountState(db, userId, sessionHash, now);
  state.usage.leaseId = 'open-source-compatibility'; state.usage.leaseExpiresAt = now + 120000;
  return state;
}
export function heartbeat(db, userId, sessionHash, _leaseId, now = Date.now()) { return startUsage(db, userId, sessionHash, 'legacy-client', now); }
export function stopUsage(db, userId, sessionHash, _leaseId, now = Date.now()) { return accountState(db, userId, sessionHash, now); }
export function revokeUserSessions(db, userId, now = Date.now()) {
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(userId);
  if (db.prepare("SELECT name FROM sqlite_schema WHERE name='site_sessions' AND type='table'").get()) db.prepare('DELETE FROM site_sessions WHERE user_id=?').run(userId);
  db.prepare('UPDATE leases SET stopped_at=? WHERE user_id=? AND stopped_at IS NULL').run(now, userId);
}
const removed = () => { throw Object.assign(new Error('软件已开源，兑换码与用量功能已停用'), { status: 410, code: 'feature_retired' }); };
export const generateCdks = removed, redeemCdk = removed, normalizeCdkCode = () => null;
export const accountMailSummary = user => '账户：' + user.nickname + '\n本地功能免费使用，无版本或时长限制。';
export const mailDuration = seconds => String(Math.max(0, Number(seconds) || 0));
export const mailDate = timestamp => new Date(timestamp).toISOString();
