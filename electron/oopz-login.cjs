const crypto = require('node:crypto');
const hook = require('./oopz-login-hook.cjs');

const loginUrl = 'https://web.oopz.cn/#/login';
const gateway = url => { try { return new URL(url).origin === 'https://gateway.oopz.cn'; } catch { return false; } };
const officialPage = url => { try { return new URL(url).origin === 'https://web.oopz.cn'; } catch { return false; } };
const token = value => typeof value === 'string' && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value) && value.length < 16000;
function loginNotice(payload) {
  const code = payload?.code ?? payload?.errorCode;
  const detail = payload?.message ?? payload?.msg ?? payload?.errorMessage;
  let message = typeof detail === 'string' ? detail.replace(/[\r\n]/g, ' ').slice(0, 180) : '';
  if (/token|signature|private.key|bearer|-----|eyJ[A-Za-z0-9_-]{12}/i.test(message)) message = '';
  message = message.replace(/\b\d{5,}\b/g, '***');
  const suffix = (typeof code === 'number' || typeof code === 'string' && /^[\w-]{1,24}$/.test(code)) ? `（错误码 ${code}）` : '';
  return `OOPZ 登录未完成：${message || '请查看官方登录窗口中的验证码或安全验证提示'}${suffix}`;
}

function createCredentialCollector() {
  const auth = {};
  return {
    headers(headers = {}) {
      const value = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
      if (typeof value['oopz-person'] === 'string' && /^[\w-]{1,100}$/.test(value['oopz-person'])) auth.person_uid = value['oopz-person'];
      if (typeof value['oopz-device-id'] === 'string' && /^[\w-]{1,150}$/.test(value['oopz-device-id'])) auth.device_id = value['oopz-device-id'];
      if (token(value['oopz-signature'])) auth.jwt_token = value['oopz-signature'];
    },
    body(body) {
      if (typeof body?.deviceId === 'string' && /^[\w-]{1,150}$/.test(body.deviceId)) auth.device_id = body.deviceId;
    },
    response(payload) {
      if (payload?.status !== true) return false;
      const data = payload.data;
      if (typeof data?.uid === 'string' && /^[\w-]{1,100}$/.test(data.uid)) auth.person_uid = data.uid;
      if (token(data?.signature)) auth.jwt_token = data.signature;
      return true;
    },
    key(value) {
      if (typeof value !== 'string' || value.length > 16000) return;
      try {
        const normalized = value.replace(/\\n/g, '\n');
        if (crypto.createPrivateKey(normalized).asymmetricKeyType === 'rsa') auth.private_key = normalized;
      } catch {}
    },
    result() { return ['person_uid', 'device_id', 'jwt_token', 'private_key'].every(key => auth[key]) ? { ...auth } : null; },
  };
}

