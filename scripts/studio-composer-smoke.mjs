import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createServer as createViteServer } from 'vite';
import { chromium } from 'playwright';
import { startServer } from '../server/index.mjs';
import { createStudioField } from '../shared/studio-fields.mjs';

const directory=fs.mkdtempSync(path.join(os.tmpdir(),'fluent-studio-composer-'));
let service,vite,browser;
const errors=[];
try {
  service=await startServer({port:0,dataDir:directory});const backend=`http://127.0.0.1:${service.port}`;
  const json=async route=>(await fetch(backend+route)).json();
  await fetch(backend+'/api/mode',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:'demo'})});
  const proxy={target:backend,configure(instance){instance.on('proxyReq',request=>request.removeHeader('origin'));instance.on('proxyReqWs',request=>request.removeHeader('origin'));}};
  vite=await createViteServer({server:{port:0,host:'127.0.0.1',hmr:false,proxy:{'/api':proxy,'/uploads':proxy,'/socket.io':{...proxy,ws:true}}}});await vite.listen();
  const base=`http://127.0.0.1:${vite.httpServer.address().port}`;
  browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1920,height:1080}});page.on('pageerror',error=>errors.push(error.message));page.on('dialog',dialog=>dialog.accept());
  await page.goto(base);await page.getByRole('button',{name:/画布编辑/}).click();
  const preview=page.frameLocator('iframe[title="画布实时预览"]');await preview.locator('[data-ui-node="scoreboard.stage"]').waitFor();
  const byLabel=name=>page.getByLabel(name,{exact:true});
  const toolbar=name=>page.locator('.canvas-toolbar').getByRole('button',{name,exact:true});
  async function commit(label,value){const input=byLabel(label);await input.fill(value);await input.blur();await page.evaluate(()=>new Promise(requestAnimationFrame));}
  async function choose(id){await page.getByRole('tab',{name:'图层',exact:true}).click();const search=byLabel('搜索图层');await search.fill(id);await page.locator(`[data-layer-id="${id}"] .canvas-layer-name`).click();await search.fill('');}
  async function save(){await toolbar('保存 UI').click();await page.waitForFunction(()=>document.querySelector('.canvas-save')?.disabled===true);}
  await toolbar('主界面控件').click();await page.getByRole('button',{name:'添加控件',exact:true}).click();
  await commit('控件显示名称','自定义赛事阶段');await commit('控件当前值','阶段 Alpha');
  await choose('scoreboard.stage');await page.getByRole('button',{name:'连接到“比赛阶段”',exact:true}).click();
  await preview.locator('[data-ui-node="scoreboard.stage"][data-canvas-rendered="阶段 Alpha"]').waitFor();
  await page.getByRole('button',{name:'定位图层 比赛阶段',exact:true}).click();await page.getByRole('tab',{name:'属性',exact:true}).waitFor();
  assert.equal(await page.getByRole('tab',{name:'属性',exact:true}).getAttribute('aria-selected'),'true');
  await page.getByRole('button',{name:'预览主界面位置',exact:true}).click();const pagePreview=page.getByRole('dialog',{name:'主界面控件预览',exact:true});await pagePreview.waitFor();
  assert.equal(await pagePreview.getByRole('textbox',{name:'自定义赛事阶段',exact:true}).inputValue(),'阶段 Alpha');assert.equal(await pagePreview.getByRole('textbox',{name:'自定义赛事阶段',exact:true}).isDisabled(),true);
  assert.equal((await json('/api/settings')).studio.fields.length,0,'Preview of the assigned main page never saves or changes the draft');
  fs.mkdirSync('test-results/studio-composer',{recursive:true});await page.screenshot({path:'test-results/studio-composer/page-preview.png'});await page.getByRole('button',{name:'关闭页面预览',exact:true}).click();
  await page.getByRole('button',{name:'添加到画布',exact:true}).click();await preview.locator('[data-ui-node^="custom_"]').filter({hasText:'阶段 Alpha'}).waitFor();
  await page.setViewportSize({width:1920,height:720});assert.equal(await page.locator('.canvas-workflow-drawer').evaluate(panel=>{panel.scrollTop=panel.scrollHeight;return panel.scrollTop>0}),true,'The long guide remains scrollable at small window heights');await page.setViewportSize({width:1920,height:1080});
  await page.screenshot({path:'test-results/studio-composer/canvas-fields.png'});
  assert.equal((await json('/api/settings')).studio.fields.length,0,'draft schema stays private until Save');
  await save();let settings=await json('/api/settings');assert.equal(settings.studio.fields.length,1);const customId=settings.studio.fields[0].id;assert.equal(settings.canvas.nodes['scoreboard.stage'].binding.fieldId,customId);
  await page.getByRole('button',{name:'关闭主界面控件',exact:true}).click();await choose('scoreboard.stage');await page.getByRole('tab',{name:'属性',exact:true}).click();await page.getByRole('button',{name:'编辑此主界面控件',exact:true}).click();
  await byLabel('编辑自定义控件').waitFor();assert.equal(await byLabel('编辑自定义控件').inputValue(),customId,'The layer properties opens exactly its linked main-page control');
  await page.getByRole('button',{name:'关闭画布编辑器'}).click();await byLabel('自定义赛事阶段').waitFor();await commit('自定义赛事阶段','阶段 Beta');
  const output=await browser.newPage();output.on('pageerror',error=>errors.push(error.message));await output.goto(base+'/overlay');await output.locator('[data-ui-node="scoreboard.stage"][data-canvas-rendered="阶段 Beta"]').waitFor();
  await page.getByRole('button',{name:/画布编辑/}).click();await toolbar('主界面控件').click();await page.getByRole('button',{name:'使用已有设置',exact:true}).click();
  await byLabel('已有设置字段').selectOption('stage');await page.getByRole('button',{name:'创建此设置的控件',exact:true}).click();const proxyId=await byLabel('编辑自定义控件').inputValue();
  await commit('控件显示名称','原比赛阶段输入');await byLabel('控件显示页面').selectOption('overview');await commit('控件当前值','赛务阶段');
  await choose('scoreboard.stage');await page.getByRole('button',{name:'连接到“比赛阶段”',exact:true}).click();await preview.locator('[data-ui-node="scoreboard.stage"][data-canvas-rendered="赛务阶段"]').waitFor();
  await save();assert.equal((await json('/api/settings')).stage,'赛务阶段');await page.getByRole('button',{name:'关闭画布编辑器'}).click();await commit('原比赛阶段输入','最终阶段');await output.locator('[data-ui-node="scoreboard.stage"][data-canvas-rendered="最终阶段"]').waitFor();
  settings=await json('/api/settings');assert.equal(settings.stage,'最终阶段');assert.equal(settings.studio.values[customId],'阶段 Beta');
  const exported=await fetch(backend+'/api/layouts/export');assert.equal(exported.status,200);const payload=Buffer.from(await exported.arrayBuffer());
  const importedResponse=await fetch(backend+'/api/layouts/import',{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:payload});assert.equal(importedResponse.status,200);const imported=await importedResponse.json();
  const stored=imported.items.find(item=>imported.importedIds.includes(item.id)).configuration;assert.equal(stored.studio.fields.length,2);assert.equal(stored.studio.fields.find(field=>field.id===proxyId).settingPath,'stage');assert.equal(stored.stage,'最终阶段');assert.equal(stored.studio.values[customId],'阶段 Beta');
  assert.equal(imported.version,2);assert.deepEqual(errors,[]);
  fs.mkdirSync('test-results/studio-composer',{recursive:true});await page.screenshot({path:'test-results/studio-composer/main-controls.png'});
  const slots=['overview','match','radar','output','setup','customize'];const nav=['导播总览','比赛准备','原生小地图','输出与捕获','连接与设置','自定义'];
  const fields=slots.map((section,index)=>createStudioField('text',{id:'field_page_'+section,label:'页面控件 '+section,group:'指定页面 '+section,section,position:index===0?0:1,defaultValue:'控件已接入 '+section}));
  const patched=await fetch(backend+'/api/settings',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({studio:{...settings.studio,fields:[...settings.studio.fields,...fields]}})});assert.equal(patched.status,200);
  for(let at=0;at<slots.length;at++){await page.locator('.sidebar nav').getByRole('button',{name:new RegExp('^'+nav[at])}).click();await page.getByRole('textbox',{name:'页面控件 '+slots[at],exact:true}).waitFor();}
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({ok:true,customFieldCanvasBinding:true,draftIsolation:true,controlsOnAssignedPage:true,allSixPages:true,liveHudUpdates:true,existingSettingProxy:true,completeUIRoundTrip:true,controlPanelClickableScrollable:true,readOnlyPagePreview:true,bindingPropertiesJump:true,errors}));
} finally {await browser?.close();await vite?.close();await service?.close();fs.rmSync(directory,{recursive:true,force:true});}
