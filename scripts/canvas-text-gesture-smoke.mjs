import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createServer as createViteServer } from 'vite';
import { chromium } from 'playwright';
import { startServer } from '../server/index.mjs';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-text-gesture-'));
const evidence = path.resolve('test-results/text-gesture');
const errors = [];
let service, vite, browser, page, preview;
const id = 'rosterLeft.player1.name';
try {
  service = await startServer({ port: 0, dataDir: directory });
  const backend = `http://127.0.0.1:${service.port}`;
  async function request(route, body, method = body === undefined ? 'GET' : 'POST') {
    const response = await fetch(backend + route, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    assert.equal(response.status, 200, await response.clone().text()); return response.json();
  }
  await request('/api/mode', { mode: 'demo' });
  await request('/api/settings', { canvas: { version: 1, groups: [], elements: [], nodes: { [id]: { text: 'A VERY LONG PLAYER NAME OUTSIDE THE CUSTOM TEXT AREA' } } } }, 'PATCH');
  const proxy = { target: backend, configure(instance) { instance.on('proxyReq', outgoing => outgoing.removeHeader('origin')); instance.on('proxyReqWs', outgoing => outgoing.removeHeader('origin')); } };
  vite = await createViteServer({ server: { port: 0, host: '127.0.0.1', hmr: false, proxy: { '/api': proxy, '/uploads': proxy, '/socket.io': { ...proxy, ws: true } } } });
  await vite.listen(); const base = `http://127.0.0.1:${vite.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true }); page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  page.setDefaultTimeout(12_000); page.on('pageerror', error => errors.push(error.stack || error.message));
  await page.goto(base); await page.getByRole('button', { name: /画布编辑/ }).click();
  preview = await (await page.locator('iframe[title="画布实时预览"]').elementHandle()).contentFrame();
  await preview.locator('[data-ui-node="' + id + '"]').waitFor();
  await preview.evaluate(() => document.fonts.ready);
  await page.getByRole('textbox', { name: '搜索图层' }).fill(id);
  await page.locator(`[data-layer-id="${id}"] .canvas-layer-name`).click();
  await page.getByRole('tab', { name: '属性', exact: true }).click();
  const node = preview.locator(`[data-ui-node="${id}"]`);
  const canvas = () => preview.evaluate(async () => structuredClone((await import('/src/state/store.ts')).settingsStore.get().canvas));
  const baseline = await canvas();
  assert.equal(baseline.nodes[id].frame, undefined);
  async function geometry() { return node.evaluate(element => { const style = getComputedStyle(element), box = element.getBoundingClientRect(); return { width: box.width, height: box.height, fontSize: style.fontSize, scale: style.scale, overflow: style.overflow, parentOverflow: getComputedStyle(element.closest('.player-info')).overflow }; }); }
  const automatic = await geometry();
  async function same(expected, message) {
    await preview.waitForFunction(async expected => JSON.stringify((await import('/src/state/store.ts')).settingsStore.get().canvas) === expected, JSON.stringify(expected));
    assert.deepEqual(await canvas(), expected, message);
  }
  async function drag(corner, alt = false) {
    const handle = page.getByRole('button', { name: '调整文字框 ' + corner, exact: true });
    await handle.waitFor(); const box = await handle.boundingBox();
    if (alt) await page.keyboard.down('Alt');
    try {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + (corner.includes('w') ? -32 : 45), box.y + box.height / 2 + (corner.includes('n') ? -14 : 18), { steps: 8 });
      await page.mouse.up();
    } finally { if (alt) await page.keyboard.up('Alt'); }
  }
  async function undoToBaseline() {
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await same(baseline, 'A single undo restores the entire pre-gesture canvas');
  }
  const corners = [];
  for (const corner of ['se', 'nw', 'ne', 'sw']) {
    await drag(corner);
    const changed = await waitCanvas(value => !!value.nodes[id]?.frame), frame = changed.nodes[id].frame;
    assert.ok(frame.width > automatic.width / (await preview.locator('.overlay-stage').evaluate(stage => stage.getBoundingClientRect().width / 1920)) + 10);
    assert.ok(frame.height > 23);
    assert.equal(changed.nodes[id].scale, baseline.nodes[id].scale, 'A normal drag changes the frame without changing glyph scale');
    assert.equal((await geometry()).fontSize, automatic.fontSize);
    await undoToBaseline();
    await page.getByRole('button', { name: '重做', exact: true }).click(); await same(changed, 'A single redo restores the entire gesture');
    await undoToBaseline(); corners.push(corner);
  }
  await drag('se', true);
  await preview.waitForFunction(async id => ((await import('/src/state/store.ts')).settingsStore.get().canvas.nodes[id]?.scale || 1) > 1.05, id);
  const altCanvas = await canvas(); assert.equal(altCanvas.nodes[id].frame, undefined, 'Alt drag scales glyphs without creating a text frame');
  await undoToBaseline();
  await drag('se');
  await page.getByRole('spinbutton', { name: '文字区域宽度' }).waitFor();
  const width = page.getByRole('spinbutton', { name: '文字区域宽度' }); await width.fill('44'); await width.blur();
  const overflow = page.getByRole('combobox', { name: '文字溢出显示' });
  fs.mkdirSync(evidence, { recursive: true });
  for (const mode of ['visible', 'clip', 'ellipsis']) {
    await overflow.selectOption(mode);
    await preview.waitForFunction(({ id, mode }) => { const element = document.querySelector(`[data-ui-node="${id}"]`), style = getComputedStyle(element), pseudo = getComputedStyle(element, '::after'); return style.overflow === (mode === 'visible' ? 'visible' : 'hidden') && pseudo.overflow === style.overflow && style.textOverflow === (mode === 'ellipsis' ? 'ellipsis' : 'clip'); }, { id, mode });
    const measured = await geometry();
    if (mode === 'visible') {
      assert.equal(measured.parentOverflow, 'visible', 'Visible overflow must also release the original .player-info clipping');
      assert.equal(await node.evaluate(element => element.closest('.player-info').getAttribute('data-canvas-unclip')), 'true');
    } else assert.equal(measured.parentOverflow, automatic.parentOverflow, 'Clipped modes restore the native ancestor policy');
    await preview.locator('.roster.left .player-row').first().screenshot({ path: path.join(evidence, mode + '.png') });
  }
  await page.getByRole('button', { name: '保存 UI', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.canvas-save')?.disabled === true);
  assert.ok((await request('/api/settings')).canvas.nodes[id].frame, 'First persist the resized area so removing it is a real saved change');
  await page.getByRole('button', { name: '恢复自动大小', exact: true }).click();
  await same(baseline, 'Removing the frame restores the original canvas values');
  await page.getByRole('button', { name: '保存 UI', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.canvas-save')?.disabled === true);
  const saved = await request('/api/settings'); assert.equal(saved.canvas.nodes[id].frame, undefined); assert.equal(saved.canvas.nodes[id].scale, undefined);
  assert.equal((await geometry()).fontSize, automatic.fontSize);
  const restored = await geometry();
  assert.ok(Math.abs(restored.width - automatic.width) < 1); assert.ok(Math.abs(restored.height - automatic.height) < 1);
  assert.equal(await node.evaluate(element => element.closest('.player-info').getAttribute('data-canvas-unclip')), null);
  // Exercise the real creation flow too: custom text metadata intentionally has
  // different stock-node flags, and must still enter the frame resize path.
  const tools = page.getByRole('navigation', { name: '设计工具' });
  const customTextTypes = [];
  async function waitCanvas(predicate) {
    const deadline = Date.now() + 12_000;
    do { const value = await canvas(); if (predicate(value)) return value; await new Promise(resolve => setTimeout(resolve, 40)); } while (Date.now() < deadline);
    assert.fail('Custom canvas gesture did not reach the expected state: ' + JSON.stringify(await canvas()));
  }
  async function newlyCreated(type, action) {
    const before = new Set((await canvas()).elements.map(element => element.id));
    await action();
    const next = await waitCanvas(value => value.elements.some(element => element.type === type && !before.has(element.id)));
    return next.elements.find(element => element.type === type && !before.has(element.id));
  }
  for (const type of ['text', 'gsi', 'setting']) {
    const created = await newlyCreated(type, async () => {
      if (type === 'text' || type === 'gsi') await tools.getByRole('button', { name: type === 'text' ? '新增文字' : '新增GSI', exact: true }).click();
      else {
        await page.locator('.canvas-toolbar').getByRole('button', { name: '主界面控件', exact: true }).click();
        await page.getByRole('button', { name: '添加控件', exact: true }).click();
        await page.getByRole('button', { name: '添加到画布', exact: true }).click();
        await page.getByRole('button', { name: '关闭主界面控件', exact: true }).click();
      }
    });
    const customNode = preview.locator(`[data-ui-node="${created.id}"]`);
    await customNode.waitFor();
    const font = await customNode.evaluate(element => getComputedStyle(element).fontSize);
    for (const corner of ['se', 'nw', 'ne', 'sw']) {
      const beforeGesture = await canvas();
      await drag(corner);
      const afterGesture = await waitCanvas(value => !!value.nodes[created.id]?.frame);
      const changed = afterGesture.nodes[created.id];
      assert.ok(changed.frame.width > created.width && changed.frame.height > created.height, `${type}/${corner} changes frame size`);
      assert.equal(changed.scale, beforeGesture.nodes[created.id].scale, `${type}/${corner} must not scale glyphs`);
      assert.equal(afterGesture.elements.find(element => element.id === created.id).fontSize, created.fontSize);
      assert.equal(await customNode.evaluate(element => getComputedStyle(element).fontSize), font);
      await page.waitForFunction(width => Number(document.querySelector('[aria-label="元素宽度"]').value) === width, changed.frame.width);
      assert.equal(Number(await page.getByRole('spinbutton', { name: '文字区域宽度', exact: true }).inputValue()), changed.frame.width, 'The two width controls represent the same current frame');
      if (type === 'text' && corner === 'se') {
        const manual = Math.round(changed.frame.width + 25);
        const elementWidth = page.getByRole('spinbutton', { name: '元素宽度', exact: true });
        await elementWidth.fill(String(manual)); await elementWidth.blur();
        await waitCanvas(value => value.nodes[created.id]?.frame?.width === manual);
        await page.getByRole('button', { name: '撤销', exact: true }).click(); await same(afterGesture, 'Manual element width edit is independently undoable');
      }
      for (const mode of ['visible', 'clip', 'ellipsis']) {
        await page.getByRole('combobox', { name: '文字溢出显示' }).selectOption(mode);
        await waitCanvas(value => value.nodes[created.id]?.frame?.overflow === mode);
        await preview.waitForFunction(({ id, mode }) => getComputedStyle(document.querySelector(`[data-ui-node="${id}"]`)).overflow === (mode === 'visible' ? 'visible' : 'hidden'), { id: created.id, mode });
        if (mode !== afterGesture.nodes[created.id].frame.overflow) {
          await page.getByRole('button', { name: '撤销', exact: true }).click(); await same(afterGesture, 'Changed overflow selection has a separate history entry');
        } else await same(afterGesture, 'Selecting the existing overflow mode is a no-op');
      }
      await page.getByRole('button', { name: '撤销', exact: true }).click(); await same(beforeGesture, `A single undo restores the ${type}/${corner} resize`);
    }
    customTextTypes.push(type);
  }
  const nonTextScaleTypes = [];
  for (const type of ['image', 'rectangle']) {
    const created = await newlyCreated(type, async () => {
      await tools.getByRole('button', { name: type === 'image' ? '新增图片' : '新增边框', exact: true }).click();
      if (type === 'rectangle') {
        const bounds = await page.locator('.canvas-viewport').boundingBox();
        await page.mouse.move(bounds.x + bounds.width * .48, bounds.y + bounds.height * .48); await page.mouse.down();
        await page.mouse.move(bounds.x + bounds.width * .68, bounds.y + bounds.height * .65, { steps: 5 }); await page.mouse.up();
      }
    });
    const beforeGesture = await canvas(), handle = page.getByRole('button', { name: '缩放 se', exact: true });
    await handle.waitFor(); const bounds = await handle.boundingBox();
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2); await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width / 2 + 40, bounds.y + bounds.height / 2 + 20, { steps: 5 }); await page.mouse.up();
    const changed = await waitCanvas(value => (value.nodes[created.id]?.scale || 1) > 1.05);
    assert.equal(changed.nodes[created.id].frame, undefined, `${type} still uses scale, not a text frame`);
    assert.equal(changed.elements.find(element => element.id === created.id).width, created.width);
    await page.getByRole('button', { name: '撤销', exact: true }).click(); await same(beforeGesture, `A single undo restores ${type} scaling`);
    nonTextScaleTypes.push(type);
  }
  assert.deepEqual(errors, []);
  const result = { ok: true, headless: true, initiallyNoFrame: true, directCornerDragCreatesFrame: corners, fontAndScaleUnchanged: true, altDragScalesWithoutFrame: true, singleGestureUndoRedo: true, visibleOverflowReleasesAncestors: true, clipEllipsisRestoreAncestors: true, removeAndSaveRestoresAutomaticGeometry: true, createdTextTypesUseFrames: customTextTypes, createdImageAndShapeUseScale: nonTextScaleTypes, customElementWidthSyncedToFrame: true, customElementWidthEditChangesFrame: true, errors };
  fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify(result, null, 2) + '\n'); console.log(JSON.stringify(result));
} catch (error) {
  fs.mkdirSync(evidence, { recursive: true }); await page?.screenshot({ path: path.join(evidence, 'failure.png') }).catch(() => {}); throw error;
} finally {
  await browser?.close(); await vite?.close(); await service?.close();
  assert.equal(path.dirname(directory), os.tmpdir()); assert.ok(path.basename(directory).startsWith('fluent-text-gesture-')); fs.rmSync(directory, { recursive: true, force: true });
}
