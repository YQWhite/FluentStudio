import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createServer as createViteServer } from 'vite';
import { chromium } from 'playwright';
import { startServer } from '../server/index.mjs';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-canvas-entry-'));
let service, vite, browser;
const errors = [];
try {
  service = await startServer({ port: 0, dataDir });
  const target = `http://127.0.0.1:${service.port}`;
  const request = async (route, body, method = body === undefined ? 'GET' : 'POST') => {
    const response = await fetch(target + route, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    assert.equal(response.status, 200, await response.clone().text()); return response.json();
  };
  await request('/api/mode', { mode: 'demo' });
  const proxy = { target, configure(instance) { instance.on('proxyReq', req => req.removeHeader('origin')); instance.on('proxyReqWs', req => req.removeHeader('origin')); } };
  vite = await createViteServer({ server: { port: 0, host: '127.0.0.1', strictPort: false, hmr: false, proxy: { '/api': proxy, '/uploads': proxy, '/gsi': proxy, '/socket.io': { ...proxy, ws: true } } } });
  await vite.listen();
  const base = `http://127.0.0.1:${vite.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => dialog.accept());
  await page.goto(base);
  if (await page.locator('[data-language-gate]').count()) {
    await page.locator('[data-language-gate] button').nth(4).click();
    await page.locator('[data-language-gate] button').last().click();
    await page.locator('[data-language-gate]').waitFor({ state: 'detached' });
  }
  for (let step = 0; step < 5; step++) {
    const welcome = page.locator('.client-welcome-backdrop');
    if (await welcome.count()) {
      const text = await welcome.innerText();
      const action = /工作台，焕然一新/.test(text) ? '继续' : /圣诞快乐/.test(text) ? '收下祝福' : '暂时跳过';
      await welcome.getByRole('button', { name: action, exact: true }).click();
      await welcome.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
      continue;
    }
    const listenInWelcome = page.locator('dialog.li-modal');
    if (await listenInWelcome.count()) {
      await listenInWelcome.getByRole('button', { name: '使用手动剪选' }).click();
      await listenInWelcome.waitFor({ state: 'detached' });
      continue;
    }
    break;
  }
  const listenInWelcome = page.locator('dialog.li-modal');
  if (await listenInWelcome.waitFor({ state: 'visible', timeout: 5000 }).then(() => true).catch(() => false)) {
    await listenInWelcome.getByRole('button', { name: '使用手动剪选' }).click();
    await listenInWelcome.waitFor({ state: 'detached' });
  }
  await page.getByRole('button', { name: /画布编辑/ }).click();
  await page.locator('.canvas-editor').waitFor();
  await page.frameLocator('iframe[title="画布实时预览"]').locator('[data-ui-node="scoreboard"]').waitFor();

  // The toolbar sits at y=0, where the main window title bar used to intercept clicks.
  await page.getByRole('button', { name: 'UI 方案', exact: true }).click();
  await page.locator('.canvas-schemes-drawer').waitFor();
  await page.getByRole('button', { name: 'UI 方案', exact: true }).click();
  await page.locator('.canvas-schemes-drawer').waitFor({ state: 'detached' });

  await page.getByRole('tab', { name: '图层', exact: true }).click();
  const search = page.getByRole('textbox', { name: '搜索图层' });
  await search.fill('scoreboard');
  await page.locator('[data-layer-id="scoreboard"] .canvas-layer-name').click();
  await search.fill('');
  await page.getByRole('tab', { name: '属性', exact: true }).click();
  await page.getByRole('spinbutton', { name: '相对父层 X 百分比' }).fill('11');
  await page.getByRole('button', { name: '保存 UI', exact: true }).click();
  await page.getByText('画布布局已保存，所有输出同步生效。').waitFor();
  assert.equal((await request('/api/settings')).canvas.nodes.scoreboard.x, 0.11);
  await page.getByRole('button', { name: '关闭画布编辑器', exact: true }).click();
  await page.locator('.canvas-editor').waitFor({ state: 'detached' });
  await page.locator('.overview-grid').waitFor();
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, toolbarClickable: true, savedPosition: 0.11, errors }, null, 2));
} finally {
  await browser?.close(); await vite?.close(); await service?.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
