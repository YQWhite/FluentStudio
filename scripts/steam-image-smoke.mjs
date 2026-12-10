import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer as createViteServer } from 'vite';
import { startServer } from '../server/index.mjs';
import { createCanvasElement } from '../shared/canvas-elements.mjs';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-steam-image-'));
let service, vite, browser;
try {
  service = await startServer({ port: 0, dataDir: directory });
  const target = `http://127.0.0.1:${service.port}`;
  const request = async (route, body, method = 'POST') => {
    const response = await fetch(target + route, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(response.status, 200, await response.clone().text()); return response.json();
  };
  const first = '76561198000000001', second = '76561198000000002';
  for (const [steamId, name, avatar, portrait] of [[first, 'Alpha', '/assets/logos/niko.webp', '/assets/logos/hunter.webp'], [second, 'Bravo', '/assets/logos/monesy.webp', '']]) await request('/api/customization/player', { steamId, name, avatar, portrait });
  const elements = [
    createCanvasElement('steam-image', { id: 'custom_observed' }),
    createCanvasElement('steam-image', { id: 'custom_body', assetField: 'portrait', asset: '/assets/marks/fluent-white.svg' }),
    createCanvasElement('steam-image', { id: 'custom_fixed', playerSource: 'steamId', steamId: first }),
    createCanvasElement('steam-image', { id: 'custom_left', playerSource: 'rosterLeft' }),
  ];
  await request('/api/settings', { canvas: { version: 1, elements, groups: [], nodes: Object.fromEntries(elements.map((e,i) => [e.id, { x: i * .22, y: .4, z: 99 }])) } }, 'PATCH');
  const proxy = { target, configure(instance) { instance.on('proxyReq', req => req.removeHeader('origin')); instance.on('proxyReqWs', req => req.removeHeader('origin')); } };
  vite = await createViteServer({ server: { host: '127.0.0.1', port: 0, hmr: false, proxy: { '/api': proxy, '/uploads': proxy, '/socket.io': { ...proxy, ws: true } } } }); await vite.listen();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}/overlay`);
  const token = fs.readFileSync(path.join(directory, 'gsi-token'), 'utf8').trim();
  const packet = (observed, swap = false) => ({ auth: { token }, provider: { steamid: 'observer' }, map: { name: 'de_mirage', phase: 'live', round: 1, team_ct: { score: 0 }, team_t: { score: 0 } }, round: { phase: 'live' }, phase_countdowns: { phase: 'live', phase_ends_in: '60' }, player: { steamid: observed }, allplayers: {
    [first]: { name: 'Raw Alpha', team: swap ? 'T' : 'CT', observer_slot: 0, state: { health: 100 }, weapons: {} },
    [second]: { name: 'Raw Bravo', team: swap ? 'CT' : 'T', observer_slot: 5, state: { health: 100 }, weapons: {} },
  } });
  await request('/gsi', packet(first));
  const src = id => page.locator(`[data-ui-node="${id}"] img`);
  await page.waitForFunction(() => document.querySelector('[data-ui-node="custom_observed"] img')?.getAttribute('src') === '/assets/logos/niko.webp');
  assert.equal(await src('custom_body').getAttribute('src'), '/assets/logos/hunter.webp');
  await request('/gsi', packet(second));
  await page.waitForFunction(() => document.querySelector('[data-ui-node="custom_observed"]')?.getAttribute('data-steamid') === '76561198000000002');
  assert.equal(await src('custom_observed').getAttribute('src'), '/assets/logos/monesy.webp');
  assert.equal(await src('custom_body').getAttribute('src'), '/assets/marks/fluent-white.svg');
  assert.equal(await src('custom_fixed').getAttribute('src'), '/assets/logos/niko.webp');
  await request('/api/customization/player', { steamId: second, avatar: '/assets/logos/karrigan.webp' });
  await page.waitForFunction(() => document.querySelector('[data-ui-node="custom_observed"] img')?.getAttribute('src') === '/assets/logos/karrigan.webp');
  await request('/gsi', packet('', false));
  await page.waitForFunction(() => !document.querySelector('[data-ui-node="custom_observed"] img'));
  assert.equal(await src('custom_fixed').getAttribute('src'), '/assets/logos/niko.webp');
  assert.deepEqual(errors, []);
  process.stdout.write(JSON.stringify({ ok: true, observedSwitch: true, latestSteamIDAsset: true, portraitFallback: true, fixedIdentity: true, freeCameraClearsOldImage: true }) + '\n');
} finally {
  await browser?.close(); await vite?.close(); await service?.close();
  fs.rmSync(directory, { recursive: true, force: true });
}
