// One-time compatibility process. The only page is an empty document at
// Studio's former origin. No network content, preload or renderer IPC.
'use strict';
const { app, BrowserWindow, session, safeStorage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const profile = path.join(__dirname, 'profile');
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-background-networking');
const finish = code => app.exit(code);
async function preferences() {
  const origin = 'http://127.0.0.1:3199';
  session.defaultSession.protocol.handle('http', req => new Response(
    req.url === origin + '/' ? '<!doctype html><title>Fluent Studio</title>' : '',
    { headers: {'Content-Type':'text/html', 'Content-Security-Policy':"default-src 'none'"} }
  ));
  const win = new BrowserWindow({show:false,webPreferences:{
    sandbox:true,contextIsolation:true,nodeIntegration:false,devTools:false
  }});
  try {
    await win.loadURL(origin + '/');
    return await win.webContents.executeJavaScript('(' + function readStudioPreferences() {
      const value = {};
      const item = key => localStorage.getItem(key);
      try {
        const appearance = JSON.parse(item('fluent.client.appearance.v1'));
        if (appearance && typeof appearance === 'object') value.appearance = appearance;
      } catch {}
      const collapsed = item('clientdev.nav.collapsed');
      if (collapsed === 'true' || collapsed === 'false') value.sidebarCollapsed = collapsed === 'true';
      for (const id of ['tools','inspector']) {
        const mode = item('fluent-studio-tool-mode-' + id);
        if (['docked','floating','detached'].includes(mode)) (value.toolModes ||= {})[id] = mode;
      }
      const language = item('fluent.locale.selection');
      if (language) value.language = language;
      return value;
    }.toString() + ')()');
  } finally { win.destroy(); }
}
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  // The parent supplies only its own saved slots over inherited pipes.
  // Never put a session in a command line, file, renderer or diagnostic.
  if (process.stdin.isTTY || process.stdout.isTTY) return finish(1);
  const job = JSON.parse(fs.readFileSync(0,'utf8'));
  const result = {};
  if (job.preferences) result.preferences = await preferences();
  if (safeStorage.isEncryptionAvailable()) {
    const seal = require('./seal.node');
    for (const slot of ['studio','A','B']) {
      if (!job[slot]) continue;
      try {
        const record = JSON.parse(safeStorage.decryptString(Buffer.from(job[slot],'base64')));
        if (slot === 'studio') {
          if (typeof record.token === 'string' && record.token) result.studio = seal(JSON.stringify({token:record.token})).toString('base64');
        } else if (record.person_uid && record.jwt_token && record.device_id && record.private_key) {
          result[slot] = seal(JSON.stringify(record)).toString('base64');
        }
      } catch {}
    }
  }
  fs.writeFileSync(1, JSON.stringify(result));
  finish(0);
}).catch(() => finish(1));
