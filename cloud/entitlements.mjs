import crypto from 'node:crypto';
import { tx, audit } from './db.mjs';
import { keyedHash } from './crypto.mjs';

export const TIERS = ['personal', 'professional', 'developer', 'flagship'];
export const TIER_LABELS = { personal: '个人版', professional: '专业版', developer: '开发者版', flagship: '旗舰版' };
export const DEFAULT_POLICY = Object.freeze({
  developerQuotaSeconds: 3600,
  developerPeriodSeconds: 86400,
  personalCheckinSeconds: 1800,
  signupCreditSeconds: 0,
  leaseSeconds: 15,
  heartbeatSeconds: 5,
  sessionDays: 30,
});
export function policy(db) {
  const row = db.prepare("SELECT value FROM settings WHERE key='policy'").get();
  return { ...DEFAULT_POLICY, ...(row ? JSON.parse(row.value) : {}) };
}
export function validatePolicy(input, previous = DEFAULT_POLICY) {
  const result = { ...previous };
  const ranges = {
    developerQuotaSeconds: [0, 315360000], developerPeriodSeconds: [60, 31536000],
    signupCreditSeconds: [0, 315360000], personalCheckinSeconds: [0, 315360000], leaseSeconds: [15, 120],
    heartbeatSeconds: [5, 30], sessionDays: [1, 365],
  };
  for (const [key, value] of Object.entries(input)) {
    if (!ranges[key] || !Number.isSafeInteger(value) || value < ranges[key][0] || value > ranges[key][1])
      throw Object.assign(new Error(`无效的策略参数：${key}`), { status: 400 });
    result[key] = value;
  }
  if (result.heartbeatSeconds * 2 > result.leaseSeconds)
    throw Object.assign(new Error('授权租期需要至少为心跳间隔的两倍'), { status: 400 });
  return result;
}
export function publicUser(user) {
  return {
    id: user.id, loginId: user.sso_sub ? user.sso_username || user.sso_sub : user.login_id,
    email: user.sso_sub ? user.sso_email || '' : user.email,
    nickname: user.nickname, tier: user.tier, tierExpiresAt: user.tier_expires_at, disabled: !!user.disabled,
    ...(user.sso_sub && { registrationId: user.sso_sub, emailVerified: !!user.sso_email_verified, avatar: user.sso_picture }),
  };
}
export function deliveryEmail(user) {
  return user.sso_sub ? (user.sso_email_verified ? user.sso_email : null) : user.email;
}
export function tierCapabilities(tier) {
  return { canvas: ['professional', 'developer', 'flagship'].includes(tier) };
}
export function mailDuration(seconds) {
  const value = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(value / 3600)).padStart(2, '0')}:${String(Math.floor(value / 60) % 60).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}
