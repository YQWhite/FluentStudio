import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { startServer } from '../server/index.mjs';
import { createDesktopLanConsole } from '../electron/lan-console.cjs';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-recognition-ui-'));
const shots = path.resolve('test-results/recognition-download'); fs.mkdirSync(shots, { recursive: true });
let service, vite, browser, lan;
try {
  service = await startServer({ port: 0, dataDir: directory, distDir: path.resolve('public') });
  let fixture = { ...service.listenIn.state(), preferences: { recognition: true, label: 'DURING HALFTIME' }, recognition: {
    phase: 'downloading', progress: .4, component: '语音识别模型', downloadedBytes: 14448539, totalBytes: 36121347, error: '',
  } };
  const write = () => { fixture = { ...fixture, recognition: { ...fixture.recognition, phase: 'downloading', progress: 0, downloadedBytes: 0, error: '' } }; return fixture; };
  const root = 'http://127.0.0.1:' + service.port;
  const proxy = { target: root, configure(instance) { instance.on('proxyReq', req => req.removeHeader('origin')); instance.on('proxyReqWs', req => req.removeHeader('origin')); } };
  vite = await createServer({ logLevel: 'error', server: { port: 0, host: '127.0.0.1', hmr: false,
    proxy: { '/api': proxy, '/socket.io': { ...proxy, ws: true } } } });
  await vite.listen();
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1500, height: 1100 } }), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/listenin', route => route.fulfill({ json: route.request().method() === 'POST' ? write() : fixture }));
  await page.goto('http://127.0.0.1:' + vite.httpServer.address().port);
  await page.getByRole('button', { name: '局内语音与文字' }).click();
  const progress = page.getByRole('progressbar', { name: '语音识别组件下载进度' });
  await progress.waitFor(); assert.equal(await progress.getAttribute('aria-valuenow'), '40');
  await page.getByText('14.4 / 36.1 MB', { exact: true }).waitFor();
  await page.screenshot({ path: path.join(shots, '01-downloading.png'), fullPage: true });
  fixture.recognition = { ...fixture.recognition, phase: 'verifying', progress: 1, downloadedBytes: 36121347 };
  await page.getByText('正在校验语音识别模型', { exact: true }).waitFor();
  fixture.recognition = { ...fixture.recognition, phase: 'error', error: '测试：下载中断', progress: 0 };
  await page.getByText('测试：下载中断', { exact: true }).waitFor();
  await page.getByRole('button', { name: '重新下载 / 重试' }).click();
  await page.getByText('正在下载语音识别模型', { exact: true }).waitFor();
  fixture.recognition = { ...fixture.recognition, phase: 'ready', progress: 1 };
  await page.getByText('语音识别模型已就绪', { exact: true }).waitFor();
  assert.equal(await progress.getAttribute('aria-valuenow'), '100');
  await page.screenshot({ path: path.join(shots, '02-ready.png'), fullPage: true });
  lan = createDesktopLanConsole({ uiDir: path.resolve('dist/lan-console'), getService: () => ({ ...service,
    listenIn: { ...service.listenIn, state: () => fixture, command: async () => write() } }), getAccount: () => null });
  const address = lan.status().addresses[0]?.address;
  if (address) {
    fixture.recognition = { ...fixture.recognition, phase: 'downloading', progress: .65, downloadedBytes: 23478876 };
    const connection = await lan.start(address);
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    phone.on('pageerror', error => errors.push(error.message));
    await phone.goto(connection.url);
    await phone.locator('input').fill(connection.code); await phone.getByRole('button', { name: /连接|配对/ }).click();
    await phone.getByRole('button', { name: '语音文字', exact: true }).click();
    const mobileProgress = phone.getByRole('progressbar', { name: '语音识别组件下载进度' });
    await mobileProgress.waitFor(); assert.equal(await mobileProgress.getAttribute('aria-valuenow'), '65');
    assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await phone.screenshot({ path: path.join(shots, '03-mobile-downloading.png'), fullPage: true });
    fixture.recognition = { ...fixture.recognition, phase: 'ready', progress: 1 };
    await phone.getByText('语音识别模型已就绪', { exact: true }).waitFor();
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, desktop: true, mobile: !!address, downloadBytes: true, verificationPhase: true, retry: true, readyState: true, screenshots: shots }));
} finally {
  await browser?.close(); await lan?.stop(); await vite?.close(); await service?.close();
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
}
