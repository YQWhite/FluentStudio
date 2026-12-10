import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createServer as createViteServer } from 'vite';
import { chromium } from 'playwright';
import { startServer } from '../server/index.mjs';

// A real control page and preview share a temporary server; no Electron process,
// user settings, fixed production port, or game connection is involved.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-studio-history-'));
const evidence = path.resolve('test-results/studio-history');
const errors = [];
let service, vite, browser, page;
let preview;
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

try {
  service = await startServer({ port: 0, dataDir: directory });
  const backend = `http://127.0.0.1:${service.port}`;
  async function request(route, method = 'GET', body) {
    const response = await fetch(backend + route, {
      method,
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    assert.equal(response.status, 200, `${method} ${route}`);
    return response.json();
  }
  await request('/api/settings', 'PATCH', { stage: 'SERVER STAGE ZERO', event: 'SERVER EVENT ZERO' });
  await request('/api/mode', 'POST', { mode: 'demo' });
  const proxy = {
    target: backend,
    configure(instance) {
      instance.on('proxyReq', outgoing => outgoing.removeHeader('origin'));
      instance.on('proxyReqWs', outgoing => outgoing.removeHeader('origin'));
    },
  };
  vite = await createViteServer({ server: {
    port: 0, host: '127.0.0.1', hmr: false,
    proxy: { '/api': proxy, '/uploads': proxy, '/socket.io': { ...proxy, ws: true } },
  } });
  await vite.listen();
  const base = `http://127.0.0.1:${vite.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  page.setDefaultTimeout(12_000);
  page.on('pageerror', error => errors.push(error.stack || error.message));
  page.on('dialog', dialog => dialog.accept());
  await page.goto(base);
  await page.getByRole('button', { name: /画布编辑/ }).click();
  const frameElement = await page.locator('iframe[title="画布实时预览"]').elementHandle();
  preview = await frameElement.contentFrame();
  assert.ok(preview);
  await preview.locator('[data-ui-node="scoreboard.stage"]').waitFor();

  // Read the same store the real preview renderer consumes, rather than React
  // internals or a mock of the editor's undo implementation.
  async function previewState() {
    return preview.evaluate(async () => {
      const settings = (await import('/src/state/store.ts')).settingsStore.get();
      return { canvas: settings.canvas, studio: settings.studio, stage: settings.stage, event: settings.event };
    });
  }
  async function until(predicate, label) {
    const deadline = Date.now() + 12_000;
    let value;
    do {
      value = await previewState();
      if (predicate(value)) return value;
      assert.deepEqual(errors, [], 'No browser errors while waiting for ' + label);
      await pause(50);
    } while (Date.now() < deadline);
    assert.fail(`${label}\nLatest preview: ${JSON.stringify(value)}`);
  }
  async function sameState(expected, label) {
    return until(value => JSON.stringify(value) === JSON.stringify(expected), label);
  }
  async function commit(label, value) {
    const input = page.getByRole('textbox', { name: label, exact: true });
    await input.fill(value);
    await input.blur();
  }
  async function shortcut(key) {
    // A focused text input intentionally owns its normal text undo. Focus a
    // non-editable toolbar title to exercise the actual global canvas shortcut.
    await page.locator('.canvas-toolbar > div').first().click();
    await page.keyboard.press(key);
  }
  async function selectLayer(id) {
    await page.getByRole('tab', { name: '图层', exact: true }).click();
    const search = page.getByRole('textbox', { name: '搜索图层' });
    await search.fill(id);
    await page.locator(`[data-layer-id="${id}"] .canvas-layer-name`).click();
    await search.fill('');
    await page.getByRole('tab', { name: '属性', exact: true }).click();
  }
  async function save() {
    await page.getByRole('button', { name: '保存 UI', exact: true }).click();
    await page.getByText('画布布局已保存，所有输出同步生效。', { exact: true }).waitFor();
    await page.waitForFunction(() => document.querySelector('.canvas-save')?.disabled === true);
  }

  const baseline = await until(value => value.stage === 'SERVER STAGE ZERO', 'Initial server configuration reaches preview');
  assert.equal(baseline.studio.fields.length, 0);
  const checkpoints = [baseline];
  await page.locator('.canvas-toolbar').getByRole('button', { name: '主界面控件', exact: true }).click();
  await page.getByRole('button', { name: '添加控件', exact: true }).click();
  const fieldId = await page.getByRole('combobox', { name: '编辑自定义控件' }).inputValue();
  checkpoints.push(await until(value => value.studio.fields.some(field => field.id === fieldId), 'Add field'));
  await commit('控件显示名称', 'History Text');
  checkpoints.push(await until(value => value.studio.fields[0]?.label === 'History Text', 'Change field name'));
  await page.locator('.studio-editor-advanced > summary').click();
  await commit('控件默认值', 'HISTORY DEFAULT');
  checkpoints.push(await until(value => value.studio.fields[0]?.defaultValue === 'HISTORY DEFAULT', 'Change field default'));
  await commit('控件当前值', 'HISTORY CURRENT');
  checkpoints.push(await until(value => value.studio.values[fieldId] === 'HISTORY CURRENT', 'Change field current value'));
  await page.getByRole('button', { name: '添加到画布', exact: true }).click();
  checkpoints.push(await until(value => value.canvas.elements.some(element => element.fieldId === fieldId), 'Add bound custom element'));
  const customId = checkpoints.at(-1).canvas.elements.find(element => element.fieldId === fieldId).id;
  await preview.locator(`[data-ui-node="${customId}"]`).filter({ hasText: 'HISTORY CURRENT' }).waitFor();
  await selectLayer('scoreboard.stage');
  await page.getByRole('combobox', { name: '画布数据来源' }).selectOption('custom');
  checkpoints.push(await until(value => value.canvas.nodes['scoreboard.stage']?.binding?.fieldId === fieldId, 'Bind built-in stage to field'));
  await preview.locator('[data-ui-node="scoreboard.stage"][data-canvas-rendered="HISTORY CURRENT"]').waitFor();
  assert.equal((await request('/api/settings')).studio.fields.length, 0, 'All history edits remain an unsaved private draft');

  for (let index = checkpoints.length - 2; index >= 0; index--) {
    await shortcut('Control+z');
    await sameState(checkpoints[index], `Undo unified canvas/schema/value operation ${index + 1}`);
  }
  assert.equal(await page.getByRole('button', { name: '撤销', exact: true }).isDisabled(), true);
  assert.equal(await page.getByRole('button', { name: '保存 UI', exact: true }).isDisabled(), true);
  for (let index = 0; index < 12; index++) await shortcut('Control+z');
  await sameState(baseline, 'Repeated undo at empty history is a stable no-op');
  assert.equal(await page.locator('.studio-editor-empty').isVisible(), true);
  assert.deepEqual(errors, []);
  for (let index = 1; index < checkpoints.length; index++) {
    await shortcut(index % 2 ? 'Control+Shift+z' : 'Control+y');
    await sameState(checkpoints[index], `Redo unified canvas/schema/value operation ${index}`);
  }
  assert.equal(await page.getByRole('button', { name: '重做', exact: true }).isDisabled(), true);
  await save();
  assert.equal((await request('/api/settings')).canvas.nodes['scoreboard.stage'].binding.fieldId, fieldId);

  // Create a live setting proxy and its visible canvas element, then exercise
  // incoming settings while the editor deliberately keeps a dirty local draft.
  await page.getByRole('button', { name: '使用已有设置', exact: true }).click();
  await page.getByRole('combobox', { name: '已有设置字段' }).selectOption('stage');
  await page.getByRole('button', { name: '创建此设置的控件', exact: true }).click();
  const proxyId = await page.getByRole('combobox', { name: '编辑自定义控件' }).inputValue();
  await commit('控件显示名称', 'History Stage Mirror');
  await page.getByRole('button', { name: '添加到画布', exact: true }).click();
  const withProxy = await until(value => value.canvas.elements.some(element => element.fieldId === proxyId), 'Add stage proxy element');
  const proxyElementId = withProxy.canvas.elements.find(element => element.fieldId === proxyId).id;
  await save();
  await commit('控件当前值', 'LOCAL UNSAVED STAGE');
  await until(value => value.stage === 'LOCAL UNSAVED STAGE', 'Proxy edit enters unified dirty configuration');
  await page.getByRole('combobox', { name: '编辑自定义控件' }).selectOption(fieldId);
  await commit('控件当前值', 'LOCAL UNSAVED CURRENT');
  await until(value => value.studio.values[fieldId] === 'LOCAL UNSAVED CURRENT', 'Standalone field value remains a dirty draft');
  const latest = await request('/api/settings');
  await request('/api/settings', 'PATCH', {
    stage: 'SERVER STAGE NEW', event: 'SERVER EVENT NEW',
    studio: { ...latest.studio, values: { ...latest.studio.values, [fieldId]: 'SERVER CUSTOM NEW' } },
  });
  await page.waitForFunction(async () => {
    const settings = (await import('/src/state/store.ts')).settingsStore.get();
    return settings.stage === 'SERVER STAGE NEW' && settings.studio.values[Object.keys(settings.studio.values)[0]] !== 'LOCAL UNSAVED CURRENT';
  });
  assert.equal((await previewState()).stage, 'LOCAL UNSAVED STAGE', 'Incoming server state cannot overwrite the local dirty preview');
  await page.getByRole('button', { name: '取消修改', exact: true }).click();
  const discarded = await until(value => value.stage === 'SERVER STAGE NEW'
    && value.event === 'SERVER EVENT NEW' && value.studio.values[fieldId] === 'SERVER CUSTOM NEW',
  'Discard loads the newest server configuration, not the pre-edit snapshot');
  await preview.locator(`[data-ui-node="${proxyElementId}"]`).filter({ hasText: 'SERVER STAGE NEW' }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: '控件当前值', exact: true }).inputValue(), 'SERVER CUSTOM NEW');
  await page.getByRole('combobox', { name: '编辑自定义控件' }).selectOption(proxyId);
  assert.equal(await page.getByRole('textbox', { name: '控件当前值', exact: true }).inputValue(), 'SERVER STAGE NEW');
  assert.equal(await page.getByRole('button', { name: '保存 UI', exact: true }).isDisabled(), true);
  await page.getByRole('combobox', { name: '编辑自定义控件' }).selectOption(fieldId);
  await commit('控件显示名称', 'History Text After Discard');
  await until(value => value.studio.fields.find(field => field.id === fieldId)?.label === 'History Text After Discard', 'Edit another property after discard');
  await save();
  const final = await request('/api/settings');
  assert.equal(final.stage, 'SERVER STAGE NEW', 'Saving another property must preserve the latest server stage');
  assert.equal(final.event, 'SERVER EVENT NEW');
  assert.equal(final.studio.values[fieldId], 'SERVER CUSTOM NEW');
  assert.equal(final.studio.fields.find(field => field.id === fieldId).label, 'History Text After Discard');
  assert.equal(final.studio.fields.find(field => field.id === proxyId).settingPath, 'stage');
  assert.deepEqual(final.canvas, discarded.canvas);
  assert.deepEqual(errors, []);
  fs.mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: path.join(evidence, 'after-discard-save.png') });
  const result = {
    ok: true, unifiedHistoryOperations: checkpoints.length - 1,
    fieldDefaultAndCurrentUndoRedo: true, customAndBuiltInBindingUndoRedo: true,
    repeatedEmptyUndoSafe: true, dirtyPreviewIsolated: true,
    discardUsesLatestServerFieldsAndPreview: true, unrelatedSavePreservesServerChanges: true,
    headless: true, backendPort: service.port, errors,
  };
  fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result));
} catch (error) {
  fs.mkdirSync(evidence, { recursive: true });
  await page?.screenshot({ path: path.join(evidence, 'failure.png') }).catch(() => {});
  fs.writeFileSync(path.join(evidence, 'failure.json'), JSON.stringify({ error: error.stack || String(error), errors }, null, 2) + '\n');
  throw error;
} finally {
  await browser?.close();
  await vite?.close();
  await service?.close();
  assert.ok(path.dirname(directory) === os.tmpdir() && path.basename(directory).startsWith('fluent-studio-history-'));
  fs.rmSync(directory, { recursive: true, force: true });
}
