import crypto from 'node:crypto';
import express from 'express';
import { tx, audit } from './db.mjs';
import { createSession } from './auth.mjs';
import { publicUser } from './entitlements.mjs';
import { keyedHash, randomToken, sha256, timingEqual } from './crypto.mjs';
import { limiter } from './http.mjs';
import { initLogto, logtoClient, pkceChallenge, ssoError } from './logto-oidc.mjs';
import { initLogtoIdentity, resolveLogtoUser, syncLogtoProfile } from './logto-identity.mjs';

const handoffLife = 10 * 60 * 1000;
const isToken = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const callbackPath = '/api/auth/sso/callback';
function handoffID(input) {
  if (!isToken(input)) throw ssoError('客户端登录请求无效', 400);
  return sha256(input);
}
export function apiLogtoRoutes(app, { cfg, db }) {
  initLogto(db);
  initLogtoIdentity(db);
  app.get('/v1/auth/sso/status', (_req, res) => res.json({ enabled: true, only: cfg.logtoOnly }));
  app.post('/v1/auth/sso/desktop/start', limiter(10, 60000), (req, res) => {
    if (!isToken(req.body.challenge)) throw ssoError('客户端登录请求无效', 400);
    const id = randomToken(), idHash = sha256(id);
    const code = String(crypto.randomInt(1_000_000, 10_000_000));
    const expiresAt = Date.now() + handoffLife;
    tx(db, () => {
      db.prepare('DELETE FROM logto_desktop WHERE expires_at<=?').run(Date.now());
      db.prepare('INSERT INTO logto_desktop(id_hash,challenge,confirm_hash,expires_at) VALUES(?,?,?,?)')
        .run(idHash, req.body.challenge, keyedHash(cfg.key, 'desktop:' + idHash + ':' + code), expiresAt);
    });
    const url = new URL('/api/auth/sso/desktop', cfg.siteOrigin);
    url.searchParams.set('id', id);
    res.json({ id, code, url: url.href, expiresAt });
  });
  // 浏览器确认前返回等待状态。确认后在同一事务内消费交接记录并签发桌面会话。
  app.post('/v1/auth/sso/desktop/poll', (req, res) => {
    const idHash = handoffID(req.body.id), verifier = req.body.verifier;
    if (!isToken(verifier)) throw ssoError('客户端登录请求无效', 400);
    const now = Date.now();
    const result = tx(db, () => {
      const row = db.prepare('SELECT * FROM logto_desktop WHERE id_hash=? AND expires_at>?').get(idHash, now);
      if (!row || !timingEqual(row.challenge, pkceChallenge(verifier)))
        throw ssoError('客户端登录已结束，请重新发起', 410, 'sso_handoff_expired');
      if (!row.user_id) return null;
      db.prepare('DELETE FROM logto_desktop WHERE id_hash=?').run(idHash);
      const user = db.prepare('SELECT * FROM users WHERE id=? AND disabled=0 AND sso_sub IS NOT NULL').get(row.user_id);
      if (!user) throw ssoError('统一账号已停用', 403);
      const token = createSession(db, user.id, now);
      audit(db, user.id, 'sso.login.desktop', user.id, {}, req.ip, now);
      return { token, user: publicUser(user) };
    });
    res.json(result || { pending: true });
  });
  app.post('/api/internal/sso/sync-profile', (req, res) => {
    if (!cfg.logtoSyncToken || !timingEqual(req.get('Authorization') || '', 'Bearer ' + cfg.logtoSyncToken))
      return res.sendStatus(401);
    res.json(syncLogtoProfile(db, req.body) ? { ok: true } : { ok: false, reason: 'user_not_found' });
  });
}

