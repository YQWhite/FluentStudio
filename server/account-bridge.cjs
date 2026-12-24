/* Native-only account bridge. Secrets never enter a renderer or a web storage API. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { performance } = require('node:perf_hooks');
const { createDesktopMeter } = require('./desktop-meter.cjs');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.mp4': 'video/mp4', '.wav': 'audio/wav' };
const ssoHandoffLifetime = 600000;

class CloudError extends Error {
  constructor(message, status = 503, data = {}) { super(message); this.status = status; this.data = data; if(typeof data.code==='string')this.code=data.code; }
}

function createAccountBridge({ config, dataDir, bootstrapDir, safeStorage, localUi, onAuthorizationChange = () => {}, onAccountChange = () => {}, onBeforeLogout = async () => {}, testOnlyAllowHttp = false }) {
  const api = new URL(config.apiUrl);
  if (api.protocol !== 'https:' && !testOnlyAllowHttp) throw new Error('账号 API 必须使用 HTTPS');
  if (!config.publicKey || !config.uiVersion) throw new Error('客户端缺少固定的界面签名公钥或版本号');
  crypto.createPublicKey(config.publicKey);
  fs.mkdirSync(dataDir, { recursive: true });
  const credentialsPath = path.join(dataDir, 'account-session.bin');
  const devicePath = path.join(dataDir, 'account-device');
  const deviceId = fs.existsSync(devicePath) ? fs.readFileSync(devicePath, 'utf8').trim() : crypto.randomUUID();
  fs.writeFileSync(devicePath, deviceId, { mode: 0o600 });
  const desktopMeter = config.startupAuthorization ? createDesktopMeter(dataDir) : null;
  const role = config.role === 'replay' ? 'replay' : 'main';
  let paired = false;
  const replayKeys = config.replayEnabled ? crypto.generateKeyPairSync('x25519') : null;
  let replayTicket;
  let token = '', account = { user: null, usage: null, policy: {}, cloudConfigured: true, development: false };
  let ssoPending = null;
  let ownLease = null, deadline = 0, received = performance.now(), wasAllowed = false, closed = false, heartbeatRunning = false, io;
  let observedUserId = null;
  let files = new Map(), editorFiles = new Map(), management = new Map(), loading, editorLoading, pollAt = 0, syncAt = 0, commands = Promise.resolve(), commandRunning = false, beatPromise = null, syncPromise = null, syncController = null, usageEnabled = false, cipherFlight = null;
  function unpack(encrypted, meta, key) {
    if (meta.version !== config.uiVersion || encrypted.length !== meta.size || crypto.createHash('sha256').update(encrypted).digest('hex') !== meta.sha256) throw new CloudError('界面完整性校验失败');
    let plaintext;
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(meta.iv, 'base64'));
      decipher.setAuthTag(Buffer.from(meta.tag, 'base64'));
      plaintext = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    } finally { key.fill(0); }
    const raw = zlib.gunzipSync(plaintext, { maxOutputLength: 160 * 1024 * 1024 }); plaintext.fill(0);
    const bundle = JSON.parse(raw.toString('utf8')); raw.fill(0);
    if (bundle.version !== config.uiVersion || !Array.isArray(bundle.files) || bundle.files.length > 5000) throw new CloudError('界面内容格式无效');
    const result = new Map();
    for (const entry of bundle.files) {
      if (typeof entry.path !== 'string' || entry.path.startsWith('/') || entry.path.includes('..') || entry.path.includes('\\') || entry.path.endsWith('.map') || typeof entry.data !== 'string') throw new CloudError('界面包含非法路径');
      result.set('/' + entry.path, Buffer.from(entry.data, 'base64'));
    }
    if (!result.has('/index.html')) throw new CloudError('界面缺少入口');
    return result;
  }
  const lanUi = new Map();
  if (localUi) {
    management = unpack(fs.readFileSync(localUi.path), localUi.metadata, Buffer.from(localUi.metadata.key, 'base64'));
    for (const [filename, asset] of management) {
      if (!filename.startsWith('/lan-console/')) continue;
      lanUi.set(filename.slice('/lan-console/'.length), asset);
      management.delete(filename);
    }
  }
  const usable = () => !!(usageEnabled && token && account.user && files.size && (role !== 'replay' || paired) && (desktopMeter
    ? desktopMeter.canStart()
    : ownLease && account.usage?.allowed && performance.now() < deadline && (account.usage.unlimited || Number(account.usage.remainingSeconds) * 1000 > performance.now() - received)));
  const editorAllowed = () => role !== 'replay' && !!token && (!desktopMeter || desktopMeter.unexpired()) && ['professional', 'developer', 'flagship'].includes(account.user?.tier);
  // 每次身份或使用权变化都在这里同步界面缓存和已有连接，账号切换时先清掉旧账号的编辑器资源。
  const changed = () => {
    const identity = account.user?.id || null;
    if (identity !== observedUserId) { editorFiles.clear(); observedUserId = identity; onAccountChange(identity); }
    if (!editorAllowed()) {
      editorFiles.clear();
      for (const socket of io?.sockets.sockets.values() || []) if (socket.handshake.auth?.scope === 'editor') socket.disconnect(true);
    }
    const next = usable();
    if (wasAllowed && !next) {
      usageEnabled = false;
      if (desktopMeter) {
        try { desktopMeter.stop(); } catch (error) { console.error('保存本地用量失败:', error.code || error.name); }
      } else files.clear();
      for (const socket of io?.sockets.sockets.values() || []) if (!['control', 'editor'].includes(socket.handshake.auth?.scope)) socket.disconnect(true);
      io?.to('control').emit('authorization', { allowed: false });
    }
    if (next !== wasAllowed) onAuthorizationChange(next);
    wasAllowed = next;
  };
  function invalidate(message, revoke = false) {
    deadline = 0;
    usageEnabled = false;
    if (account.usage) account.usage = { ...account.usage, allowed: false, reason: message };
    account.error = message;
    if (revoke) { token = ''; ownLease = null; account.user = null; files.clear(); removeCredentials(); }
    changed();
  }
  function removeCredentials() { if (fs.existsSync(credentialsPath)) fs.unlinkSync(credentialsPath); }
  function persist() {
    if (!safeStorage?.isEncryptionAvailable()) { removeCredentials(); return; }
    const encrypted = safeStorage.encryptString(JSON.stringify({ token }));
    const temp = credentialsPath + '.tmp';
    fs.writeFileSync(temp, encrypted, { mode: 0o600 });
    fs.renameSync(temp, credentialsPath);
  }
  // 只有本机持有的租约才更新有效期。用服务器时间差换算成本机单调时钟的截止点。
  function accept(data, { lease = false } = {}) {
    if (data.user !== undefined) account.user = data.user;
    if (data.policy) account.policy = data.policy;
    if (data.usage) {
      account.usage = data.usage;
      received = performance.now();
      if (lease && data.usage.leaseId) ownLease = data.usage.leaseId;
      if (ownLease && data.usage.leaseId === ownLease) {
        const ttl = Number(data.usage.leaseExpiresAt) - Number(data.usage.serverNow);
        deadline = received + Math.max(0, Math.min(ttl, 120000));
      } else { deadline = 0; }
    }
    delete account.error;
    changed();
  }
  // 桌面计量已启动时保留本地授权状态，启动授权接口仍可根据服务端响应更新它。
  async function request(route, body, method = body === undefined ? 'GET' : 'POST', extraHeaders = {}, signal, timeoutMs, metadata) {
    let response;
    try {
      response = await fetch(new URL(route, api), {
        method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extraHeaders },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs || 8000)]) : AbortSignal.timeout(timeoutMs || 15000), redirect: 'error',
      });
    } catch { throw new CloudError('无法连接授权服务器，请检查网络和 HTTPS 域名配置'); }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (!desktopMeter?.current || route === '/v1/desktop/startup') {
        if (data.user || data.usage) accept(data);
        if (response.status === 401 && token) invalidate('登录已过期，请重新登录', true);
        if (response.status === 403 && data.code === 'account_disabled') invalidate(data.error || '账号已停用', true);
      }
      throw new CloudError(data.error || data.message || `账号服务暂不可用 (${response.status})`, response.status, data);
    }
    if (metadata) metadata.serverDate = Date.parse(response.headers.get('Date') || '');
    return data;
  }
  function verifyManifest(manifest) {
    if (!manifest.payload || !crypto.verify(null, Buffer.from(JSON.stringify(manifest.payload)), config.publicKey, Buffer.from(manifest.signature || '', 'base64'))) throw new CloudError('云端界面签名校验失败');
    const meta = manifest.payload;
    if (meta.version !== config.uiVersion || !Number.isSafeInteger(meta.size) || meta.size < 1 || meta.size > 80 * 1024 * 1024) throw new CloudError('云端界面版本或大小无效');
    return meta;
  }
  // 预取和后续加载复用同一个任务。校验通过的密文才写入缓存，失败后可重新请求。
  async function cachedCipher() {
    if (cipherFlight) return cipherFlight;
    cipherFlight = (async () => {
      const query = '?version=' + encodeURIComponent(config.uiVersion);
      const manifestResponse = await fetch(new URL('/v1/client/ui/manifest' + query, api), { signal: AbortSignal.timeout(15000), redirect: 'error' });
      if (!manifestResponse.ok) throw new CloudError('云端界面清单暂不可用', manifestResponse.status);
      const manifest = await manifestResponse.json();
      const meta = verifyManifest(manifest);
      const cacheDir = path.join(dataDir, 'ui-cache'); fs.mkdirSync(cacheDir, { recursive: true });
      const cachePath = path.join(cacheDir, meta.sha256 + '.enc');
      if (fs.existsSync(cachePath)) {
        const bytes = fs.readFileSync(cachePath);
        if (bytes.length === meta.size && crypto.createHash('sha256').update(bytes).digest('hex') === meta.sha256) return { meta, encrypted: bytes };
      }
      const response = await fetch(new URL('/v1/client/ui/bundle' + query, api), { signal: AbortSignal.timeout(45000), redirect: 'error' });
      if (!response.ok || !response.body) throw new CloudError('云端界面下载失败');
      let size = 0; const pieces = [];
      for await (const chunk of response.body) { size += chunk.length; if (size > meta.size) throw new CloudError('界面数据超过签名长度'); pieces.push(Buffer.from(chunk)); }
      const encrypted = Buffer.concat(pieces);
      if (size !== meta.size || crypto.createHash('sha256').update(encrypted).digest('hex') !== meta.sha256) throw new CloudError('界面完整性校验失败');
      fs.writeFileSync(cachePath + '.tmp', encrypted); fs.renameSync(cachePath + '.tmp', cachePath);
      return { meta, encrypted };
    })().catch((error) => { cipherFlight = null; throw error; });
    return cipherFlight;
  }
  async function downloadUI() {
    if (files.size) return;
    if (loading) return loading;
    loading = (async () => {
      if (management.size) {
        const { meta, encrypted } = await cachedCipher();
        const keyData = await request('/v1/ui/key', { version: config.uiVersion, leaseId: ownLease });
        files = unpack(encrypted, meta, Buffer.from(keyData.key || '', 'base64'));
        changed(); return;
      }
      const query = `?version=${encodeURIComponent(config.uiVersion)}`;
      const headers = { 'X-Fluent-Lease': ownLease };
      const manifest = await request('/v1/ui/manifest' + query, undefined, 'GET', headers);
      if (!manifest.payload || !crypto.verify(null, Buffer.from(JSON.stringify(manifest.payload)), config.publicKey, Buffer.from(manifest.signature || '', 'base64'))) throw new CloudError('云端界面签名校验失败');
      const meta = manifest.payload;
      if (meta.version !== config.uiVersion || !Number.isSafeInteger(meta.size) || meta.size < 1 || meta.size > 80 * 1024 * 1024) throw new CloudError('云端界面版本或大小无效');
      const keyData = await request('/v1/ui/key', { version: config.uiVersion, leaseId: ownLease });
      const response = await fetch(new URL('/v1/ui/bundle' + query, api), { headers: { Authorization: `Bearer ${token}`, ...headers }, signal: AbortSignal.timeout(45000), redirect: 'error' });
      if (!response.ok || !response.body) throw new CloudError('云端界面下载失败');
      const pieces = []; let bytes = 0;
      for await (const chunk of response.body) { bytes += chunk.length; if (bytes > meta.size) throw new CloudError('界面数据超过签名长度'); pieces.push(Buffer.from(chunk)); }
      const encrypted = Buffer.concat(pieces);
      if (bytes !== meta.size || crypto.createHash('sha256').update(encrypted).digest('hex') !== meta.sha256) throw new CloudError('界面完整性校验失败');
      const key = Buffer.from(keyData.key || '', 'base64');
      if (key.length !== 32) throw new CloudError('界面解密密钥无效');
      let plaintext;
      try {
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(meta.iv, 'base64'));
        decipher.setAuthTag(Buffer.from(meta.tag, 'base64'));
        plaintext = Buffer.concat([decipher.update(encrypted), decipher.final()]);
      } finally { key.fill(0); }
      const raw = zlib.gunzipSync(plaintext, { maxOutputLength: 160 * 1024 * 1024 });
      plaintext.fill(0);
      const bundle = JSON.parse(raw.toString('utf8')); raw.fill(0);
      if (bundle.version !== config.uiVersion || !Array.isArray(bundle.files) || bundle.files.length > 5000) throw new CloudError('云端界面内容格式无效');
      const next = new Map();
      for (const entry of bundle.files) {
        const name = entry.path;
        if (typeof name !== 'string' || name.startsWith('/') || name.includes('..') || name.includes('\\') || name.endsWith('.map') || typeof entry.data !== 'string') throw new CloudError('云端界面包含非法路径');
        next.set('/' + name, Buffer.from(entry.data, 'base64'));
      }
      if (!next.has('/index.html')) throw new CloudError('云端界面缺少入口');
      files = next; changed();
    })().finally(() => { loading = null; });
    return loading;
  }
  // 下载期间可能换号或降级，写入编辑器缓存前要重新核对账号和权限。
  async function downloadEditorUI() {
    if (!editorAllowed()) throw new CloudError('画布编辑需要专业版、开发者版或旗舰版账号', 403);
    if (editorFiles.size) return;
    if (desktopMeter) { editorFiles = new Map(files); return; }
    if (editorLoading) return editorLoading;
    const identity = account.user.id, credentials = token;
    editorLoading = (async () => {
      const { meta, encrypted } = await cachedCipher();
      const keyData = await request('/v1/client/ui/editor-key', { version: config.uiVersion });
      const next = unpack(encrypted, meta, Buffer.from(keyData.key || '', 'base64'));
      if (token !== credentials || account.user?.id !== identity || !editorAllowed()) { next.clear(); throw new CloudError('账号状态已改变，请重新打开画布', 403); }
      editorFiles = next;
    })().finally(() => { editorLoading = null; });
    return editorLoading;
  }
  async function refresh() { accept(await request('/v1/me')); }
  // 先准备本次授权所需的界面资源，再切换本地计量并确认已上报的用量。
  async function startupAuthorize() {
    const sent = desktopMeter.pending();
    const result = await request('/v1/desktop/startup', {
      version: config.uiVersion, deviceId, pending: sent, role,
      ...(replayKeys && { replayKey: replayKeys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url') }),
    });
    if (!result.user?.id || !result.usage || !Number.isFinite(result.usage.serverNow)) throw new CloudError('启动授权返回无效');
    let hud = new Map();
    if (result.key) {
      const { meta, encrypted } = await cachedCipher();
      hud = unpack(encrypted, meta, Buffer.from(result.key, 'base64'));
    } else if (result.desktopGrant && (result.usage.allowed || result.capabilities?.canvas)) {
      throw new CloudError('启动授权未返回界面密钥');
    }
    if (result.desktopGrant) {
      const grant = result.desktopGrant;
      if (typeof grant.id !== 'string' || (grant.budgetMs !== null && (!Number.isSafeInteger(grant.budgetMs) || grant.budgetMs < 0))) throw new CloudError('启动授权返回无效');
      desktopMeter.begin(grant, result.user.id, result.usage, result.user.tierExpiresAt);
    } else desktopMeter.clear();
    desktopMeter.acknowledge(result.user.id, sent);
    files = hud;
    replayTicket = result.replayTicket;
    accept(result);
    if (editorAllowed()) editorFiles = new Map(files);
  }
  // 先停止计量再结算，服务端确认后才从待上报记录中移除本次用量。
  async function finalizeDesktop() {
    if (!desktopMeter?.current) return;
    const { id, owner } = desktopMeter.current;
    desktopMeter.stop();
    const grant = { id, usedMs: desktopMeter.consumed() };
    if (token) {
      try {
        await request('/v1/desktop/settle', { deviceId, grant, role }, 'POST', {}, undefined, 2500);
        desktopMeter.acknowledge(owner, [grant]);
      } catch {} // Keep the durable entry for the next successful startup.
    }
    desktopMeter.clear();
  }
  async function start() {
    if (!token) throw new CloudError('请先登录', 401);
    if (desktopMeter) {
      if (!desktopMeter.current) await startupAuthorize();
      if (desktopMeter.canStart() && files.size) { desktopMeter.start(); usageEnabled = true; changed(); }
      return snapshot();
    }
    if (management.size) await cachedCipher(); // Network download is never billed.
    usageEnabled = true;
    const data = await request('/v1/usage/start', { deviceId });
    accept(data, { lease: true });
    if (!account.usage?.allowed || !ownLease) { usageEnabled = false; return snapshot(); }
    try { await downloadUI(); await beat(); }
    catch (e) { await stop().catch(() => {}); invalidate(e.message); throw e; }
    return snapshot();
  }
  async function beat(signal) {
    if (heartbeatRunning) return beatPromise;
    if (!token || !ownLease || closed) return;
    heartbeatRunning = true;
    beatPromise = (async () => {
      try { accept(await request('/v1/usage/heartbeat', { leaseId: ownLease }, 'POST', {}, signal), { lease: true }); }
      catch (e) { if (e.status && e.status < 500) invalidate(e.message); else account.error = e.message; }
      finally { heartbeatRunning = false; changed(); }
    })();
    return beatPromise;
  }
  async function stop() {
    if (desktopMeter) {
      usageEnabled = false;
      changed();
      desktopMeter.stop();
      return snapshot();
    }
    const leaseId = ownLease;
    usageEnabled = false; deadline = 0; ownLease = null; changed();
    if (token && leaseId) accept(await request('/v1/usage/stop', { leaseId }));
    return snapshot();
  }
  // 按距上次云端响应的时间补算剩余用量。桌面授权模式从本地计量器取已用时长。
  function snapshot() {
    changed();
    const next = structuredClone(account), elapsed = Math.max(0, (performance.now() - received) / 1000);
    if (role === 'replay') next.deviceRole = 'replay';
    next.usageEnabled = usable();
    if (next.usage) {
      if (desktopMeter) {
        const grant = desktopMeter.current;
        const used = desktopMeter.consumed();
        if (grant) {
          next.usage.sessionUsedSeconds = used / 1000;
          next.usage.totalSeconds = grant.budgetMs === null ? null : grant.budgetMs / 1000;
          next.usage.remainingSeconds = grant.budgetMs === null ? null : Math.max(0, grant.budgetMs - used) / 1000;
          next.usage.leaseId = usageEnabled ? grant.id : null;
          if (!desktopMeter.canStart()) next.usage.reason = desktopMeter.unexpired() ? 'time_exhausted' : '身份已到期，请重启客户端更新授权';
        }
        next.usage.serverNow = Number(next.usage.serverNow || 0) + elapsed * 1000;
        next.usage.allowed = usable();
        return next;
      }
      if (ownLease && usageEnabled) {
        next.usage.sessionUsedSeconds = (next.usage.sessionUsedSeconds || 0) + Math.min(elapsed, Math.max(0, (deadline - received) / 1000));
        if (!next.usage.unlimited) next.usage.remainingSeconds = Math.max(0, (next.usage.remainingSeconds || 0) - elapsed);
      }
      next.usage.serverNow = Number(next.usage.serverNow || 0) + elapsed * 1000;
      next.usage.allowed = usable();
      if (!next.usage.allowed && ownLease && performance.now() >= deadline) next.usage.reason = next.error || '授权连接已过期，请重新连接';
      if (!next.usage.unlimited && next.usage.remainingSeconds <= 0) next.usage.allowed = false;
    }
    return next;
  }
  async function perform(action, body = {}) {
    if (action === 'logout') {
      ssoPending = null;
      await onBeforeLogout();
      await stop().catch(() => {});
      if (desktopMeter) await finalizeDesktop().catch(() => {});
      if (token) await request('/v1/auth/logout', {}).catch(() => {});
      token = ''; ownLease = null; deadline = 0; files.clear(); removeCredentials();
      replayTicket = undefined;
      account = { user: null, usage: null, policy: {}, cloudConfigured: true, development: false }; changed();
      return snapshot();
    }
    if (action === 'sso-cancel') { ssoPending = null; return { pending: false }; }
    if (action === 'sso-begin') {
      const verifier = crypto.randomBytes(32).toString('base64url');
      const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
      const startedAt = performance.now();
      const metadata = {};
      const info = await request('/v1/auth/sso/desktop/start', { challenge }, 'POST', {}, undefined, undefined, metadata);
      let url;
      try { url = new URL(info.url); } catch { throw new CloudError('统一认证地址无效'); }
      if (url.origin !== 'https://fluent.shamirocloud.cn' || url.username || url.password || url.hash ||
          url.pathname !== '/api/auth/sso/desktop' || url.searchParams.get('id') !== info.id ||
          typeof info.id !== 'string' || !/^[\w-]{43}$/.test(info.id) ||
          typeof info.code !== 'string' || !/^\d{7}$/.test(info.code) || !Number.isSafeInteger(info.expiresAt))
        throw new CloudError('统一认证登录请求无效');
      // The API enforces expiry. Use its HTTP clock for the local countdown if present.
      const serverDuration = Number.isFinite(metadata.serverDate) ? info.expiresAt - metadata.serverDate : ssoHandoffLifetime;
      const deadline = startedAt + Math.min(ssoHandoffLifetime, serverDuration);
      const expiresInMs = Math.floor(deadline - performance.now());
      if (expiresInMs <= 0) throw new CloudError('登录确认码已过期，请重新登录。', 410);
      ssoPending = { id: info.id, verifier, deadline };
      return { url: url.href, code: info.code, expiresInMs };
    }
    if (action === 'sso-poll') {
      if (!ssoPending || ssoPending.deadline <= performance.now()) {
        ssoPending = null;
        throw new CloudError('统一登录请求已过期，请重试', 410);
      }
      const { id, verifier } = ssoPending;
      const result = await request('/v1/auth/sso/desktop/poll', { id, verifier });
      if (result.pending) return { pending: true };
      if (typeof result.token !== 'string' || !result.user?.registrationId) throw new CloudError('统一登录返回无效');
      ssoPending = null;
      if (token && result.user.id !== account.user?.id) await perform('logout');
      token = result.token; persist();
      accept(result);
      try { if (desktopMeter) await startupAuthorize(); else await refresh(); } catch (error) { account.error = error.message; }
      return { pending: false };
    }
    if (action === 'start') return start();
    if (action === 'stop') return stop();
    if (action === 'profile') { accept(await request('/v1/me', body, 'PATCH')); return snapshot(); }
    if (action === 'redeem') {
      if (desktopMeter) {
        const wasRunning = usageEnabled;
        const result = await request('/v1/redeem', { code: body.code });
        desktopMeter.stop();
        try { await startupAuthorize(); }
        finally {
          if (wasRunning && desktopMeter.canStart()) desktopMeter.start();
          changed();
        }
        return { ...result, ...snapshot() };
      }
      const result = await request('/v1/redeem', { code: body.code }); accept(result);
      return { ...result, ...snapshot() };
    }
    const allowed = new Set(['register', 'verify', 'login', 'resend', 'forgot', 'reset']);
    if (!allowed.has(action)) throw new CloudError('未知账号操作', 404);
    if (action === 'login' || action === 'verify') {
      if (token) await perform('logout');
      const result = await request('/v1/auth/' + action, body);
      if (!result.token) throw new CloudError('登录响应无效');
      token = result.token; persist();
      accept(result);
      try { if (desktopMeter) await startupAuthorize(); else await refresh(); } catch (e) { account.error = e.message; }
      return snapshot();
    }
    return request('/v1/auth/' + action, body);
  }
  async function initialize() {
    if (management.size) void cachedCipher().catch(() => {});
    try {
      if (safeStorage?.isEncryptionAvailable() && fs.existsSync(credentialsPath)) {
        const saved = JSON.parse(safeStorage.decryptString(fs.readFileSync(credentialsPath))); token = saved.token || '';
        if (token) {
          if (desktopMeter) { await startupAuthorize(); return; }
          await refresh();
          // A restored account never starts billing. Settle any prior owned lease.
          if (account.usage?.leaseId) { ownLease = account.usage.leaseId; await stop(); }
        }
      }
    } catch (e) { account.error = e.message; }
  }
  // 账号命令按提交顺序执行，等待正在收尾的同步和心跳结束后再改账号状态。
  function serializedPerform(action, body) {
    syncController?.abort();
    if (action === 'stop' || action === 'logout') { usageEnabled = false; changed(); }
    const next = commands.then(async () => {
      commandRunning = true;
      try { if (syncPromise) await syncPromise; if (heartbeatRunning) await beatPromise; return await perform(action, body); }
      finally { commandRunning = false; }
    });
    commands = next.catch(() => {});
    return next;
  }
  function mount(app, socketServer) {
    io = socketServer;
    app.get('/api/account', (_req, res) => res.set('Cache-Control', 'no-store').json(snapshot()));
    app.all('/api/account/:action', async (req, res) => {
      res.set('Cache-Control', 'no-store');
      if (req.params.action.startsWith('sso-')) return res.status(404).end();
      if (!['POST', 'PATCH'].includes(req.method)) return res.status(405).json({ error: '不支持此请求方法' });
      try { res.json(await serializedPerform(req.params.action, req.body)); }
      catch (e) { res.status(e.status || 503).json({ error: e.message, ...snapshot() }); }
    });
    function bootstrap(req, res) {
      const filename = req.path === '/account/app.js' ? 'app.js' : req.path === '/account/style.css' ? 'style.css' : req.path === '/account/output-wait.js' ? 'output-wait.js' : 'index.html';
      res.set('Cache-Control', 'no-store').type(MIME[path.extname(filename)]).sendFile(path.join(bootstrapDir, filename));
    }
    if (!management.size) app.get(['/account', '/account/', '/account/app.js', '/account/style.css', '/account/output-wait.js'], bootstrap);
    app.use(async (req, res, next) => {
      res.set('Cache-Control', 'no-store');
      if (req.path === '/observer-hud') {
        if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).end();
        if (account.user?.tier !== 'flagship' || !editorAllowed()) return res.status(403).end();
        const page = management.get('/index.html') || files.get('/index.html');
        return page ? res.type('html').send(page) : res.status(503).end();
      }
      const canvasRequest = req.path.startsWith('/api/layouts') || (req.path === '/preview' && req.query.editor === '1') || (req.method === 'PATCH' && req.path === '/api/settings' && req.body && (Object.hasOwn(req.body, 'canvas') || Object.hasOwn(req.body, 'layoutLibrary') || Object.hasOwn(req.body, 'logic') || (req.body.studio && Object.hasOwn(req.body.studio, 'fields'))));
      if (canvasRequest && !editorAllowed()) return res.status(403).json({ error: '画布编辑需要专业版、开发者版或旗舰版账号', code: 'PAID_PLAN_REQUIRED' });
      if (management.size) {
        if (req.method === 'GET' && !req.path.startsWith('/api/') && !req.path.startsWith('/uploads/') && req.path !== '/gsi') {
          if (['/overlay', '/preview'].includes(req.path) && !(req.path === '/preview' && req.query.editor === '1') && !usable()) {
            return res.type('html').send('<!doctype html><html style="background:transparent"><meta charset="utf-8"><body><script src="/account/output-wait.js" defer></script></body></html>');
          }
          const filename = ['/', '/account', '/overlay', '/preview'].includes(req.path) ? '/index.html' : req.path;
          let asset = management.get(filename) || (usable() && files.get(filename)) || (editorAllowed() && editorFiles.get(filename));
          if (!asset && editorAllowed()) {
            try { await downloadEditorUI(); asset = editorAllowed() && editorFiles.get(filename); }
            catch (error) { return res.status(error.status || 503).json({ error: error.message }); }
          }
          return asset ? res.type(MIME[path.extname(filename)] || 'application/octet-stream').send(asset) : res.status(404).end();
        }
        // Configuration and game ingestion remain available while output is off.
        // Only raw output state/media ownership require an active metered lease.
        if (req.path.startsWith('/api/') && !['/api/state', '/api/events', '/api/media/lease', '/api/media/release'].includes(req.path)) return next();
        if (req.path === '/gsi') return token && account.user ? next() : res.status(403).json({ error: '需要有效账号', code: 'LICENSE_REQUIRED' });
        if (req.path.startsWith('/uploads/')) return next();
      }
      if (!usable()) {
        if (req.method === 'GET' && req.path === '/') return bootstrap(req, res);
        if (req.method === 'GET' && ['/preview', '/overlay'].includes(req.path)) return res.type('html').send('<!doctype html><html style="background:transparent"><meta charset="utf-8"><body><script src="/account/output-wait.js" defer></script></body></html>');
        if (req.method === 'GET' && req.path === '/api/config/export') return next();
        if (req.method === 'POST' && req.path === '/api/config/import') return next();
        return res.status(403).json({ error: '需要有效账号和可用时长', code: 'LICENSE_REQUIRED' });
      }
      if (req.method === 'GET' && !req.path.startsWith('/api/') && !req.path.startsWith('/uploads/') && req.path !== '/gsi') {
        const filename = ['/', '/overlay', '/preview'].includes(req.path) ? '/index.html' : req.path;
        const asset = files.get(filename);
        if (asset) return res.type(MIME[path.extname(filename)] || 'application/octet-stream').send(asset);
        return res.status(404).end();
      }
      next();
    });
  }
  const timer = setInterval(() => {
    changed();
    if (desktopMeter) {
      if (usageEnabled) try { desktopMeter.checkpoint(); } catch (error) { console.error('保存本地用量失败:', error.code || error.name); }
      return;
    }
    const now = performance.now();
    const interval = Math.max(2000, Math.min(Number(account.policy.heartbeatSeconds || 10) * 1000, 10000));
    if (!commandRunning && !syncPromise && token && (now >= syncAt || (usageEnabled && ownLease && now >= pollAt))) {
      syncAt = now + 2000;
      syncController = new AbortController();
      const controller = syncController;
      syncPromise = (async () => {
        if (usageEnabled && ownLease && now >= pollAt) { pollAt = now + interval; await beat(controller.signal); }
        else {
          try { accept(await request('/v1/me', undefined, 'GET', {}, controller.signal)); }
          catch (e) { if (!controller.signal.aborted) account.error = e.message; }
        }
      })().finally(() => { syncPromise = null; if (syncController === controller) syncController = null; changed(); });
    }
  }, 250);
  timer.unref();
  return { initialize, mount, isAllowed: usable, isEditorAllowed: () => role !== 'replay' && editorAllowed(), isResident: () => management.size > 0, snapshot, perform: serializedPerform,
    observerIdentity: () => editorAllowed() && account.user?.tier === 'flagship' ? account.user.id : null,
    replayIdentity: () => account.user && replayTicket?.payload?.expires > Date.now() && desktopMeter?.unexpired()
      ? { ticket: replayTicket, privateKey: replayKeys.privateKey, signingKey: config.publicKey } : null,
    replayRendezvous(input, signal) {
      return request('/v1/desktop/replay-network', { ...input, ticket: replayTicket }, 'POST', {}, signal, 6500);
    },
    setReplayPair(active) {
      if (role !== 'replay') return;
      paired = active === true;
      return paired ? start() : stop();
    },
    readLocalAsset(reference) { return /^\/assets\//.test(reference) ? management.get(reference) || files.get(reference) || null : null; },
    readLanUiAsset(filename) { return lanUi.get(filename); },
    cloudRequest(route, body, method = body === undefined ? 'GET' : 'POST', signal) {
      if (!token || !account.user) throw new CloudError('请先登录', 401);
      if (!/^\/v1\/(?:sync\/|workspace(?:\/|$)|client\/(?:gifts|announcements)(?:\/|$))/.test(route)) throw new CloudError('未知同步接口', 400);
      return request(route, body, method, {}, signal, 120000).then(result => {
        if (/^\/v1\/client\/announcements\/[^/]+\/claim$/.test(route) && result?.state) accept(result.state);
        return result;
      });
    },
    uploadDiagnostics(data, signal) {
      if (!token || !account.user) throw new CloudError('请先登录', 401);
      return request('/v1/diagnostics', { data }, 'POST', {}, signal, 12000);
    },
    async close() { clearInterval(timer); syncController?.abort(); await commands; if (syncPromise) await syncPromise; if (heartbeatRunning) await beatPromise; await stop().catch(() => {}); if (desktopMeter) await finalizeDesktop().catch(() => {}); closed = true; files.clear(); editorFiles.clear(); management.clear(); }, _test: testOnlyAllowHttp ? { accept, request } : undefined };
}
module.exports = { createAccountBridge, CloudError };
