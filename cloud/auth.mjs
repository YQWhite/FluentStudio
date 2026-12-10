import crypto from 'node:crypto';
import { tx, audit } from './db.mjs';
import { hashPassword, verifyPassword, randomToken, sha256, keyedHash, encrypt, decrypt, timingEqual } from './crypto.mjs';
import { policy, publicUser, revokeUserSessions } from './entitlements.mjs';
export function emailAddress(value) {
  const email = String(value || '').trim().toLowerCase();
  if (email.length > 254 || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(email)) throw Object.assign(new Error('请输入有效的邮箱地址'), { status: 400 });
  return email;
}
export function nicknameValue(value) {
  const nickname = String(value || '').trim();
  if (nickname.length < 1 || nickname.length > 40 || /[\u0000-\u001f\u007f]/.test(nickname)) throw Object.assign(new Error('昵称需要 1–40 个字符'), { status: 400 });
  return nickname;
}
export function loginIdValue(value) {
  const loginId = String(value || '').trim().toLowerCase();
  if (!/^[a-z][a-z0-9_.-]{2,31}$/.test(loginId)) throw Object.assign(new Error('登录 ID 需要 3–32 位，以字母开头，仅限字母、数字、点、横线、下划线'), { status: 400 });
  return loginId;
}
// 验证码按邮箱和用途独立更新。调用方在同一事务内保存待验证数据并将邮件入队。
export function challenge(db, key, email, purpose, payload, mailer, now = Date.now()) {
  const previous = db.prepare('SELECT * FROM challenges WHERE email=? AND purpose=?').get(email, purpose);
  if (previous && now < previous.send_after) throw Object.assign(new Error('请稍候 60 秒再发送验证码'), { status: 429 });
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const hash = keyedHash(key, `${purpose}:${email}:${code}`);
  db.prepare('INSERT INTO challenges(email,purpose,code_hash,payload,expires_at,attempts,send_after) VALUES (?,?,?,?,?,0,?) ON CONFLICT(email,purpose) DO UPDATE SET code_hash=excluded.code_hash,payload=excluded.payload,expires_at=excluded.expires_at,attempts=0,send_after=excluded.send_after')
    .run(email, purpose, hash, encrypt(key, JSON.stringify(payload)), now + 600000, now + 60000);
  mailer.enqueue(email, purpose === 'register' ? 'Fluent Studio 注册验证' : 'Fluent Studio 密码重置验证', `您的${purpose === 'register' ? '注册' : '重置密码'}验证码是：${code}\n\n10 分钟内有效，请勿透露给任何人。\n如果不是您本人操作，请忽略此邮件。`);
}
// 尝试次数需在业务事务外记录。验证成功后由调用方在业务提交时删除验证码。
export function consumeChallenge(db, key, email, purpose, code, now = Date.now()) {
  const row = db.prepare('SELECT * FROM challenges WHERE email=? AND purpose=?').get(email, purpose);
  if (!row || row.expires_at <= now || row.attempts >= 5) throw Object.assign(new Error('验证码无效或过期，请重新发送'), { status: 400 });
  db.prepare('UPDATE challenges SET attempts=attempts+1 WHERE email=? AND purpose=?').run(email, purpose);
  if (!/^\d{6}$/.test(String(code)) || !timingEqual(row.code_hash, keyedHash(key, `${purpose}:${email}:${code}`)))
    throw Object.assign(new Error('验证码无效或过期，请重新发送'), { status: 400 });
  return { row, payload: JSON.parse(decrypt(key, row.payload)) };
}
export function createSession(db, userId, now = Date.now()) {
  const token = randomToken();
  db.prepare('INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES (?,?,?,?)').run(sha256(token), userId, now, now + policy(db).sessionDays * 86400000);
  return token;
}
export function authRoutes(app, { db, cfg, mailer }) {
  app.post('/v1/auth/register', async (req, res) => {
    const email = emailAddress(req.body.email);
    const loginId = loginIdValue(req.body.loginId);
    const nickname = nicknameValue(req.body.nickname);
    if (db.prepare('SELECT id FROM users WHERE email=? OR login_id=?').get(email, loginId)) throw Object.assign(new Error('邮箱或登录 ID 已使用，请登录或重置密码'), { status: 409 });
    const passwordHash = await hashPassword(req.body.password);
    tx(db, () => challenge(db, cfg.key, email, 'register', { loginId, nickname, passwordHash }, mailer));
    void mailer.drain();
    res.json({ ok: true, message: '验证码已提交发送，请检查邮箱（含垃圾邮件）' });
  });
  app.post('/v1/auth/resend', (req, res) => {
    const email = emailAddress(req.body.email);
    const previous = db.prepare("SELECT * FROM challenges WHERE email=? AND purpose='register'").get(email);
    if (!previous) return res.json({ ok: true, message: '如果存在待验证注册，验证码会发送到该邮箱' });
    const payload = JSON.parse(decrypt(cfg.key, previous.payload));
    tx(db, () => challenge(db, cfg.key, email, 'register', payload, mailer));
    void mailer.drain(); res.json({ ok: true, message: '验证码已提交发送' });
  });
  app.post('/v1/auth/verify', (req, res) => {
    const email = emailAddress(req.body.email);
    // Attempts are persisted outside the creation transaction so incorrect codes cannot roll back their attempt counter.
    const { payload } = consumeChallenge(db, cfg.key, email, 'register', req.body.code);
    const result = tx(db, () => {
      const now = Date.now(); const id = crypto.randomUUID();
      if (db.prepare('SELECT id FROM users WHERE email=? OR login_id=?').get(email, payload.loginId)) throw Object.assign(new Error('邮箱或登录 ID 已使用'), { status: 409 });
      db.prepare('INSERT INTO users(id,login_id,email,nickname,password_hash,credit_ms,cycle_anchor_ms,created_at,password_changed_at) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(id, payload.loginId, email, payload.nickname, payload.passwordHash, policy(db).signupCreditSeconds * 1000, now, now, now);
      db.prepare("DELETE FROM challenges WHERE email=? AND purpose='register'").run(email);
      const token = createSession(db, id, now);
      mailer.enqueue(email, 'Fluent Studio 账户已创建', `${payload.nickname}，您好：\n\n您的邮箱已验证，登录 ID 为 ${payload.loginId}。\n昵称可在客户端账户设置中单独修改。\n未获得时长时，请激活兑换码或联系管理员。`);
      audit(db, id, 'auth.register', id, {}, req.ip, now);
      return { token, user: publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(id)) };
    });
    void mailer.drain(); res.json(result);
  });
  // 密码校验是异步的，签发会话前重新读取账号，避免在改密或停用后继续签发。
  app.post('/v1/auth/login', async (req, res) => {
    const input = String(req.body.loginId || '').trim().toLowerCase();
    const user = db.prepare('SELECT * FROM users WHERE login_id=? OR email=?').get(input, input);
    if (!user || !(await verifyPassword(req.body.password, user.password_hash))) {
      if (!user) await hashPassword('unmatched-login-timing-padding');
      throw Object.assign(new Error('登录 ID、邮箱或密码错误'), { status: 401 });
    }
    const fresh = db.prepare('SELECT * FROM users WHERE id=?').get(user.id);
    if (!fresh || fresh.password_hash !== user.password_hash) throw Object.assign(new Error('密码已更新，请使用新密码重新登录'), { status: 401 });
    if (fresh.disabled) throw Object.assign(new Error('账号已停用，请联系管理员'), { status: 403 });
    const token = createSession(db, user.id);
    audit(db, user.id, 'auth.login', user.id, {}, req.ip);
    mailer.enqueue(user.email, 'Fluent Studio 账户登录提醒', `${user.nickname}，您好：\n\n您的账户刚刚登录 Fluent Studio。\n时间：${new Date().toISOString()}\n如果不是本人操作，请立即重置密码，重置后所有登录和使用会话都会失效。`);
    void mailer.drain(); res.json({ token, user: publicUser(fresh) });
  });
  app.post('/v1/auth/forgot', (req, res) => {
    const email = emailAddress(req.body.email);
    const user = db.prepare('SELECT * FROM users WHERE email=?').get(email);
    if (user) {
      const previous = db.prepare("SELECT send_after FROM challenges WHERE email=? AND purpose='reset'").get(email);
      if (!previous || previous.send_after <= Date.now()) tx(db, () => challenge(db, cfg.key, email, 'reset', { userId: user.id }, mailer));
      void mailer.drain();
    }
    res.json({ ok: true, message: '如果邮箱已注册，重置验证码会发送到该邮箱' });
  });
  app.post('/v1/auth/reset', async (req, res) => {
    const email = emailAddress(req.body.email);
    const passwordHash = await hashPassword(req.body.password);
    const { payload } = consumeChallenge(db, cfg.key, email, 'reset', req.body.code);
    tx(db, () => {
      const now = Date.now();
      revokeUserSessions(db, payload.userId, now);
      db.prepare('UPDATE users SET password_hash=?,password_changed_at=? WHERE id=?').run(passwordHash, now, payload.userId);
      db.prepare("DELETE FROM challenges WHERE email=? AND purpose='reset'").run(email);
      mailer.enqueue(email, 'Fluent Studio 密码已重置', `您的密码已重置，所有设备登录已退出。\n时间：${new Date(now).toISOString()}\n如非本人操作，请联系管理员。`);
      audit(db, payload.userId, 'auth.password_reset', payload.userId, {}, req.ip, now);
    });
    void mailer.drain(); res.json({ ok: true, message: '密码已重置，请重新登录' });
  });
}
export function requireUser(db) {
  return (req, res, next) => {
    const token = /^Bearer ([A-Za-z0-9_-]{30,100})$/.exec(req.get('Authorization') || '')?.[1];
    if (!token) return res.status(401).json({ error: '请先登录', code: 'unauthenticated' });
    const tokenHash = sha256(token);
    const row = db.prepare('SELECT sessions.*,users.disabled FROM sessions JOIN users ON sessions.user_id=users.id WHERE token_hash=? AND expires_at>?').get(tokenHash, Date.now());
    if (!row) return res.status(401).json({ error: '登录已过期，请重新登录', code: 'session_expired' });
    if (row.disabled) return res.status(403).json({ error: '账号已停用', code: 'account_disabled' });
    req.auth = { userId: row.user_id, sessionHash: tokenHash }; next();
  };
}
