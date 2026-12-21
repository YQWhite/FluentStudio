import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { build } from 'vite';
import { chromium } from 'playwright';
import { startServer } from '../server/index.mjs';

const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const wallpaper='<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080"><defs><linearGradient id="sky"><stop stop-color="#122e4d"/><stop offset="1" stop-color="#986551"/></linearGradient></defs><path fill="url(#sky)" d="M0 0h1920v1080H0z"/><circle cx="700" cy="420" r="310" fill="#55a7c0"/><path fill="#dcb77f" d="m0 910 1200-690 720 650v210H0z"/></svg>';

test('client surfaces preview independently, persist per mode, keep text opaque, and sync the original wallpaper', {timeout:90000}, async t=>{
  if(!existsSync(chromium.executablePath()))return t.skip('Playwright Chromium is not installed');
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'fluent-appearance-browser-'));let service,browser;
  t.after(async()=>{await browser?.close();await service?.close();await fs.rm(dir,{recursive:true,force:true,maxRetries:20,retryDelay:100});});
  const distDir=path.join(dir,'dist');await build({configFile:path.resolve('vite.config.ts'),logLevel:'error',build:{outDir:distDir,sourcemap:false}});
  service=await startServer({port:0,dataDir:path.join(dir,'data'),distDir});await service.listenIn.command({action:'preferences',recognition:false});const base=`http://127.0.0.1:${service.port}`;
  const large=Buffer.from(wallpaper.replace('</svg>','<!--'+'x'.repeat(22*1024*1024)+'--></svg>'));
  const response=await fetch(base+'/api/client-background',{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:large});assert.equal(response.status,200);const uploaded=await response.json();
  assert.equal(uploaded.size,large.length);assert.equal(uploaded.path,'/uploads/'+hash(large)+'.svg');
  assert.equal(hash(await fs.readFile(path.join(dir,'data',uploaded.path.slice(1)))),hash(large),'original bytes are preserved beyond the old 20 MB cap');
  const saved=await service.readCompleteConfiguration();assert.equal(saved.configurationExtras.clientBackground,uploaded.path);
  const svgResponse=await fetch(base+uploaded.path);assert.match(svgResponse.headers.get('content-security-policy'),/sandbox/);assert.equal(hash(Buffer.from(await svgResponse.arrayBuffer())),hash(large));
  const invalid=await fetch(base+'/api/client-background',{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:Buffer.from('<html>not an image</html>')});assert.equal(invalid.status,400);assert.equal((await service.readCompleteConfiguration()).configurationExtras.clientBackground,uploaded.path);
  browser=await chromium.launch({headless:true,args:['--no-proxy-server']});const context=await browser.newContext({locale:'zh-CN',viewport:{width:1600,height:1080}}),page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));await page.goto(base);await page.locator('[data-language-confirm]').click();
  await page.locator('.sidebar nav button').filter({hasText:/软件设置|连接与设置/}).click();await page.locator('.client-appearance-card').waitFor();
  const appearance=page.locator('.client-appearance-card');await appearance.getByRole('button',{name:'圣诞主题',exact:true}).click();
  const imageSaved=page.waitForResponse(r=>r.url().includes('/api/client-background')&&r.request().method()==='POST');
  await appearance.locator('input[type=file]').setInputFiles({name:'wallpaper.svg',mimeType:'image/svg+xml',buffer:Buffer.from(wallpaper)});await imageSaved;
  await page.waitForFunction(()=>document.querySelector('.studio-shell').style.getPropertyValue('--client-wallpaper').includes('/uploads/'));
  const nav=appearance.getByRole('region',{name:'导航栏外观',exact:true}),controls=appearance.getByRole('region',{name:'控件与面板外观',exact:true});
  const range=async(locator,value)=>locator.evaluate((input,value)=>{const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(input,String(value));input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));},value);
  await nav.getByLabel('底色',{exact:true}).fill('#152e42');await range(nav.getByLabel('透明度',{exact:true}),45);await nav.getByLabel('模糊方式',{exact:true}).selectOption('frosted');await range(nav.getByLabel('模糊程度',{exact:true}),18);
  await controls.getByLabel('底色',{exact:true}).fill('#182d29');await range(controls.getByLabel('透明度',{exact:true}),35);await controls.getByLabel('模糊方式',{exact:true}).selectOption('soft');await range(controls.getByLabel('模糊程度',{exact:true}),12);
  const chrome=()=>page.evaluate(()=>{
    const style=selector=>{const s=getComputedStyle(document.querySelector(selector));return{fill:s.backgroundColor,filter:s.backdropFilter,opacity:s.opacity,color:s.color};};
    return {nav:style('.sidebar'),top:style('.titlebar'),panel:style('.client-appearance-card'),input:style('.client-surface-controls select'),button:style('.client-appearance-card .button.secondary'),subpanel:style('.setup-status-grid>div'),text:style('.client-appearance-card h3')};
  });
  await page.waitForTimeout(250);const custom=await chrome();assert.equal(custom.nav.filter,'blur(18px) saturate(1.45) contrast(1.06)');assert.equal(custom.nav.fill,custom.top.fill);assert.notEqual(custom.nav.fill,custom.panel.fill);
  assert.equal(custom.panel.filter,'blur(12px)');assert.equal(custom.input.fill,custom.panel.fill);assert.equal(custom.button.fill,custom.panel.fill);assert.equal(custom.subpanel.fill,custom.panel.fill);assert.equal(custom.text.opacity,'1');assert.equal(custom.text.color,'rgb(237, 242, 239)');
  await controls.getByLabel('模糊方式',{exact:true}).selectOption('clear');assert.equal((await chrome()).panel.filter,'none');await controls.getByLabel('模糊方式',{exact:true}).selectOption('soft');
  await appearance.getByRole('button',{name:'浅色模式',exact:true}).click();assert.equal(await page.locator('html').getAttribute('data-client-controls'),'default');
  await appearance.getByRole('button',{name:'深色模式',exact:true}).click();await page.waitForTimeout(250);assert.deepEqual(await chrome(),custom);
  await page.reload();await page.locator('.sidebar nav button').filter({hasText:/软件设置|连接与设置/}).click();await page.locator('.client-appearance-card').waitFor();await page.waitForTimeout(250);assert.deepEqual(await chrome(),custom,'refresh retains independent appearance preferences');
  if(process.env.FLUENT_HUD_CAPTURE_DIR){await fs.mkdir(process.env.FLUENT_HUD_CAPTURE_DIR,{recursive:true});await page.locator('.titlebar,.client-holiday-trim').evaluateAll(nodes=>nodes.forEach(n=>n.style.visibility='hidden'));await page.locator('.client-appearance-card').screenshot({path:path.join(process.env.FLUENT_HUD_CAPTURE_DIR,'客户端外观设置-2.12.8.png')});await page.locator('.titlebar,.client-holiday-trim').evaluateAll(nodes=>nodes.forEach(n=>n.style.removeProperty('visibility')));}
  await nav.getByRole('button',{name:'跟随主题默认',exact:true}).click();assert.equal(await page.locator('html').getAttribute('data-client-navigation'),'default');assert.equal(await page.locator('html').getAttribute('data-client-controls'),'custom');
  await fetch(base+'/api/client-background',{method:'DELETE'});await page.waitForFunction(()=>document.querySelector('.studio-shell').dataset.clientWallpaper==='false');
  await service.applyCompleteConfiguration(saved);await page.waitForFunction(()=>document.querySelector('.studio-shell').style.getPropertyValue('--client-wallpaper').includes('/uploads/'));
  await appearance.getByRole('button',{name:'恢复全部默认',exact:true}).click();await page.waitForFunction(()=>document.documentElement.dataset.clientControls==='default');assert.equal(await page.locator('.studio-shell').getAttribute('data-client-wallpaper'),'false');
  await page.locator('.sidebar nav button').filter({hasText:/导播总览|软件总览/}).click();
  await page.getByRole('switch',{name:'启用暂停背景音乐',exact:true}).click();const fade=page.getByRole('spinbutton',{name:'暂停音乐淡入时长（秒）',exact:true});await fade.fill('2.4');const fadeSaved=page.waitForResponse(r=>r.url().endsWith('/api/settings')&&r.request().method()==='PATCH'&&r.status()===200);await fade.blur();await fadeSaved;
  const state=await fetch(base+'/api/state').then(r=>r.json());assert.equal(state.settings.media.pause.fadeInMs,2400);assert.equal(state.settings.media.fadeInMs,800);
  assert.deepEqual(errors,[]);
});
