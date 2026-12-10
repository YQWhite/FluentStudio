import assert from 'node:assert/strict';
import fs from 'node:fs';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright';
import { createServer as createVite } from 'vite';
import WebSocket from 'ws';
import { startServer } from '../server/index.mjs';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-observer-hud-'));
const source = path.resolve('electron/observer-hud.cjs');
const entry = path.join(dataDir, 'entry.cjs');
let service, vite, desktop, hlae;
try {
  service = await startServer({ port: 0, dataDir, observerResourcesDir: path.resolve('observer-assets') });
  const api = `http://127.0.0.1:${service.port}`;
  vite = await createVite({ server: {
    port: 0, host: '127.0.0.1', hmr: false,
    proxy: { '/api': api, '/socket.io': { target: api, ws: true } },
  } });
  await vite.listen();
  const origin = `http://127.0.0.1:${vite.httpServer.address().port}`;
  fs.writeFileSync(entry, `
    const { app, BrowserWindow, screen } = require('electron');
    const { createObserverHud } = require(${JSON.stringify(source)});
    app.setPath('userData', ${JSON.stringify(path.join(dataDir, 'electron'))});
    app.on('window-all-closed', () => {});
    app.whenReady().then(() => {
      globalThis.allowed = true;
      globalThis.hud = createObserverHud({ BrowserWindow, screen, getOrigin: () => ${JSON.stringify(origin)}, isAllowed: () => globalThis.allowed });
      globalThis.hud.invoke('open');
      globalThis.hud.invoke('open');
    });
  `);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  desktop = await _electron.launch({ args: [entry], env });
  const page = await desktop.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.locator('.fo-program-hud').waitFor({ state: 'visible' });
  assert.equal(new URL(page.url()).pathname, '/observer-hud');
  assert.equal(await page.locator('.program-stage').evaluate((node) => getComputedStyle(node).pointerEvents), 'none');
  assert.equal(await page.locator('body').evaluate((node) => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)');
  assert.equal(await page.evaluate(() => window.desktop), undefined);
  assert.equal(await page.getByTestId('overlay-recording-hud').count(), 0);
  assert.deepEqual(await desktop.evaluate(({ BrowserWindow, screen }) => {
    const windows = BrowserWindow.getAllWindows();
    return [windows.length, windows[0].isAlwaysOnTop(), windows[0].isFocusable(), windows[0].getBounds(), screen.getPrimaryDisplay().bounds];
  }).then(([count, top, focusable, bounds, display]) => [count, top, focusable, JSON.stringify(bounds) === JSON.stringify(display)]), [1, true, false, true]);

  const record = (enabled) => fetch(`${api}/api/observer/hlae/recording-mode`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }),
  });
  assert.equal((await record(true)).status, 200);
  await page.getByTestId('overlay-recording-hud').waitFor({ state: 'visible' });
  await page.getByTestId('overlay-recording-menu').waitFor({ state: 'visible' });
  await page.getByTestId('overlay-action-toast').waitFor({ state: 'visible' });
  await page.getByTestId('overlay-action-toast').waitFor({ state: 'hidden', timeout: 6000 });
  assert.equal((await record(false)).status, 200);
  await page.getByTestId('overlay-recording-hud').waitFor({ state: 'hidden' });

  const suppression = page.getByTestId('observer-camera-suppression');
  await suppression.getByText('摄像机抑制已关闭').waitFor();
  const endpoint = service.getObserverAssets().script.match(/"ws:\/\/127\.0\.0\.1:[0-9]+\/observer-hlae\?token=[a-zA-Z0-9_-]+"/)[0];
  hlae = new WebSocket(JSON.parse(endpoint));
  await once(hlae, 'open');
  const strategy = await fetch(`${api}/api/observer/strategy`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ manualSuppressEnabled: true }),
  });
  assert.equal(strategy.status, 200);
  await suppression.getByText('摄像机抑制待触发').waitFor();
  const press = cameraEpoch => hlae.send(JSON.stringify({ type: 'manual_spec_press', data: { slot: 1, cameraEpoch } }));
  const progress = suppression.getByRole('progressbar', { name: '抑制剩余时间' });
  press(1);
  await suppression.getByText('摄像机抑制中').waitFor();
  await page.waitForFunction(() => {
    const value = Number(document.querySelector('[aria-label="抑制剩余时间"]')?.getAttribute('aria-valuenow'));
    return value > 0 && value < 550;
  });
  press(2);
  await page.waitForFunction(() => Number(document.querySelector('[aria-label="抑制剩余时间"]')?.getAttribute('aria-valuenow')) > 700);
  assert.equal(await progress.getAttribute('aria-valuemax'), '1000');
  await suppression.getByText('摄像机抑制待触发').waitFor();
  await progress.waitFor({ state: 'hidden' });

  await desktop.evaluate(() => { globalThis.allowed = false; });
  await page.waitForEvent('close', { timeout: 3000 });
  assert.equal(await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 0);
  assert.deepEqual(errors, []);
  console.log('Observer recorder window, transparent rendering, toast expiry, suppression countdown and permission revocation passed.');
} finally {
  hlae?.terminate();
  await desktop?.close();
  await vite?.close();
  await service?.close();
  assert.equal(path.dirname(dataDir), os.tmpdir());
  fs.rmSync(dataDir, { recursive: true, force: true });
}
