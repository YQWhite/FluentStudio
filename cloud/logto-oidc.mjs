import crypto from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { tx } from './db.mjs';
import { randomToken, sha256, timingEqual } from './crypto.mjs';

export const MFA_ACR = 'urn:logto:acr:mfa';
export const ACCOUNT_CENTER = 'https://profile.shamirocloud.cn';
const lifetime = 10 * 60 * 1000;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
export const ssoError = (message, status = 403, code = 'sso_rejected') => Object.assign(new Error(message), { status, code });
export const pkceChallenge = value => crypto.createHash('sha256').update(value).digest('base64url');
export function initLogto(db) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS logto_transactions (' +
    'state_hash TEXT PRIMARY KEY, browser_hash TEXT NOT NULL, kind TEXT NOT NULL, verifier TEXT NOT NULL, ' +
    'nonce TEXT NOT NULL, context TEXT NOT NULL, expires_at INTEGER NOT NULL);' +
    'CREATE INDEX IF NOT EXISTS logto_transaction_expiry ON logto_transactions(expires_at);' +
    'CREATE TABLE IF NOT EXISTS logto_desktop (' +
    'id_hash TEXT PRIMARY KEY, challenge TEXT NOT NULL, confirm_hash TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,' +
    'user_id TEXT REFERENCES users(id), expires_at INTEGER NOT NULL);' +
    'CREATE INDEX IF NOT EXISTS logto_desktop_expiry ON logto_desktop(expires_at);'
  );
}
export function configuredLogto(cfg, kind) {
  return kind === 'admin' ? cfg.logtoAdmin : cfg.logtoUser;
}
function sameIssuerEndpoint(input, issuer) {
  let url;
  try { url = new URL(input); } catch { throw ssoError('统一认证地址无效', 503); }
  if (url.origin !== issuer.origin || url.username || url.password ||
      !url.pathname.startsWith(issuer.pathname + '/') || url.search || url.hash)
    throw ssoError('统一认证地址无效', 503);
  return url;
}
async function responseJson(response) {
  if (!response.ok) throw ssoError('统一认证服务未能完成请求', 502, 'logto_upstream');
  const reader = response.body?.getReader();
  if (!reader) throw ssoError('统一认证服务响应为空', 502);
  let length = 0;
  const chunks = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 65536) throw ssoError('统一认证服务响应过大', 502);
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally { await reader.cancel().catch(() => {}); }
}
export function logtoClient(config, { kind, origin, callbackPath, fetchImpl = fetch } = {}) {
  const issuer = new URL(config.issuer);
  const callback = new URL(callbackPath, origin);
  if (issuer.protocol !== 'https:' || issuer.username || issuer.password || issuer.search || issuer.hash ||
      issuer.pathname.endsWith('/') || !config.clientId || !config.clientSecret) throw new Error('Invalid Logto configuration');
  let discovery, keys;
  // 并发请求共用一次 OIDC 发现。签发方和端点通过校验后复用结果，失败时清除缓存以便重试。
  async function metadata() {
    if (!discovery) discovery = (async () => {
      const value = await responseJson(await fetchImpl(issuer.href + '/.well-known/openid-configuration', {
        redirect: 'error', signal: AbortSignal.timeout(7000),
      }));
      if (value.issuer !== issuer.href) throw ssoError('统一认证签发方不匹配', 503);
      const endpoints = {};
      for (const key of ['authorization_endpoint', 'token_endpoint', 'userinfo_endpoint', 'jwks_uri', 'end_session_endpoint'])
        endpoints[key] = sameIssuerEndpoint(value[key], issuer).href;
      keys = createRemoteJWKSet(new URL(endpoints.jwks_uri), { timeoutDuration: 7000 });
      return endpoints;
    })().catch(error => { discovery = undefined; throw error; });
    return discovery;
  }
  const secure = callback.protocol === 'https:';
  const cookie = (secure ? '__Host-' : '') + 'fluent_sso_' + kind;
  const cookieOptions = { httpOnly: true, secure, sameSite: 'lax', path: '/' };
  async function begin(db, res, context = {}) {
    const endpoint = await metadata();
    const state = randomToken(), browser = randomToken(), verifier = randomToken(), nonce = randomToken();
    const now = Date.now();
    db.prepare('DELETE FROM logto_transactions WHERE expires_at<=?').run(now);
    db.prepare('INSERT INTO logto_transactions VALUES (?,?,?,?,?,?,?)')
      .run(sha256(state), sha256(browser), kind, verifier, nonce, JSON.stringify(context), now + lifetime);
    res.cookie(cookie, browser, { ...cookieOptions, maxAge: lifetime });
    const url = new URL(endpoint.authorization_endpoint);
    url.search = new URLSearchParams({
      client_id: config.clientId, response_type: 'code', redirect_uri: callback.href,
      scope: 'openid profile email', state, nonce,
      code_challenge: pkceChallenge(verifier), code_challenge_method: 'S256',
      ...(context.switchAccount && { prompt: 'login' }),
      ...(kind === 'admin' && { acr_values: MFA_ACR, prompt: 'login', max_age: '0', login_hint: config.email }),
    });
    res.redirect(302, url.href);
  }
  // 在向 Logto 换取令牌前一次性消费当前浏览器的登录事务，并核对身份令牌与用户资料属于同一账号。
  async function complete(db, req, res) {
    const state = req.query.state;
    const browser = String(req.get('Cookie') || '').split(';').map(part => part.trim())
      .find(part => part.startsWith(cookie + '='))?.slice(cookie.length + 1);
    if (typeof state !== 'string' || !tokenPattern.test(state) || !tokenPattern.test(browser || ''))
      throw ssoError('登录会话已失效，请重新发起登录', 400);
    const row = tx(db, () => db.prepare(
      'DELETE FROM logto_transactions WHERE state_hash=? AND browser_hash=? AND kind=? AND expires_at>? RETURNING *'
    ).get(sha256(state), sha256(browser), kind, Date.now()));
    if (!row) throw ssoError('登录会话已失效，请重新发起登录', 400);
    res.clearCookie(cookie, cookieOptions);
    const code = req.query.code;
    if (typeof code !== 'string' || !code || code.length > 2048 || req.query.error)
      throw ssoError('登录未完成，请回到 FluentStudio 重试或在账户中心检查安全设置', 400);
    const endpoint = await metadata();
    const token = await responseJson(await fetchImpl(endpoint.token_endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json',
        Authorization: 'Basic ' + Buffer.from(encodeURIComponent(config.clientId) + ':' + encodeURIComponent(config.clientSecret)).toString('base64') },
      body: new URLSearchParams({
        grant_type: 'authorization_code', code, redirect_uri: callback.href, code_verifier: row.verifier,
      }),
    }));
    let claims;
    try {
      const verified = await jwtVerify(token.id_token, keys, {
        issuer: issuer.href, audience: config.clientId, algorithms: ['ES384', 'ES256', 'RS256'],
        requiredClaims: ['exp', 'iat', 'sub', 'nonce'], clockTolerance: 30, maxTokenAge: '10 min',
      });
      claims = verified.payload;
    } catch { throw ssoError('统一认证身份签名无效', 401); }
    if (!timingEqual(String(claims.nonce), row.nonce) ||
        (claims.azp !== undefined && claims.azp !== config.clientId) ||
        (Array.isArray(claims.aud) && claims.aud.length > 1 && claims.azp !== config.clientId))
      throw ssoError('统一认证身份与当前请求不符', 401);
    const info = await responseJson(await fetchImpl(endpoint.userinfo_endpoint, {
      headers: { Authorization: 'Bearer ' + token.access_token }, redirect: 'error', signal: AbortSignal.timeout(7000),
    }));
    if (info.sub !== claims.sub) throw ssoError('统一认证资料与身份不符', 401);
    return { claims, info, context: JSON.parse(row.context) };
  }
  async function logout() {
    const endpoint = await metadata();
    const url = new URL(endpoint.end_session_endpoint);
    url.search = new URLSearchParams({ client_id: config.clientId, post_logout_redirect_uri: new URL('/', origin).href });
    return url.href;
  }
  return { begin, complete, logout };
}
export function requireAdminIdentity(config, { info, claims }, now = Date.now()) {
  if (info.sub !== config.subject || info.email_verified !== true ||
      info.email?.toLowerCase() !== config.email || claims.acr !== MFA_ACR ||
      !Array.isArray(claims.amr) || !claims.amr.includes('mfa') ||
      !Number.isSafeInteger(claims.auth_time) || Math.abs(now / 1000 - claims.auth_time) > 600)
    throw ssoError('请使用已验证的管理员邮箱，并完成 ShamiroCloud 两步验证');
}
