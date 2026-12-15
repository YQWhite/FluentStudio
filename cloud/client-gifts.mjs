import crypto from 'node:crypto';
import { tx, audit } from './db.mjs';

const bad = (message, status = 400) => Object.assign(new Error(message), { status });

export function initClientGifts(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS client_gift_broadcast_state (
      id INTEGER PRIMARY KEY CHECK(id=1),enabled INTEGER NOT NULL DEFAULT 0,broadcast_id TEXT,updated_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS client_gift_broadcasts (
      id TEXT PRIMARY KEY,created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS client_gift_grants (
      id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),created_by TEXT NOT NULL,created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS client_gift_grants_user ON client_gift_grants(user_id,created_at);
    CREATE TABLE IF NOT EXISTS client_gift_receipts (
      user_id TEXT NOT NULL REFERENCES users(id),gift_id TEXT NOT NULL,choice TEXT NOT NULL CHECK(choice IN ('opened','skipped')),acknowledged_at INTEGER NOT NULL,
      PRIMARY KEY(user_id,gift_id)
    );
  `);
  db.prepare('INSERT OR IGNORE INTO client_gift_broadcast_state(id,enabled,broadcast_id,updated_at) VALUES (1,0,NULL,0)').run();
}

export function giftSettings(db) {
  initClientGifts(db);
  const row = db.prepare('SELECT enabled,broadcast_id,updated_at FROM client_gift_broadcast_state WHERE id=1').get();
  return { broadcastEnabled: !!row.enabled, broadcastId: row.broadcast_id, updatedAt: row.updated_at };
}

export function setGiftBroadcast(db, enabled, actor, now = Date.now()) {
  if (typeof enabled !== 'boolean') throw bad('全体发放状态无效');
  initClientGifts(db);
  return tx(db, () => {
    const previous = giftSettings(db);
    if (enabled === previous.broadcastEnabled) return previous;
    const id = enabled ? crypto.randomUUID() : previous.broadcastId;
    if (enabled) db.prepare('INSERT INTO client_gift_broadcasts(id,created_at) VALUES (?,?)').run(id, now);
    db.prepare('UPDATE client_gift_broadcast_state SET enabled=?,broadcast_id=?,updated_at=? WHERE id=1').run(enabled ? 1 : 0, id, now);
    audit(db, actor, enabled ? 'client_gift.broadcast.enable' : 'client_gift.broadcast.disable', id, { enabled }, null, now);
    return giftSettings(db);
  });
}

export function grantClientGifts(db, userIds, actor, now = Date.now()) {
  if (!Array.isArray(userIds) || userIds.length < 1 || userIds.length > 50 || userIds.some(id => typeof id !== 'string' || id.length > 80))
    throw bad('请选择 1 至 50 个有效账号');
  const uniqueIds = [...new Set(userIds)];
  initClientGifts(db);
  return tx(db, () => {
    const placeholders = uniqueIds.map(() => '?').join(',');
    const users = db.prepare(`SELECT id,login_id AS loginId,nickname,email FROM users WHERE id IN (${placeholders})`).all(...uniqueIds);
    if (users.length !== uniqueIds.length) throw bad('部分账号不存在或已合并，请刷新账号列表后重试', 404);
    const insert = db.prepare('INSERT INTO client_gift_grants(id,user_id,created_by,created_at) VALUES (?,?,?,?)');
    const grants = users.map(user => {
      const id = crypto.randomUUID();
      insert.run(id, user.id, actor, now);
      return { id, userId: user.id, loginId: user.loginId, nickname: user.nickname, email: user.email, createdAt: now, acknowledgedAt: null, choice: null };
    });
    audit(db, actor, 'client_gift.grant', null, { userIds: uniqueIds, grantIds: grants.map(item => item.id) }, null, now);
    return grants;
  });
}

export function listClientGifts(db, limit = 50) {
  initClientGifts(db);
  const state = giftSettings(db);
  const grants = db.prepare(`
    SELECT g.id,g.user_id AS userId,u.login_id AS loginId,u.nickname,u.email,g.created_at AS createdAt,
      r.acknowledged_at AS acknowledgedAt,r.choice
    FROM client_gift_grants g JOIN users u ON u.id=g.user_id
    LEFT JOIN client_gift_receipts r ON r.user_id=g.user_id AND r.gift_id=g.id
    ORDER BY g.created_at DESC LIMIT ?
  `).all(limit);
  return { ...state, grants };
}

export function pendingClientGift(db, userId) {
  initClientGifts(db);
  const personal = db.prepare(`
    SELECT g.id FROM client_gift_grants g LEFT JOIN client_gift_receipts r ON r.user_id=g.user_id AND r.gift_id=g.id
    WHERE g.user_id=? AND r.gift_id IS NULL ORDER BY g.created_at,g.id LIMIT 1
  `).get(userId);
  if (personal) return { giftId: personal.id, type: 'personal' };
  const state = giftSettings(db);
  if (!state.broadcastEnabled || !state.broadcastId) return null;
  const seen = db.prepare('SELECT 1 FROM client_gift_receipts WHERE user_id=? AND gift_id=?').get(userId, state.broadcastId);
  return seen ? null : { giftId: state.broadcastId, type: 'broadcast' };
}

export function acknowledgeClientGift(db, userId, input, now = Date.now()) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['giftId', 'choice'].includes(key)) ||
      typeof input.giftId !== 'string' || input.giftId.length > 80 || !['opened', 'skipped'].includes(input.choice)) throw bad('礼物状态无效');
  initClientGifts(db);
  return tx(db, () => {
    const personal = db.prepare('SELECT 1 FROM client_gift_grants WHERE id=? AND user_id=?').get(input.giftId, userId);
    const broadcast = db.prepare('SELECT 1 FROM client_gift_broadcasts WHERE id=?').get(input.giftId);
    if (!personal && !broadcast) throw bad('发放记录不存在或不属于当前账号', 404);
    db.prepare(`INSERT INTO client_gift_receipts(user_id,gift_id,choice,acknowledged_at) VALUES (?,?,?,?)
      ON CONFLICT(user_id,gift_id) DO NOTHING`).run(userId, input.giftId, input.choice, now);
    return { ok: true };
  });
}

export function clientGiftRoutes(app, { db }) {
  app.get('/v1/client/gifts/pending', (req, res) => {
    res.set('Cache-Control', 'no-store').json({ gift: pendingClientGift(db, req.auth.userId) });
  });
  app.post('/v1/client/gifts/ack', (req, res) => {
    res.set('Cache-Control', 'no-store').json(acknowledgeClientGift(db, req.auth.userId, req.body));
  });
}

export function adminClientGiftRoutes(app, { db }) {
  app.get('/api/gifts', (_req, res) => res.json(listClientGifts(db)));
  app.patch('/api/gifts/broadcast', (req, res) => res.json(setGiftBroadcast(db, req.body?.enabled, req.admin.id)));
  app.post('/api/gifts/grants', (req, res) => res.json({ grants: grantClientGifts(db, req.body?.userIds, req.admin.id) }));
}
