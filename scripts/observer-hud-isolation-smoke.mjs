import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright';
import { createServer as createVite } from 'vite';

async function leasePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

const root = path.resolve(import.meta.dirname, '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-hud-isolation-'));
let desktop, vite;
try {
  const port = await leasePort();
  const api = `http://127.0.0.1:${port}`;
  vite = await createVite({ root, logLevel: 'silent', server: {
    port: 0, host: '127.0.0.1', hmr: false,
    proxy: {
      '/api': { target: api, headers: { origin: api } },
      '/socket.io': { target: api, ws: true, headers: { origin: api } },
      '/uploads': api,
    },
  } });
  await vite.listen();
  const env = {
    ...process.env,
    FLUENT_PORT: String(port),
    FLUENT_INSTANCE_DIR: profile,
    FLUENT_DATA_DIR: path.join(profile, 'data'),
    FLUENT_DEV_URL: `http://127.0.0.1:${vite.httpServer.address().port}`,
  };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'FLUENT_EXTERNAL_SERVER', 'FLUENT_REPLAY', 'FLUENT_SMOKE']) delete env[key];
  desktop = await _electron.launch({ cwd: root, args: [root], env });
  const control = await desktop.firstWindow();
  // The source app runs without the production account service. Supply a
  // flagship account only to the control renderer so it exposes the real UI.
  await control.route('**/api/account', async route => {
    const response = await route.fetch();
    const account = await response.json();
    account.user = { id: 'hud-smoke', loginId: 'hud-smoke', email: 'test@example.invalid', nickname: 'HUD smoke', tier: 'flagship' };
    await route.fulfill({ response, json: account });
  });
  control.setDefaultTimeout(15000);
  const getPage = pathname => desktop.windows().find(page => new URL(page.url()).pathname === pathname);
  const state = () => control.evaluate(async () => {
    const { overlay, observerHud } = await window.desktop.invoke('state');
    return { overlay, observerHud };
  });
  const visibility = () => desktop.evaluate(({ BrowserWindow }) =>
    Object.fromEntries(BrowserWindow.getAllWindows().flatMap(window => {
      const url = window.webContents.getURL();
      return url ? [[new URL(url).pathname, window.isVisible()]] : [];
    }))
  );
  async function checkWindows(overlay, observerHud) {
    let current, visible;
    for (let attempt = 0; attempt < 100; attempt++) {
      current = await state();
      visible = await visibility();
      if (current.overlay === overlay && current.observerHud === observerHud &&
        (visible['/overlay'] ?? false) === overlay && (visible['/observer-hud'] ?? false) === observerHud) break;
      await new Promise(resolve => setTimeout(resolve, 75));
    }
    assert.deepEqual({ ...current, visibleOverlay: visible['/overlay'] ?? false, visibleObserver: visible['/observer-hud'] ?? false },
      { overlay, observerHud, visibleOverlay: overlay, visibleObserver: observerHud });
    if (overlay) {
      const main = getPage('/overlay');
      assert.ok(main);
      await main.locator('.overlay-stage .game-information').waitFor({ state: 'visible' });
      assert.equal(await main.getByTestId('overlay-recording-hud').count(), 0);
    }
    if (observerHud) {
      const observer = getPage('/observer-hud');
      assert.ok(observer);
      await observer.getByTestId('overlay-recording-hud').waitFor({ state: 'visible' });
      assert.equal(await observer.locator('.game-information').count(), 0);
    }
  }
  async function request(route, body) {
    const response = await fetch(api + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.ok(response.ok, `${route} returned ${response.status}`);
  }
  const overview = control.getByRole('button', { name: '导播总览', exact: true });
  const observerNav = control.getByRole('button', { name: 'AI 导播', exact: true });
  await overview.waitFor({ state: 'visible' });
  for (const prompt of ['hlae-setup-prompt', 'gsi-install-prompt']) {
    const dialog = control.getByTestId(prompt);
    await dialog.waitFor({ state: 'visible', timeout: 4000 }).catch(() => {});
    if (await dialog.isVisible()) await dialog.getByRole('button', { name: /稍后|关闭/ }).first().click();
  }
  const onboarding = control.getByRole('button', { name: '暂不开启', exact: true });
  await onboarding.click();
  await onboarding.waitFor({ state: 'hidden' });
  await request('/api/mode', { mode: 'demo' });
  await request('/api/observer/hlae/recording-mode', { enabled: true });
  await checkWindows(false, false);

  await control.getByRole('button', { name: '开启屏幕遮罩', exact: true }).click();
  await checkWindows(true, false);
  const stockMain = getPage('/overlay');
  await observerNav.click();
  await control.getByRole('button', { name: '开启观察 HUD', exact: true }).click();
  await control.getByRole('button', { name: '关闭观察 HUD', exact: true }).waitFor();
  await checkWindows(true, true);

  const firstObserver = getPage('/observer-hud');
  const observerClosed = firstObserver.waitForEvent('close');
  await control.getByRole('button', { name: '关闭观察 HUD', exact: true }).click();
  await observerClosed;
  await checkWindows(true, false);
  assert.equal(getPage('/overlay'), stockMain);

  await control.getByRole('button', { name: '开启观察 HUD', exact: true }).click();
  await checkWindows(true, true);
  const secondObserver = getPage('/observer-hud');
  await overview.click();
  await control.getByRole('button', { name: '关闭屏幕遮罩', exact: true }).click();
  await checkWindows(false, true);
  assert.equal(getPage('/observer-hud'), secondObserver);

  await observerNav.click();
  const finalClose = secondObserver.waitForEvent('close');
  await control.getByRole('button', { name: '关闭观察 HUD', exact: true }).click();
  await finalClose;
  await checkWindows(false, false);
  console.log('Actual Studio controls and Electron frames passed HUD isolation in both directions.');
} finally {
  await desktop?.close();
  await vite?.close();
  assert.equal(path.dirname(profile), os.tmpdir());
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
}
