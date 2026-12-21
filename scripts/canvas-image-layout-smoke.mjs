import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createServer as createViteServer } from 'vite';
import { chromium } from 'playwright';
import { startServer } from '../server/index.mjs';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-image-layout-'));
const outputDirectory = path.resolve('test-results/canvas-image-layout');
fs.mkdirSync(outputDirectory, { recursive: true });
let service, vite, browser;
const errors = [];
try {
  service = await startServer({ port: 0, dataDir: directory });
  const target = `http://127.0.0.1:${service.port}`;
  async function request(route, body, method = body === undefined ? 'GET' : 'POST') {
    const response = await fetch(target + route, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  }
  const assets = ['/uploads/layout-wide.svg', '/uploads/layout-tall.svg'];
  fs.mkdirSync(path.join(directory, 'uploads'), { recursive: true });
  for (const [index, [width, height]] of [[360, 90], [90, 360]].entries()) {
    fs.writeFileSync(path.join(directory, assets[index]), `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="#19d6a4"/><circle cx="${width / 2}" cy="${height / 2}" r="${Math.min(width, height) / 3}" fill="#294bff"/></svg>`);
  }
  const canvas = {
    version: 1, groups: [], elements: [], nodes: {
      scoreboard: { x: 0.04, y: 0.06, scale: 1.2 },
      'scoreboard.emblem': { x: 0.12, y: 0.14, scale: 1.65, asset: assets[0], css: 'width: 80px; height: auto; max-height: none;' },
      'scoreboard.logoA': { x: 0.08, y: 0.1, scale: 1.35, asset: assets[0] },
    },
  };
  await request('/api/mode', { mode: 'demo' });
  await request('/api/settings', { broadcast: { motion: 'off' }, canvas }, 'PATCH');
  const proxy = { target, configure(instance) { instance.on('proxyReq', (req) => req.removeHeader('origin')); instance.on('proxyReqWs', (req) => req.removeHeader('origin')); } };
  vite = await createViteServer({ server: { port: 0, host: '127.0.0.1', hmr: false, proxy: { '/api': proxy, '/uploads': proxy, '/gsi': proxy, '/socket.io': { ...proxy, ws: true } } } });
  await vite.listen();
  const base = `http://127.0.0.1:${vite.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true });
  const editor = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  editor.on('pageerror', (error) => errors.push(error.message));
  await editor.goto(base);
  await editor.locator('[data-language-gate]').waitFor();
  await editor.locator('[data-language-selection]').selectOption('zh-CN');
  await editor.locator('[data-language-confirm]').click();
  await editor.locator('[data-language-gate]').waitFor({ state: 'detached' });
  const onboarding = editor.locator('dialog.li-modal');
  if (await onboarding.waitFor({ state: 'visible', timeout: 5000 }).then(() => true).catch(() => false)) {
    await onboarding.getByRole('button', { name: '使用手动剪选' }).click();
    await onboarding.waitFor({ state: 'detached' });
  }
  await editor.getByRole('button', { name: /画布编辑/ }).click();
  const preview = await (await editor.locator('iframe[title="画布实时预览"]').elementHandle()).contentFrame();
  await preview.locator('.event-emblem').waitFor();
  async function imagesReady(page, asset) {
    await page.waitForFunction((asset) => {
      const images = [...document.querySelectorAll('.event-emblem, .score-logo.a img')];
      return images.length === 2 && images.every(image => image.getAttribute('src') === asset && image.complete && image.naturalWidth > 0);
    }, asset);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
  async function geometry(page) {
    return page.evaluate(() => {
      const stage = document.querySelector('.overlay-stage').getBoundingClientRect(), scale = stage.width / 1920;
      return Object.fromEntries(['.scoreboard', '.event-emblem', '.score-logo.a'].map(selector => {
        const box = document.querySelector(selector).getBoundingClientRect();
        return [selector, { x: (box.x - stage.x) / scale, y: (box.y - stage.y) / scale, width: box.width / scale, height: box.height / scale }];
      }));
    });
  }
  async function syncPreview() {
    const { canvas, layoutLibrary: ignored, ...configuration } = await request('/api/settings');
    await editor.evaluate(payload => document.querySelector('iframe[title="画布实时预览"]').contentWindow.postMessage({ type: 'fluent-canvas-draft', ...payload, scene: 'game' }, location.origin), { canvas, configuration });
  }
  function same(actual, expected, label) {
    for (const selector of Object.keys(expected)) for (const field of ['x', 'y', 'width', 'height']) {
      assert.ok(Math.abs(actual[selector][field] - expected[selector][field]) < 0.7, `${label}: ${selector}.${field}: ${actual[selector][field]} vs ${expected[selector][field]}`);
    }
  }
  await imagesReady(preview, assets[0]);
  // Editing after the asset has loaded is the reference; fresh OBS sources must match it.
  await editor.evaluate(canvas => document.querySelector('iframe[title="画布实时预览"]').contentWindow.postMessage({ type: 'fluent-canvas-draft', canvas, scene: 'game' }, location.origin), canvas);
  await imagesReady(preview, assets[0]);
  const reference = await geometry(preview), checked = [];
  for (const [width, height] of [[1920, 1080], [3840, 2160], [1280, 720]]) {
    const output = await browser.newPage({ viewport: { width, height } });
    output.on('pageerror', (error) => errors.push(error.message));
    let releaseImage;
    const imageGate = new Promise(resolve => { releaseImage = resolve; });
    await output.route('**/uploads/layout-*.svg', async route => { await imageGate; await route.continue(); });
    await output.goto(base + '/overlay', { waitUntil: 'domcontentloaded' });
    await output.locator('.event-emblem[data-ui-node]').waitFor();
    await output.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    releaseImage();
    await imagesReady(output, assets[0]);
    const cold = await geometry(output);
    same(cold, reference, `${width} cold output vs editor`);
    checked.push({ width, height, cold });
    await output.close();
  }
  const output = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  output.on('pageerror', error => errors.push(error.message));
  await output.goto(base + '/overlay');
  await imagesReady(output, assets[0]);
  const baseline = await geometry(output);
  for (const asset of [assets[1], assets[0]]) {
    const next = structuredClone(canvas);
    next.nodes['scoreboard.emblem'].asset = asset;
    next.nodes['scoreboard.logoA'].asset = asset;
    await request('/api/settings', { canvas: next }, 'PATCH');
    await syncPreview();
    await imagesReady(output, asset); await imagesReady(preview, asset);
    const changed = await geometry(output);
    same(changed, await geometry(preview), 'live aspect ratio replacement');
    for (const selector of ['.event-emblem', '.score-logo.a']) for (const field of ['x', 'y']) {
      assert.ok(Math.abs(changed[selector][field] - baseline[selector][field]) < 0.7, `${selector} keeps its ${field} anchor after replacing the image`);
    }
  }
  // A bound logo changes independently of the canvas object; it must invalidate geometry too.
  const bound = structuredClone(canvas);
  delete bound.nodes['scoreboard.emblem'].asset;
  bound.nodes['scoreboard.emblem'].binding = { source: 'setting', path: 'teams.B.logo' };
  await request('/api/settings', { canvas: bound, teams: { B: { logo: assets[0] } } }, 'PATCH');
  await syncPreview();
  for (const asset of [assets[1], assets[0]]) {
    await request('/api/settings', { teams: { B: { logo: asset } } }, 'PATCH');
    await syncPreview();
    for (const page of [output, preview]) {
      await page.waitForFunction(asset => { const image = document.querySelector('.event-emblem'); return image?.getAttribute('src') === asset && image.complete && image.naturalWidth > 0; }, asset);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    }
    same(await geometry(output), await geometry(preview), 'bound logo update');
  }
  // Parent size changes without a new settings object, e.g. a font or auto-sized image loading.
  for (const page of [output, preview]) {
    await page.evaluate(() => { document.querySelector('.scoreboard').style.width = '520px'; });
    await page.waitForFunction(() => document.querySelector('.event-emblem').style.getPropertyValue('--canvas-parent-w') === '520px');
  }
  same(await geometry(output), await geometry(preview), 'logical parent resize');
  await output.screenshot({ path: path.join(outputDirectory, 'output.png') });
  await output.close();
  await editor.screenshot({ path: path.join(outputDirectory, 'editor.png') });
  assert.deepEqual(errors, []);
  const result = { ok: true, reference, checked, liveAspectRatioReplacement: true, boundLogoUpdates: true, parentResize: true, errors };
  fs.writeFileSync(path.join(outputDirectory, 'result.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
} finally {
  await browser?.close(); await vite?.close(); await service?.close();
  assert.equal(path.dirname(directory), path.resolve(os.tmpdir()), 'Cleanup stays inside the temporary directory');
  assert.ok(path.basename(directory).startsWith('fluent-image-layout-'));
  fs.rmSync(directory, { recursive: true, force: true });
}