export function mailDate(timestamp) {
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(timestamp) + '（北京时间）';
}
export function accountMailSummary(user, rules) {
  const recurring = user.tier === 'developer' ? Math.max(0, rules.developerQuotaSeconds - user.cycle_used_ms / 1000) : 0;
  const remaining = user.disabled ? '账号已停用' : user.tier === 'flagship' ? '不限时' : mailDuration(user.credit_ms / 1000 + recurring);
  const lines = [`当前身份：${TIER_LABELS[user.tier]}`, `身份有效期：${user.tier_expires_at ? mailDate(user.tier_expires_at) : '长期有效'}`, `剩余可用时长：${remaining}`, `预付时长余额：${mailDuration(user.credit_ms / 1000)}`];
  if (user.tier === 'developer') lines.push(`本周期剩余额度：${mailDuration(recurring)}`, `下次额度重置：${mailDate(user.cycle_anchor_ms + rules.developerPeriodSeconds * 1000)}`);
  return lines.join('\n');
}
function normalize(user, now, rules) {
  if (user.tier_expires_at && now >= user.tier_expires_at) {
    user.tier = 'personal'; user.tier_expires_at = null;
    user.cycle_used_ms = 0; user.cycle_anchor_ms = now;
  }
  if (user.tier === 'developer') {
    const period = rules.developerPeriodSeconds * 1000;
    if (now >= user.cycle_anchor_ms + period) {
      user.cycle_anchor_ms += Math.floor((now - user.cycle_anchor_ms) / period) * period;
      user.cycle_used_ms = 0;
    }
  }
  return user;
}
function capacity(user, rules) {
  if (user.disabled) return 0;
  if (user.tier === 'flagship') return Infinity;
  return user.credit_ms + (user.tier === 'developer' ? Math.max(0, rules.developerQuotaSeconds * 1000 - user.cycle_used_ms) : 0);
}
function persistUser(db, user) {
  db.prepare('UPDATE users SET tier=?,tier_expires_at=?,credit_ms=?,cycle_anchor_ms=?,cycle_used_ms=? WHERE id=?')
    .run(user.tier, user.tier_expires_at, user.credit_ms, user.cycle_anchor_ms, user.cycle_used_ms, user.id);
}
// 按身份到期和开发者额度重置时点拆段计费。每段优先扣周期额度，再扣预付余额。
export function settleLease(db, lease, now, rules = policy(db)) {
  const user = db.prepare('SELECT * FROM users WHERE id=?').get(lease.user_id);
  if (!user) return null;
  if (lease.stopped_at !== null) return normalize(user, now, rules);
  const end = Math.min(now, lease.expires_at);
  let cursor = lease.last_settled_at;
  let stopped = null;
  while (cursor < end) {
    normalize(user, cursor, rules);
    let boundary = end;
    if (user.tier_expires_at && user.tier_expires_at > cursor) boundary = Math.min(boundary, user.tier_expires_at);
    if (user.tier === 'developer') boundary = Math.min(boundary, user.cycle_anchor_ms + rules.developerPeriodSeconds * 1000);
    const available = capacity(user, rules);
    const requested = boundary - cursor;
    const elapsed = Math.min(requested, available);
    if (user.tier !== 'flagship') {
      const recurring = user.tier === 'developer' ? Math.max(0, rules.developerQuotaSeconds * 1000 - user.cycle_used_ms) : 0;
      const fromCycle = Math.min(elapsed, recurring);
      user.cycle_used_ms += fromCycle;
      user.credit_ms -= elapsed - fromCycle;
    }
    cursor += elapsed;
    lease.used_ms += elapsed;
    if (elapsed < requested) { stopped = cursor; break; }
    lease.last_settled_at = cursor;
    normalize(user, cursor, rules);
    if (capacity(user, rules) === 0 && cursor < end) { stopped = cursor; break; }
  }
  if (stopped === null && now >= lease.expires_at) stopped = lease.expires_at;
  normalize(user, now, rules);
  if (capacity(user, rules) <= 0 && stopped === null) stopped = cursor;
  db.prepare('UPDATE leases SET last_settled_at=?,used_ms=?,stopped_at=? WHERE id=?').run(cursor, lease.used_ms, stopped, lease.id);
  lease.last_settled_at = cursor; lease.stopped_at = stopped;
  persistUser(db, user);
  return user;
}
export function settleUser(db, userId, now = Date.now(), rules = policy(db)) {
  const lease = db.prepare('SELECT * FROM leases WHERE user_id=? AND stopped_at IS NULL').get(userId);
  const user = lease ? settleLease(db, lease, now, rules) : db.prepare('SELECT * FROM users WHERE id=?').get(userId);
  if (!user) throw Object.assign(new Error('账号不存在'), { status: 404 });
  normalize(user, now, rules); persistUser(db, user);
  return { user, lease: lease?.stopped_at === null ? lease : null, previousLease: lease };
}
export function accountState(db, userId, sessionHash, now = Date.now()) {
  return tx(db, () => stateInTransaction(db, userId, sessionHash, now));
}
export function stateInTransaction(db, userId, sessionHash, now = Date.now()) {
  const rules = policy(db);
  const { user, lease, previousLease } = settleUser(db, userId, now, rules);
  const ownLease = lease?.session_hash === sessionHash ? lease : null;
  const lastOwn = previousLease?.session_hash === sessionHash ? previousLease : db.prepare('SELECT * FROM leases WHERE user_id=? AND session_hash=? ORDER BY started_at DESC LIMIT 1').get(userId, sessionHash);
  const remaining = capacity(user, rules);
  const conflict = !!lease && !ownLease;
  const reason = user.disabled ? 'account_disabled' : conflict ? 'concurrent_session' : remaining <= 0 ? 'time_exhausted' : null;
  const sessionUsed = (ownLease || lastOwn)?.used_ms || 0;
  return {
    user: publicUser(user), capabilities: tierCapabilities(user.tier),
    usage: {
      allowed: !reason, unlimited: user.tier === 'flagship',
      // Preserve millisecond precision for native authorization deadlines. Only presentation rounds seconds.
      remainingSeconds: Number.isFinite(remaining) ? Math.max(0, remaining / 1000) : null,
      prepaidSeconds: user.credit_ms / 1000,
      cycleRemainingSeconds: user.tier === 'developer' ? Math.max(0, rules.developerQuotaSeconds - user.cycle_used_ms / 1000) : 0,
      totalSeconds: Number.isFinite(remaining) ? (remaining + sessionUsed) / 1000 : null,
      sessionUsedSeconds: sessionUsed / 1000,
      resetAt: user.tier === 'developer' ? user.cycle_anchor_ms + rules.developerPeriodSeconds * 1000 : null,
      leaseId: ownLease?.id || null, leaseExpiresAt: ownLease?.expires_at || null, serverNow: now, reason,
    }, policy: rules,
  };
}
function nextLeaseExpiry(state, now) {
  // Seconds are the wire format; renew against exact integer milliseconds, never display-rounded seconds.
  const remainingMs = state.usage.unlimited ? Infinity : Math.round(state.usage.remainingSeconds * 1000);
  return Math.min(now + Math.min(state.policy.leaseSeconds * 1000, remainingMs), state.user.tierExpiresAt ?? Infinity);
}
// 事务内先结算可能已到期的租约，活动租约只允许原会话和设备复用。
export function startUsage(db, userId, sessionHash, deviceId, now = Date.now()) {
  if (typeof deviceId !== 'string' || deviceId.length < 8 || deviceId.length > 200)
    throw Object.assign(new Error('无效的设备标识'), { status: 400 });
  return tx(db, () => {
    const current = stateInTransaction(db, userId, sessionHash, now);
    if (!current.usage.allowed) return current;
    let lease = db.prepare('SELECT * FROM leases WHERE user_id=? AND stopped_at IS NULL').get(userId);
    if (lease && lease.device_id !== deviceId) {
      current.usage.allowed = false; current.usage.reason = 'concurrent_session'; current.usage.leaseId = null; return current;
    }
    if (!lease) {
      const id = crypto.randomUUID();
      db.prepare('INSERT INTO leases(id,user_id,session_hash,device_id,started_at,last_settled_at,expires_at) VALUES (?,?,?,?,?,?,?)')
        .run(id, userId, sessionHash, deviceId, now, now, nextLeaseExpiry(current, now));
      audit(db, userId, 'usage.start', id, { deviceId }, null, now);
    }
    return stateInTransaction(db, userId, sessionHash, now);
  });
}
// 续期前先结算到当前时刻，仅延长仍有效且属于当前会话的原租约。
export function heartbeat(db, userId, sessionHash, leaseId, now = Date.now()) {
  return tx(db, () => {
    const current = stateInTransaction(db, userId, sessionHash, now);
    if (!current.usage.allowed || current.usage.leaseId !== leaseId) {
      current.usage.allowed = false; current.usage.reason ||= 'lease_expired'; return current;
    }
    db.prepare('UPDATE leases SET expires_at=? WHERE id=?').run(nextLeaseExpiry(current, now), leaseId);
    return stateInTransaction(db, userId, sessionHash, now);
  });
}
export function stopUsage(db, userId, sessionHash, leaseId, now = Date.now()) {
  return tx(db, () => {
    stateInTransaction(db, userId, sessionHash, now);
    db.prepare('UPDATE leases SET stopped_at=? WHERE id=? AND user_id=? AND session_hash=? AND stopped_at IS NULL').run(now, leaseId, userId, sessionHash);
    return stateInTransaction(db, userId, sessionHash, now);
  });
}
export function revokeUserSessions(db, userId, now = Date.now()) {
  settleUser(db, userId, now);
  db.prepare('UPDATE leases SET stopped_at=? WHERE user_id=? AND stopped_at IS NULL').run(now, userId);
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(userId);
}
// 所有活动租约先按旧策略结算到生效时刻，新策略只用于后续计费。
export function changePolicy(db, input, actor, now = Date.now()) {
  return tx(db, () => {
    const previous = policy(db);
    const next = validatePolicy(input, previous);
    for (const lease of db.prepare('SELECT * FROM leases WHERE stopped_at IS NULL').all()) settleLease(db, lease, now, previous);
    db.prepare("INSERT INTO settings(key,value) VALUES ('policy',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(next));
    audit(db, actor, 'policy.update', null, { previous, next }, null, now);
    return next;
  });
}
export const CDK_KINDS = ['time', 'role', 'combo'];
const CDK_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function normalizeCdkCode(value) {
  if (typeof value !== 'string' || value.length > 128) return null;
  const compact = value.replace(/[\s-]/g, '').toUpperCase();
  if (/^FS[0-9A-F]{40}$/.test(compact)) return 'FS-' + compact.slice(2).match(/.{5}/g).join('-');
  if (/^[0-9A-HJKMNP-TV-Z]{15}$/.test(compact)) return compact.match(/.{5}/g).join('-');
  return null;
}

// 完整兑换码只随本次生成结果返回，整批生成成功后才提交。
export function generateCdks(db, key, input, actor, now = Date.now()) {
  const { kind } = input;
  const hasTime = kind === 'time' || kind === 'combo';
  const hasRole = kind === 'role' || kind === 'combo';
  const count = Number(input.count ?? 1);
  const seconds = hasTime ? Number(input.seconds) : null;
  const tier = hasRole ? input.tier : null;
  const roleDays = !hasRole || input.roleDays == null || input.roleDays === '' ? null : Number(input.roleDays);
  const expiresAt = input.expiresAt == null || input.expiresAt === '' ? null : Number(input.expiresAt);
  if (!Number.isSafeInteger(count) || count < 1 || count > 500) throw Object.assign(new Error('生成数量需要 1–500'), { status: 400 });
  if (!CDK_KINDS.includes(kind)) throw Object.assign(new Error('兑换码类型无效'), { status: 400 });
  if (hasTime && (!Number.isSafeInteger(seconds) || seconds <= 0 || seconds > 315360000)) throw Object.assign(new Error('兑换时长无效'), { status: 400 });
  if (hasRole && !TIERS.includes(tier)) throw Object.assign(new Error('身份组无效'), { status: 400 });
  if (roleDays !== null && (!Number.isSafeInteger(roleDays) || roleDays < 1 || roleDays > 3650)) throw Object.assign(new Error('身份有效期需要 1–3650 天，留空为长期'), { status: 400 });
  if (expiresAt !== null && (!Number.isSafeInteger(expiresAt) || expiresAt <= now)) throw Object.assign(new Error('兑换截止时间无效'), { status: 400 });
  return tx(db, () => {
    const batchId = crypto.randomUUID();
    const codes = [];
    const insert = db.prepare(`INSERT INTO cdk(id,code_hash,preview,kind,seconds,tier,role_days,expires_at,created_at,batch_id)
      VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(code_hash) DO NOTHING`);
    for (let attempts = 0; codes.length < count && attempts < count + 8; attempts++) {
      const raw = Array.from(crypto.randomBytes(15), byte => CDK_ALPHABET[byte & 31]).join('');
      const code = raw.match(/.{5}/g).join('-');
      const result = insert.run(crypto.randomUUID(), keyedHash(key, code), code.slice(0, 2) + '…' + code.slice(-3),
        kind, seconds, tier, roleDays, expiresAt, now, batchId);
      if (result.changes) codes.push(code);
    }
    if (codes.length !== count) throw new Error('兑换码生成失败，请重试');
    audit(db, actor, 'cdk.generate', batchId, { count, kind, seconds, tier, roleDays, expiresAt }, null, now);
    return { batchId, codes };
  });
}
// 在同一事务内结算原权益、核销兑换码并到账。已有同一长期身份时，组合码仍可兑换时长。
export function redeemCdk(db, key, userId, sessionHash, inputCode, enqueue, now = Date.now()) {
  const entered = typeof inputCode === 'string' ? inputCode.trim().toUpperCase() : '';
  if (entered.length < 10 || entered.length > 100) throw Object.assign(new Error('兑换码无效'), { status: 400 });
  const canonical = normalizeCdkCode(entered);
  return tx(db, () => {
    const find = db.prepare('SELECT * FROM cdk WHERE code_hash=?');
    const row = find.get(keyedHash(key, entered)) || (canonical && canonical !== entered ? find.get(keyedHash(key, canonical)) : null);
    if (!row || row.revoked || row.redeemed_by || (row.expires_at && row.expires_at <= now))
      throw Object.assign(new Error('兑换码无效、已兑换或已过期'), { status: 400 });
    const { user } = settleUser(db, userId, now);
    if (user.disabled) throw Object.assign(new Error('账号已停用'), { status: 403 });
    const hasTime = row.kind === 'time' || row.kind === 'combo';
    const hasRole = row.kind === 'role' || row.kind === 'combo';
    const permanentSameRole = row.tier === user.tier && !user.tier_expires_at;
    if (row.kind === 'role' && permanentSameRole)
      throw Object.assign(new Error('当前已经是此身份的长期版本，无需重复兑换；兑换码未消耗'), { status: 400 });
    const changed = db.prepare('UPDATE cdk SET redeemed_by=?,redeemed_at=? WHERE id=? AND redeemed_by IS NULL AND revoked=0').run(userId, now, row.id);
    if (changed.changes !== 1) throw Object.assign(new Error('兑换码已使用'), { status: 409 });
    if (hasTime) db.prepare('UPDATE users SET credit_ms=credit_ms+? WHERE id=?').run(row.seconds * 1000, userId);
    if (hasRole && !permanentSameRole) {
      const expiry = row.role_days ? (user.tier === row.tier && user.tier_expires_at ? Math.max(user.tier_expires_at, now) : now) + row.role_days * 86400000 : null;
      // Redeeming the same developer tier extends its expiry without replenishing its current cycle.
      if (user.tier === row.tier) db.prepare('UPDATE users SET tier_expires_at=? WHERE id=?').run(expiry, userId);
      else db.prepare('UPDATE users SET tier=?,tier_expires_at=?,cycle_anchor_ms=?,cycle_used_ms=0 WHERE id=?').run(row.tier, expiry, now, userId);
    }
    const details = [];
    if (hasTime) details.push(`增加可用时长：${mailDuration(row.seconds)}（时:分:秒）`);
    if (hasRole) details.push(permanentSameRole
      ? `保留当前身份：${TIER_LABELS[row.tier]}（长期）`
      : `兑换身份：${TIER_LABELS[row.tier]}${row.role_days ? `，有效期 ${row.role_days} 天` : '（长期）'}`);
    const current = db.prepare('SELECT * FROM users WHERE id=?').get(userId);
    const email = deliveryEmail(user);
    if (email) enqueue(email, 'Fluent Studio 兑换成功', `${user.nickname}，您好：\n\n兑换码 ${row.preview} 已成功兑换。\n${details.join('\n')}\n\n${accountMailSummary(current, policy(db))}\n兑换时间：${mailDate(now)}\n\n如果这不是您的操作，请立即重置密码。`);
    audit(db, userId, 'cdk.redeem', row.id, { kind: row.kind, seconds: row.seconds, tier: row.tier }, null, now);
    return stateInTransaction(db, userId, sessionHash, now);
  });
}
