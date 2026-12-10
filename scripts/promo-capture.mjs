import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { createServer as createViteServer } from 'vite';
import { chromium } from 'playwright';
import { startServer } from '../server/index.mjs';

// Only ephemeral settings and fixture identities are used. No desktop capture,
// installed application, real account, game configuration or production service.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.resolve(root, '..', '宣传片', '素材');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-promo-'));
fs.mkdirSync(output, { recursive: true });
const errors = [], shots = [];
let service, vite, browser, recording;
let debuggingPage;
const promoAccount = {
  development: true, cloudConfigured: true, usageEnabled: true,
  user: { id: 'promo-fixture', loginId: 'studio_demo', email: 'demo@example.test', nickname: 'FLUENT CREW', tier: 'flagship' },
  usage: { allowed: true, unlimited: true, remainingSeconds: null, totalSeconds: null, sessionUsedSeconds: 0 },
  policy: {},
};
const names = ['Aster', 'Rook', 'Nova', 'Echo', 'Sable', 'Orion', 'Vex', 'Flux', 'Cipher', 'Drift'];
const ids = names.map((_, index) => String(76561198000000101n + BigInt(index)));

// 素材目录保留 SVG，临时 uploads 副本供本次预览服务通过返回的 URL 读取。
function saveVector(name, svg) {
  const assets = path.join(output, '演示素材'); fs.mkdirSync(assets, { recursive: true });
  fs.writeFileSync(path.join(assets, name), svg);
  const upload = path.join(temporary, 'uploads'); fs.mkdirSync(upload, { recursive: true });
  fs.writeFileSync(path.join(upload, name), svg);
  return '/uploads/' + name;
}
function teamMark(label, color) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><path fill="${color}" d="M100 6 183 54v92l-83 48-83-48V54z"/><path fill="#101820" d="m100 28 64 37v70l-64 37-64-37V65z"/><path fill="${color}" d="m100 49 42 91h-25l-17-39-17 39H58z"/><text x="100" y="161" fill="${color}" font-family="Arial" font-size="13" text-anchor="middle" letter-spacing="4">${label}</text></svg>`;
}
function avatar(initial, color) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240"><defs><radialGradient id="g"><stop stop-color="${color}" stop-opacity=".42"/><stop offset="1" stop-color="#101a22"/></radialGradient></defs><rect width="240" height="240" rx="22" fill="url(#g)"/><path d="m22 170 38-100 61-45 61 45 36 100-98 51z" fill="none" stroke="${color}" stroke-opacity=".24" stroke-width="2"/><circle cx="120" cy="100" r="45" fill="#d2d9dd"/><path d="M36 240v-44c0-34 34-58 84-58s84 24 84 58v44" fill="${color}"/><path d="m94 143 26 31 26-31" fill="#121c25"/><text x="120" y="220" text-anchor="middle" fill="#101820" font-family="Arial" font-size="34" font-weight="700">${initial}</text></svg>`;
}
function portrait(label, color) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 560"><defs><linearGradient id="j" x2="1" y2="1"><stop stop-color="${color}"/><stop offset="1" stop-color="#192c3b"/></linearGradient></defs><path fill="#c6d1d6" d="M144 80c0-70 112-70 112 0v61c0 65-112 65-112 0z"/><path fill="#19232e" d="M140 93V65c0-76 123-77 121 6v22l-24-28-63-6z"/><path fill="url(#j)" d="m147 177 53 28 53-28 89 48 45 278-77 14-23-164 6 207H107l6-207-23 164-77-14 45-278z"/><path fill="#101923" d="m146 179 54 26 54-26-26 58h-56z"/><path d="M82 245h49m138 0h49M103 324h194" stroke="${color}" stroke-width="5" opacity=".4"/><text x="200" y="304" text-anchor="middle" fill="#e6f5fa" font-family="Arial" font-size="36" font-weight="700" letter-spacing="4">${label}</text><text x="200" y="342" text-anchor="middle" fill="#d1f3ff" font-family="Arial" font-size="14" letter-spacing="6">ESPORTS</text></svg>`;
}