function safeReturn(value) {
  if (value === '/?account=1') return value;
  if (typeof value === 'string' && /^\/invite\?code=[A-Z2-9]{8,16}$/.test(value)) return value;
  return '/?account=1';
}
const desktopCookieName = cfg => (cfg.cookieSecure ? '__Host-' : '') + 'fluent_desktop';
function desktopBrowser(req, cfg) {
  return String(req.get('Cookie') || '').split(';').map(value => value.trim())
    .find(value => value.startsWith(desktopCookieName(cfg) + '='))?.split('=')[1];
}
function desktopPage(res, body, status = 200) {
  res.set('Referrer-Policy', 'same-origin');
  res.set('Content-Security-Policy', "default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' https://auth.shamirocloud.cn");
  return res.status(status).type('html').send(`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Fluent Studio · 客户端登录</title>
<link rel="icon" href="/assets/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/desktop-sign-in.css">
</head><body><main class="sign-in">
<header><img src="/assets/brand-light.svg" alt="Fluent Studio" width="176" height="40"></header>
<section class="sign-in-card">${body}</section>
<footer>通过 ShamiroCloud 统一认证</footer>
</main></body></html>`);
}
function desktopForm(res, cfg, { id, browser, error = '', status = 200 }) {
  const proof = keyedHash(cfg.key, 'desktop-form:' + id + ':' + browser);
  return desktopPage(res, `<h1>登录导播台</h1>
<p>粘贴 Fluent Studio 客户端显示的 7 位确认码。</p>
<form method="post" action="/api/auth/sso/desktop">
  <input type="hidden" name="id" value="${id}">
  <input type="hidden" name="proof" value="${proof}">
  <label for="desktop-code">客户端确认码</label>
  <input id="desktop-code" name="code" type="text" inputmode="numeric" autocomplete="off"
    placeholder="0000000" pattern="[0-9]{7}" maxlength="7" required autofocus
    ${error ? 'aria-invalid="true" aria-describedby="sign-in-error"' : ''}>
  ${error ? `<p class="sign-in-error" id="sign-in-error" role="alert">${error}</p>` : ''}
  <button type="submit">前往 ShamiroCloud 登录 <span aria-hidden="true">→</span></button>
</form>
<small>没看到确认码？回到客户端重新发起登录。</small>`, status);
}
function expiredDesktop(res) {
  return desktopPage(res, '<h1>确认码已失效</h1><p>请回到 Fluent Studio，重新发起登录。</p>', 410);
}
export function siteLogtoRoutes(app, { cfg, db, readSession, issueSession }) {
  initLogto(db);
  initLogtoIdentity(db);
  const oidc = logtoClient(cfg.logtoUser, { kind: 'site', origin: cfg.siteOrigin, callbackPath });
  app.use('/api/auth/sso', limiter(45, 60000));
  app.get('/api/auth/sso/start', (req, res) => oidc.begin(db, res, { returnTo: safeReturn(req.query.return), switchAccount: req.query.switch === '1' }));
  app.get('/api/auth/sso/desktop', (req, res) => {
    const id = req.query.id;
    if (!isToken(id)) return expiredDesktop(res);
    const row = db.prepare('SELECT attempts FROM logto_desktop WHERE id_hash=? AND expires_at>? AND user_id IS NULL')
      .get(handoffID(id), Date.now());
    if (!row || row.attempts >= 5) return expiredDesktop(res);
    const previous = desktopBrowser(req, cfg);
    const browser = isToken(previous) ? previous : randomToken();
    res.cookie(desktopCookieName(cfg), browser, {
      httpOnly: true, secure: cfg.cookieSecure, sameSite: 'strict', path: '/', maxAge: handoffLife,
    });
    return desktopForm(res, cfg, { id, browser });
  });
  app.post('/api/auth/sso/desktop', express.urlencoded({ extended: false, limit: '2kb', parameterLimit: 3 }), (req, res) => {
    const { id, code, proof } = req.body;
    const browser = desktopBrowser(req, cfg);
    const origin = req.get('Origin');
    if (!isToken(id) || !isToken(browser) || typeof proof !== 'string' ||
        (origin && origin !== 'null' && origin !== cfg.siteOrigin) ||
        req.get('Sec-Fetch-Site') === 'cross-site' ||
        !timingEqual(proof, keyedHash(cfg.key, 'desktop-form:' + id + ':' + browser))) {
      return desktopPage(res, '<h1>请重新打开确认页面</h1><p>返回 Fluent Studio 客户端，再次点击登录。</p>', 403);
    }
    const hash = handoffID(id);
    const row = db.prepare('SELECT * FROM logto_desktop WHERE id_hash=? AND expires_at>? AND user_id IS NULL').get(hash, Date.now());
    if (!row || row.attempts >= 5) return expiredDesktop(res);
    db.prepare('UPDATE logto_desktop SET attempts=attempts+1 WHERE id_hash=?').run(hash);
    if (typeof code !== 'string' || !/^\d{7}$/.test(code) ||
        !timingEqual(row.confirm_hash, keyedHash(cfg.key, 'desktop:' + hash + ':' + code))) {
      if (row.attempts >= 4) return expiredDesktop(res);
      return desktopForm(res, cfg, { id, browser, error: '确认码不一致，请检查客户端显示的数字。', status: 400 });
    }
    return oidc.begin(db, res, { desktop: id });
  });
  // 桌面回调只登记已确认账号，由客户端轮询领取会话。普通网页回调在当前浏览器建立站点会话。
  app.get(callbackPath, async (req, res) => {
    const { info, context } = await oidc.complete(db, req, res);
    if (context.desktop) {
      const idHash = handoffID(context.desktop);
      if (!db.prepare('SELECT 1 FROM logto_desktop WHERE id_hash=? AND expires_at>? AND user_id IS NULL').get(idHash, Date.now()))
        throw ssoError('客户端登录请求已失效', 410);
      const user = resolveLogtoUser(db, info);
      const bound = db.prepare('UPDATE logto_desktop SET user_id=? WHERE id_hash=? AND expires_at>? AND user_id IS NULL')
        .run(user.id, idHash, Date.now());
      if (!bound.changes) throw ssoError('客户端登录请求已失效', 410);
      return desktopPage(res, '<h1>登录成功</h1><p>请返回 Fluent Studio 导播台。现在可以关闭此页面。</p>');
    }
    const user = resolveLogtoUser(db, info);
    const token = createSession(db, user.id);
    issueSession(res, readSession(req), token, publicUser(user));
    audit(db, user.id, 'sso.login.site', user.id, {}, req.ip);
    res.redirect(303, safeReturn(context.returnTo));
  });
  return oidc;
}
