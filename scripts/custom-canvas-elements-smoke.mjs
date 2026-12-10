import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createServer as createViteServer } from 'vite';
import { chromium } from 'playwright';
import { startServer } from '../server/index.mjs';
import { createCanvasElement, canvasFontFaceName } from '../shared/canvas-elements.mjs';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-custom-canvas-'));
let service, vite, browser;
const errors = [];
try {
  service = await startServer({ port: 0, dataDir: directory });
  const target = `http://127.0.0.1:${service.port}`;
  async function request(route, body, method = body === undefined ? 'GET' : 'POST') {
    const response = await fetch(target + route, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { response, data: await response.json() };
  }
  const fontBytes = fs.readFileSync(path.resolve('public/assets/fonts/Oswald-Medium.ttf'));
  const fontUpload = await request('/api/fonts', { dataUrl: 'data:font/ttf;base64,' + fontBytes.toString('base64'), name: 'Oswald-Medium.ttf' });
  assert.equal(fontUpload.response.status, 200, JSON.stringify(fontUpload.data));
  assert.match(fontUpload.data.path, /^\/uploads\/[a-f0-9]{24,64}\.ttf$/);
  const uploadedFont = fontUpload.data.path, uploadedFamily = canvasFontFaceName(uploadedFont);
  const elements = [
    createCanvasElement('text', { id: 'custom_smoke_text', text: '<b>Literal text</b>\nSecond line', width: 430, height: 150, fontFamily: 'Georgia', fontSize: 37, fontWeight: 700, italic: true, underline: true, color: '#12ab34', align: 'right', lineHeight: 1.8, letterSpacing: 2, padding: 9, background: '#112233' }),
    createCanvasElement('gsi', { id: 'custom_smoke_health', gsiPath: 'player.state.health', prefix: 'HP ', suffix: ' / 100', defaultText: 'waiting' }),
    createCanvasElement('gsi', { id: 'custom_smoke_steam', gsiPath: 'allplayers["76561198000000001"].state.health', prefix: 'STEAM ' }),
    createCanvasElement('gsi', { id: 'custom_smoke_missing', gsiPath: 'player.unavailable', defaultText: '(missing)' }),
    createCanvasElement('gsi', { id: 'custom_smoke_json', gsiPath: 'map.team_ct' }),
    createCanvasElement('image', { id: 'custom_smoke_image', asset: '/assets/marks/fluent-tight.svg', width: 140, height: 110, objectFit: 'cover' }),
    createCanvasElement('text', { id: 'custom_smoke_font', text: 'Uploaded Font 0123', fontFamily: 'custom', fontAsset: uploadedFont, fontSize: 36 }),
  ];
  const canvas = { version: 1, elements, groups: [], nodes: Object.fromEntries(elements.map((element, index) => [element.id, { x: 0.08 + (index % 2) * 0.5, y: 0.08 + Math.floor(index / 2) * 0.26, z: 80 + index }])) };
  canvas.nodes['scoreboard.event'] = { typography: { fontFamily: 'custom', fontAsset: uploadedFont, fontSize: 26 } };
  const configured = await request('/api/settings', { canvas }, 'PATCH');
  assert.equal(configured.response.status, 200, JSON.stringify(configured.data));
  assert.equal(configured.data.canvas.elements.length, elements.length);
  const proxy = { target, configure(instance) { instance.on('proxyReq', (req) => req.removeHeader('origin')); instance.on('proxyReqWs', (req) => req.removeHeader('origin')); } };
  vite = await createViteServer({ server: { port: 0, host: '127.0.0.1', strictPort: false, hmr: false, proxy: { '/api': proxy, '/uploads': proxy, '/gsi': proxy, '/socket.io': { ...proxy, ws: true } } } });
  await vite.listen();
  const base = `http://127.0.0.1:${vite.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(base + '/overlay');
  const element = (id) => page.locator(`[data-ui-node="custom_smoke_${id}"]`);
  await element('text').waitFor();
  assert.equal(await element('text').textContent(), '<b>Literal text</b>\nSecond line');
  assert.equal(await element('text').locator('b').count(), 0, 'Literal text must never be parsed as HTML');
  assert.equal(await element('missing').textContent(), '(missing)');
  assert.equal(await element('health').textContent(), 'HP waiting / 100');
  const style = await element('text').evaluate((node) => {
    const css = getComputedStyle(node);
    return { family: css.fontFamily, size: css.fontSize, weight: css.fontWeight, italic: css.fontStyle, underline: css.textDecorationLine, color: css.color, align: css.textAlign, lineHeight: css.lineHeight, spacing: css.letterSpacing, padding: css.padding, width: css.width, height: css.height };
  });
  assert.match(style.family, /Georgia/); assert.equal(style.size, '37px'); assert.equal(style.weight, '700'); assert.equal(style.italic, 'italic'); assert.match(style.underline, /underline/);
  assert.equal(style.color, 'rgb(18, 171, 52)'); assert.equal(style.align, 'right'); assert.ok(Math.abs(parseFloat(style.lineHeight) - 66.6) < 0.1); assert.equal(style.spacing, '2px'); assert.equal(style.padding, '9px');
  assert.equal(style.width, '430px'); assert.equal(style.height, '150px');
  await element('image').locator('img').evaluate((image) => image.decode());
  assert.equal(await element('image').locator('img').evaluate((image) => getComputedStyle(image).objectFit), 'cover');
  await page.waitForFunction((family) => [...document.fonts].some((face) => face.family === family && face.status === 'loaded'), uploadedFamily);
  assert.ok((await element('font').evaluate((node) => getComputedStyle(node).fontFamily)).includes(uploadedFamily));
  assert.ok((await page.locator('[data-ui-node="scoreboard.event"]').evaluate((node) => getComputedStyle(node).fontFamily)).includes(uploadedFamily), 'Uploaded fonts also apply to built-in text nodes');
  assert.equal(await page.locator('[data-ui-node="scoreboard.event"]').evaluate((node) => getComputedStyle(node).fontSize), '26px');
  const gsiText = await (await fetch(target + '/api/gsi-config')).text();
  const token = /"token" "([a-f0-9]+)"/.exec(gsiText)[1];
  async function sendGsi(health, score) {
    const player = { steamid: '76561198000000001', name: 'Live test player', team: 'CT', observer_slot: 0, state: { health, armor: 100, money: 800 }, match_stats: { kills: 4, deaths: 1, assists: 2 }, weapons: { weapon_0: { name: 'weapon_m4a1', type: 'Rifle', state: 'active', ammo_clip: 17, ammo_reserve: 60 } } };
    const result = await request('/gsi', { auth: { token }, provider: { name: 'Counter-Strike 2', appid: 730 }, map: { name: 'de_mirage', phase: 'live', round: 7, team_ct: { score }, team_t: { score: 5 } }, round: { phase: 'live' }, player, allplayers: { [player.steamid]: player } });
    assert.equal(result.response.status, 200, JSON.stringify(result.data));
  }
  await sendGsi(87, 6);
  await page.waitForFunction(() => document.querySelector('[data-ui-node="custom_smoke_health"]')?.textContent === 'HP 87 / 100');
  assert.equal(await element('steam').textContent(), 'STEAM 87');
  assert.equal(await element('json').textContent(), '{"score":6}');
  await sendGsi(31, 7);
  await page.waitForFunction(() => document.querySelector('[data-ui-node="custom_smoke_health"]')?.textContent === 'HP 31 / 100');
  assert.equal(await element('steam').textContent(), 'STEAM 31'); assert.equal(await element('json').textContent(), '{"score":7}');
  assert.equal(await element('missing').textContent(), '(missing)');
  for (const bad of [{ ...elements[1], gsiPath: 'player.constructor.prototype' }, { ...elements[5], asset: 'https://example.test/image.png' }]) {
    const refused = await request('/api/settings', { canvas: { ...canvas, elements: [bad] } }, 'PATCH');
    assert.equal(refused.response.status, 400);
  }
  const final = await request('/api/settings'); assert.equal(final.data.canvas.elements.length, elements.length, 'Rejected updates leave the saved layout intact');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, headless: true, actualGameWrites: 0, tested: ['literal text escape', 'font/size/weight/italic/underline/color/alignment/spacing', 'real TTF upload and FontFace load for custom and built-in text', 'uploaded-asset path validation', 'image fit', 'missing field fallback', 'real GSI HTTP and live field updates', 'quoted SteamID path', 'JSON value', 'unsafe input rejection'], uploadedFontBytes: fontBytes.length, style }));
} finally {
  await browser?.close(); await vite?.close(); await service?.close(); fs.rmSync(directory, { recursive: true, force: true });
}
