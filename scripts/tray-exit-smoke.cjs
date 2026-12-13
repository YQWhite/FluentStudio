// Run with development Electron. Exercises the real main process tray action,
// including both before-quit passes, using an isolated profile and free port.
const electron = require('electron');
const { app } = electron;
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const Module = require('node:module');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-tray-exit-'));
app.setPath('userData', profile);
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('start-hidden');
process.env.FLUENT_INSTANCE_DIR = profile;
process.env.FLUENT_DATA_DIR = path.join(profile, 'data');
delete process.env.FLUENT_EXTERNAL_SERVER;
delete process.env.FLUENT_DEV_URL;
let triggered = false, beforeQuit = 0, trayDestroyed = 0;
const errors = [];
const originalLoad = Module._load;
const Tray = new Proxy(electron.Tray, { construct(target, args) {
  const tray = Reflect.construct(target, args);
  const destroy = tray.destroy.bind(tray);
  tray.destroy = () => { trayDestroyed++; destroy(); };
  const setMenu = tray.setContextMenu.bind(tray);
  tray.setContextMenu = menu => {
    setMenu(menu);
    if (triggered) return;
    const quit = menu.items.find(item => item.label.startsWith('退出'));
    if (!quit) return;
    triggered = true;
    setTimeout(() => quit.click(), 250);
  };
  return tray;
} });
const adapted = { ...electron, Tray };
Module._load = function(request, parent, isMain) {
  return request === 'electron' ? adapted : originalLoad.call(this, request, parent, isMain);
};
function failed(error) {
  errors.push(String(error?.stack || error));
  console.error(JSON.stringify({ trayExit: false, beforeQuit, error: errors.at(-1) }));
  app.exit(1);
}
process.on('uncaughtException', failed);
process.on('unhandledRejection', failed);
app.on('before-quit', () => {
  beforeQuit++;
  if (beforeQuit === 1 && process.argv.includes('--late-notify')) queueMicrotask(() => {
    for (const win of electron.BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.emit('leave-full-screen');
  });
  if (beforeQuit === 1 && process.argv.includes('--repeat-quit')) queueMicrotask(() => app.quit());
});
app.on('will-quit', () => {
  const expected = process.argv.includes('--repeat-quit') ? 3 : 2;
  if (!triggered || beforeQuit !== expected || trayDestroyed !== 1 || errors.length) { failed(new Error('Unexpected quit lifecycle')); return; }
  console.log(JSON.stringify({ trayExit: true, beforeQuit, trayDestroyed, errors: 0, profileIsolated: true }));
});
const timeout = setTimeout(() => failed(new Error('Tray exit timed out')), 20000);
app.on('quit', () => clearTimeout(timeout));
app.whenReady().then(async () => {
  const probe = net.createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  process.env.FLUENT_PORT = String(probe.address().port);
  await new Promise(resolve => probe.close(resolve));
  require('../electron/main.cjs');
}).catch(failed);
