import path from 'node:path';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { config } from './config.mjs';
import { openDb, tx, audit } from './db.mjs';
import { httpApp, limiter, errorHandler } from './http.mjs';
import { createMailer } from './mail.mjs';
import { adminAuthRoutes, authenticatedAdminRoutes, requireAdmin } from './admin-auth.mjs';
import { TIERS, TIER_LABELS, policy, changePolicy, generateCdks, normalizeCdkCode, CDK_KINDS, settleUser, settleLease, publicUser, deliveryEmail, revokeUserSessions, mailDuration, mailDate, accountMailSummary } from './entitlements.mjs';
import { nicknameValue } from './auth.mjs';
import { initClientContent, adminClientContentRoutes } from './client-content.mjs';
import { initClientGifts, adminClientGiftRoutes } from './client-gifts.mjs';
import { releaseStorage } from './release-storage.mjs';
import { keyedHash } from './crypto.mjs';
import { syncStorage } from './sync-storage.mjs';
import { initDiagnostics, diagnosticsAdminRoutes } from './diagnostics.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
function pagination(req) {
  const limit = Number(req.query.limit), offset = Number(req.query.offset);
  return { limit: Number.isSafeInteger(limit) && limit > 0 ? Math.min(100, limit) : 25, offset: Number.isSafeInteger(offset) && offset > 0 ? offset : 0 };
}
const cdkStatus = `CASE
  WHEN c.revoked=1 THEN 'revoked'
  WHEN c.redeemed_by IS NOT NULL THEN 'redeemed'
  WHEN c.expires_at<=:now THEN 'expired'
  ELSE 'unused' END`;

// 完整码按规范化后的摘要精确查找，其他关键词仅匹配数据库中的掩码预览和批次号。
function listCdks(db, key, req, res, search = '') {
  const { limit, offset } = pagination(req);
  const params = { now: Date.now() };
  const filters = [];
  const { status, batchId, kind } = req.query;
  if (['unused', 'redeemed', 'expired', 'revoked'].includes(status)) {
    filters.push(`(${cdkStatus})=:status`);
    params.status = status;
  }
  if (typeof batchId === 'string' && batchId) {
    filters.push('c.batch_id=:batchId');
    params.batchId = batchId;
  }
  if (CDK_KINDS.includes(kind)) {
    filters.push('c.kind=:kind');
    params.kind = kind;
  }
  const query = search.trim();
  const canonical = normalizeCdkCode(query);
  if (canonical) {
    filters.push('c.code_hash=:hash');
    params.hash = keyedHash(key, canonical);
  } else if (query) {
    filters.push('(instr(lower(c.preview),lower(:query))>0 OR instr(lower(c.batch_id),lower(:query))>0)');
    params.query = query.replace(/\.{3}/g, '…');
  }
  const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
  const countParams = { ...params };
  if (!params.status) delete countParams.now;
  const count = db.prepare(`SELECT COUNT(*) AS n FROM cdk c ${where}`);
  const cdks = db.prepare(`
    SELECT c.id,c.preview,c.kind,c.seconds,c.tier,c.role_days AS roleDays,c.expires_at AS expiresAt,
           c.revoked,c.redeemed_by AS redeemedBy,c.redeemed_at AS redeemedAt,c.created_at AS createdAt,
           c.batch_id AS batchId,u.login_id AS redeemedLogin,${cdkStatus} AS status
    FROM cdk c LEFT JOIN users u ON c.redeemed_by=u.id ${where}
    ORDER BY c.created_at DESC,c.batch_id DESC,c.id LIMIT :limit OFFSET :offset
  `).all({ ...params, limit, offset });
  res.json({ cdks, total: filters.length ? count.get(countParams).n : count.get().n, limit, offset });
}

