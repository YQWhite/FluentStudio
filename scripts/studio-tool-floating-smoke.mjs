import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright';
const root = path.resolve(import.meta.dirname, '..');
const component = path.join(root, 'src/studio/StudioToolPanel.tsx').replaceAll('\\', '/');
let server, browser;
try {
  const result = await build({ stdin: { contents: `import React,{useState}from'react';import{createRoot}from'react-dom/client';import Panel from ${JSON.stringify(component)};function Draft({id}){const[n,set]=useState(1);return <><input aria-label={id+' draft'} defaultValue="draft"/><button onClick={()=>set(n+1)}>counter {n}</button></>};function App(){const[left,setLeft]=useState('floating'),[right,setRight]=useState('floating');return <div className="canvas-workbench"><Panel id="tools" side="left" mode={left} title="工具" width={96} onModeChange={setLeft}><Draft id="tools"/></Panel><Panel id="inspector" side="right" mode={right} title="图层与属性" width={324} onModeChange={setRight}><Draft id="inspector"/></Panel></div>};createRoot(document.getElementById('root')).render(<App/>);`, loader: 'tsx', resolveDir: root }, outfile: path.join(root, '.local/tool-floating-fixture.js'), bundle: true, write: false, format: 'iife', jsx: 'automatic', logLevel: 'silent' });
  const js = result.outputFiles.find(file => file.path.endsWith('.js')).contents, css = result.outputFiles.find(file => file.path.endsWith('.css')).contents;
  server = http.createServer((req, res) => {
    if (req.url === '/fixture.js') { res.setHeader('Content-Type', 'application/javascript'); res.end(js); }
    else if (req.url === '/fixture.css') { res.setHeader('Content-Type', 'text/css'); res.end(css); }
    else { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><style>*{box-sizing:border-box}body{margin:0;background:#080b0e}.canvas-workbench{position:absolute;left:40px;right:40px;top:100px;bottom:40px;background:#202529}.studio-tool-content{padding:8px}.studio-tool-content input{width:100%}</style><div id="root"></div><script src="/fixture.js"></script>'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  browser = await chromium.launch({ headless: true }); const page = await browser.newPage({ viewport: { width: 1280, height: 900 } }), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const pane = id => page.locator(`[data-tool-id="${id}"]`);
  async function settle() { await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }
  async function drag(id, dx, dy) {
    const header = await pane(id).locator('.studio-tool-header strong').boundingBox(), before = await pane(id).boundingBox();
    const x = header.x + Math.min(18, header.width / 2), y = header.y + header.height / 2;
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx, y + dy, { steps: 12 }); await page.mouse.up(); await settle();
    return { before, after: await pane(id).boundingBox() };
  }
  await settle();
  const drags = [];
  for (const id of ['tools', 'inspector']) {
    await pane(id).getByLabel(id + ' draft').fill('unsaved-' + id); await pane(id).getByRole('button', { name: 'counter 1' }).click();
    const moved = await drag(id, id === 'tools' ? 210 : -190, -35);
    assert.ok(Math.abs(moved.after.x - moved.before.x) > 100, id + ' did not follow real pointer drag');
    assert.equal(await pane(id).getByLabel(id + ' draft').inputValue(), 'unsaved-' + id); assert.equal(await pane(id).getByRole('button', { name: 'counter 2' }).count(), 1);
    const beforeControl = await pane(id).boundingBox(); await pane(id).getByRole('combobox').click(); await page.keyboard.press('Escape'); await settle();
    const afterControl = await pane(id).boundingBox(); assert.ok(Math.abs(afterControl.x - beforeControl.x) < 1 && Math.abs(afterControl.y - beforeControl.y) < 1, 'Panel select initiated a drag');
    drags.push({ id, ...moved });
  }
  for (const id of ['tools', 'inspector']) {
    await drag(id, -1500, -1500); const topLeft = await pane(id).boundingBox(), work = await page.locator('.canvas-workbench').boundingBox();
    assert.ok(topLeft.x >= work.x + 7 && topLeft.y >= work.y + 7);
    await drag(id, 2000, 1500); const bottomRight = await pane(id).boundingBox();
    assert.ok(bottomRight.x + bottomRight.width <= work.x + work.width - 7 && bottomRight.y + bottomRight.height <= work.y + work.height - 7);
  }
  await page.setViewportSize({ width: 900, height: 600 }); await settle();
  const resized = [];
  for (const id of ['tools', 'inspector']) {
    const bounds = await pane(id).boundingBox(), work = await page.locator('.canvas-workbench').boundingBox();
    assert.ok(bounds.x >= work.x + 7 && bounds.y >= work.y + 7 && bounds.x + bounds.width <= work.x + work.width - 7 && bounds.y + bounds.height <= work.y + work.height - 7, id + ' escaped resized workbench');
    await pane(id).getByRole('combobox').selectOption('docked'); await settle(); await pane(id).getByRole('combobox').selectOption('floating'); await settle();
    assert.equal(await pane(id).getByLabel(id + ' draft').inputValue(), 'unsaved-' + id); assert.equal(await pane(id).getByRole('button', { name: 'counter 2' }).count(), 1);
    resized.push({ id, bounds });
  }
  await page.setViewportSize({ width: 1400, height: 950 }); await settle();
  for (const id of ['tools', 'inspector']) {
    const bounds = await pane(id).boundingBox(), work = await page.locator('.canvas-workbench').boundingBox();
    assert.ok(bounds.x >= work.x + 7 && bounds.y >= work.y + 7 && bounds.x + bounds.width <= work.x + work.width - 7 && bounds.y + bounds.height <= work.y + work.height - 7, id + ' escaped the expanded workbench');
  }
  assert.deepEqual(errors, []);
  const saved = await page.evaluate(() => ['tools', 'inspector'].every(id => !!localStorage.getItem('fluent-studio-tool-position-' + id))); assert.equal(saved, true);
  const output = path.join(root, '.local/studio-tool-floating-smoke.json'); await fs.mkdir(path.dirname(output), { recursive: true });
  await fs.writeFile(output, JSON.stringify({ ok: true, realPointerDrag: true, draftAndChildStatePreserved: true, selectExcludedFromDrag: true, clampedToVisibleWorkbench: true, resizeClamped: true, devicePositionsSaved: true, drags, resized, errors }, null, 2) + '\n');
  console.log('PASS real pointer floating-panel drag, narrow/wide panels, resize bounds and retained drafts: ' + output);
} finally { await browser?.close(); if (server) await new Promise(resolve => server.close(resolve)); }
