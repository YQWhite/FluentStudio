/* Optional cloud identity. Local tools and output never depend on this service. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');
const nativeText = require('../shared/native-i18n.cjs').t;
class CloudError extends Error {
  constructor(message, status = 503, data = {}) { super(message); this.status = status; this.data = data; if (typeof data.code === 'string') this.code = data.code; }
}
function createAccountBridge({ config = {}, dataDir, safeStorage, distDir = path.resolve(__dirname, '../dist'), onAccountChange = () => {}, onStateChange = () => {}, onBeforeLogout = async () => {}, testOnlyAllowHttp = false }) {
  const api = new URL(config.apiUrl || 'https://fluentapi.shamirocloud.cn');
  if ((api.protocol !== 'https:' && !(testOnlyAllowHttp && api.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(api.hostname))) || api.username || api.password) throw new Error('账号 API 必须使用 HTTPS');
  fs.mkdirSync(dataDir, { recursive: true });
  const credentialsPath = path.join(dataDir, 'account-session.bin'), devicePath = path.join(dataDir, 'account-device');
  let deviceId; try { deviceId = fs.readFileSync(devicePath, 'utf8').trim(); } catch {}
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(deviceId || '')) { deviceId = crypto.randomUUID(); fs.writeFileSync(devicePath, deviceId, { mode: 0o600 }); }
  const role = config.role === 'replay' ? 'replay' : 'main', replayKeys = crypto.generateKeyPairSync('x25519');
  let token = '', user = null, error = '', pending = null, replayTicket = null, signingKey = config.publicKey || '', closed = false, commands = Promise.resolve(), refreshFlight;
  const publicUser = value => value ? Object.fromEntries(['id', 'loginId', 'registrationId', 'avatar', 'emailVerified', 'email', 'nickname'].filter(key => value[key] !== undefined).map(key => [key, value[key]])) : null;
  const snapshot = () => ({ user: structuredClone(user), cloudConfigured: true, ...(role === 'replay' ? { deviceRole: 'replay' } : {}), ...(error ? { error } : {}) });
  let publishedState = JSON.stringify(snapshot());
  function publishState() { const next = JSON.stringify(snapshot()); if (next !== publishedState) { publishedState = next; onStateChange(); } }
  function accept(value) { if (value.user !== undefined) { const previous = user?.id; user = publicUser(value.user); if (user?.id !== previous) { replayTicket = null; onAccountChange(user?.id || null); } } error = ''; publishState(); }
  function removeCredentials() { try { fs.unlinkSync(credentialsPath); } catch (failure) { if (failure.code !== 'ENOENT') throw failure; } }
  function persist() { if (!safeStorage?.isEncryptionAvailable()) { removeCredentials(); return; } const temporary = credentialsPath + '.tmp'; fs.writeFileSync(temporary, safeStorage.encryptString(JSON.stringify({ token })), { mode: 0o600 }); fs.renameSync(temporary, credentialsPath); }
  async function request(route, body, method = body === undefined ? 'GET' : 'POST', signal, timeout = 15000, metadata) {
    const requestToken = token;
    let response;
    try { response = await fetch(new URL(route, api), { method, headers: { 'X-Fluent-Client': 'open-source', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: 'Bearer ' + token } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout) }); }
    catch { throw new CloudError('无法连接账号服务'); }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) { if (token === requestToken && (response.status === 401 || response.status === 403 && data.code === 'account_disabled')) { token = ''; replayTicket = null; accept({ user: null }); removeCredentials(); } throw new CloudError(nativeText(data.error || data.message || '账号服务错误 (' + response.status + ')'), response.status, data); }
    if (metadata) metadata.serverDate = Date.parse(response.headers.get('Date') || '');
    return data;
  }
  async function refreshReplayIdentity() {
    if (!token || !user || closed) return;
    const accountId = user.id, publicKey = replayKeys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
    const result = await request('/v1/desktop/identity', { deviceId, role, replayKey: publicKey });
    if (closed || user?.id !== accountId) return;
    const payload = result.replayTicket?.payload;
    if (payload?.user !== accountId || payload.device !== deviceId || payload.role !== role || payload.key !== publicKey || !Number.isSafeInteger(payload.expires) || payload.expires <= Date.now()) throw new CloudError('配对身份无效');
    const key = signingKey || result.publicKey;
    if (!key || !crypto.verify(null, Buffer.from(JSON.stringify(payload)), key, Buffer.from(result.replayTicket.signature || '', 'base64'))) throw new CloudError('配对身份校验失败');
    signingKey = key; replayTicket = result.replayTicket;
  }
  async function refresh() {
    if (refreshFlight) return refreshFlight;
    refreshFlight = (async () => { if (!token || closed) return; const expected = token; try { const result = await request('/v1/me'); if (closed || token !== expected) return; accept(result); if (config.replayEnabled && (!replayTicket || replayTicket.payload.expires - Date.now() < 3600000)) await refreshReplayIdentity(); } catch (failure) { if (!closed && (token === expected || !token)) error = failure.message; } })().finally(() => { refreshFlight = undefined; publishState(); });
    return refreshFlight;
  }
  async function perform(action, body = {}) {
    if (closed) throw new CloudError('账号服务已关闭');
    if (action === 'refresh') { await refresh(); return snapshot(); }
    if (action === 'logout') { pending = null; await onBeforeLogout(); if (token) await request('/v1/auth/logout', {}).catch(() => {}); token = ''; replayTicket = null; removeCredentials(); accept({ user: null }); return snapshot(); }
    if (action === 'sso-cancel') { pending = null; return { pending: false }; }
    if (action === 'sso-begin') {
      const verifier = crypto.randomBytes(32).toString('base64url'), challenge = crypto.createHash('sha256').update(verifier).digest('base64url'), started = performance.now(), metadata = {};
      const info = await request('/v1/auth/sso/desktop/start', { challenge }, 'POST', undefined, 15000, metadata);
      let url; try { url = new URL(info.url); } catch { throw new CloudError('统一认证地址无效'); }
      if (url.origin !== 'https://fluent.shamirocloud.cn' || url.username || url.password || url.hash || url.pathname !== '/api/auth/sso/desktop' || url.searchParams.get('id') !== info.id || typeof info.id !== 'string' || !/^[\w-]{43}$/.test(info.id) || typeof info.code !== 'string' || !/^\d{7}$/.test(info.code) || !Number.isSafeInteger(info.expiresAt)) throw new CloudError('统一认证登录请求无效');
      const duration = Math.min(600000, Number.isFinite(metadata.serverDate) ? info.expiresAt - metadata.serverDate : 600000), deadline = started + duration;
      if (deadline <= performance.now()) throw new CloudError('登录确认码已过期', 410);
      pending = { id: info.id, verifier, deadline }; return { url: url.href, code: info.code, expiresInMs: Math.floor(deadline - performance.now()) };
    }
    if (action === 'sso-poll') {
      if (!pending || pending.deadline <= performance.now()) { pending = null; throw new CloudError('登录确认码已过期', 410); }
      const result = await request('/v1/auth/sso/desktop/poll', { id: pending.id, verifier: pending.verifier });
      if (result.pending) return { pending: true };
      if (typeof result.token !== 'string' || !result.user?.registrationId) throw new CloudError('统一登录返回无效');
      pending = null; if (token && result.user.id !== user?.id) await perform('logout'); token = result.token; persist(); accept(result); await refresh(); return { pending: false };
    }
    if (action === 'profile') { accept(await request('/v1/me', body, 'PATCH')); return snapshot(); }
    const actions = new Set(['register', 'verify', 'login', 'resend', 'forgot', 'reset']);
    if (!actions.has(action)) throw new CloudError('未知账号操作', 404);
    if (action === 'login' || action === 'verify') { if (token) await perform('logout'); const result = await request('/v1/auth/' + action, body); if (typeof result.token !== 'string' || !result.user?.id) throw new CloudError('登录响应无效'); token = result.token; persist(); accept(result); await refresh(); return snapshot(); }
    return request('/v1/auth/' + action, body);
  }
  const enqueue = action => { const next = commands.then(action); commands = next.catch(() => {}); return next; };
  const serializedPerform = (action, body) => enqueue(() => perform(action, body));
  const timer = setInterval(() => { if (token && !closed) void enqueue(refresh).catch(() => {}); }, 60000); timer.unref();
  const readAsset = relative => { const file = path.resolve(distDir, relative), suffix = path.relative(distDir, file); if (!suffix || suffix.startsWith('..') || path.isAbsolute(suffix)) return null; try { return fs.readFileSync(file); } catch { return null; } };
  return {
    snapshot, perform: serializedPerform,
    initialize() { return enqueue(async () => { try { if (!closed && safeStorage?.isEncryptionAvailable() && fs.existsSync(credentialsPath)) { const saved = JSON.parse(safeStorage.decryptString(fs.readFileSync(credentialsPath))); token = typeof saved.token === 'string' ? saved.token : ''; if (token) await refresh(); } } catch (failure) { error = failure.message; } finally { publishState(); } }); },
    mount(app) { app.get('/api/account', (_req, res) => res.set('Cache-Control', 'no-store').json(snapshot())); app.all('/api/account/:action', async (req, res) => { if (req.params.action.startsWith('sso-')) return res.status(404).end(); if (!['POST', 'PATCH'].includes(req.method)) return res.status(405).json({ error: '不支持此请求方法' }); try { res.set('Cache-Control', 'no-store').json(await serializedPerform(req.params.action, req.body)); } catch (failure) { res.status(failure.status || 503).json({ error: failure.message }); } }); },
    isAllowed: () => true, isEditorAllowed: () => role !== 'replay', isResident: () => true,
    observerIdentity: () => user?.id || 'local',
    replayIdentity: () => user && replayTicket?.payload.expires > Date.now() ? { ticket: replayTicket, privateKey: replayKeys.privateKey, signingKey } : null,
    replayRendezvous(input, signal) { if (!token || !user) throw new CloudError('设备配对需要登录', 401); return request('/v1/desktop/replay-network', { ...input, ticket: replayTicket }, 'POST', signal, 6500); },
    setReplayPair() {}, readLocalAsset: reference => /^\/assets\//.test(reference) ? readAsset(reference.slice(1)) : null, readLanUiAsset: file => readAsset('lan-console/' + file),
    cloudRequest(route, body, method = body === undefined ? 'GET' : 'POST', signal) { if (!token || !user) throw new CloudError('请先登录', 401); if (typeof route !== 'string' || !/^\/v1\/(?:sync\/|workspace(?:\/|$)|client\/(?:gifts|announcements)(?:\/|$))/.test(route) || new URL(route, api).pathname !== route.split('?')[0]) throw new CloudError('未知同步接口', 400); return request(route, body, method, signal, 120000); },
    uploadDiagnostics(data, signal) { if (!token || !user) throw new CloudError('请先登录', 401); return request('/v1/diagnostics', { data }, 'POST', signal, 12000); },
    async close() { closed = true; clearInterval(timer); await commands; if (refreshFlight) await refreshFlight; pending = null; replayTicket = null; token = ''; },
    _test: testOnlyAllowHttp ? { accept, request } : undefined,
  };
}
module.exports = { createAccountBridge, CloudError };