// Each login has a fresh, nonpersistent Chromium session. Only the Electron main
// process receives SDK credentials; the Studio renderer never sees them.
function createOopzLogin({ BrowserWindow, session, parent = () => undefined, icon, show = true, onWindow = () => {} }) {
  return async function loginWithCode({ botId, signal, onMessage = () => {} }) {
    if (signal?.aborted) throw new Error('已取消 OOPZ 验证码登录。');
    const isolated = session.fromPartition('fluent-oopz-' + crypto.randomUUID(), { cache: false });
    isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    isolated.setPermissionCheckHandler(() => false);
    const win = new BrowserWindow({ width: 1280, height: 900, minWidth: 1024, minHeight: 760,
      parent: parent(), show: false, autoHideMenuBar: true, backgroundColor: '#101214', icon,
      title: `OOPZ 验证码登录 · BOT ${botId === 'A' ? '01' : '02'}`,
      webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true },
    });
    onWindow(win);
    const contents = win.webContents, debug = contents.debugger, collector = createCredentialCollector();
    contents.on('page-title-updated', event => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event, url) => { if (!officialPage(url)) event.preventDefault(); });
    contents.on('will-redirect', (event, url) => { if (!officialPage(url)) event.preventDefault(); });
    isolated.on('will-download', event => event.preventDefault());
    return new Promise((resolve, reject) => {
      let done = false, polling = false, timer, deadline;
      const requests = new Map(), responses = new Set();
      function finish(error, credentials) {
        if (done) return;
        done = true; clearInterval(timer); clearTimeout(deadline); signal?.removeEventListener('abort', aborted);
        debug.removeListener('message', message); requests.clear(); responses.clear();
        try { if (debug.isAttached()) debug.detach(); } catch {}
        if (!win.isDestroyed()) win.destroy();
        void isolated.clearStorageData().catch(() => {});
        const owner = parent(); if (show && owner && !owner.isDestroyed()) owner.focus();
        if (error) reject(error); else resolve(credentials);
      }
      function aborted() { finish(new Error('已取消 OOPZ 验证码登录。')); }
      async function poll() {
        if (done || polling || contents.isDestroyed() || !officialPage(contents.getURL())) return;
        polling = true;
        try {
          const key = await debug.sendCommand('Runtime.evaluate', { expression: 'window.__oopz_captured_pem || null', returnByValue: true });
          collector.key(key.result?.value);
          const auth = collector.result();
          if (auth) finish(null, auth);
        } catch {} finally { polling = false; }
      }
      async function message(_event, method, data) {
        if (done) return;
        try {
          if (method === 'Network.requestWillBeSent' && gateway(data.request.url)) {
            if (requests.size > 256) requests.delete(requests.keys().next().value);
            requests.set(data.requestId, data.request.url);
            collector.headers(data.request.headers);
            if (new URL(data.request.url).pathname === '/client/v1/login/v2/login') {
              try { collector.body(JSON.parse(data.request.postData || '{}')); } catch {}
            }
          } else if (method === 'Network.requestWillBeSentExtraInfo' && requests.has(data.requestId)) {
            collector.headers(data.headers);
          } else if (method === 'Network.responseReceived' && gateway(data.response.url) &&
            new URL(data.response.url).pathname === '/client/v1/login/v2/login') {
            responses.add(data.requestId);
          } else if (method === 'Network.loadingFinished' && responses.delete(data.requestId)) {
            const body = await debug.sendCommand('Network.getResponseBody', { requestId: data.requestId });
            if (body.body.length < 131072) {
              const payload = JSON.parse(body.base64Encoded ? Buffer.from(body.body, 'base64').toString('utf8') : body.body);
              if (!collector.response(payload)) onMessage(loginNotice(payload));
              else onMessage('验证码已验证，正在读取 BOT 会话…');
            }
          }
          await poll();
        } catch { /* Official UI remains available for correcting codes and retrying. */ }
      }
      signal?.addEventListener('abort', aborted, { once: true });
      win.once('closed', () => finish(new Error('OOPZ 登录窗口已关闭，尚未完成验证码登录。')));
      contents.on('did-fail-load', (_event, code, _description, _url, mainFrame) => {
        if (mainFrame && code !== -3) finish(new Error(`无法加载 OOPZ 官方登录页，请检查网络后重试（网络错误 ${code}）。`));
      });
      contents.on('render-process-gone', () => finish(new Error('OOPZ 登录窗口意外关闭，请重新打开验证码登录。')));
      debug.on('message', message);
      deadline = setTimeout(() => finish(new Error('OOPZ 验证码登录已超时，请重新打开登录窗口。')), 10 * 60 * 1000);
      timer = setInterval(() => { void poll(); }, 500);
      void (async () => {
        try {
          await win.loadURL('about:blank');
          if (done) return;
          debug.attach('1.3');
          await debug.sendCommand('Page.enable');
          await debug.sendCommand('Network.enable');
          await debug.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: hook });
          if (done) return;
          if (show) { win.show(); win.focus(); }
          onMessage('请在 OOPZ 官方窗口输入手机号，获取短信验证码并登录。');
          await win.loadURL(loginUrl);
        } catch {
          finish(new Error('无法打开 OOPZ 验证码登录窗口，请检查网络并重新连接。'));
        }
      })();
    });
  };
}
module.exports = { createOopzLogin, createCredentialCollector, loginNotice };