// 汇总与分页共用同一个时间点判定兑换码状态，避免同一响应内的过期统计不一致。
function listCdkBatches(db, req, res) {
  const { limit, offset } = pagination(req);
  const now = Date.now();
  const counts = `COUNT(*) AS count,
    COUNT(*) FILTER (WHERE status='unused') AS unused,
    COUNT(*) FILTER (WHERE status='redeemed') AS redeemed,
    COUNT(*) FILTER (WHERE status='expired') AS expired,
    COUNT(*) FILTER (WHERE status='revoked') AS revoked`;
  const classified = `WITH classified AS (SELECT c.*,${cdkStatus} AS status FROM cdk c)`;
  const totals = db.prepare(`${classified} SELECT ${counts},COUNT(DISTINCT batch_id) AS batches FROM classified`).get({ now });
  const batches = db.prepare(`${classified}
    SELECT batch_id AS id,MAX(created_at) AS createdAt,MAX(kind) AS kind,MAX(seconds) AS seconds,
           MAX(tier) AS tier,MAX(role_days) AS roleDays,MAX(expires_at) AS expiresAt,${counts}
    FROM classified GROUP BY batch_id ORDER BY createdAt DESC,id DESC LIMIT :limit OFFSET :offset
  `).all({ now, limit, offset });
  res.json({ batches, stats: totals, total: totals.batches, limit, offset });
}
export function createAdmin(options = {}) {
  const cfg = config(options.config || {}), db = options.db || openDb(cfg.dataDir);
  const mailer = createMailer(db, options.mail || {});
  initClientContent(db); initClientGifts(db);
  initDiagnostics(db);
  const storage = options.releaseStorage || releaseStorage();
  const diagnosticsStorage = options.diagnosticsStorage || syncStorage();
  const app = httpApp(cfg, true);
  app.get('/healthz', (_req, res) => res.json({ ok: true, service: 'fluent-admin', version: '2.5.7' }));
  app.use('/api', limiter(240, 60000));
  app.use('/api', (req, res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('Origin') !== cfg.adminOrigin)
      return res.status(403).json({ error: '后台请求来源无效，请通过配置的 HTTPS 域名访问' });
    next();
  });
  app.use(['/api/auth/login', '/api/auth/reset', '/api/setup', '/api/auth/sso'], limiter(24));
  app.use('/api/auth/forgot', limiter(5, 3600000));
  adminAuthRoutes(app, { db, cfg, mailer });
  app.use('/api', requireAdmin(db, cfg));
  authenticatedAdminRoutes(app, { db, cfg, mailer });
  adminClientContentRoutes(app, { db, cfg, storage });
  adminClientGiftRoutes(app, { db });
  diagnosticsAdminRoutes(app, { db, storage: diagnosticsStorage });
  app.get('/api/summary', (_req, res) => {
    const now = Date.now();
    tx(db, () => { for (const lease of db.prepare('SELECT * FROM leases WHERE stopped_at IS NULL').all()) settleLease(db, lease, now); });
    res.json({
      users: db.prepare('SELECT COUNT(*) AS n FROM users WHERE ' + (cfg.logtoUser ? 'sso_merged_into IS NULL' : '1=1')).get().n,
      active: db.prepare('SELECT COUNT(*) AS n FROM leases WHERE stopped_at IS NULL').get().n,
      cdksUnused: db.prepare('SELECT COUNT(*) AS n FROM cdk WHERE revoked=0 AND redeemed_by IS NULL AND (expires_at IS NULL OR expires_at>?)').get(now).n,
      mailPending: db.prepare('SELECT COUNT(*) AS n FROM mail_queue WHERE sent_at IS NULL').get().n,
      usedSeconds: Math.floor(db.prepare('SELECT COALESCE(SUM(used_ms),0) AS n FROM leases').get().n / 1000),
      tiers: db.prepare('SELECT tier,COUNT(*) AS n FROM users GROUP BY tier').all(), policy: policy(db),
      smtpConfigured: mailer.configured,
    });
  });
  app.get('/api/policy', (_req, res) => res.json(policy(db)));
  app.patch('/api/policy', (req, res) => res.json(changePolicy(db, req.body, req.admin.id)));
  app.get('/api/users', (req, res) => {
    const { limit, offset } = pagination(req);
    const search = `%${String(req.query.search || '').slice(0, 100).replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')}%`;
    const where = cfg.logtoUser
      ? "WHERE sso_merged_into IS NULL AND (COALESCE(sso_username,login_id) LIKE ? ESCAPE '\\' OR COALESCE(sso_email,email) LIKE ? ESCAPE '\\' OR nickname LIKE ? ESCAPE '\\')"
      : "WHERE login_id LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\' OR nickname LIKE ? ESCAPE '\\'";
    const rows = db.prepare(`SELECT * FROM users ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`).all(search, search, search, limit, offset);
    const users = tx(db, () => rows.map((row) => {
      const { user, lease } = settleUser(db, row.id);
      return { ...publicUser(user), creditSeconds: user.credit_ms / 1000, cycleUsedSeconds: user.cycle_used_ms / 1000, cycleAnchor: user.cycle_anchor_ms, active: !!lease, createdAt: user.created_at };
    }));
    res.json({ users, total: db.prepare(`SELECT COUNT(*) AS n FROM users ${where}`).get(search, search, search).n, limit, offset });
  });
  // 先按旧权益结算当前用量，再更新余额和身份。账户变更、审计和通知入队使用同一事务。
  app.patch('/api/users/:id', (req, res) => {
    const id = req.params.id;
    const result = tx(db, () => {
      const now = Date.now(); const { user } = settleUser(db, id, now);
      const detail = {};
      if ('nickname' in req.body && !user.sso_sub) { user.nickname = nicknameValue(req.body.nickname); detail.nickname = user.nickname; }
      if ('tier' in req.body) {
        if (!TIERS.includes(req.body.tier)) throw Object.assign(new Error('身份组无效'), { status: 400 });
        if (user.tier !== req.body.tier) { user.tier = req.body.tier; user.cycle_anchor_ms = now; user.cycle_used_ms = 0; }
        detail.tier = user.tier;
      }
      if ('tierExpiresAt' in req.body) {
        const value = req.body.tierExpiresAt;
        if (value !== null && (!Number.isSafeInteger(value) || value <= now)) throw Object.assign(new Error('身份有效期需要为未来时间或 null'), { status: 400 });
        user.tier_expires_at = value; detail.tierExpiresAt = value;
      }
      if ('addSeconds' in req.body) {
        const n = Number(req.body.addSeconds);
        if (!Number.isSafeInteger(n) || Math.abs(n) > 315360000 || user.credit_ms + n * 1000 < 0) throw Object.assign(new Error('增减时长无效或余额不足'), { status: 400 });
        user.credit_ms += n * 1000; detail.addSeconds = n;
      }
      if ('creditSeconds' in req.body) {
        const n = Number(req.body.creditSeconds);
        if (!Number.isSafeInteger(n) || n < 0 || n > 315360000) throw Object.assign(new Error('时长余额无效'), { status: 400 });
        user.credit_ms = n * 1000; detail.creditSeconds = n;
      }
      if ('disabled' in req.body) { user.disabled = req.body.disabled ? 1 : 0; detail.disabled = !!user.disabled; }
      db.prepare('UPDATE users SET nickname=?,tier=?,tier_expires_at=?,credit_ms=?,cycle_anchor_ms=?,cycle_used_ms=?,disabled=? WHERE id=?')
        .run(user.nickname, user.tier, user.tier_expires_at, user.credit_ms, user.cycle_anchor_ms, user.cycle_used_ms, user.disabled, id);
      if (user.disabled) revokeUserSessions(db, id, now);
      const changes = [];
      if ('nickname' in detail) changes.push(`显示昵称更新为：${detail.nickname}`);
      if ('tier' in detail) changes.push(`身份调整为：${TIER_LABELS[detail.tier]}`);
      if ('tierExpiresAt' in detail) changes.push(`身份有效期调整为：${detail.tierExpiresAt ? mailDate(detail.tierExpiresAt) : '长期有效'}`);
      if ('addSeconds' in detail) changes.push(`${detail.addSeconds >= 0 ? '增加' : '减少'}预付时长：${mailDuration(Math.abs(detail.addSeconds))}（时:分:秒）`);
      if ('creditSeconds' in detail) changes.push(`预付时长调整为：${mailDuration(detail.creditSeconds)}（时:分:秒）`);
      if ('disabled' in detail) changes.push(`账号状态调整为：${detail.disabled ? '已停用' : '正常'}`);
      const email = deliveryEmail(user);
      if (email) mailer.enqueue(email, 'Fluent Studio 账户权益已调整', `${user.nickname}，您好：\n\n管理员已调整您的账户权益：\n${changes.join('\n') || '账户资料已确认。'}\n\n${accountMailSummary(user, policy(db))}\n账户状态：${user.disabled ? '已停用' : '正常'}\n\n如果有疑问，请联系管理员。`);
      audit(db, req.admin.id, 'user.update', id, detail, req.ip, now);
      return { ...publicUser(user), creditSeconds: user.credit_ms / 1000 };
    });
    void mailer.drain(); res.json(result);
  });
  app.post('/api/users/:id/revoke', (req, res) => {
    tx(db, () => { revokeUserSessions(db, req.params.id); audit(db, req.admin.id, 'user.revoke_sessions', req.params.id, {}, req.ip); });
    res.json({ ok: true });
  });
  app.get('/api/cdks', (req, res) => listCdks(db, cfg.key, req, res));
  app.get('/api/cdks/batches', (req, res) => listCdkBatches(db, req, res));
  // Keep full codes out of URLs and reverse proxy access logs.
  app.post('/api/cdks/search', (req, res) => {
    if (typeof req.body.search !== 'string' || req.body.search.length > 128)
      return res.status(400).json({ error: '搜索内容最长 128 个字符' });
    listCdks(db, cfg.key, req, res, req.body.search);
  });
  app.post('/api/cdks', (req, res) => res.json(generateCdks(db, cfg.key, req.body, req.admin.id)));
  app.post('/api/cdks/:id/revoke', (req, res) => {
    tx(db, () => {
      const changed = db.prepare('UPDATE cdk SET revoked=1 WHERE id=? AND redeemed_by IS NULL').run(req.params.id);
      if (!changed.changes) throw Object.assign(new Error('兑换码不存在或已使用'), { status: 400 });
      audit(db, req.admin.id, 'cdk.revoke', req.params.id, {}, req.ip);
    }); res.json({ ok: true });
  });
  app.get('/api/audit', (req, res) => {
    const { limit, offset } = pagination(req);
    res.json({ entries: db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT ? OFFSET ?').all(limit, offset), total: db.prepare('SELECT COUNT(*) AS n FROM audit').get().n, limit, offset });
  });
  app.get('/api/usage', (req, res) => {
    tx(db, () => { for (const lease of db.prepare('SELECT * FROM leases WHERE stopped_at IS NULL').all()) settleLease(db, lease, Date.now()); });
    const { limit, offset } = pagination(req);
    const userId = String(req.query.userId || '');
    const where = userId ? 'WHERE leases.user_id=?' : '';
    const args = userId ? [userId] : [];
    res.json({ entries: db.prepare(`SELECT leases.id,leases.user_id AS userId,users.login_id AS loginId,users.nickname,leases.device_id AS deviceId,leases.started_at AS startedAt,leases.expires_at AS expiresAt,leases.stopped_at AS stoppedAt,leases.used_ms/1000.0 AS usedSeconds FROM leases JOIN users ON users.id=leases.user_id ${where} ORDER BY leases.started_at DESC LIMIT ? OFFSET ?`).all(...args, limit, offset), total: db.prepare(`SELECT COUNT(*) AS n FROM leases ${where}`).get(...args).n, limit, offset });
  });
  app.get('/api/mail', (req, res) => {
    const { limit, offset } = pagination(req);
    res.json({ configured: mailer.configured, entries: db.prepare('SELECT id,recipient,subject,created_at AS createdAt,attempts,next_at AS nextAt,sent_at AS sentAt,last_error AS lastError FROM mail_queue ORDER BY created_at DESC LIMIT ? OFFSET ?').all(limit, offset), total: db.prepare('SELECT COUNT(*) AS n FROM mail_queue').get().n, limit, offset });
  });
  app.post('/api/mail/retry', (req, res) => {
    db.prepare('UPDATE mail_queue SET next_at=0,locked_until=NULL WHERE sent_at IS NULL').run();
    audit(db, req.admin.id, 'mail.retry', null, {}, req.ip); void mailer.drain(); res.json({ ok: true });
  });
  app.post('/api/mail/test', async (req, res) => {
    await mailer.verify();
    mailer.enqueue(req.admin.email, 'Fluent Studio 邮件服务测试', 'SMTP SSL 连接和身份认证验证成功。这是一封管理后台测试邮件。');
    void mailer.drain(); res.json({ ok: true, message: 'SMTP SSL 连接正常，测试邮件已加入发送队列' });
  });
  app.use('/api', (_req, res) => res.status(404).json({ error: '后台接口不存在' }));
  app.get('/announcement-preview.html', (_req, res) => {
    const script = fs.readFileSync(path.join(dir, 'admin-ui', 'announcement-preview.js'), 'utf8');
    const hash = createHash('sha256').update(script).digest('base64');
    res.set('Content-Security-Policy', `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'`);
    res.type('html').send(fs.readFileSync(path.join(dir, 'admin-ui', 'announcement-preview.html'), 'utf8').replace('<!--PREVIEW_SCRIPT-->', `<script>${script}</script>`));
  });
  app.use(express.static(path.join(dir, 'admin-ui'), { etag: false, maxAge: 0 }));
  app.get('/', (_req, res) => res.sendFile(path.join(dir, 'admin-ui', 'index.html')));
  app.use(errorHandler);
  return { app, db, cfg, mailer, storage, close: () => { mailer.close(); if (!options.releaseStorage) storage.close?.(); if (!options.diagnosticsStorage) diagnosticsStorage.close?.(); if (!options.db) db.close(); } };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const service = createAdmin();
  const server = service.app.listen(Number(process.env.FLUENT_ADMIN_PORT || 32101), process.env.FLUENT_ADMIN_HOST || '127.0.0.1', () => console.log('Fluent admin ready'));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => { service.close(); process.exit(0); }));
}
