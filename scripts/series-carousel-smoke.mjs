import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright';
const root = path.resolve(import.meta.dirname, '..');
const absolute = file => JSON.stringify(path.join(root, file).replaceAll('\\', '/'));
let server, browser;
try {
  const entry = `import React from'react';import{createRoot}from'react-dom/client';import{SeriesBar}from ${absolute('src/components/Scoreboard.tsx')};import{settingsStore,setEditorPreview}from ${absolute('src/state/store.ts')};import{defaults,emptyMatch}from ${absolute('shared/model.mjs')};import ${absolute('src/styles/overlay.css')};
  const maps=['mirage','inferno','nuke','ancient','anubis'];window.updateRows=(count,suffix='')=>{const previous=settingsStore.get();settingsStore.set({...previous,mapScoreSync:false,veto:maps.slice(0,count).map((map,index)=>({map:map+suffix,pickerKey:index%2?'B':'A',picker:index%2?'B':'A',state:index===1?'live':'complete',score:index+':'+(index+1)}))})};window.motion=value=>settingsStore.set({...settingsStore.get(),broadcast:{...settingsStore.get().broadcast,motion:value}});window.map=name=>setEditorPreview({match:{...emptyMatch(),map:name}});settingsStore.set({...structuredClone(defaults),teams:{A:{...defaults.teams.A,logo:''},B:{...defaults.teams.B,logo:''}},broadcast:{...defaults.broadcast,motion:'full'}});window.updateRows(5);createRoot(document.getElementById('root')).render(<div className="overlay-viewport"><div className="overlay-stage" style={{position:'relative',left:0,top:0,width:1000,height:600,'--series-x':'16px','--series-y':'28px','--series-w':'452px','--series-h':'24px','--offset':'0px'}}><SeriesBar/></div></div>);`;
  const bundle = await build({ stdin: { contents: entry, loader: 'tsx', resolveDir: root }, outfile: path.join(root, '.local/series-carousel-fixture.js'), bundle: true, write: false, format: 'iife', jsx: 'automatic', external: ['/assets/*'], logLevel: 'silent' });
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js')).contents, css = bundle.outputFiles.find(file => file.path.endsWith('.css')).contents;
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://fixture');
    if (url.pathname === '/fixture.js') { res.setHeader('Content-Type', 'application/javascript'); res.end(js); }
    else if (url.pathname === '/fixture.css') { res.setHeader('Content-Type', 'text/css'); res.end(css); }
    else if (/^\/assets\/[\w./-]+$/.test(url.pathname) && !url.pathname.includes('..')) {
      try { res.end(await fs.readFile(path.join(root, 'public', url.pathname))); } catch { res.statusCode = 404; res.end(); }
    } else { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><style>html,body,#root{margin:0;width:100%;height:100%;background:#080b12}</style><div id="root"></div><script src="/fixture.js"></script>'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  browser = await chromium.launch({ headless: true }); const page = await browser.newPage({ viewport: { width: 1000, height: 600 } }), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.clock.install({ time: new Date('2026-11-15T00:00:00Z') });
  await page.clock.pauseAt(new Date('2026-11-15T00:00:01Z'));
  await page.addInitScript(() => {
    let hidden = false, output = true; const listeners = new Set();
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => hidden ? 'hidden' : 'visible' });
    window.hidden = value => { hidden = value; document.dispatchEvent(new Event('visibilitychange')); };
    window.fluentOutput = { isVisible: () => output, onVisibility: fn => { listeners.add(fn); return () => listeners.delete(fn); } };
    window.output = value => { output = value; for (const fn of listeners) fn(value); };
    window.scrollCalls = []; const scrollTo = HTMLElement.prototype.scrollTo;
    HTMLElement.prototype.scrollTo = function(options) { if (this.classList.contains('veto-strip')) window.scrollCalls.push({ left: options.left, behavior: options.behavior }); return scrollTo.apply(this, arguments); };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/preview?editor=1`);
  await page.locator('.veto-item').first().waitFor(); await page.clock.runFor(32);
  async function advance(ms) { await page.clock.runFor(ms); await page.evaluate(() => Promise.resolve()); }
  async function view() {
    return page.evaluate(() => {
      const node = document.querySelector('.veto-strip'), rect = node.getBoundingClientRect();
      return { index: Number(node.dataset.carouselIndex), direction: Number(node.dataset.carouselDirection), count: Number(node.dataset.count), transform: node.style.transform, width: rect.width, maps: [...node.children].filter(item => { const box = item.getBoundingClientRect(); return Math.min(rect.right, box.right) - Math.max(rect.left, box.left) > box.width * .95; }).map(item => item.dataset.map), children: node.children.length, scrollLeft: node.scrollLeft };
    });
  }
  const sequence = [], initial = await view(); sequence.push(initial); assert.deepEqual(initial.maps, ['mirage','inferno','nuke']); assert.equal(initial.children, 5);
  await advance(9950); assert.equal((await view()).scrollLeft, 0);
  await advance(1550); const outward = await view(); sequence.push(outward); assert.ok(outward.scrollLeft > 50 && outward.scrollLeft < 120, 'Travel did not progress between card boundaries');
  await advance(1500); const middle = await view(); sequence.push(middle); assert.ok(middle.scrollLeft > outward.scrollLeft + 50);
  await advance(3000); const end = await view(); sequence.push(end); assert.equal(end.index, 2); assert.deepEqual(end.maps, ['nuke','ancient','anubis']);
  await advance(9900); assert.equal((await view()).scrollLeft, end.scrollLeft); await advance(1600); const returning = await view(); sequence.push(returning); assert.equal(returning.direction, -1); assert.ok(returning.scrollLeft < end.scrollLeft - 50);
  await advance(4500); sequence.push(await view()); assert.equal(sequence.at(-1).scrollLeft, 0);
  await advance(1000); await page.evaluate(() => window.hidden(true)); const paused = await view(); await advance(120000); assert.deepEqual(await view(), paused);
  await page.evaluate(() => window.hidden(false)); await advance(8900); assert.equal((await view()).scrollLeft, 0); await advance(100); assert.ok((await view()).scrollLeft > 0);
  await page.evaluate(() => window.output(false)); const suspended = await view(); await advance(120000); assert.deepEqual(await view(), suspended); await page.evaluate(() => window.output(true));
  await page.evaluate(() => window.map('de_ancient')); await advance(32); assert.equal((await view()).scrollLeft, 0);
  await advance(16000); assert.equal((await view()).index, 2); await page.evaluate(() => window.updateRows(5,'_new')); await advance(32); assert.equal((await view()).scrollLeft, 0); assert.deepEqual((await view()).maps, ['mirage_new','inferno_new','nuke_new']);
  await page.evaluate(() => window.updateRows(3)); await advance(32); const three = await view(); assert.equal(three.children, 3); assert.deepEqual(three.maps, ['mirage','inferno','nuke']); await advance(90000); assert.deepEqual(await view(), three);
  await page.emulateMedia({ reducedMotion: 'reduce' }); await page.evaluate(() => { window.updateRows(5); window.scrollCalls = []; }); await advance(13032);
  assert.equal((await view()).index, 1); const reducedCalls = await page.evaluate(() => window.scrollCalls); assert.ok(reducedCalls.length < 12, 'Reduced motion should avoid continuous animation callbacks');
  await page.emulateMedia({ reducedMotion: 'no-preference' }); await page.evaluate(() => { window.map('de_mirage'); window.scrollCalls = []; }); await advance(11532); const continuousCalls = await page.evaluate(() => window.scrollCalls); assert.ok(continuousCalls.length > 30 && continuousCalls.some(call => call.left > 20 && call.left < 100));
  assert.ok(sequence.every(frame => frame.width === initial.width && frame.transform === initial.transform)); assert.deepEqual(errors, []);
  const output = path.join(root, '.local/series-carousel-smoke.json'); await fs.mkdir(path.dirname(output), { recursive: true }); await fs.writeFile(output, JSON.stringify({ ok: true, sequence, threeItemLayoutUnchanged: true, endpointsPauseTenSeconds: true, continuousTravel: true, noInteriorPauses: true, hiddenPagePaused: true, nativeHiddenOutputPaused: true, mapAndListReset: true, reducedMotionUsesInstantSwitch: true, outerTransformAndDirectChildrenUnchanged: true, errors }, null, 2) + '\n');
  console.log('PASS real SeriesBar: three visible maps, bidirectional edge pauses, hidden suspension, reduced motion and stable canvas DOM: ' + output);
} finally { await browser?.close(); if (server) await new Promise(resolve => server.close(resolve)); }
