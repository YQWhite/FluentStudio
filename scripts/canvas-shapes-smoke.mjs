import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createServer as createViteServer } from 'vite';
import { chromium } from 'playwright';
import { startServer } from '../server/index.mjs';
import { canvasShapeGeometry, createCanvasElement } from '../shared/canvas-elements.mjs';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-canvas-shapes-'));
const evidence = path.resolve('test-results/canvas-shapes');
const errors = [];
let service, vite, browser, page;
try {
  service = await startServer({ port: 0, dataDir: directory });
  const target = `http://127.0.0.1:${service.port}`;
  async function request(body) {
    const response = await fetch(target + '/api/settings', {
      method: body === undefined ? 'GET' : 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() };
  }
  await fetch(target + '/api/mode', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'demo' }) });
  const proxy = { target, configure(instance) {
    instance.on('proxyReq', outgoing => outgoing.removeHeader('origin'));
    instance.on('proxyReqWs', outgoing => outgoing.removeHeader('origin'));
  } };
  vite = await createViteServer({ server: { port: 0, host: '127.0.0.1', hmr: false, proxy: { '/api': proxy, '/uploads': proxy, '/socket.io': { ...proxy, ws: true } } } });
  await vite.listen();
  const base = `http://127.0.0.1:${vite.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  page.setDefaultTimeout(15_000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base + '/overlay');
  const stock = page.locator('.score-event > span:first-child');
  await stock.waitFor();
  const originalStyle = await stock.evaluate(node => {
    const style = getComputedStyle(node), rect = node.getBoundingClientRect();
    return { color: style.color, font: style.fontFamily, size: style.fontSize, width: rect.width, height: rect.height };
  });
  assert.equal(await page.locator('[data-canvas-shape]').count(), 0, 'Default HUD has no added design geometry');
  const elements = [
    createCanvasElement('line', { id: 'custom_shape_line', width: 400, height: 40, opacity: 0.6, shape: { stroke: '#ff7733', strokeWidth: 8, direction: 'diagonal-down', lineStyle: 'dashed', lineCap: 'square' } }),
    createCanvasElement('rectangle', { id: 'custom_shape_rectangle', width: 300, height: 150, shape: { stroke: '#c9ff30', strokeWidth: 6, fill: '#00336680', cornerRadius: 30 } }),
    createCanvasElement('ellipse', { id: 'custom_shape_ellipse', width: 220, height: 130, shape: { strokeWidth: 4, fill: '#3399ff', lineStyle: 'dotted' } }),
    createCanvasElement('polygon', { id: 'custom_shape_polygon', width: 200, height: 180, shape: { sides: 5, rotation: 18, fill: '#ff44aa', stroke: 'transparent' } }),
    createCanvasElement('curve', { id: 'custom_shape_curve', width: 400, height: 190, shape: { stroke: '#ffffff', strokeWidth: 8, startX: 0, startY: 90, control1X: 20, control1Y: 0, control2X: 80, control2Y: 100, endX: 100, endY: 10 } }),
    createCanvasElement('polygon', { id: 'custom_shape_clicked', width: 250, height: 180, shape: { fill: '#c9ff30', points: [{ x: 0, y: 10 }, { x: 70, y: 0 }, { x: 100, y: 100 }, { x: 20, y: 80 }] } }),
    createCanvasElement('text', { id: 'custom_shape_legacy', text: 'UNCHANGED TEXT', fontSize: 28 }),
  ];
  let canvas = { version: 1, groups: [], elements, nodes: Object.fromEntries(elements.map((element, index) => [element.id, { x: 0.08 + (index % 3) * 0.31, y: 0.22 + Math.floor(index / 3) * 0.25, z: 400 + index }])) };
  const saved = await request({ canvas });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  await page.locator('[data-canvas-shape="curve"]').waitFor();
  assert.equal(await page.locator('[data-canvas-shape]').count(), 6);
  for (const element of elements.filter(element => element.shape)) {
    const root = page.locator(`[data-ui-node="${element.id}"]`);
    const geometry = canvasShapeGeometry(element), primitive = root.locator(`svg > ${geometry.tag}`);
    await primitive.waitFor();
    const actual = await primitive.evaluate(node => {
      const bbox = node.getBBox(), style = getComputedStyle(node);
      return { box: { x: bbox.x, y: bbox.y, width: bbox.width, height: bbox.height }, stroke: style.stroke, fill: style.fill, lineCap: style.strokeLinecap, dash: style.strokeDasharray };
    });
    assert.ok(actual.box.width >= 0 && actual.box.height >= 0, element.id);
    assert.ok(actual.box.x >= -0.01 && actual.box.y >= -0.01, element.id + ' stays in its canvas bounds');
    assert.ok(actual.box.x + actual.box.width <= element.width + 0.01 && actual.box.y + actual.box.height <= element.height + 0.01, element.id);
    assert.equal(await root.locator('script,foreignObject,image,use,a').count(), 0);
    for (const [key, value] of Object.entries(geometry.attributes)) {
      const attribute = key.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase());
      assert.equal(await primitive.getAttribute(attribute), String(value), `${element.id} ${attribute}`);
    }
  }
  assert.equal(await page.locator('[data-ui-node="custom_shape_line"]').evaluate(node => getComputedStyle(node).opacity), '0.6');
  assert.equal(await page.locator('[data-ui-node="custom_shape_legacy"]').textContent(), 'UNCHANGED TEXT');
  assert.equal(await page.locator('[data-ui-node="custom_shape_legacy"]').evaluate(node => node.style.opacity), '');
  assert.deepEqual(await stock.evaluate(node => {
    const style = getComputedStyle(node), rect = node.getBoundingClientRect();
    return { color: style.color, font: style.fontFamily, size: style.fontSize, width: rect.width, height: rect.height };
  }), originalStyle, 'Adding shapes must not alter stock HUD styles or dimensions');
  const before4k = await page.locator('[data-ui-node="custom_shape_rectangle"]').boundingBox();
  await page.setViewportSize({ width: 3840, height: 2160 });
  await page.waitForFunction(() => Math.abs(document.querySelector('[data-ui-node="custom_shape_rectangle"]').getBoundingClientRect().width - 600) < 1);
  const at4k = await page.locator('[data-ui-node="custom_shape_rectangle"]').boundingBox();
  for (const key of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(at4k[key] - before4k[key] * 2) < 1, `4K ${key} scales proportionally`);
  fs.mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: path.join(evidence, 'shapes-4k.png') });
  const updatedElements = elements.map(element => element.type === 'curve' ? createCanvasElement('curve', { ...element, shape: { ...element.shape, control1Y: 100, control2Y: 0 } }) : element);
  canvas = { ...canvas, elements: updatedElements };
  assert.equal((await request({ canvas })).status, 200);
  const expectedD = canvasShapeGeometry(updatedElements.find(element => element.type === 'curve')).attributes.d;
  await page.waitForFunction(d => document.querySelector('[data-ui-node="custom_shape_curve"] path')?.getAttribute('d') === d, expectedD);
  for (const shape of [{ ...elements[1].shape, fill: 'url(https://external.invalid/asset)' }, { svg: '<script>alert(1)</script>' }, { d: 'M0 0' }]) {
    const rejected = await request({ canvas: { ...canvas, elements: [{ ...elements[1], shape }] } });
    assert.equal(rejected.status, 400);
  }
  assert.equal((await request()).data.canvas.elements.length, elements.length, 'Invalid updates leave the prior canvas intact');
  assert.deepEqual(errors, []);
  const result = { ok: true, shapes: 5, freePolygonVertices: 4, liveBezierUpdate: true, safeNumericSvg: true, stockHudUnchanged: true, scalesAt4k: true, opacity: true, rejectedMarkupAndExternalReferences: true, headless: true, actualUserAppOrGameTouched: false, errors };
  fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result));
} catch (error) {
  fs.mkdirSync(evidence, { recursive: true });
  await page?.screenshot({ path: path.join(evidence, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close(); await vite?.close(); await service?.close();
  assert.equal(path.dirname(directory), os.tmpdir());
  assert.ok(path.basename(directory).startsWith('fluent-canvas-shapes-'));
  fs.rmSync(directory, { recursive: true, force: true });
}
