import { tx, audit } from './db.mjs';
import { policy, settleUser, stateInTransaction } from './entitlements.mjs';

const DAY_MS = 86400000;
const UTC8_MS = 8 * 3600000;
export function initCheckin(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS daily_checkins (
    user_id TEXT NOT NULL REFERENCES users(id), day_key TEXT NOT NULL,
    reward_seconds INTEGER NOT NULL, created_at INTEGER NOT NULL,
    PRIMARY KEY(user_id,day_key)
  )`);
}
export function checkinDay(now = Date.now()) {
  const day = Math.floor((now + UTC8_MS) / DAY_MS);
  return { dayKey: new Date(day * DAY_MS).toISOString().slice(0, 10), nextResetAt: (day + 1) * DAY_MS - UTC8_MS };
}
// 事务内调用时传入已结算的账号，避免开启嵌套事务。已领取的奖励按签到记录返回。
export function checkinStatus(db, userId, now = Date.now(), settledUser) {
  const user = settledUser || tx(db, () => settleUser(db, userId, now).user);
  const day = checkinDay(now), rules = policy(db);
  const previous = db.prepare('SELECT reward_seconds,created_at FROM daily_checkins WHERE user_id=? AND day_key=?').get(userId, day.dayKey);
  return {
    ...day, eligible: !user.disabled && user.tier === 'personal' && rules.personalCheckinSeconds > 0,
    checkedIn: !!previous, rewardSeconds: rules.personalCheckinSeconds,
    receivedSeconds: previous?.reward_seconds ?? 0, checkedInAt: previous?.created_at ?? null,
  };
}
export function dailyCheckin(db, userId, sessionHash, now = Date.now()) {
  return tx(db, () => {
    // Settle elapsed desktop use before adding credit. Signing in never starts or extends its lease.
    const { user } = settleUser(db, userId, now);
    if (user.disabled) throw Object.assign(new Error('账号已停用'), { status: 403, code: 'account_disabled' });
    const status = checkinStatus(db, userId, now, user);
    if (!status.eligible) throw Object.assign(new Error('每日签到仅向个人版开放'), { status: 403, code: 'checkin_unavailable' });
    let credited = false;
    if (!status.checkedIn) {
      const result = db.prepare('INSERT INTO daily_checkins(user_id,day_key,reward_seconds,created_at) VALUES (?,?,?,?) ON CONFLICT(user_id,day_key) DO NOTHING').run(userId, status.dayKey, status.rewardSeconds, now);
      if (result.changes === 1) {
        db.prepare('UPDATE users SET credit_ms=credit_ms+? WHERE id=?').run(status.rewardSeconds * 1000, userId);
        audit(db, userId, 'account.checkin', status.dayKey, { seconds: status.rewardSeconds }, null, now);
        credited = true;
      }
    }
    const state = stateInTransaction(db, userId, sessionHash, now);
    return { ...state, checkin: checkinStatus(db, userId, now, user), credited };
  });
}
