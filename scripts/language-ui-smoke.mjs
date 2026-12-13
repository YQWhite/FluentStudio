import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import { startServer } from '../server/index.mjs';
import { fluentI18n } from './i18n-plugin.mjs';
import { readCatalogs } from './i18n.mjs';
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-language-ui-'));
const shots = path.resolve('test-results/languages'); fs.mkdirSync(shots, { recursive: true });
const catalogs = readCatalogs(), errors = [];
let service, vite, browser;
try {
  service = await startServer({ port: 0, dataDir: directory, distDir: path.resolve('public') });
  await service.listenIn.command({ action: 'preferences', recognition: false });
  const proxy = { target: 'http://127.0.0.1:' + service.port, configure(instance) { instance.on('proxyReq', request => request.removeHeader('origin')); instance.on('proxyReqWs', request => request.removeHeader('origin')); } };
  vite = await createServer({ configFile: false, root: process.cwd(), logLevel: 'error', plugins: [fluentI18n(), react()],
    server: { host: '127.0.0.1', port: 0, hmr: false, proxy: { '/api': proxy, '/uploads': proxy, '/socket.io': { ...proxy, ws: true } } } });
  await vite.listen(); const origin = 'http://127.0.0.1:' + vite.httpServer.address().port;
  browser = await chromium.launch();
  for (const [system, expected] of [['en-GB', 'en-US'], ['zh-HK', 'zh-TW'], ['zh-CN', 'zh-CN'], ['ja-JP', 'ja-JP'], ['ko-KR', 'ko-KR'], ['ru-RU', 'ru-RU']]) {
    const context = await browser.newContext({ locale: system, viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin);
    await page.locator('[data-language-gate]').waitFor();
    assert.equal(await page.locator('html').getAttribute('lang'), expected);
    assert.equal(await page.locator('[data-language-selection]').inputValue(), 'system');
    await page.screenshot({ path: path.join(shots, expected + '-onboarding.png') });
    await page.locator('[data-language-confirm]').click();
    await page.getByRole('button', { name: catalogs[expected].messages['导播总览'], exact: true }).waitFor();
    await page.reload();
    await page.getByRole('button', { name: catalogs[expected].messages['连接与设置'], exact: true }).click();
    assert.equal(await page.locator('[data-language-gate]').count(), 0);
    await page.locator('.data-source-card').waitFor();
    await page.screenshot({ path: path.join(shots, expected + '-settings.png'), fullPage: true });
    if (expected === 'en-US') {
      await page.getByLabel(catalogs['en-US'].messages['界面显示语言'], { exact: true }).selectOption('ja-JP');
      await page.getByRole('button', { name: catalogs['ja-JP'].messages['连接与设置'], exact: true }).waitFor();
      await page.evaluate(() => localStorage.setItem('fluent.locale.confirmedVersion', '0.0.0'));
      await page.reload(); await page.locator('[data-language-gate]').waitFor();
      assert.equal(await page.locator('[data-language-selection]').inputValue(), 'ja-JP');
      await page.locator('[data-language-selection]').selectOption('ru-RU');
      await page.getByRole('heading', { name: catalogs['ru-RU'].messages['选择界面语言'], exact: true }).waitFor();
      await page.locator('[data-language-confirm]').click();
      await page.getByRole('button', { name: catalogs['ru-RU'].messages['导播总览'], exact: true }).waitFor();
    }
    await context.close();
  }
  const overlay = await browser.newPage({ locale: 'en-US' });
  await overlay.goto(origin + '/overlay');
  await overlay.locator('body').waitFor();
  assert.equal(await overlay.locator('[data-language-gate]').count(), 0);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, languages: Object.keys(catalogs), systemDefaults: true, rememberedChoice: true, updatePrompt: true, livePreview: true, settingsSwitch: true, jsonCardInSettings: true, overlayUnaffected: true, screenshots: shots }));
} finally {
  await browser?.close(); await vite?.close(); await service?.close();
  fs.rmSync(directory, { recursive: true, force: true });
}
