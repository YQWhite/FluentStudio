import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createServer as createViteServer } from 'vite';
import { chromium } from 'playwright';
import { startServer } from '../server/index.mjs';
import { defaults } from '../shared/model.mjs';
import { createCanvasElement } from '../shared/canvas-elements.mjs';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-canvas-consistency-'));
let service, vite, browser;
const errors = [], metrics = {};
const idleMilliseconds = process.argv.includes('--quick') ? 1000 : 60000;
let scope = { userId: 'browser-user', workspaceId: null, generation: 1, switching: false };
try {
  service = await startServer({ port: 0, dataDir, getWorkspaceContext: () => scope });
  await service.listenIn.command({ action: 'preferences', recognition: false });
  const initial = structuredClone(defaults);
  initial.canvas.elements = Array.from({ length: 128 }, (_, index) => createCanvasElement('text', { id: `custom_idle${index}`, text: `Static ${index}`, width: 100, height: 24 }));
  initial.canvas.nodes = Object.fromEntries(initial.canvas.elements.map((element, index) => [element.id, { x: (index % 16) / 16, y: Math.floor(index / 16) / 10 }]));
  service.importUserConfiguration(initial);
  service.hudOutput.configure({ enabled: false });
  const target = `http://127.0.0.1:${service.port}`;
  const get = async route => (await fetch(target + '/api/' + route)).json();
  const proxy = { target, configure(instance) { instance.on('proxyReq', req => req.removeHeader('origin')); instance.on('proxyReqWs', req => req.removeHeader('origin')); } };
  vite = await createViteServer({ server: { port: 0, host: '127.0.0.1', hmr: false, proxy: { '/api': proxy, '/uploads': proxy, '/socket.io': { ...proxy, ws: true } } } });
  await vite.listen(); const base = `http://127.0.0.1:${vite.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true, args: ['--js-flags=--expose-gc'] });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, acceptDownloads: true });
  page.on('pageerror', error => errors.push(error.message)); page.on('dialog', dialog => dialog.accept());
  await page.addInitScript(({ version }) => {
    localStorage.setItem('fluent.locale.selection', 'zh-CN'); localStorage.setItem('fluent.locale.confirmedVersion', version);
    window.__canvasReads = 0; window.__canvasMeasurements = 0;
    const original = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function(...args) {
      if (new Error().stack?.includes('CanvasEditor')) {
        window.__canvasReads++;
        if (this.classList.contains('overlay-stage')) window.__canvasMeasurements++;
      }
      return original.apply(this, args);
    };
  }, { version: JSON.parse(fs.readFileSync('package.json', 'utf8')).version });
  await page.goto(base); await page.getByRole('button', { name: /画布编辑/ }).click();
  const iframe = page.frameLocator('iframe[title="画布实时预览"]');
  await iframe.locator('[data-ui-node="scoreboard"]').waitFor();
  await page.getByRole('combobox', { name: '预览场景' }).selectOption('break');
  await iframe.locator('[data-ui-node="custom_idle127"]').waitFor(); await page.waitForTimeout(1200);
  const preview = page.frames().find(frame => frame.url().includes('/preview?editor=1'));
  await preview.evaluate(() => { window.__canvasReads = 0; window.__canvasMeasurements = 0; });
  console.log(`Measuring static 128-element editor for ${idleMilliseconds} milliseconds.`);
  await page.waitForTimeout(idleMilliseconds / 2);
  console.log('Static editor measurement halfway complete.');
  await page.waitForTimeout(idleMilliseconds / 2);
  metrics.idle = { milliseconds: idleMilliseconds, ...await preview.evaluate(() => ({ reads: window.__canvasReads, measurements: window.__canvasMeasurements })) };
  console.log(JSON.stringify({ idle: metrics.idle }));
  assert.equal(metrics.idle.measurements, 0, JSON.stringify(metrics.idle));
  // Free a slot after measuring the supported 128-element maximum, so save-time add stays valid.
  await page.getByRole('textbox', { name: '搜索图层' }).fill('custom_idle127');
  await page.locator('[data-layer-id="custom_idle127"] .canvas-layer-name').click();
  await page.getByRole('button', { name: '删除选中元素', exact: true }).click();
  await page.getByRole('textbox', { name: '搜索图层' }).fill('');
  await page.getByRole('combobox', { name: '预览场景' }).selectOption('game');
  await page.locator('[data-layer-id="scoreboard"] .canvas-layer-name').click();
  await page.getByRole('tab', { name: '属性', exact: true }).click();
  const x = page.getByRole('spinbutton', { name: '相对父层 X 百分比' });
  await x.fill('10');
  let releaseResponse, observedCommit;
  const committed = new Promise(resolve => { observedCommit = resolve; });
  const responseGate = new Promise(resolve => { releaseResponse = resolve; });
  await page.route('**/api/layouts/*/save', async route => {
    const response = await route.fetch(); observedCommit(); await responseGate; await route.fulfill({ response });
  }, { times: 1 });
  await page.getByRole('button', { name: '保存 UI', exact: true }).click(); await committed;
  await page.getByRole('button', { name: '新增文字', exact: true }).click();
  const addedId = await page.locator('.canvas-layer-row.selected').getAttribute('data-layer-id');
  await page.getByRole('tab', { name: '图层', exact: true }).click();
  await page.locator('[data-layer-id="scoreboard"] .canvas-layer-name').click();
  await page.getByRole('tab', { name: '属性', exact: true }).click(); await x.fill('12');
  releaseResponse();
  await page.getByText('提交的版本已保存；保存期间的新修改仍在草稿中，请再次保存。', { exact: true }).waitFor();
  assert.equal(await x.inputValue(), '12');
  assert.equal((await get('settings')).canvas.elements.length, 127);
  await page.getByRole('button', { name: '撤销', exact: true }).click(); assert.equal(await x.inputValue(), '10');
  await page.getByRole('button', { name: '重做', exact: true }).click(); assert.equal(await x.inputValue(), '12');
  await page.getByRole('button', { name: '保存 UI', exact: true }).click();
  await page.getByText('画布布局已保存，所有输出同步生效。', { exact: true }).waitFor();
  const originalSaved = structuredClone(service.getSettings());
  assert.ok(originalSaved.canvas.elements.some(element => element.id === addedId)); assert.equal(originalSaved.canvas.nodes.scoreboard.x, .12);
  // Preserve an unsaved draft through a full, same-ID workspace replacement.
  await x.fill('17'); scope = { ...scope, workspaceId: 'team-B', generation: 2 }; service.invalidateWorkCopy(); service.importUserConfiguration(structuredClone(defaults));
  await page.getByRole('button', { name: '下载恢复草稿', exact: true }).waitFor();
  assert.equal(await x.inputValue(), '17'); assert.equal(await page.getByRole('button', { name: '保存 UI', exact: true }).isDisabled(), true);
  const downloading = page.waitForEvent('download'); await page.getByRole('button', { name: '下载恢复草稿', exact: true }).click();
  const draftPath = path.join(dataDir, 'recovery.json'); await (await downloading).saveAs(draftPath);
  const downloaded = JSON.parse(fs.readFileSync(draftPath, 'utf8')); assert.equal(downloaded.configuration.canvas.nodes.scoreboard.x, .17); assert.equal(downloaded.source.workCopy.workspaceId, null);
  await page.getByRole('button', { name: '在原工作副本另存', exact: true }).click();
  await page.getByText('请先回到草稿原来的账号和工作空间后另存；也可下载恢复草稿。', { exact: true }).waitFor();
  scope = { ...scope, workspaceId: null, generation: 3 }; service.invalidateWorkCopy(); service.importUserConfiguration(originalSaved);
  await page.getByRole('button', { name: '在原工作副本另存', exact: true }).click();
  await page.getByText('布局已保存；正式输出继续使用当前启用的布局。', { exact: true }).waitFor();
  const recovered = await get('layouts'); assert.equal(recovered.items.length, 2); assert.equal(service.getSettings().canvas.nodes.scoreboard.x, .12);
  assert.ok(recovered.items.some(item => item.id !== recovered.activeId && item.configuration.canvas.nodes.scoreboard.x === .17));
  // The iframe owns match, GSI and status, including transport reconnects.
  await page.getByRole('combobox', { name: '预览场景' }).selectOption('technical');
  await preview.evaluate(async () => {
    const store = await import('/src/state/store.ts'); window.__phaseSamples = [];
    // Every observer sees the complete editor frame, including the first simulated tick.
    store.statusStore.set({ ...store.statusStore.get(), mode: 'live', connected: false });
    store.gsiStore.set({});
    const atomic = [], unsubscribes = [store.matchStore, store.gsiStore, store.statusStore].map(atom => atom.subscribe(() => atomic.push({ phase: store.matchStore.get().phase, raw: store.gsiStore.get().phase_countdowns?.phase, mode: store.statusStore.get().mode, connected: store.statusStore.get().connected })));
    store.setEditorPreview({ match: { ...store.matchStore.get(), phase: 'paused' }, gsi: { phase_countdowns: { phase: 'paused' } }, status: { mode: 'demo', connected: true } });
    unsubscribes.forEach(unsubscribe => unsubscribe());
    if (atomic.length !== 3 || atomic.some(sample => sample.phase !== 'paused' || sample.raw !== 'paused' || sample.mode !== 'demo' || !sample.connected)) throw new Error('Editor observers saw a partial simulation frame: ' + JSON.stringify(atomic));
    window.__phaseUnsubscribe = store.gsiStore.subscribe(() => {
      const match = store.matchStore.get(), raw = store.gsiStore.get(), status = store.statusStore.get();
      window.__phaseSamples.push({ phase: match.phase, raw: raw.phase_countdowns?.phase, mode: status.mode, connected: status.connected });
    });
  });
  await page.waitForTimeout(4000);
  service.hudOutput.configure({ enabled: true }); await page.waitForTimeout(500);
  service.hudOutput.configure({ enabled: false }); await page.waitForTimeout(500);
  for (const socket of service.io.sockets.sockets.values()) if (socket.handshake.auth?.scope === 'editor') socket.conn.close();
  await page.waitForTimeout(5000);
  const phases = await preview.evaluate(() => { window.__phaseUnsubscribe(); return window.__phaseSamples; });
  assert.ok(phases.length >= 50, phases.length);
  assert.ok(phases.every(sample => sample.phase === 'paused' && sample.raw === 'paused' && sample.mode === 'demo' && sample.connected), JSON.stringify(phases.filter(sample => sample.phase !== 'paused' || sample.raw !== 'paused' || sample.mode !== 'demo' || !sample.connected).slice(0, 5)));
  metrics.technicalSamples = phases.length;
  // The exact runtime hook keeps only active custom-text nodes across 100 DOM replacements.
  const runtimePage = await browser.newPage(); await runtimePage.goto(base);
  await runtimePage.evaluate(async () => { window.__runtimeHarness = (await import('/scripts/fixtures/canvas-runtime-harness.tsx')).mount(); });
  await runtimePage.locator('[data-canvas-custom="true"]').waitFor();
  await runtimePage.evaluate(async () => { for (let index = 0; index < 100; index++) await window.__runtimeHarness.next(); });
  const cdp = await runtimePage.context().newCDPSession(runtimePage); await cdp.send('HeapProfiler.collectGarbage'); await cdp.send('HeapProfiler.collectGarbage');
  metrics.retainedReplacedNodes = await runtimePage.evaluate(() => window.__runtimeHarness.retained());
  assert.ok(metrics.retainedReplacedNodes <= 2, JSON.stringify(metrics));
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, delayedSavePreservesEditsAndUndo: true, crossWorkspaceDraftPreserved: true, recoveryIsInactiveAndOwned: true, metrics, errors }));
} finally {
  await browser?.close(); await vite?.close(); await service?.close();
  if (path.dirname(dataDir) !== os.tmpdir() || !path.basename(dataDir).startsWith('fluent-canvas-consistency-')) throw new Error('Unexpected test directory');
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
