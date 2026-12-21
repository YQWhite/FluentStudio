import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'vite';
import { chromium } from 'playwright';
import { startServer } from '../server/index.mjs';

test('the Overview switch unmounts every output renderer, stops render loops and restores outputs without reloading', {timeout:90000}, async t => {
  if (!existsSync(chromium.executablePath())) return t.skip('Playwright Chromium is not installed');
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'fluent-hud-browser-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true,maxRetries:20,retryDelay:100}));
  const distDir=path.join(directory,'dist');
  await build({configFile:path.resolve('vite.config.ts'),logLevel:'error',build:{outDir:distDir,sourcemap:false}});
  const service=await startServer({port:0,dataDir:path.join(directory,'data'),distDir});t.after(()=>service.close());
  const base=`http://127.0.0.1:${service.port}`;
  await service.listenIn.command({action:'preferences',recognition:false});
  await fetch(base+'/api/mode',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:'demo'})});
  const browser=await chromium.launch({headless:true,args:['--no-proxy-server']});t.after(()=>browser.close());
  const context=await browser.newContext({locale:'zh-CN',viewport:{width:1440,height:1100}});
  await context.addInitScript(()=>{
    const request=window.requestAnimationFrame.bind(window);
    window.__renderFrames=0;
    window.requestAnimationFrame=callback=>request(time=>{window.__renderFrames++;callback(time);});
  });
  const errors=[];context.on('page',page=>page.on('pageerror',e=>errors.push(e.message)));
  const control=await context.newPage();control.setDefaultTimeout(15000);
  await control.goto(base);await control.locator('[data-language-confirm]').click();
  const toggle=control.getByRole('switch',{name:'HUD 输出',exact:true});await toggle.waitFor();
  assert.equal(await toggle.getAttribute('aria-checked'),'true');
  const outputs=[];
  for (const url of ['/overlay','/overlay?layer=radar','/preview','/observer-hud']) {
    const page=await context.newPage();page.setDefaultTimeout(15000);await page.goto(base+url);outputs.push(page);
    if(url!=='/observer-hud') await page.locator('.overlay-viewport').waitFor();
  }
  assert.ok((await Promise.all(outputs.map(page=>page.evaluate(()=>window.__renderFrames)))).some(n=>n>0),'render loops are active before HUD shutdown');
  await toggle.click();
  await control.getByText('HUD 输出已关闭',{exact:true}).waitFor();
  assert.equal(await control.locator('iframe[title="节目预览"]').count(),0);
  for (const page of outputs) await page.waitForFunction(()=>document.getElementById('root').childElementCount===0);
  await new Promise(resolve=>setTimeout(resolve,300));
  const before=await Promise.all(outputs.map(page=>page.evaluate(()=>window.__renderFrames)));
  await new Promise(resolve=>setTimeout(resolve,350));
  assert.deepEqual(await Promise.all(outputs.map(page=>page.evaluate(()=>window.__renderFrames))),before,'no HUD animation frame callbacks remain');
  assert.equal(outputs.reduce((n,page)=>n+page.workers().length,0),0,'radar workers are terminated');
  assert.equal((await fetch(base+'/api/account').then(r=>r.json())).usage.allowed,true);
  await toggle.click();
  for (const page of outputs.slice(0,3)) await page.locator('.overlay-viewport').waitFor();
  await control.locator('iframe[title="节目预览"]').waitFor();
  assert.deepEqual(errors,[]);
});
