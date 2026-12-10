import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createServer as createViteServer } from 'vite';
import { chromium } from 'playwright';
import { startServer } from '../server/index.mjs';
import { createStudioField } from '../shared/studio-fields.mjs';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-studio-drawing-'));
const evidence = path.resolve('test-results/studio-drawing');
const errors = [];
let service, destination, vite, browser, page, preview;
try {
  service = await startServer({ port: 0, dataDir: path.join(directory, 'source') });
  destination = await startServer({ port: 0, dataDir: path.join(directory, 'destination') });
  const backend = `http://127.0.0.1:${service.port}`, otherBackend = `http://127.0.0.1:${destination.port}`;
  async function request(route, method = 'GET', body, origin = backend) {
    const response = await fetch(origin + route, { method, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
    assert.equal(response.status, 200, `${method} ${route}: ${response.status}`);
    return response.json();
  }
  const field = createStudioField('text', { id: 'field_drawing_fixture', label: 'Drawing Fixture', defaultValue: 'FIELD DEFAULT' });
  await request('/api/settings', 'PATCH', {
    event: 'DRAWING EVENT', stage: 'DRAWING STAGE', matchRules: { bestOf: 5 },
    output: { displayId: 'SOURCE-DISPLAY' },
    studio: { version: 1, fields: [field], values: { [field.id]: 'FIELD CURRENT' } },
    canvas: { version: 1, nodes: { 'scoreboard.stage': { binding: { source: 'custom', fieldId: field.id } } }, groups: [], elements: [] },
  });
  await request('/api/settings', 'PATCH', { event: 'DESTINATION EVENT', output: { displayId: 'DESTINATION-DISPLAY' } }, otherBackend);
  const proxy = { target: backend, configure(instance) {
    instance.on('proxyReq', outgoing => outgoing.removeHeader('origin'));
    instance.on('proxyReqWs', outgoing => outgoing.removeHeader('origin'));
  } };
  vite = await createViteServer({ server: { port: 0, host: '127.0.0.1', hmr: false, proxy: { '/api': proxy, '/uploads': proxy, '/socket.io': { ...proxy, ws: true } } } });
  await vite.listen();
  const base = `http://127.0.0.1:${vite.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  page.setDefaultTimeout(12_000);
  page.on('pageerror', error => errors.push(error.stack || error.message));
  page.on('dialog', dialog => dialog.accept());
  await page.goto(base);
  await page.getByRole('button', { name: /画布编辑/ }).click();
  const iframe = await page.locator('iframe[title="画布实时预览"]').elementHandle();
  preview = await iframe.contentFrame();
  await preview.locator('[data-ui-node="scoreboard.stage"]').waitFor();
  const tools = page.getByRole('navigation', { name: '设计工具' });
  await tools.waitFor();
  const surface = page.locator('.canvas-viewport');
  async function snapshot() {
    return preview.evaluate(async () => {
      const settings = (await import('/src/state/store.ts')).settingsStore.get();
      return { canvas: settings.canvas, studio: settings.studio, event: settings.event, stage: settings.stage };
    });
  }
  async function wait(predicate, message) {
    const deadline = Date.now() + 12_000;
    let result;
    do {
      result = await snapshot();
      if (predicate(result)) return result;
      assert.deepEqual(errors, []);
      await new Promise(resolve => setTimeout(resolve, 50));
    } while (Date.now() < deadline);
    assert.fail(`${message}: ${JSON.stringify(result)}`);
  }
  async function physical(x, y) {
    const bounds = await surface.boundingBox();
    return { x: bounds.x + bounds.width * x / 1920, y: bounds.y + bounds.height * y / 1080 };
  }
  async function at(x, y, action = 'move') {
    const point = await physical(x, y);
    if (action === 'click') await page.mouse.click(point.x, point.y);
    else await page.mouse.move(point.x, point.y, { steps: 8 });
  }
  async function dragTool(label, type, start, end) {
    const before = (await snapshot()).canvas.elements.length;
    await tools.getByRole('button', { name: label, exact: true }).click();
    await at(...start); await page.mouse.down(); await at(...end);
    assert.ok(await page.locator('.canvas-drawing-preview').isVisible(), 'The gesture has a visible drawing preview');
    await page.mouse.up();
    const state = await wait(value => value.canvas.elements.length === before + 1, `${type} draw finishes exactly one element`);
    const element = state.canvas.elements.at(-1);
    assert.equal(element.type, type);
    assert.ok(Math.abs(element.width - Math.max(4, Math.abs(end[0] - start[0]))) < 1);
    assert.ok(Math.abs(element.height - Math.max(4, Math.abs(end[1] - start[1]))) < 1);
    assert.equal(await page.getByRole('tab', { name: '属性', exact: true }).getAttribute('aria-selected'), 'true');
    await preview.locator(`[data-ui-node="${element.id}"] svg[data-canvas-shape="${type}"]`).waitFor();
    return element;
  }
  async function commitNumber(label, value) {
    const input = page.getByRole('spinbutton', { name: label, exact: true });
    await input.fill(String(value)); await input.blur();
  }
  const line = await dragTool('新增直线', 'line', [350, 240], [730, 300]);
  assert.equal(line.shape.direction, 'diagonal-down');
  await commitNumber('描边宽度 px', 12);
  await wait(state => state.canvas.elements[0].shape.strokeWidth === 12, 'Line thickness updates');
  await page.getByRole('combobox', { name: '图形线型' }).selectOption('dashed');
  await preview.locator(`[data-ui-node="${line.id}"] line[stroke-dasharray="36 24"]`).waitFor();
  const rectangle = await dragTool('新增边框', 'rectangle', [780, 240], [1180, 420]);
  await commitNumber('元素宽度', 420);
  await commitNumber('矩形圆角 px', 24);
  await wait(state => state.canvas.elements.find(element => element.id === rectangle.id)?.width === 420, 'Shape width field updates');
  const ellipse = await dragTool('新增椭圆', 'ellipse', [1250, 250], [1530, 420]);
  assert.equal(ellipse.type, 'ellipse');
  await tools.getByRole('button', { name: '新增多边形', exact: true }).click();
  const priorPolygon = await snapshot();
  for (const point of [[350, 560], [650, 530], [690, 740], [420, 750]]) await at(...point, 'click');
  await page.keyboard.press('Enter');
  const polygonState = await wait(state => state.canvas.elements.length === priorPolygon.canvas.elements.length + 1, 'Clicked polygon finishes on Enter');
  const polygon = polygonState.canvas.elements.at(-1);
  assert.equal(polygon.type, 'polygon'); assert.equal(polygon.shape.points.length, 4);
  await preview.locator(`[data-ui-node="${polygon.id}"] svg polygon`).waitFor();
  const curve = await dragTool('新增曲线', 'curve', [800, 580], [1240, 770]);
  await commitNumber('控制点 1 Y %', 45);
  await wait(state => state.canvas.elements.find(element => element.id === curve.id)?.shape.control1Y === 45, 'Bezier control field updates');
  assert.equal((await snapshot()).canvas.elements.length, 5);
  const beforeCurveHandle = await snapshot();
  const oldPath = await preview.locator(`[data-ui-node="${curve.id}"] path`).getAttribute('d');
  const handle = page.getByRole('button', { name: '曲线控制点一', exact: true });
  await handle.waitFor();
  const handleBox = await handle.boundingBox();
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(handleBox.x + handleBox.width / 2 + 65, handleBox.y + handleBox.height / 2 + 24, { steps: 8 });
  await page.mouse.up();
  const afterCurveHandle = await wait(state => {
    const shape = state.canvas.elements.find(element => element.id === curve.id)?.shape;
    return shape?.control1X > curve.shape.control1X + 5 && shape.control1Y > 45;
  }, 'Dragging a visible Bezier control handle changes the curve');
  await preview.waitForFunction(({ id, oldPath }) => document.querySelector(`[data-ui-node="${id}"] path`)?.getAttribute('d') !== oldPath, { id: curve.id, oldPath });
  await page.locator('.canvas-toolbar > div').first().click(); await page.keyboard.press('Control+z');
  await wait(state => JSON.stringify(state) === JSON.stringify(beforeCurveHandle), 'One undo restores the entire pre-drag curve');
  await page.keyboard.press('Control+Shift+z');
  await wait(state => JSON.stringify(state) === JSON.stringify(afterCurveHandle), 'One redo restores the single curve gesture');

  // Cancellation and removing a provisional vertex must not delete the selected
  // existing curve or add an unfinished shape to the undo history.
  const beforeCancel = await snapshot();
  await tools.getByRole('button', { name: '新增多边形', exact: true }).click();
  await at(1320, 580, 'click'); await at(1510, 620, 'click');
  await page.keyboard.press('Backspace');
  assert.deepEqual((await snapshot()).canvas, beforeCancel.canvas, 'Backspace removes a provisional polygon vertex without deleting another shape');
  await page.keyboard.press('Escape');
  assert.deepEqual((await snapshot()).canvas, beforeCancel.canvas);
  assert.equal(await page.locator('.canvas-drawing-preview').count(), 0);
  assert.equal((await request('/api/settings')).canvas.elements.length, 0, 'Drawing remains an isolated draft');
  await page.getByRole('button', { name: '保存 UI', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.canvas-save')?.disabled === true);
  const saved = await request('/api/settings');
  assert.equal(saved.canvas.elements.length, 5); assert.equal(saved.studio.fields.length, 1);

  const exported = await fetch(backend + '/api/layouts/export');
  assert.equal(exported.status, 200);
  const payload = Buffer.from(await exported.arrayBuffer());
  const importedResponse = await fetch(otherBackend + '/api/layouts/import', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: payload });
  assert.equal(importedResponse.status, 200);
  const imported = await importedResponse.json(), importedId = imported.importedIds[0];
  assert.equal((await request('/api/settings', 'GET', undefined, otherBackend)).event, 'DESTINATION EVENT', 'Import alone does not activate');
  const stored = imported.items.find(item => item.id === importedId).configuration;
  assert.deepEqual(stored.canvas, saved.canvas); assert.deepEqual(stored.studio, saved.studio);
  assert.equal(stored.event, saved.event); assert.equal(stored.stage, saved.stage);
  assert.deepEqual(stored.matchRules, saved.matchRules); assert.equal(stored.output.displayId, 'SOURCE-DISPLAY');
  await request(`/api/layouts/${importedId}/activate`, 'POST', {}, otherBackend);
  const activated = await request('/api/settings', 'GET', undefined, otherBackend);
  assert.deepEqual(activated.canvas, saved.canvas); assert.deepEqual(activated.studio, saved.studio);
  assert.equal(activated.event, 'DRAWING EVENT'); assert.equal(activated.output.displayId, 'DESTINATION-DISPLAY');

  const beforeReset = await snapshot();
  await page.getByRole('button', { name: '恢复默认', exact: true }).click();
  await wait(state => state.canvas.elements.length === 0 && state.studio.fields.length === 0 && Object.keys(state.canvas.nodes).length === 0, 'Reset clears elements, bindings and Studio fields');
  assert.equal((await request('/api/settings')).canvas.elements.length, 5, 'Reset is not saved until the user saves');
  await page.locator('.canvas-toolbar > div').first().click(); await page.keyboard.press('Control+z');
  await wait(state => JSON.stringify(state) === JSON.stringify(beforeReset), 'One unified undo restores every shape, binding and Studio field');
  assert.deepEqual(errors, []);
  fs.mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: path.join(evidence, 'drawn-shapes.png') });
  const result = { ok: true, headless: true, pointerDrawnTypes: ['line', 'rectangle', 'ellipse', 'polygon', 'curve'], inspectorAutoselect: true, widthAndStrokeControls: true, clickedPolygon: true, curveHandleDragAndSingleUndoRedo: true, cancellationPreservesShapes: true, crossDirectoryCompletePackage: true, resetClearsFieldsAndBindings: true, unifiedUndoRestoresReset: true, errors };
  fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result));
} catch (error) {
  fs.mkdirSync(evidence, { recursive: true });
  await page?.screenshot({ path: path.join(evidence, 'failure.png') }).catch(() => {});
  fs.writeFileSync(path.join(evidence, 'failure.json'), JSON.stringify({ error: error.stack || String(error), errors }, null, 2) + '\n');
  throw error;
} finally {
  await browser?.close(); await vite?.close(); await service?.close(); await destination?.close();
  assert.equal(path.dirname(directory), os.tmpdir()); assert.ok(path.basename(directory).startsWith('fluent-studio-drawing-'));
  fs.rmSync(directory, { recursive: true, force: true });
}
