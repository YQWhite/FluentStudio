import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { initLogto, logtoClient, requireAdminIdentity, ssoError } from './logto-oidc.mjs';
import { tx, audit } from './db.mjs';
import { emailAddress, challenge, consumeChallenge } from './auth.mjs';
import { randomToken, sha256, keyedHash, timingEqual, hashPassword, verifyPassword, encrypt, decrypt, base32Encode, verifyTotp } from './crypto.mjs';

function cookieName(cfg) { return cfg.cookieSecure ? '__Host-fluent_admin' : 'fluent_admin'; }
function cookieToken(req, cfg) {
  const cookie = String(req.get('Cookie') || '').split(';').map((item) => item.trim()).find((item) => item.startsWith(`${cookieName(cfg)}=`));
  return cookie ? cookie.slice(cookieName(cfg).length + 1) : null;
}
function sessionCookie(res, cfg, token, maxAge = 28800000) {
  res.cookie(cookieName(cfg), token, { secure: cfg.cookieSecure, httpOnly: true, sameSite: 'strict', path: '/', maxAge });
}
const csrfFor = (cfg, token) => keyedHash(cfg.key, `admin-csrf:${token}`);
export function requireAdmin(db, cfg) {
  return (req, res, next) => {
    const token = cookieToken(req, cfg);
    if (!token || !/^[A-Za-z0-9_-]{30,100}$/.test(token)) return res.status(401).json({ error: '请登录管理员账户' });
    const session = db.prepare('SELECT admin_sessions.*,admins.email FROM admin_sessions JOIN admins ON admin_sessions.admin_id=admins.id WHERE token_hash=? AND expires_at>?').get(sha256(token), Date.now());
    if (!session || (cfg.logtoAdminOnly && session.logto !== 1)) return res.status(401).json({ error: '管理员登录已过期' });
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !timingEqual(sha256(String(req.get('X-CSRF-Token') || '')), session.csrf_hash)) return res.status(403).json({ error: 'CSRF 校验失败，请刷新页面' });
    req.admin = { id: session.admin_id, email: session.email, tokenHash: session.token_hash, csrf: csrfFor(cfg, token) }; next();
  };
}
// 重新生成时整组替换恢复码，只有本次返回包含明文。
function recoverySet(db, cfg, adminId) {
  db.prepare('DELETE FROM recovery_codes WHERE admin_id=?').run(adminId);
  const codes = Array.from({ length: 10 }, () => crypto.randomBytes(10).toString('hex').toUpperCase().match(/.{1,5}/g).join('-'));
  for (const code of codes) db.prepare('INSERT INTO recovery_codes(hash,admin_id) VALUES (?,?)').run(keyedHash(cfg.key, code.replaceAll('-', '')), adminId);
  return codes;
}
// 调用方须在同一事务内校验并更新二次验证状态，确保验证码或恢复码只能使用一次。
function verifySecondFactor(db, cfg, admin, value, now) {
  const step = verifyTotp(decrypt(cfg.key, admin.totp_secret), String(value), now, admin.last_totp_step);
  if (step !== null) { db.prepare('UPDATE admins SET last_totp_step=? WHERE id=?').run(step, admin.id); return true; }
  const code = String(value || '').trim().toUpperCase().replaceAll('-', '');
  if (!/^[A-F0-9]{20}$/.test(code)) return false;
  return db.prepare('UPDATE recovery_codes SET used_at=? WHERE hash=? AND admin_id=? AND used_at IS NULL').run(now, keyedHash(cfg.key, code), admin.id).changes === 1;
}
export function adminAuthRoutes(app, { db, cfg, mailer }) {
  if (cfg.logtoAdminOnly && !cfg.logtoAdmin) throw new Error('SSO-only administration requires a Logto application');
  if (cfg.logtoAdmin) {
    initLogto(db);
    if (!db.prepare('PRAGMA table_info(admin_sessions)').all().some(field => field.name === 'logto'))
      db.exec('ALTER TABLE admin_sessions ADD COLUMN logto INTEGER NOT NULL DEFAULT 0');
    const provider = logtoClient(cfg.logtoAdmin, {
      kind: 'admin', origin: cfg.adminOrigin, callbackPath: '/api/auth/sso/callback',
    });
    app.get('/api/auth/sso/start', (_req, res) => provider.begin(db, res));
    app.get('/api/auth/sso/callback', async (req, res) => {
      const result = await provider.complete(db, req, res);
      requireAdminIdentity(cfg.logtoAdmin, result);
      const admin = db.prepare('SELECT id FROM admins WHERE email=?').get(cfg.logtoAdmin.email);
      if (!admin) throw ssoError('此统一账号未分配管理权限');
      const token = randomToken(), now = Date.now();
      tx(db, () => {
        db.prepare('INSERT INTO admin_sessions(token_hash,admin_id,csrf_hash,created_at,expires_at,logto) VALUES (?,?,?,?,?,1)')
          .run(sha256(token), admin.id, sha256(csrfFor(cfg, token)), now, now + 28800000);
        audit(db, admin.id, 'admin.login.sso', admin.id, {}, req.ip, now);
      });
      sessionCookie(res, cfg, token);
      res.redirect(303, '/');
    });
  }
  app.get('/api/setup/status', (_req, res) => res.json({
    initialized: cfg.logtoAdminOnly || !!db.prepare('SELECT id FROM admins LIMIT 1').get(),
    sso: !!cfg.logtoAdmin, ssoOnly: cfg.logtoAdminOnly,
  }));
  if (cfg.logtoAdminOnly) return;
  app.post('/api/setup/prepare', async (req, res) => {
    if (db.prepare('SELECT id FROM admins LIMIT 1').get()) throw Object.assign(new Error('管理员已经初始化'), { status: 409 });
    const token = String(req.body.setupToken || '');
    if (!fs.existsSync(cfg.setupPath) || !timingEqual(token, fs.readFileSync(cfg.setupPath, 'utf8').trim())) throw Object.assign(new Error('初始化密钥无效，请通过服务器 CLI 获取'), { status: 403 });
    const email = emailAddress(req.body.email), passwordHash = await hashPassword(req.body.password);
    const secret = base32Encode(crypto.randomBytes(20));
    const emailCode = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const setupId = randomToken();
    const uri = `otpauth://totp/${encodeURIComponent(`FluentStudio Admin:${email}`)}?secret=${secret}&issuer=FluentStudio%20Admin&algorithm=SHA1&digits=6&period=30`;
    db.prepare("INSERT INTO challenges(email,purpose,code_hash,payload,expires_at,send_after) VALUES (?,'admin_setup',?,?,?,0)")
      .run(setupId, sha256(token), encrypt(cfg.key, JSON.stringify({ email, passwordHash, secret, emailCodeHash: keyedHash(cfg.key, `admin-setup:${setupId}:${emailCode}`) })), Date.now() + 600000);
    mailer.enqueue(email, 'Fluent Studio 管理员邮箱验证', `管理员初始化邮箱验证码：${emailCode}\n\n10 分钟内有效。请同时输入 Google Authenticator 动态验证码完成初始化。`);
    void mailer.drain();
    res.json({ setupId, secret, otpauth: uri, qr: await QRCode.toDataURL(uri, { margin: 1, width: 240 }) });
  });
  app.post('/api/setup/complete', (req, res) => {
    const result = tx(db, () => {
      if (db.prepare('SELECT id FROM admins LIMIT 1').get()) throw Object.assign(new Error('管理员已经初始化'), { status: 409 });
      const row = db.prepare("SELECT * FROM challenges WHERE email=? AND purpose='admin_setup'").get(String(req.body.setupId || ''));
      if (!row || row.expires_at <= Date.now() || row.attempts >= 5 || !fs.existsSync(cfg.setupPath) || !timingEqual(row.code_hash, sha256(fs.readFileSync(cfg.setupPath, 'utf8').trim()))) throw Object.assign(new Error('初始化会话无效，请重新开始'), { status: 400 });
      const pending = JSON.parse(decrypt(cfg.key, row.payload));
      const step = verifyTotp(pending.secret, String(req.body.code), Date.now());
      if (step === null || !timingEqual(pending.emailCodeHash, keyedHash(cfg.key, `admin-setup:${row.email}:${req.body.emailCode}`))) return { wrongCode: true, id: row.email };
      const id = crypto.randomUUID(), now = Date.now();
      db.prepare('INSERT INTO admins(id,email,password_hash,totp_secret,last_totp_step,created_at) VALUES (?,?,?,?,?,?)').run(id, pending.email, pending.passwordHash, encrypt(cfg.key, pending.secret), step, now);
      const recoveryCodes = recoverySet(db, cfg, id);
      db.prepare("DELETE FROM challenges WHERE purpose='admin_setup'").run();
      audit(db, id, 'admin.setup', id, {}, req.ip);
      mailer.enqueue(pending.email, 'Fluent Studio 管理员已初始化', '管理员账户与 Google Authenticator 两步验证已启用。请妥善离线保存恢复码，切勿向他人透露。');
      return { recoveryCodes };
    });
    if (result.wrongCode) {
      db.prepare("UPDATE challenges SET attempts=attempts+1 WHERE email=? AND purpose='admin_setup'").run(result.id);
      throw Object.assign(new Error('动态验证码或邮箱验证码错误，请确认手机时间同步'), { status: 400 });
    }
    fs.writeFileSync(path.join(cfg.dataDir, 'setup.complete'), String(Date.now()), { mode: 0o600 });
    fs.unlinkSync(cfg.setupPath); void mailer.drain(); res.json({ ok: true, ...result });
  });
  app.post('/api/auth/login', async (req, res) => {
    const email = String(req.body.email || '').trim().toLowerCase();
    const admin = db.prepare('SELECT * FROM admins WHERE email=?').get(email);
    const valid = admin && await verifyPassword(req.body.password, admin.password_hash);
    if (!admin) await hashPassword('unmatched-admin-timing-padding');
    if (!valid) throw Object.assign(new Error('邮箱、密码或动态验证码错误'), { status: 401 });
    const result = tx(db, () => {
      const fresh = db.prepare('SELECT * FROM admins WHERE id=?').get(admin.id);
      if (!fresh || fresh.password_hash !== admin.password_hash) return null;
      if (!verifySecondFactor(db, cfg, fresh, req.body.code, Date.now())) return null;
      const token = randomToken(), csrf = csrfFor(cfg, token), now = Date.now();
      db.prepare('INSERT INTO admin_sessions(token_hash,admin_id,csrf_hash,created_at,expires_at) VALUES (?,?,?,?,?)').run(sha256(token), admin.id, sha256(csrf), now, now + 28800000);
      audit(db, admin.id, 'admin.login', admin.id, {}, req.ip, now);
      return { token, csrf };
    });
    if (!result) throw Object.assign(new Error('邮箱、密码或动态验证码错误（验证码不能重复使用）'), { status: 401 });
    sessionCookie(res, cfg, result.token);
    mailer.enqueue(admin.email, 'Fluent Studio 管理员登录提醒', `管理员已于 ${new Date().toISOString()} 登录后台。如非本人操作，请立即在服务器撤销管理员登录。`);
    void mailer.drain(); res.json({ ok: true, email: admin.email, csrf: result.csrf });
  });
  app.post('/api/auth/forgot', (req, res) => {
    const email = emailAddress(req.body.email);
    const admin = db.prepare('SELECT * FROM admins WHERE email=?').get(email);
    if (admin) {
      const previous = db.prepare("SELECT send_after FROM challenges WHERE email=? AND purpose='admin_reset'").get(email);
      if (!previous || previous.send_after <= Date.now()) tx(db, () => challenge(db, cfg.key, email, 'admin_reset', { adminId: admin.id }, mailer));
      void mailer.drain();
    }
    res.json({ ok: true, message: '如果邮箱为管理员账户，重置验证码会发送到该邮箱；重置仍需要动态验证码或恢复码' });
  });
  app.post('/api/auth/reset', async (req, res) => {
    const email = emailAddress(req.body.email), passwordHash = await hashPassword(req.body.password);
    const { payload } = consumeChallenge(db, cfg.key, email, 'admin_reset', req.body.emailCode);
    tx(db, () => {
      const admin = db.prepare('SELECT * FROM admins WHERE id=?').get(payload.adminId);
      if (!admin || !verifySecondFactor(db, cfg, admin, req.body.code, Date.now())) throw Object.assign(new Error('动态验证码或恢复码错误、过期或已使用'), { status: 400 });
      db.prepare('UPDATE admins SET password_hash=? WHERE id=?').run(passwordHash, admin.id);
      db.prepare('DELETE FROM admin_sessions WHERE admin_id=?').run(admin.id);
      db.prepare("DELETE FROM challenges WHERE email=? AND purpose='admin_reset'").run(email);
      mailer.enqueue(email, 'Fluent Studio 管理员密码已重置', '管理员密码已通过邮箱验证与第二因素重置。全部管理员登录已退出。若非本人操作，请立即检查服务器安全。');
      audit(db, admin.id, 'admin.password_reset', admin.id, {}, req.ip);
    });
    sessionCookie(res, cfg, '', 0); void mailer.drain(); res.json({ ok: true });
  });
}
export function authenticatedAdminRoutes(app, { db, cfg, mailer }) {
  app.get('/api/session', (req, res) => res.json({ email: req.admin.email, csrf: req.admin.csrf }));
  app.post('/api/auth/logout', async (req, res) => {
    db.prepare('DELETE FROM admin_sessions WHERE token_hash=?').run(req.admin.tokenHash);
    sessionCookie(res, cfg, '', 0);
    const logoutUrl = cfg.logtoAdmin ? await logtoClient(cfg.logtoAdmin, {
      kind: 'admin', origin: cfg.adminOrigin, callbackPath: '/api/auth/sso/callback',
    }).logout().catch(() => null) : null;
    res.json({ ok: true, logoutUrl });
  });
  if (cfg.logtoAdminOnly) return;
  app.post('/api/security/password', async (req, res) => {
    const admin = db.prepare('SELECT * FROM admins WHERE id=?').get(req.admin.id);
    if (!(await verifyPassword(req.body.currentPassword, admin.password_hash))) throw Object.assign(new Error('当前密码错误'), { status: 400 });
    const passwordHash = await hashPassword(req.body.password);
    tx(db, () => {
      const fresh = db.prepare('SELECT * FROM admins WHERE id=?').get(admin.id);
      if (!fresh || fresh.password_hash !== admin.password_hash) throw Object.assign(new Error('管理密码已更新，请重新登录'), { status: 401 });
      if (!verifySecondFactor(db, cfg, fresh, req.body.code, Date.now())) throw Object.assign(new Error('动态验证码错误或已使用'), { status: 400 });
      db.prepare('UPDATE admins SET password_hash=? WHERE id=?').run(passwordHash, admin.id);
      db.prepare('DELETE FROM admin_sessions WHERE admin_id=?').run(admin.id);
      audit(db, admin.id, 'admin.password_change', admin.id, {}, req.ip);
      mailer.enqueue(admin.email, 'Fluent Studio 管理员密码已更新', '管理员密码已更新，全部管理会话已撤销，请重新登录。');
    });
    sessionCookie(res, cfg, '', 0); void mailer.drain(); res.json({ ok: true });
  });
  app.post('/api/security/recovery-codes', async (req, res) => {
    const admin = db.prepare('SELECT * FROM admins WHERE id=?').get(req.admin.id);
    if (!(await verifyPassword(req.body.password, admin.password_hash))) throw Object.assign(new Error('密码错误'), { status: 400 });
    const codes = tx(db, () => {
      const fresh = db.prepare('SELECT * FROM admins WHERE id=?').get(admin.id);
      if (!fresh || fresh.password_hash !== admin.password_hash) throw Object.assign(new Error('管理密码已更新，请重新登录'), { status: 401 });
      if (!verifySecondFactor(db, cfg, fresh, req.body.code, Date.now())) throw Object.assign(new Error('动态验证码错误或已使用'), { status: 400 });
      audit(db, admin.id, 'admin.recovery_codes_regenerated', admin.id, {}, req.ip);
      return recoverySet(db, cfg, admin.id);
    });
    res.json({ codes });
  });
}
