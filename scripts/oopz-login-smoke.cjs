// Run with Electron. Exercises the actual isolated login window and CDP bridge;
// all OOPZ responses are local fixtures unless --live-page is explicitly set.
const { app, BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { createOopzLogin } = require('../electron/oopz-login.cjs');
app.on('window-all-closed', () => {});
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-oopz-smoke-'));
app.setPath('userData', profile);
app.disableHardwareAcceleration();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function fixture(number) {
  const jwt = ['eyJhbGciOiJSUzI1NiJ9', Buffer.from(JSON.stringify({ sub: 'fixture-' + number })).toString('base64url'), 'fixture-signature'].join('.');
  return `<!doctype html><script>
    (async () => {
      if (typeof require !== 'undefined' || typeof window.desktop !== 'undefined') throw new Error('Native bridge leaked');
      await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},false,['sign','verify']);
      const request = () => fetch('https://gateway.oopz.cn/client/v1/login/v2/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({deviceId:'fixture-device-${number}'})});
      await request();
      await new Promise(resolve => setTimeout(resolve,150));
      const response = await request();
      await response.json();
      await fetch('https://gateway.oopz.cn/fixture-person',{headers:{'oopz-person':'fixture-${number}','oopz-device-id':'fixture-device-${number}','oopz-signature':${JSON.stringify(jwt)}}});
    })().catch(error => { document.title = 'Fixture failure: ' + error.message; });
  </script>`;
}

async function run() {
  await app.whenReady();
  const windows = [], notices = [];
  if (process.argv.includes('--live-page')) {
    const cancel = new AbortController();
    const login = createOopzLogin({ BrowserWindow, session, show: false, onWindow(win) {
      windows.push(win);
      const ready = async () => {
        if (win.webContents.getURL() !== 'https://web.oopz.cn/#/login') return;
        win.webContents.removeListener('dom-ready', ready);
        await delay(18000);
        const image = await win.webContents.capturePage();
        fs.writeFileSync(path.resolve('.local/oopz-electron-login.png'), image.toPNG());
        assert.equal(win.webContents.getURL(), 'https://web.oopz.cn/#/login');
        cancel.abort();
      };
      win.webContents.on('dom-ready', ready);
    } });
    await assert.rejects(login({ botId: 'A', signal: cancel.signal }), /取消/);
    assert.ok(windows.every(win => win.isDestroyed()));
    console.log(JSON.stringify({ officialLoginPageLoaded: true, smsNotRequested: true, windowCleanup: true }));
    return;
  }
  let number = 0;
  const login = createOopzLogin({ BrowserWindow, session, show: false, onWindow(win) {
    windows.push(win); const current = ++number; let attempts = 0;
    win.webContents.on('page-title-updated', (_event, title) => { if (title.startsWith('Fixture failure:')) console.error(title); });
    win.webContents.session.protocol.handle('https', request => {
      const url = new URL(request.url);
      const headers = { 'Access-Control-Allow-Origin': 'https://web.oopz.cn', 'Access-Control-Allow-Headers': 'content-type,oopz-person,oopz-device-id,oopz-signature' };
      if (url.origin === 'https://web.oopz.cn') return new Response(fixture(current), { headers: { 'Content-Type': 'text/html' } });
      if (request.method === 'OPTIONS') return new Response(null, { headers });
      if (url.pathname.endsWith('/login')) {
        const payload = ++attempts === 1 ? { status: false, message: '验证码错误，请重试', code: 'SMS_INVALID' }
          : { status: true, data: { uid: 'fixture-' + current } };
        return new Response(JSON.stringify(payload), { headers: { ...headers, 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { headers: { ...headers, 'Content-Type': 'application/json' } });
    });
  } });
  const [a, b] = await Promise.all(['A', 'B'].map(botId => login({ botId, onMessage: value => notices.push(value) })));
  assert.notEqual(a.person_uid, b.person_uid);
  assert.notEqual(a.private_key, b.private_key);
  assert.equal(a.device_id, 'fixture-device-1');
  assert.equal(b.device_id, 'fixture-device-2');
  assert.ok(notices.some(value => value.includes('SMS_INVALID')));
  assert.ok(!notices.some(value => value.includes('PRIVATE KEY') || value.includes('fixture-signature')));
  assert.ok(windows.every(win => win.isDestroyed()));
  const cancel = new AbortController();
  const cancelled = login({ botId: 'A', signal: cancel.signal });
  cancel.abort();
  await assert.rejects(cancelled, /取消/);
  assert.ok(windows.every(win => win.isDestroyed()));
  console.log(JSON.stringify({ dualIsolatedSessions: true, sdkKeyCapture: true, codeErrorAndRetry: true, cancellation: true, credentialsStayInMain: true }));
}
const timeout = setTimeout(() => { console.error('OOPZ login smoke timed out'); app.exit(1); }, 60000);
run().then(() => { clearTimeout(timeout); app.exit(0); }, error => { console.error(error.stack); clearTimeout(timeout); app.exit(1); });