try {
  service = await startServer({ port: 0, dataDir: temporary });
  const target = `http://127.0.0.1:${service.port}`;
  const call = async (route, body, method = body === undefined ? 'GET' : 'POST') => {
    const result = await fetch(target + route, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    assert.equal(result.status, 200, await result.clone().text()); return result.json();
  };
  const logos = [saveVector('azure.svg', teamMark('AZURE', '#8ddcff')), saveVector('vertex.svg', teamMark('VERTEX', '#e5f86b'))];
  const players = names.map((name, index) => ({ steamId: ids[index], name, realName: '', country: '', cameraUrl: '', avatar: saveVector(`avatar-${index}.svg`, avatar(name[0], index < 5 ? '#8ddcff' : '#e5f86b')), portrait: index === 1 ? saveVector('portrait-rook.svg', portrait('AZURE', '#8ddcff')) : '' }));
  const libraryTeams = ['AZURE ESPORTS', 'VERTEX GAMING'].map((name, index) => ({ id: 'team-promo-' + index, name, short: index ? 'VTX' : 'AZR', logo: logos[index], color: index ? '#e5f86b' : '#8ddcff', roster: ids.slice(index * 5, index * 5 + 5) }));
  const overrides = Object.fromEntries(players.flatMap((player, index) => [[player.steamId, { name: player.name, avatar: player.avatar }], ['demo-' + index, { name: player.name, avatar: player.avatar }]]));
  await call('/api/settings', {
    event: 'FLUENT INVITATIONAL', stage: 'GRAND FINAL · BEST OF 3', mapScoreSync: false,
    teams: { A: { ...libraryTeams[0], side: 'CT', series: 1 }, B: { ...libraryTeams[1], side: 'T', series: 0 } },
    library: { players, teams: libraryTeams }, players: overrides,
    veto: [{ map: 'Ancient', picker: 'AZURE PICK', score: '13 : 9', state: 'complete' }, { map: 'Mirage', picker: 'VERTEX PICK', score: '', state: 'live' }, { map: 'Nuke', picker: 'DECIDER', score: '', state: 'next' }],
    broadcast: { brandText: 'FLUENT\nSTUDIO', location: 'FLUENT INVITATIONAL', motion: 'reduced', coaches: { A: { name: 'AZURE COACH', avatar: '' }, B: { name: 'VERTEX COACH', avatar: '' } } },
    canvas: { version: 1, nodes: {}, elements: [], groups: [] },
  }, 'PATCH');
  await call('/api/mode', { mode: 'demo' });
  const proxy = { target, configure(instance) { instance.on('proxyReq', (request) => request.removeHeader('origin')); instance.on('proxyReqWs', (request) => request.removeHeader('origin')); } };
  vite = await createViteServer({ root, server: { host: '127.0.0.1', port: 0, hmr: false, proxy: { '/api': proxy, '/uploads': proxy, '/gsi': proxy, '/socket.io': { ...proxy, ws: true } } } });
  await vite.listen(); const base = `http://127.0.0.1:${vite.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true });
  // 截图和录制使用独立的浏览器上下文，每个上下文都要在创建首个页面前接入演示账号。
  async function prepare(context) {
    await context.route('**/api/account', (route) => route.fulfill({ json: promoAccount }));
    context.on('page', (page) => { page.on('pageerror', (error) => errors.push(error.message)); page.on('dialog', (dialog) => dialog.accept()); });
  }
  if (!process.argv.includes('--hud-only')) {
  const context = await browser.newContext({ viewport: { width: 1480, height: 1000 }, deviceScaleFactor: 1, locale: 'zh-CN', colorScheme: 'dark' });
  await prepare(context); const page = await context.newPage(); debuggingPage = page; await page.goto(base);
  async function settle() { await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(800); }
  async function capture(filename, description) {
    await settle(); await page.mouse.move(4, 4); const filenamePath = path.join(output, filename);
    await page.screenshot({ path: filenamePath }); const viewport = page.viewportSize();
    shots.push({ filename, description, ...viewport }); console.log('SHOT_READY ' + filenamePath);
  }
  await page.locator('.monitor-screen iframe').waitFor();
  await page.frameLocator('.monitor-screen iframe').locator('.scoreboard').waitFor();
  await capture('ui-overview.png', '真实导播总览，演示账号与虚构赛事，1480×1000');
  await page.locator('.sidebar nav').getByRole('button', { name: /比赛准备/ }).click();
  await page.locator('.match-preparation').waitFor();
  await capture('ui-match.png', '赛制与队伍设置，虚构 Azure / Vertex 队伍');
  await page.locator('.sidebar nav').getByRole('button', { name: /^自定义/ }).click();
  await page.locator('.customization-page').waitFor();
  await page.locator(`.customization-player[data-steamid="${ids[1]}"]`).click();
  await page.locator('.customization-uploads').waitFor();
  await capture('ui-assets.png', 'SteamID64 选手素材档案，虚构 Rook 头像与立绘');
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(base + '/preview'); await page.locator('.scoreboard').waitFor();
  await capture('ui-hud.png', '1920×1080 实际节目 HUD 与内置 Mirage 预览背景');
  await page.goto(base); await page.locator('.sidebar nav').getByRole('button', { name: /画布编辑/ }).click();
  await page.locator('.canvas-editor').waitFor();
  const preview = page.frameLocator('iframe[title="画布实时预览"]');
  await preview.locator('[data-ui-node="focus.name"]').waitFor();
  async function choose(id) { const search = page.getByRole('textbox', { name: '搜索图层' }); await search.fill(id); await page.locator(`[data-layer-id="${id}"] .canvas-layer-name`).click(); await search.fill(''); }
  await choose('focus.name');
  await capture('ui-canvas.png', '1920×1080 原生画布编辑器，观战选手名称选中及图层检查器');
  console.log('SCREENSHOTS_READY ' + output);

  if (!process.argv.includes('--no-video')) {
    const videoDir = path.join(output, '录制原始文件'); fs.mkdirSync(videoDir, { recursive: true });
    recording = await browser.newContext({ viewport: { width: 1920, height: 1080 }, locale: 'zh-CN', recordVideo: { dir: videoDir, size: { width: 1920, height: 1080 } } });
    await prepare(recording); const motion = await recording.newPage();
    await motion.goto(base); await motion.locator('.sidebar nav').getByRole('button', { name: /画布编辑/ }).click();
    await motion.locator('.canvas-editor').waitFor();
    const motionPreview = motion.frameLocator('iframe[title="画布实时预览"]');
    await motionPreview.locator('[data-ui-node="focus.name"]').waitFor();
    const search = motion.getByRole('textbox', { name: '搜索图层' }); await search.fill('focus.name');
    await motion.locator('[data-layer-id="focus.name"] .canvas-layer-name').click(); await search.fill('');
    await motion.waitForTimeout(450);
    const clipStart = await motion.evaluate(() => performance.now() / 1000);
    await motion.getByRole('checkbox', { name: '吸附', exact: true }).uncheck();
    let box = await motionPreview.locator('[data-ui-node="focus.name"]').boundingBox();
    await motion.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 });
    await motion.waitForTimeout(500); await motion.mouse.down();
    await motion.mouse.move(box.x + box.width / 2 + 140, box.y + box.height / 2 - 45, { steps: 35 });
    await motion.waitForTimeout(650); await motion.mouse.up(); await motion.waitForTimeout(650);
    await motion.getByRole('button', { name: '撤销', exact: true }).click(); await motion.waitForTimeout(550);
    await motion.getByRole('spinbutton', { name: '元素缩放百分比' }).fill('135');
    await motion.getByRole('spinbutton', { name: '元素缩放百分比' }).blur(); await motion.waitForTimeout(850);
    await motion.getByRole('spinbutton', { name: '元素缩放百分比' }).fill('100');
    await motion.getByRole('spinbutton', { name: '元素缩放百分比' }).blur();
    const elapsed = await motion.evaluate(() => performance.now() / 1000) - clipStart;
    await motion.waitForTimeout(Math.max(0, 8.3 - elapsed) * 1000);
    const rawPath = await motion.video().path();
    await recording.close(); recording = null;
    const destination = path.join(output, 'canvasrecording.webm');
    // Video recording begins slightly before navigation; retain 8 seconds from
    // the settled interactive canvas. The raw file remains available too.
    const result = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(Math.max(0, clipStart)), '-i', rawPath, '-t', '8', '-an', '-c:v', 'libvpx-vp9', '-crf', '25', '-b:v', '0', '-pix_fmt', 'yuv420p', destination], { windowsHide: true, encoding: 'utf8' });
    if (result.status !== 0) throw new Error('宣传素材转码失败: ' + (result.error?.message || result.stderr));
    shots.push({ filename: 'canvasrecording.webm', description: '约 8 秒画布拖动、撤销与缩放操作，1920×1080', width: 1920, height: 1080, seconds: 8 });
    console.log('VIDEO_READY ' + destination);
  }
  await context.close();
  }

  if (!process.argv.includes('--no-video')) {
    const videoDir = path.join(output, '录制原始文件'); fs.mkdirSync(videoDir, { recursive: true });
    await call('/api/demo', { scenario: 'motion' });
    recording = await browser.newContext({ viewport: { width: 1920, height: 1080 }, locale: 'zh-CN', recordVideo: { dir: videoDir, size: { width: 1920, height: 1080 } } });
    await prepare(recording); const hud = await recording.newPage(); debuggingPage = hud;
    await hud.goto(base + '/preview'); await hud.locator('.scoreboard').waitFor();
    await hud.locator('.roster-row, .player-row').first().waitFor();
    await hud.locator('.radar-module canvas').first().waitFor();
    await hud.evaluate(() => document.fonts.ready); await hud.waitForTimeout(600);
    await call('/api/demo', { scenario: 'motion' });
    await hud.mouse.move(1900, 20);
    const clipStart = await hud.evaluate(() => performance.now() / 1000);
    await hud.waitForTimeout(7300);
    const rawPath = await hud.video().path();
    await recording.close(); recording = null;
    const destination = path.join(output, 'hud-motion.webm');
    const result = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(Math.max(0, clipStart)), '-i', rawPath, '-t', '7', '-an', '-c:v', 'libvpx-vp9', '-crf', '24', '-b:v', '0', '-pix_fmt', 'yuv420p', destination], { windowsHide: true, encoding: 'utf8' });
    if (result.status !== 0) throw new Error('HUD 宣传素材转码失败: ' + (result.error?.message || result.stderr));
    shots.push({ filename: 'hud-motion.webm', description: '7 秒实际 HUD、雷达移动、弹药与生命值变化，1920×1080', width: 1920, height: 1080, seconds: 7 });
    console.log('VIDEO_READY ' + destination);
  }
  assert.deepEqual(errors, []);
  const metadataPath = path.join(output, 'capture-metadata.json');
  const previous = fs.existsSync(metadataPath) ? JSON.parse(fs.readFileSync(metadataPath, 'utf8')) : {};
  const combinedShots = [...(previous.shots || []).filter((shot) => !shots.some((next) => next.filename === shot.filename)), ...shots];
  fs.writeFileSync(metadataPath, JSON.stringify({ capturedAt: new Date().toISOString(), product: 'Fluent Studio', version: JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version, fixture: true, notes: '真实应用渲染；虚构队伍、昵称、账号和素材；随机端口、临时配置；未连接真实账号、游戏或桌面。', shots: combinedShots, errors }, null, 2));
  console.log(JSON.stringify({ passed: true, output, shots, errors }, null, 2));
} catch (error) {
  if (debuggingPage && !debuggingPage.isClosed()) {
    await debuggingPage.screenshot({ path: path.join(output, 'capture-debug.png') }).catch(() => {});
    console.error(JSON.stringify({ errors, frames: debuggingPage.frames().map((frame) => frame.url()) }));
  }
  throw error;
} finally {
  await recording?.close(); await browser?.close(); await vite?.close(); await service?.close();
  assert.equal(path.dirname(temporary), os.tmpdir());
  fs.rmSync(temporary, { recursive: true, force: true });
}
