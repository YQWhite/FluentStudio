import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createServer as createViteServer } from 'vite';
import { chromium } from 'playwright';
import { startServer } from '../server/index.mjs';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-canvas-delete-'));
let service, vite, browser;
try {
  service = await startServer({ port: 0, dataDir }); const target = `http://127.0.0.1:${service.port}`;
  await fetch(target + '/api/mode', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'demo' }) });
  const proxy = { target, configure(instance) { instance.on('proxyReq', (req) => req.removeHeader('origin')); instance.on('proxyReqWs', (req) => req.removeHeader('origin')); } };
  vite = await createViteServer({ server: { port: 0, host: '127.0.0.1', strictPort: false, hmr: false, proxy: { '/api': proxy, '/uploads': proxy, '/socket.io': { ...proxy, ws: true } } } });
  await vite.listen(); const origin = `http://127.0.0.1:${vite.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true }); const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const errors = []; page.on('pageerror', (error) => errors.push(error.message)); page.on('dialog', (dialog) => dialog.accept());
  async function openEditor() { await page.locator('.sidebar nav').getByRole('button', { name: /画布编辑/ }).click(); await page.locator('.canvas-editor').waitFor(); await page.frameLocator('iframe[title="画布实时预览"]').locator('[data-ui-node="scoreboard"]').waitFor({ state: 'attached' }); }
  const preview = page.frameLocator('iframe[title="画布实时预览"]');
  const row = (id) => page.locator(`[data-layer-id="${id}"] .canvas-layer-name`);
  async function select(id) { await page.getByRole('textbox', { name: '搜索图层' }).fill(id); await row(id).click(); await page.getByRole('textbox', { name: '搜索图层' }).fill(''); }
  const settings = async () => (await (await fetch(target + '/api/settings')).json());
  await page.goto(origin); await openEditor(); await select('scoreboard');
  await page.getByRole('spinbutton', { name: '相对父层 X 百分比' }).fill('10'); await page.getByRole('button', { name: '保存布局', exact: true }).click();
  await page.getByRole('button', { name: '锁定 顶部分数板', exact: true }).click(); await row('scoreboard').focus(); await page.keyboard.press('Delete');
  assert.equal(await row('scoreboard').count(), 1, 'Locked stock elements cannot be deleted');
  await page.getByRole('button', { name: '解锁 顶部分数板', exact: true }).click(); await row('scoreboard').focus(); await page.keyboard.press('Delete');
  await page.waitForFunction(() => !document.querySelector('[data-layer-id="scoreboard"]'));
  assert.equal(await preview.locator('.scoreboard').evaluate((element) => getComputedStyle(element).display), 'none');
  await page.getByRole('button', { name: '撤销', exact: true }).click(); await row('scoreboard').waitFor();
  await page.getByRole('button', { name: '重做', exact: true }).click(); await page.getByRole('button', { name: '保存布局', exact: true }).click();
  assert.equal((await settings()).canvas.nodes.scoreboard.deleted, true);
  await page.reload(); await openEditor(); await page.getByRole('checkbox', { name: '显示已删除图层' }).check(); await row('scoreboard').waitFor();
  assert.equal(await page.locator('[data-layer-id="scoreboard"]').getAttribute('data-layer-deleted'), 'true');
  await page.getByRole('button', { name: '恢复 顶部分数板', exact: true }).click(); await select('scoreboard');
  assert.equal(Number(await page.getByRole('spinbutton', { name: '相对父层 X 百分比' }).inputValue()), 10, 'Restoring preserves the original stock ID and overrides');
  await page.getByRole('button', { name: '保存布局', exact: true }).click();
  assert.equal((await settings()).canvas.nodes.scoreboard.deleted, undefined);
  await select('radar'); await row('radar').click({ button: 'right' });
  await page.locator('.canvas-context-menu').getByRole('button', { name: '删除选中元素', exact: true }).click();
  await page.getByRole('button', { name: '恢复 比赛小地图', exact: true }).click();
  await page.getByRole('combobox', { name: '新增元素', exact: true }).selectOption('text');
  const customId = await page.locator('.canvas-layer-row.selected').getAttribute('data-layer-id'); assert.match(customId, /^custom_/);
  const text = page.getByRole('textbox', { name: '文字内容', exact: true }); await text.fill('Keyboard protected'); await text.focus(); await page.keyboard.press('Backspace');
  assert.equal(await row(customId).count(), 1, 'Backspace inside a text input cannot delete the selected element');
  await text.blur(); await select('scoreboard'); await row(customId).click({ modifiers: ['Shift'] });
  await page.getByRole('textbox', { name: '分组名称', exact: true }).fill('Delete Mixed'); await page.getByRole('button', { name: '分组', exact: true }).click();
  const group = page.locator('.canvas-group').filter({ hasText: 'Delete Mixed' }).locator('button').first(); await group.click(); await group.focus(); await page.keyboard.press('Backspace');
  assert.equal(await row(customId).count(), 0, 'Group deletion removes custom elements');
  await page.getByRole('button', { name: '保存布局', exact: true }).click();
  const final = (await settings()).canvas; assert.equal(final.elements.some((entry) => entry.id === customId), false);
  assert.equal(final.canvas, undefined); assert.equal(final.nodes.scoreboard.deleted, true); assert.equal(final.nodes[customId], undefined);
  assert.deepEqual(final.groups.find((entry) => entry.name === 'Delete Mixed').nodes, ['scoreboard']);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, stockSoftDelete: true, customHardDelete: true, locks: true, undoRedo: true, saveReloadRestore: true, contextDelete: true, mixedGroupDelete: true, keyboardInputGuard: true, errors }, null, 2));
} finally { await browser?.close(); await vite?.close(); await service?.close(); fs.rmSync(dataDir, { recursive: true, force: true }); }
