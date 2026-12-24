import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.mjs';
import { serviceInfo } from './service-info.mjs';
import { openDb, tx } from './db.mjs';
import { httpApp, limiter, errorHandler } from './http.mjs';
import { randomToken, sha256, keyedHash, encrypt, decrypt, timingEqual } from './crypto.mjs';
import { policy, accountState } from './entitlements.mjs';
import { initCheckin, checkinStatus } from './signin.mjs';
import { releaseStorage } from './release-storage.mjs';
import { promoStorageOrigin, promoVideoRedirect } from './promo-media.mjs';
import { siteLogtoRoutes } from './logto-routes.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const bad = (message, status = 400, code) => Object.assign(new Error(message), { status, ...(code ? { code } : {}) });
function downloadChannel(value = 'lts') {
  if (value !== 'lts' && value !== 'replay') throw bad('下载通道无效');
  return value;
}
const AUTH_FIELDS = {
  register: ['loginId', 'nickname', 'email', 'password'], login: ['loginId', 'password'],
  verify: ['email', 'code'], resend: ['email'], forgot: ['email'], reset: ['email', 'code', 'password'],
};
const pick = (body, fields) => Object.fromEntries(fields.filter((field) => Object.hasOwn(body, field)).map((field) => [field, body[field]]));

export function createSite(options = {}) {
  const cfg = config(options.config || {}), db = options.db || openDb(cfg.dataDir);
  const siteDir = path.resolve(options.siteDir || process.env.FLUENT_SITE_DIR || (fs.existsSync(path.join(here, 'public')) ? path.join(here, 'public') : path.join(here, '../site/public')));
  const upstream = new URL(options.apiBase || process.env.FLUENT_SITE_API_BASE || 'http://127.0.0.1:32100');
  if (!['http:', 'https:'].includes(upstream.protocol) || upstream.username || upstream.password || upstream.pathname !== '/' || upstream.search || upstream.hash) throw new Error('Invalid website API upstream');
  // Production communication is local. A configurable URL is deployment configuration, never request input.
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(upstream.hostname) && upstream.protocol !== 'https:') throw new Error('Website API upstream requires HTTPS or loopback');
  const fetchApi = options.fetchImpl || fetch;
  const videoStorage=options.promoStorage||releaseStorage();
  const videoEndpoint=options.promoEndpoint||process.env.FLUENT_S3_ENDPOINT||'https://cn-nb2.rains3.com';
  initCheckin(db);
  db.exec(`CREATE TABLE IF NOT EXISTS site_sessions (
    id_hash TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id), token_cipher TEXT,
    api_session_hash TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
  ); CREATE INDEX IF NOT EXISTS site_sessions_expiry ON site_sessions(expires_at)`);
  const cookieName = cfg.cookieSecure ? '__Host-fluent_portal' : 'fluent_portal';
  const cookieOptions = { httpOnly: true, secure: cfg.cookieSecure, sameSite: 'lax', path: '/' };
  const app = httpApp({
    ...cfg,
    workspaceSettingsBodyLimit: '256kb',
    cspImageSources: [
      'https://shamirocloud.cn', 'https://account.shamirocloud.cn',
      'https://profile.shamirocloud.cn', 'https://auth.shamirocloud.cn',
      'https://avatars.githubusercontent.com', 'https://lh3.googleusercontent.com',
      // ShamiroCloud's /media/avatar links redirect to signed images on RAIN S3.
      'https://cn-nb2.rains3.com',
    ],
    cspMediaSources: [promoStorageOrigin(videoEndpoint)],
  }, true);
  app.get('/healthz', (_req, res) => res.json(serviceInfo('fluent-site')));
  app.use('/portal-api', limiter(180, 60000));

  function idFromCookie(req) {
    const raw = (req.headers.cookie || '').split(';').map((part) => part.trim()).find((part) => part.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
    const match = /^([A-Za-z0-9_-]{43})\.([a-f0-9]{64})$/.exec(raw || '');
    return match && timingEqual(match[2], keyedHash(cfg.key, `portal-cookie:${match[1]}`)) ? match[1] : null;
  }
  // 已登录的站点会话仍需对应有效的 API 会话，账号停用或会话撤销后清除站点记录。
  function readSession(req) {
    const id = idFromCookie(req);
    if (!id) return null;
    const row = db.prepare('SELECT * FROM site_sessions WHERE id_hash=? AND expires_at>?').get(sha256(id), Date.now());
    if (!row) return null;
    if (row.user_id) {
      const session = db.prepare('SELECT sessions.user_id,users.disabled FROM sessions JOIN users ON users.id=sessions.user_id WHERE token_hash=? AND expires_at>?').get(row.api_session_hash, Date.now());
      if (!session || session.user_id !== row.user_id || session.disabled) {
        db.prepare('DELETE FROM site_sessions WHERE id_hash=?').run(row.id_hash);
        return null;
      }
    }
    return { ...row, id, csrf: keyedHash(cfg.key, `portal-csrf:${id}`) };
  }
  function removeOwnSession(session) {
    if (!session) return;
    // Website tokens are created by its own login; this never revokes a desktop token or touches a lease.
    if (session.api_session_hash) db.prepare('DELETE FROM sessions WHERE token_hash=? AND user_id=?').run(session.api_session_hash, session.user_id);
    db.prepare('DELETE FROM site_sessions WHERE id_hash=?').run(session.id_hash);
  }
  // 匿名浏览和已登录浏览共用会话机制，登录或退出时轮换会话与 CSRF 值。API 令牌保存在服务端。
  function issueSession(res, previous, apiToken, user) {
    const id = randomToken(), now = Date.now();
    const expiresAt = now + (apiToken ? policy(db).sessionDays * 86400000 : 3600000);
    const session = { id, id_hash: sha256(id), user_id: user?.id || null, token_cipher: apiToken ? encrypt(cfg.key, apiToken) : null, api_session_hash: apiToken ? sha256(apiToken) : null, created_at: now, expires_at: expiresAt, csrf: keyedHash(cfg.key, `portal-csrf:${id}`) };
    tx(db, () => {
      removeOwnSession(previous);
      db.prepare('DELETE FROM site_sessions WHERE expires_at<=?').run(now);
      db.prepare('INSERT INTO site_sessions(id_hash,user_id,token_cipher,api_session_hash,created_at,expires_at) VALUES (?,?,?,?,?,?)').run(session.id_hash, session.user_id, session.token_cipher, session.api_session_hash, now, expiresAt);
    });
    res.cookie(cookieName, id + '.' + keyedHash(cfg.key, `portal-cookie:${id}`), { ...cookieOptions, maxAge: expiresAt - now });
    return session;
  }
  function view(session) {
    if (!session?.user_id) return { authenticated: false, csrf: session.csrf, user: null, usage: null, policy: policy(db), capabilities: { canvas: false }, checkin: null };
    const state = accountState(db, session.user_id, session.api_session_hash);
    return { authenticated: true, sso: !!cfg.logtoUser, csrf: session.csrf, ...state, checkin: checkinStatus(db, session.user_id) };
  }
  async function proxy(route, { method = 'GET', body, session, clientIp } = {}) {
    const response = await fetchApi(new URL(route, upstream), { method, headers: { 'Content-Type': 'application/json', ...(clientIp ? { 'X-Forwarded-For': clientIp } : {}), ...(session?.token_cipher ? { Authorization: 'Bearer ' + decrypt(cfg.key, session.token_cipher) } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (response.status === 204) return { status: 204, data: null };
    const text = await response.text();
    if (text.length > 256000) throw bad('服务响应过大', 503);
    let data; try { data = JSON.parse(text); } catch { throw bad('账号服务暂时不可用', 503); }
    if (!response.ok) throw bad(data.error || '请求失败', response.status, data.code);
    return { status: response.status, data };
  }
  function requireSiteSession(req, _res, next) {
    const session = readSession(req);
    if (!session?.user_id) throw bad('请先登录', 401, 'unauthenticated');
    req.portal = session; next();
  }
  app.use('/portal-api', (req, _res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const session = readSession(req);
    if (req.get('Origin') !== cfg.siteOrigin || !session || !timingEqual(req.get('X-CSRF-Token') || '', session.csrf)) throw bad('网页请求校验失败，请刷新后重试', 403, 'csrf_invalid');
    req.portal = session; next();
  });
  const sso = cfg.logtoUser && siteLogtoRoutes(app, { cfg, db, readSession, issueSession });
  app.get(['/portal-api/session', '/portal-api/me'], (req, res) => res.json({ ...view(readSession(req) || issueSession(res)), sso: !!sso }));
  app.get('/portal-api/plans', async (req, res) => res.json((await proxy('/v1/plans', { clientIp: req.ip })).data));
  app.get('/portal-api/film',async(req,res)=>{const target=await promoVideoRedirect({cfg,storage:videoStorage,endpoint:videoEndpoint,bucket:options.promoBucket||process.env.FLUENT_S3_BUCKET||'fluentstudio',method:req.method});res.redirect(302,target.url);});
  app.get('/portal-api/status', async (req, res) => {
    await proxy('/healthz', { clientIp: req.ip }); res.json(serviceInfo('fluent-site'));
  });
  app.get('/portal-api/releases/latest', async (req, res) => {
    const result = await proxy('/v1/client/releases/latest?platform=win32&arch=x64&channel=lts', { clientIp: req.ip });
    if (result.status === 204) return res.status(204).end();
    res.json(result.data);
  });
  app.get('/portal-api/release', async (req, res) => {
    const channel = downloadChannel(req.query.channel);
    const result = await proxy(`/v1/client/releases/latest?platform=win32&arch=x64&channel=${channel}`, { clientIp: req.ip });
    if (result.status === 204) return res.status(204).end();
    const payload = result.data?.payload;
    if (payload?.channel !== channel) throw bad('发布通道响应无效', 503);
    if (channel === 'replay' && payload.packageFormat !== 'installer') return res.status(204).end();
    res.json(pick(payload, ['version', 'size', 'packageFormat', 'notes', 'publishedAt']));
  });
  app.get(['/portal-api/download', '/portal-api/download/replay'], async (req, res) => {
    const channel = req.path.endsWith('/replay') ? 'replay' : downloadChannel(req.query.channel);
    const route = '/v1/client/releases/download-link' + (channel === 'replay' ? '?channel=replay' : '');
    const { data } = await proxy(route, { clientIp: req.ip });
    if (!data) throw bad(channel === 'replay' ? '副机 Replay 安装程序暂未发布' : '安装程序暂未发布', 404);
    const target = URL.parse(data.url);
    if (!/^\d+\.\d+\.\d+$/.test(data.version) || (channel === 'replay' ? data.channel !== 'replay' : (data.channel ?? 'lts') !== 'lts') ||
        target?.protocol !== 'https:') throw bad('下载地址无效', 503);
    res.redirect(302, target.toString());
  });
  app.use('/portal-api/auth', limiter(40));
  app.use(['/portal-api/auth/register', '/portal-api/auth/resend', '/portal-api/auth/forgot'], limiter(10, 3600000));
  for (const [action, fields] of Object.entries(cfg.logtoOnly ? {} : AUTH_FIELDS)) {
    app.post('/portal-api/auth/' + action, async (req, res) => {
      const result = await proxy('/v1/auth/' + action, { method: 'POST', body: pick(req.body, fields), clientIp: req.ip });
      if (['login', 'verify'].includes(action)) {
        if (!result.data.token || !result.data.user?.id) throw bad('账号服务响应无效', 503);
        const valid = db.prepare('SELECT user_id FROM sessions WHERE token_hash=? AND expires_at>?').get(sha256(result.data.token), Date.now());
        if (valid?.user_id !== result.data.user.id) throw bad('登录已失效，请重试', 401);
        const session = issueSession(res, req.portal, result.data.token, result.data.user);
        return res.json({ ok: true, ...view(session) });
      }
      res.json({ ok: !!result.data.ok, ...(result.data.message ? { message: result.data.message } : {}) });
    });
  }
  app.post('/portal-api/auth/logout', async (req, res) => {
    const session = issueSession(res, req.portal);
    const logoutUrl = sso ? await sso.logout().catch(() => null) : null;
    res.json({ ok: true, ...view(session), sso: !!sso, logoutUrl });
  });
  app.patch('/portal-api/profile', requireSiteSession, async (req, res) => {
    await proxy('/v1/me', { method: 'PATCH', body: pick(req.body, ['nickname']), session: req.portal, clientIp: req.ip });
    res.json(view(req.portal));
  });
  app.post('/portal-api/redeem', requireSiteSession, limiter(15), async (req, res) => {
    await proxy('/v1/redeem', { method: 'POST', body: pick(req.body, ['code']), session: req.portal, clientIp: req.ip });
    res.json(view(req.portal));
  });
  app.get('/portal-api/checkin', requireSiteSession, (req, res) => res.json(view(req.portal)));
  app.post('/portal-api/checkin', requireSiteSession, async (req, res) => {
    const result = await proxy('/v1/checkin', { method: 'POST', body: {}, session: req.portal, clientIp: req.ip });
    res.json({ ...view(req.portal), credited: result.data.credited });
  });
  if (sso) {
    app.get('/portal-api/sync/archives', requireSiteSession, async (req, res) =>
      res.json((await proxy('/v1/sync/archives', { session: req.portal })).data));
    app.get('/portal-api/sync/archives/:id', requireSiteSession, async (req, res) =>
      res.json((await proxy('/v1/sync/archives/' + encodeURIComponent(req.params.id), { session: req.portal })).data));
  }
  app.get('/portal-api/sync/state', requireSiteSession, async (req, res) => res.json((await proxy('/v1/sync/state', { session: req.portal, clientIp: req.ip })).data));
  app.patch('/portal-api/sync/state', requireSiteSession, async (req, res) => res.json((await proxy('/v1/sync/state', { method: 'PATCH', body: pick(req.body, ['enabled']), session: req.portal, clientIp: req.ip })).data));
  app.get('/portal-api/workspace/invitations/:code', limiter(40, 60000), async (req,res)=>res.json((await proxy('/v1/workspace/invitations/'+encodeURIComponent(req.params.code),{clientIp:req.ip})).data));
  app.get('/portal-api/workspace/state', requireSiteSession, async (req,res)=>res.json((await proxy('/v1/workspace/state',{session:req.portal,clientIp:req.ip})).data));
  app.post('/portal-api/workspace/verification-code',requireSiteSession,async(req,res)=>res.json((await proxy('/v1/workspace/verification-code',{method:'POST',body:{},session:req.portal,clientIp:req.ip})).data));
  app.post('/portal-api/workspace/create',requireSiteSession,async(req,res)=>res.json((await proxy('/v1/workspace/create',{method:'POST',body:pick(req.body,['code','name','password','avatar']),session:req.portal,clientIp:req.ip})).data));
  app.post('/portal-api/workspace/join',requireSiteSession,async(req,res)=>res.json((await proxy('/v1/workspace/join',{method:'POST',body:pick(req.body,['code','password']),session:req.portal,clientIp:req.ip})).data));
  app.post('/portal-api/workspace/leave',requireSiteSession,async(req,res)=>res.json((await proxy('/v1/workspace/leave',{method:'POST',body:{},session:req.portal,clientIp:req.ip})).data));
  app.delete('/portal-api/workspace',requireSiteSession,async(req,res)=>res.json((await proxy('/v1/workspace',{method:'DELETE',body:{confirm:true},session:req.portal,clientIp:req.ip})).data));
  app.patch('/portal-api/workspace/settings',requireSiteSession,async(req,res)=>res.json((await proxy('/v1/workspace/settings',{method:'PATCH',body:pick(req.body,['name','passwordEnabled','password','avatar']),session:req.portal,clientIp:req.ip})).data));
  app.patch('/portal-api/workspace/members/:userId',requireSiteSession,async(req,res)=>res.json((await proxy('/v1/workspace/members/'+encodeURIComponent(req.params.userId),{method:'PATCH',body:pick(req.body,['role','syncEnabled']),session:req.portal,clientIp:req.ip})).data));
  app.post('/portal-api/workspace/share-link',requireSiteSession,async(req,res)=>res.json((await proxy('/v1/workspace/share-link',{method:'POST',body:{},session:req.portal,clientIp:req.ip})).data));
  app.use('/portal-api', (_req, res) => res.status(404).json({ error: '网页接口不存在' }));
  app.get('/', (req, res, next) => {
    // Existing links keep working after moving invitations off the marketing page.
    if (typeof req.query.workspace === 'string') return res.redirect(302, '/workspace/invite?code='+encodeURIComponent(req.query.workspace));
    next();
  });
  app.get('/workspace/invite', (_req, res) => res.sendFile(path.join(siteDir, 'invite.html')));
  app.use(express.static(siteDir, { dotfiles: 'deny', index: 'index.html', fallthrough: true, etag: false }));
  app.use((_req, res) => res.status(404).type('text/plain').send('页面不存在'));
  app.use(errorHandler);
  return { app, db, cfg, siteDir, close: () => { if (!options.promoStorage) videoStorage.close?.(); if (!options.db) db.close(); } };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const service = createSite();
  const server = service.app.listen(Number(process.env.FLUENT_SITE_PORT || 32102), process.env.FLUENT_SITE_HOST || '127.0.0.1', () => console.log('Fluent website ready'));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => { service.close(); process.exit(0); }));
}
