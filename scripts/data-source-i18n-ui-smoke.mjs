import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import { startServer } from '../server/index.mjs';
import { fluentI18n } from './i18n-plugin.mjs';
import { readCatalogs } from './i18n.mjs';
import { createDesktopLanConsole } from '../electron/lan-console.cjs';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-source-i18n-ui-'));
const shots = path.resolve('test-results/data-source-i18n'); fs.mkdirSync(shots, { recursive: true });
let service, vite, browser, external, lan;
try {
  const fixture = JSON.parse(fs.readFileSync('public/examples/match-data.example.json', 'utf8'));
  fixture.players[0].name = '导播总览';
  external = http.createServer((request, response) => {
    if (request.url.startsWith('/match')) { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(fixture)); }
    else { response.setHeader('Content-Type', 'image/png'); response.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aP1cAAAAASUVORK5CYII=', 'base64')); }
  });
  external.listen(0, '127.0.0.1'); await once(external, 'listening');
  const remote = 'http://127.0.0.1:' + external.address().port;
  fixture.players.forEach(player => { player.avatar = remote + '/image.png'; });
  service = await startServer({ port: 0, dataDir: directory, distDir: path.resolve('public') });
  await service.listenIn.command({ action: 'preferences', recognition: false });
  const backend = 'http://127.0.0.1:' + service.port;
  const proxy = { target: backend, configure(instance) { instance.on('proxyReq', request => request.removeHeader('origin')); instance.on('proxyReqWs', request => request.removeHeader('origin')); } };
  const catalogs = readCatalogs(); catalogs['zh-CN'].messages['导播总览'] = '导播工作台 · 文案验证'; catalogs['zh-CN'].messages['副机击杀回放'] = '副机回放 · 文案验证';
  vite = await createServer({ configFile: false, root: process.cwd(), logLevel: 'error', plugins: [fluentI18n({ getCatalogs: () => catalogs }), react()],
    server: { host: '127.0.0.1', port: 0, hmr: false, proxy: { '/api': proxy, '/uploads': proxy, '/socket.io': { ...proxy, ws: true } } } });
  await vite.listen(); browser = await chromium.launch();
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1500, height: 1050 } }), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + vite.httpServer.address().port);
  await page.locator('[data-language-confirm]').click();
  await page.getByRole('button', { name: '导播工作台 · 文案验证' }).waitFor();
  await page.getByRole('button', { name: '副机回放 · 文案验证' }).waitFor();
  await page.getByRole('button', { name: catalogs['zh-CN'].messages['连接与设置'], exact: true }).click();
  const card = page.locator('.data-source-card'); await card.getByLabel('比赛 JSON 拉取地址').waitFor();
  await card.getByLabel('比赛 JSON 拉取地址').fill(remote + '/match?date={date}&id={matchId}');
  await card.getByLabel('拉取比赛 ID').fill('example-final-bo3');
  await card.getByRole('switch', { name: '比赛开始时暂停拉取' }).click();
  await card.getByRole('button', { name: '保存并立即拉取' }).click();
  await card.getByText('比赛数据已应用', { exact: true }).waitFor();
  const current = await (await fetch(backend + '/api/settings')).json();
  assert.equal(current.library.players.length, 12); assert.match(current.library.players[0].avatar, /^\/uploads\//);
  assert.equal(current.library.players[0].name, '导播总览');
  assert.equal(current.veto[0].map, 'Dust2'); assert.equal(current.broadcast.coaches.A.steamId, fixture.players[5].steamId);
  const gsiToken = fs.readFileSync(path.join(directory, 'gsi-token'), 'utf8').trim();
  const pushGsi = phase => fetch(backend + '/gsi', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ auth: { token: gsiToken }, provider: { appid: 730 }, map: { name: 'de_mirage', phase } }) });
  await pushGsi('live');
  await card.getByText('GSI 已标记比赛开始，数据拉取已暂停', { exact: true }).waitFor();
  assert.equal(service.dataSource.snapshot().paused, true);
  await pushGsi('warmup');
  assert.equal(service.dataSource.snapshot().paused, false);
  await card.screenshot({ path: path.join(shots, '01-data-source.png') });
  await page.screenshot({ path: path.join(shots, '02-language-navigation.png'), fullPage: true });
  await page.getByRole('button', { name: catalogs['zh-CN'].messages['自定义'], exact: true }).click();
  await page.locator(`[data-steamid="${fixture.players[0].steamId}"] strong`).getByText('导播总览', { exact: true }).waitFor();
  await page.locator(`[data-steamid="${fixture.players[0].steamId}"]`).click();
  await page.getByLabel('选手头像 JSON 链接').waitFor();
  assert.equal(await page.locator('.customization-identity strong').textContent(), '导播总览');
  lan = createDesktopLanConsole({ uiDir: path.resolve('dist/lan-console'), getService: () => service, getAccount: () => null });
  const address = lan.status().addresses[0]?.address;
  if (!address) throw new Error('No LAN address for mobile verification');
  const connection = await lan.start(address);
  const phone = await browser.newPage({ locale: 'zh-CN', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  phone.on('pageerror', error => errors.push(error.message));
  await phone.goto(connection.url); await phone.locator('[data-language-confirm]').click(); await phone.locator('input').fill(connection.code);
  await phone.getByRole('button', { name: /连接|配对/ }).click();
  await phone.getByRole('button', { name: '语音文字', exact: true }).click();
  await phone.getByRole('heading', { name: catalogs['zh-CN'].messages['让赛场里的声音，被听见。'] }).waitFor();
  await phone.screenshot({ path: path.join(shots, '03-mobile-i18n.png'), fullPage: true });
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, editedChineseLabels: true, playerDataUnchanged: true, externalJsonImport: true, directAvatarSaved: true, vetoOrder: true, coachBindings: true, mobile: true, screenshots: shots }));
} finally {
  await browser?.close(); await lan?.stop(); await vite?.close(); await service?.close();
  if (external) await new Promise(resolve => external.close(resolve));
  fs.rmSync(directory, { recursive: true, force: true });
}
