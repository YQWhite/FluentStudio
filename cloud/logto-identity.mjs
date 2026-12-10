import crypto from 'node:crypto';
import { tx, audit } from './db.mjs';
import { emailAddress } from './auth.mjs';
import { policy, revokeUserSessions, TIERS } from './entitlements.mjs';
import { ssoError } from './logto-oidc.mjs';

// 持有 SQLite 写锁检查并补齐旧库字段，避免多个服务启动时重复迁移。
export function initLogtoIdentity(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const fields = new Set(db.prepare('PRAGMA table_info(users)').all().map(item => item.name));
    for (const [key, definition] of [
      ['sso_sub', 'TEXT'], ['sso_username', 'TEXT'], ['sso_email', 'TEXT'],
      ['sso_email_verified', 'INTEGER NOT NULL DEFAULT 0'], ['sso_picture', 'TEXT'],
      ['sso_merged_into', 'TEXT REFERENCES users(id)'],
    ]) if (!fields.has(key)) db.exec('ALTER TABLE users ADD COLUMN ' + key + ' ' + definition);
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_logto_subject ON users(sso_sub) WHERE sso_sub IS NOT NULL; COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
const string = (value, max) => typeof value === 'string' && value.length <= max &&
  !/[\u0000-\u001f\u007f]/.test(value) ? value.trim() : '';
export function pictureUrl(value) {
  try {
    const url = new URL(string(value, 2048));
    if (url.protocol === 'https:' && !url.username && !url.password &&
        ['account.shamirocloud.cn','profile.shamirocloud.cn','avatars.githubusercontent.com','lh3.googleusercontent.com','auth.shamirocloud.cn'].includes(url.host)) return url.href;
  } catch {}
  return null;
}
function profile(info) {
  if (typeof info.sub !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(info.sub))
    throw ssoError('统一账号 ID 无效', 401);
  let email = null;
  try { email = emailAddress(info.email); } catch {}
  return {
    sub: info.sub, username: string(info.preferred_username, 100) || string(info.username, 100) || null,
    nickname: string(info.name, 100) || string(info.nickname, 100),
    email, verified: !!email && info.email_verified === true,
    avatar: pictureUrl(info.picture),
  };
}
function updateProfile(db, id, data) {
  db.prepare('UPDATE users SET sso_sub=?,sso_username=?,sso_email=?,sso_email_verified=?,sso_picture=?,nickname=? WHERE id=?')
    .run(data.sub, data.username, data.email, Number(data.verified), data.avatar, data.nickname || data.username || data.sub, id);
}
export function resolveLogtoUser(db, info, now = Date.now()) {
  const data = profile(info);
  return tx(db, () => {
    let user = db.prepare('SELECT * FROM users WHERE sso_sub=?').get(data.sub);
    if (!user && data.verified) user = db.prepare(
      'SELECT * FROM users WHERE email=? AND sso_sub IS NULL AND sso_merged_into IS NULL'
    ).get(data.email);
    if (user?.disabled || user?.sso_merged_into) throw ssoError('账号已停用，请联系管理员', 403, 'account_disabled');
    if (!user) {
      if (!data.verified) throw ssoError('请先在 ShamiroCloud 账户中心完成主邮箱验证，再返回登录', 403, 'sso_email_unverified');
      const id = crypto.randomUUID();
      // Match historic accounts only through the legacy email column. An already-linked
      // account can never be claimed by another subject even if it changes email.
      db.prepare('INSERT INTO users(id,login_id,email,nickname,password_hash,credit_ms,cycle_anchor_ms,created_at,password_changed_at) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(id, 'sso_' + id, 'sso-' + id + '@invalid.local', data.sub, 'logto-only', policy(db).signupCreditSeconds * 1000, now, now, now);
      user = { id, sso_sub: null };
      audit(db, id, 'sso.create', id, {}, null, now);
    } else if (!user.sso_sub) audit(db, user.id, 'sso.link', user.id, {}, null, now);
    updateProfile(db, user.id, data);
    return db.prepare('SELECT * FROM users WHERE id=?').get(user.id);
  });
}
// 在写事务内复核已验证的同步指针，先结算并撤销两边会话，再合并权益和工作空间关系。
export function mergeLogtoAccounts(db, { primary, secondary, info, expectedSync }, now = Date.now()) {
  const data = profile(info);
  if (primary === secondary || !data.verified) throw new Error('Invalid account merge plan');
  return tx(db, () => {
    if (expectedSync) for (const [index, id] of [primary, secondary].entries()) {
      const fresh = db.prepare('SELECT * FROM cloud_sync_preferences WHERE user_id=?').get(id);
      if (JSON.stringify(fresh) !== JSON.stringify(expectedSync[index])) throw new Error('Sync pointer changed during verification');
    }
    const accounts = [primary, secondary].map(id => db.prepare('SELECT * FROM users WHERE id=?').get(id));
    if (accounts[1]?.sso_merged_into === primary && accounts[0]?.sso_sub === data.sub) return { alreadyMerged: true };
    if (accounts.some(user => !user || user.disabled || user.sso_merged_into || (user.sso_sub && user.sso_sub !== data.sub)))
      throw new Error('Account merge preconditions failed');
    if (accounts[1].sso_sub || db.prepare('SELECT id FROM users WHERE sso_sub=? AND id<>?').get(data.sub, primary) ||
        accounts[1].email.toLowerCase() !== data.email) throw new Error('Merge subject or email changed');
    const owned = db.prepare('SELECT * FROM workspaces WHERE owner_id IN (?,?)').all(primary, secondary);
    const memberships = db.prepare('SELECT * FROM workspace_members WHERE user_id IN (?,?)').all(primary, secondary);
    if (owned.length > 1 || new Set(memberships.map(member => member.workspace_id)).size > 1)
      throw new Error('Both accounts have different workspaces. Review ownership before merging.');
    for (const id of [primary, secondary]) revokeUserSessions(db, id, now);
    const [keep, old] = accounts.map(account => db.prepare('SELECT * FROM users WHERE id=?').get(account.id));
    const strongest = [keep, old].sort((a, b) => TIERS.indexOf(b.tier) - TIERS.indexOf(a.tier) ||
      (b.tier_expires_at ?? Number.MAX_SAFE_INTEGER) - (a.tier_expires_at ?? Number.MAX_SAFE_INTEGER))[0];
    const credit = keep.credit_ms + old.credit_ms;
    if (!Number.isSafeInteger(credit)) throw new Error('Merged credit exceeds safe bounds');
    db.prepare('UPDATE users SET tier=?,tier_expires_at=?,credit_ms=?,cycle_anchor_ms=?,cycle_used_ms=? WHERE id=?')
      .run(strongest.tier, strongest.tier_expires_at, credit, strongest.cycle_anchor_ms,
        strongest.tier === 'developer' ? Math.max(keep.cycle_used_ms, old.cycle_used_ms) : strongest.cycle_used_ms, primary);
    db.prepare('UPDATE users SET disabled=1,credit_ms=0,sso_merged_into=? WHERE id=?').run(primary, secondary);
    db.prepare('UPDATE cdk SET redeemed_by=? WHERE redeemed_by=?').run(primary, secondary);
    db.prepare('UPDATE leases SET user_id=? WHERE user_id=?').run(primary, secondary);
    db.prepare('UPDATE daily_checkins SET user_id=? WHERE user_id=? AND day_key NOT IN (SELECT day_key FROM daily_checkins WHERE user_id=?)').run(primary, secondary, primary);
    if (memberships.find(member => member.user_id === secondary)) {
      const keepMember = memberships.find(member => member.user_id === primary);
      if (keepMember) {
        const oldMember = memberships.find(member => member.user_id === secondary);
        db.prepare('UPDATE workspace_members SET role=?,sync_enabled=? WHERE user_id=?')
          .run(keepMember.role === 'admin' || oldMember.role === 'admin' ? 'admin' : 'member',
            Math.max(keepMember.sync_enabled, oldMember.sync_enabled), primary);
        db.prepare('DELETE FROM workspace_members WHERE user_id=?').run(secondary);
      } else db.prepare('UPDATE workspace_members SET user_id=? WHERE user_id=?').run(primary, secondary);
    }
    db.prepare('UPDATE workspaces SET owner_id=? WHERE owner_id=?').run(primary, secondary);
    db.prepare('DELETE FROM cloud_sync_pending WHERE user_id IN (?,?)').run(primary, secondary);
    db.prepare('DELETE FROM workspace_sync_pending WHERE user_id IN (?,?)').run(primary, secondary);
    if (db.prepare("SELECT name FROM sqlite_schema WHERE name='site_sessions' AND type='table'").get())
      db.prepare('DELETE FROM site_sessions WHERE user_id IN (?,?)').run(primary, secondary);
    // Both personal snapshot pointers remain attached to their original S3 prefixes.
    updateProfile(db, primary, data);
    audit(db, primary, 'sso.merge', primary, { archivedUserId: secondary }, null, now);
    return {
      creditMs: credit, tier: strongest.tier,
      snapshotRevisions: [primary, secondary].map(id => db.prepare('SELECT revision FROM cloud_sync_preferences WHERE user_id=?').get(id)?.revision || 0),
    };
  });
}
export function syncLogtoProfile(db, fields) {
  const data = profile({ ...fields, picture: fields.avatar });
  return tx(db, () => {
    const user = db.prepare('SELECT * FROM users WHERE sso_sub=? AND sso_merged_into IS NULL').get(data.sub);
    if (!user) return false;
    // The profile center confirms its own identity. Only OIDC or an explicit
    // verification claim may mark a newly changed address as verified.
    const updated = {
      ...data, username: Object.hasOwn(fields,'username') ? data.username : user.sso_username,
      nickname: data.nickname || data.username || user.nickname,
      email: Object.hasOwn(fields,'email') ? data.email : user.sso_email,
      avatar: Object.hasOwn(fields,'avatar') ? data.avatar : user.sso_picture,
    };
    updated.verified = !!updated.email && (fields.email_verified === undefined
      ? updated.email === user.sso_email && !!user.sso_email_verified
      : data.verified);
    updateProfile(db, user.id, updated);
    return true;
  });
}
