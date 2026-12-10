import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const out = path.resolve('test-results/canvas-layouts-ui'); fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'index.html'), '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body><div id="root"></div><script type="module" src="./harness.tsx"></script></body></html>');
fs.writeFileSync(path.join(out, 'harness.tsx'), `import React,{useState}from'react';import{createRoot}from'react-dom/client';import CanvasLayouts from'../../src/studio/CanvasLayouts';import'../../src/styles/base.css';import'../../src/styles/canvas-editor.css';window.edits=[];window.messages=[];function App(){const[library,setLibrary]=useState({version:1,activeId:'layout-a',items:[{id:'layout-a',name:'默认布局',configuration:{},createdAt:0,updatedAt:0},{id:'layout-b',name:'备用布局',configuration:{},createdAt:0,updatedAt:0}]}),[editing,setEditing]=useState('layout-a'),[dirty,setDirty]=useState(false);window.dirty=setDirty;return <div className="canvas-editor"><CanvasLayouts library={library} editingId={editing} dirty={dirty} busy={false} onLibrary={next=>{setLibrary(next);setEditing(id=>next.items.some(item=>item.id===id)?id:next.activeId)}} onEdit={id=>{window.edits.push(id);if(!dirty)setEditing(id)}} onMessage={text=>window.messages.push(text)}/></div>}createRoot(document.getElementById('root')).render(<App/>);`);
let model = { version: 1, activeId: 'layout-a', items: [{ id: 'layout-a', name: '默认布局', configuration: {}, createdAt: 0, updatedAt: 0 }, { id: 'layout-b', name: '备用布局', configuration: {}, createdAt: 0, updatedAt: 0 }] };
let count = 0;
const calls = [], errors = [];
const vite = await createServer({ server: { host: '127.0.0.1', port: 0, hmr: false }, logLevel: 'error' }); await vite.listen();
let browser;
try {
  browser = await chromium.launch({ headless: true }); const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  page.on('pageerror', (error) => errors.push(error.message)); page.on('dialog', (dialog) => dialog.accept());
  await page.route('**/api/layouts**', (route) => {
    const request = route.request(), url = new URL(request.url()), method = request.method();
    const raw = request.postDataBuffer(); let body = {}; try { body = request.postDataJSON() || {}; } catch {}
    calls.push({ method, path: url.pathname, query: url.search, body });
    const reply = (json, status = 200) => route.fulfill({ status, json });
    if (url.pathname === '/api/layouts/export') return route.fulfill({ contentType: 'application/zip', body: Buffer.from('layout fixture bytes') });
    if (url.pathname === '/api/layouts/import') {
      assert.equal(request.headers()['content-type'], 'application/octet-stream');
      if (raw[0] === 0xee) return reply({ error: '<b>布局包校验失败</b>' }, 400);
      const id = 'layout-import-' + (++count); model.items.push({ id, name: '导入布局 ' + count, configuration: {}, createdAt: Date.now(), updatedAt: Date.now() });
      return reply({ ...model, importedIds: [id] });
    }
    if (method === 'POST' && url.pathname === '/api/layouts') {
      assert.equal(body.sourceId.startsWith('layout-'), true);
      const id = 'layout-created-' + (++count); model.items.push({ id, name: body.name, configuration: {}, createdAt: Date.now(), updatedAt: Date.now() });
      return reply({ ...model, createdId: id });
    }
    const [, id, action] = /^\/api\/layouts\/([^/]+)(?:\/(\w+))?$/.exec(url.pathname) || [];
    if (action === 'save') {
      if (body.name === 'DENIED') return reply({ error: '<b>名称被拒绝</b>' }, 400);
      model.items.find((item) => item.id === id).name = body.name; return reply(model);
    }
    if (action === 'activate') { model.activeId = id; return reply(model); }
    if (method === 'DELETE') { assert.notEqual(id, model.activeId); model.items = model.items.filter((item) => item.id !== id); return reply(model); }
    return reply({ error: 'Unexpected fixture request' }, 404);
  });
  await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}/test-results/canvas-layouts-ui/index.html`);
  const item = (id) => page.locator(`[data-layout-id="${id}"]`);
  await item('layout-a').waitFor(); assert.equal(await page.getByRole('button', { name: '删除当前布局', exact: true }).isDisabled(), true);
  await item('layout-b').locator('.canvas-layout-select').click();
  await page.getByRole('textbox', { name: '新布局名称', exact: true }).fill('赛前布局'); await page.getByRole('button', { name: '创建布局', exact: true }).click();
  await item('layout-created-1').waitFor(); assert.equal(model.activeId, 'layout-a');
  await page.waitForFunction(() => document.querySelector('[data-layout-id="layout-created-1"] button')?.getAttribute('aria-pressed') === 'true');
  await page.getByRole('textbox', { name: '布局名称', exact: true }).fill('决赛布局'); await page.getByRole('button', { name: '保存布局名称', exact: true }).click();
  await item('layout-created-1').getByText('决赛布局', { exact: true }).waitFor();
  await page.getByRole('button', { name: '启用此布局', exact: true }).click();
  await page.getByRole('button', { name: '当前已启用', exact: true }).waitFor(); assert.equal(model.activeId, 'layout-created-1');
  assert.equal(await page.getByRole('button', { name: '删除当前布局', exact: true }).isDisabled(), true);
  await item('layout-b').locator('.canvas-layout-select').click(); await page.getByRole('button', { name: '删除当前布局', exact: true }).click();
  await item('layout-b').waitFor({ state: 'detached' }); assert.equal(model.items.length, 2);
  await page.getByRole('checkbox', { name: '导出选择 默认布局', exact: true }).check(); await page.getByRole('checkbox', { name: '导出选择 决赛布局', exact: true }).check();
  const event = page.waitForEvent('download'); await page.getByRole('button', { name: '导出 2 套', exact: true }).click();
  const download = await event; assert.equal(download.suggestedFilename(), 'FluentStudio-Layouts.fluentlayout'); await download.delete();
  assert.equal(new URLSearchParams(calls.find((call) => call.path.endsWith('/export')).query).get('ids').split(',').length, 2);
  await page.evaluate(() => window.dirty(true));
  assert.equal(await page.getByRole('button', { name: '导出 2 套', exact: true }).isDisabled(), true);
  assert.equal(await page.getByRole('button', { name: '导入布局包', exact: true }).isDisabled(), true);
  assert.equal(await page.getByRole('textbox', { name: '新布局名称', exact: true }).isDisabled(), true);
  await item('layout-a').locator('.canvas-layout-select').click();
  assert.equal(await page.evaluate(() => window.edits.at(-1)), 'layout-a', 'Edit selection remains delegated to the parent dirty guard');
  assert.equal(await item('layout-created-1').locator('.canvas-layout-select').getAttribute('aria-pressed'), 'true');
  await page.evaluate(() => window.dirty(false));
  await page.waitForFunction(() => !document.querySelector('button[aria-label="创建布局"]')?.previousElementSibling?.querySelector('input')?.disabled);
  await page.getByLabel('导入布局包', { exact: true }).setInputFiles([{ name: 'first.fluentlayout', mimeType: 'application/octet-stream', buffer: Buffer.from([1, 2]) }, { name: 'second.fluentlayout', mimeType: 'application/octet-stream', buffer: Buffer.from([3, 4]) }]);
  await item('layout-import-3').waitFor(); assert.equal(model.activeId, 'layout-created-1'); assert.equal(model.items.length, 4);
  await page.getByLabel('导入布局包', { exact: true }).setInputFiles([{ name: 'bad.fluentlayout', mimeType: 'application/octet-stream', buffer: Buffer.from([0xee]) }, { name: 'good.fluentlayout', mimeType: 'application/octet-stream', buffer: Buffer.from([5, 6]) }]);
  await item('layout-import-4').waitFor(); assert.equal(model.items.length, 5); assert.equal(model.activeId, 'layout-created-1');
  await page.getByText('bad.fluentlayout：<b>布局包校验失败</b>', { exact: false }).waitFor(); assert.equal(await page.locator('.canvas-layouts-notice b').count(), 0);
  await page.getByRole('textbox', { name: '布局名称', exact: true }).fill('DENIED'); await page.getByRole('button', { name: '保存布局名称', exact: true }).click();
  await page.getByText('<b>名称被拒绝</b>', { exact: true }).waitFor(); assert.equal(await page.getByRole('textbox', { name: '布局名称', exact: true }).inputValue(), 'DENIED');
  await page.locator('.canvas-layouts-panel').screenshot({ path: path.join(out, 'layouts-panel.png') });
  await page.getByRole('button', { name: '收起布局列表', exact: true }).click(); assert.equal(await page.locator('.canvas-layouts-body').count(), 0);
  await page.getByRole('button', { name: '展开布局列表', exact: true }).click(); await page.locator('.canvas-layouts-body').waitFor();
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, createCopy: true, rename: true, singleActive: true, deleteGuard: true, multiExport: true, multiImportWithoutActivation: true, partialImportFailure: true, dirtyDelegation: true, safeErrors: true, requests: calls.length, errors }));
} catch (error) { fs.writeFileSync(path.join(out, 'failure.json'), JSON.stringify({ error: error.stack, calls, model }, null, 2)); throw error; }
finally { await browser?.close(); await vite.close(); }
