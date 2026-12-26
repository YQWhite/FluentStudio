import path from 'node:path';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { config } from './config.mjs';
import { listenService } from './graceful-server.mjs';
import { serviceInfo } from './service-info.mjs';
import { openDb, tx, audit } from './db.mjs';
import { httpApp, limiter, errorHandler } from './http.mjs';
import { createMailer } from './mail.mjs';
import { adminAuthRoutes, authenticatedAdminRoutes, requireAdmin } from './admin-auth.mjs';
import { policy, changePolicy, publicUser, deliveryEmail, revokeUserSessions } from './entitlements.mjs';
import { nicknameValue } from './auth.mjs';
import { initClientContent, adminClientContentRoutes } from './client-content.mjs';
import { releaseStorage } from './release-storage.mjs';
import { keyedHash } from './crypto.mjs';
import { syncStorage } from './sync-storage.mjs';
import { initDiagnostics, diagnosticsAdminRoutes } from './diagnostics.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
function pagination(req) {
  const limit = Number(req.query.limit), offset = Number(req.query.offset);
  return { limit: Number.isSafeInteger(limit) && limit > 0 ? Math.min(100, limit) : 25, offset: Number.isSafeInteger(offset) && offset > 0 ? offset : 0 };
}
export function createAdmin(options = {}) {
  const cfg = config(options.config || {}), db = options.db || openDb(cfg.dataDir);
  const mailer = createMailer(db, options.mail || {});
  initClientContent(db);
  initDiagnostics(db);

  const storage = options.releaseStorage || releaseStorage();
  const diagnosticsStorage = options.diagnosticsStorage || syncStorage();
  const app = httpApp(cfg, true);
  app.get('/healthz', (_req, res) => res.json(serviceInfo('fluent-admin')));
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

  diagnosticsAdminRoutes(app, { db, storage: diagnosticsStorage });
  app.get('/api/summary', (_req, res) => res.json({ openSource: true, users: db.prepare('SELECT COUNT(*) AS n FROM users').get().n, activeSessions: db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE expires_at>?').get(Date.now()).n, disabledUsers: db.prepare('SELECT COUNT(*) AS n FROM users WHERE disabled=1').get().n, mailPending: db.prepare("SELECT COUNT(*) AS n FROM mail_queue WHERE sent_at IS NULL").get().n, policy: { sessionDays: policy(db).sessionDays } }));
  app.get('/api/policy', (_req, res) => res.json(policy(db)));
  app.patch('/api/policy', (req, res) => res.json(changePolicy(db, req.body, req.admin.id)));
  app.get('/api/users', (req, res) => { const { limit, offset } = pagination(req), search = '%' + String(req.query.q || req.query.search || '').slice(0, 100) + '%'; const users = db.prepare('SELECT * FROM users WHERE nickname LIKE ? OR email LIKE ? OR login_id LIKE ? ORDER BY created_at DESC LIMIT ? OFFSET ?').all(search, search, search, limit, offset).map(publicUser); res.json({ users, total: db.prepare('SELECT COUNT(*) AS n FROM users WHERE nickname LIKE ? OR email LIKE ? OR login_id LIKE ?').get(search, search, search).n, limit, offset }); });
  // 只管理账户资料和登录状态，停用账户时撤销其云端会话。
  app.patch('/api/users/:id', (req, res) => { const id = req.params.id, body = req.body || {}; if (Object.keys(body).some(key => !['nickname', 'disabled'].includes(key))) throw Object.assign(new Error('不支持修改版本或用量'), { status: 400 }); const user = db.prepare('SELECT * FROM users WHERE id=?').get(id); if (!user) throw Object.assign(new Error('账号不存在'), { status: 404 }); if (body.nickname !== undefined && (typeof body.nickname !== 'string' || !body.nickname.trim() || body.nickname.trim().length > 40)) throw Object.assign(new Error('昵称需要 1–40 个字符'), { status: 400 }); if (body.disabled !== undefined && typeof body.disabled !== 'boolean') throw Object.assign(new Error('账户状态无效'), { status: 400 }); const nickname = body.nickname === undefined ? user.nickname : body.nickname.trim(), disabled = body.disabled === undefined ? user.disabled : Number(body.disabled); tx(db, () => { db.prepare('UPDATE users SET nickname=?,disabled=? WHERE id=?').run(nickname, disabled, id); if (disabled) revokeUserSessions(db, id); audit(db, req.admin.id, 'account.update', id, { nickname, disabled: !!disabled }, req.ip); }); res.json(publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(id))); });
  app.post('/api/users/:id/revoke', (req, res) => {
    tx(db, () => { revokeUserSessions(db, req.params.id); audit(db, req.admin.id, 'user.revoke_sessions', req.params.id, {}, req.ip); });
    res.json({ ok: true });
  });
  app.get('/api/audit', (req, res) => {
    const { limit, offset } = pagination(req);
    res.json({ entries: db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT ? OFFSET ?').all(limit, offset), total: db.prepare('SELECT COUNT(*) AS n FROM audit').get().n, limit, offset });
  });
  app.get('/api/usage', (_req, res) => res.status(410).json({ code: 'feature_retired', error: '已取消使用计时' }));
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
  return { app, db, cfg, mailer, storage, settle: () => mailer.whenIdle(), close: () => { mailer.close(); if (!options.releaseStorage) storage.close?.(); if (!options.diagnosticsStorage) diagnosticsStorage.close?.(); if (!options.db) db.close(); } };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const service = createAdmin();
  listenService(service, { port: Number(process.env.FLUENT_ADMIN_PORT || 32101), host: process.env.FLUENT_ADMIN_HOST || '127.0.0.1', onReady: () => console.log('Fluent admin ready') });
}
