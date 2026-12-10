import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { startServer } from '../server/index.mjs';

const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'fluent-logic-workflow-')),out=path.resolve('test-results/canvas-logic-workflow');fs.mkdirSync(out,{recursive:true});let service,vite,browser;const errors=[],leases=[];
try{
  service=await startServer({port:0,dataDir});const target=`http://127.0.0.1:${service.port}`;const get=async()=>{const response=await fetch(target+'/api/settings');assert.equal(response.status,200);return response.json();};
  await fetch(target+'/api/mode',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:'demo'})});
  const proxy={target,configure(instance){instance.on('proxyReq',request=>request.removeHeader('origin'));instance.on('proxyReqWs',request=>request.removeHeader('origin'));}};
  vite=await createServer({server:{port:0,host:'127.0.0.1',hmr:false,proxy:{'/api':proxy,'/uploads':proxy,'/socket.io':{...proxy,ws:true}}},logLevel:'error'});await vite.listen();
  browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1920,height:1080}});page.on('pageerror',error=>errors.push(error.message));page.on('dialog',dialog=>dialog.accept());page.on('request',request=>{if(request.url().includes('/api/media/lease'))leases.push(request.url());});
  const base=`http://127.0.0.1:${vite.httpServer.address().port}`;await page.goto(base);await page.getByRole('button',{name:/画布编辑/}).click();const preview=page.frameLocator('iframe[title="画布实时预览"]');await preview.locator('[data-ui-node="scoreboard.event"]').waitFor();
  const previewScene = page.getByLabel('预览场景', { exact: true });
  await previewScene.selectOption('technical');
  await preview.locator('[data-ui-node="timeout.badge"][data-kind="technical"]').getByLabel('不限时').waitFor();
  await preview.locator('[data-ui-node="timeout.equipment.left"]').waitFor();
  await previewScene.selectOption('pause');
  await preview.locator('[data-ui-node="timeout.badge"][data-kind="tactical"][data-side="T"]').waitFor();
  await previewScene.selectOption('game');
  await preview.locator('[data-ui-node="timeout"]').waitFor({ state: 'detached' });
  await preview.locator('[data-ui-node="scoreboard.event"]').waitFor();
  const input=name=>page.getByLabel(name,{exact:true}),button=name=>page.getByRole('button',{name,exact:true}),toolbar=name=>page.locator('.canvas-toolbar').getByRole('button',{name,exact:true});
  async function save(){await toolbar('保存 UI').click();await page.waitForFunction(()=>{const button=document.querySelector('.canvas-save');return button?.disabled&&!button.textContent.includes('保存中');});}
  await input('搜索图层').fill('scoreboard.event');await page.locator('[data-layer-id="scoreboard.event"] .canvas-layer-name').click();await page.getByRole('tab',{name:'属性',exact:true}).click();
  await button('自定义显示规则').click();await input('条件类型').selectOption('state');await input('比赛状态字段').selectOption('always');await input('条件满足时').selectOption('hide');
  await preview.locator('[data-ui-node="scoreboard.event"]').waitFor({state:'hidden'});assert.equal((await get()).canvas.nodes['scoreboard.event']?.logic,undefined,'Changing visibility stays in the editor draft');
  await page.locator('.canvas-logic-editor .logic-library>summary').click();await button('新建主界面开关').click();await input('条件满足时').selectOption('show');await input('条件不满足时').selectOption('hide');await preview.locator('[data-ui-node="scoreboard.event"]').waitFor({state:'visible'});
  await save();const saved=await get(),fieldId=saved.canvas.nodes['scoreboard.event'].logic.when.fieldId;assert.equal(saved.studio.fields.find(field=>field.id===fieldId).type,'toggle');
  await page.screenshot({path:path.join(out,'rule-and-live-preview.png')});await button('关闭画布编辑器').click();const toggle=page.getByRole('switch',{name:'显示赛事名称',exact:true});await toggle.waitFor();await toggle.click();
  const output=await browser.newPage({viewport:{width:1920,height:1080}});output.on('pageerror',error=>errors.push(error.message));output.on('request',request=>{if(request.url().includes('/api/media/lease'))leases.push(request.url());});await output.goto(base+'/overlay');await output.locator('[data-ui-node="scoreboard"]').waitFor();await output.locator('[data-ui-node="scoreboard.event"]').waitFor({state:'hidden'});
  await toggle.click();await output.locator('[data-ui-node="scoreboard.event"]').waitFor({state:'visible'});
  await page.getByRole('button',{name:/画布编辑/}).click();await toolbar('联动规则').click();const library=page.locator('.canvas-workflow-drawer .canvas-logic-editor');await library.getByRole('button',{name:'新建命名条件',exact:true}).click();await library.getByLabel('条件名称',{exact:true}).fill('赛事播出');await library.getByLabel('条件名称',{exact:true}).blur();await library.getByLabel('条件类型',{exact:true}).selectOption('state');await library.getByLabel('比赛状态字段',{exact:true}).selectOption('always');await save();
  await toolbar('音频').click();const media=page.locator('.canvas-media-drawer');
  for(const toggle of await media.getByRole('switch').all()){
    await toggle.scrollIntoViewIfNeeded();
    const bounds=await toggle.evaluate(button=>{const b=button.getBoundingClientRect(),dot=button.querySelector('i').getBoundingClientRect(),panel=button.closest('.media-settings').getBoundingClientRect(),drawer=button.closest('.canvas-media-drawer').getBoundingClientRect();const x=b.x+b.width/2,y=b.y+b.height/2;return{label:button.getAttribute('aria-label'),within:b.left>=panel.left&&b.right<=panel.right&&b.left>=drawer.left&&b.right<drawer.right,dotWithin:dot.left>=b.left&&dot.right<=b.right&&dot.top>=b.top&&dot.bottom<=b.bottom,clickable:button.contains(button.ownerDocument.elementFromPoint(x,y))};});
    assert.equal(bounds.within,true,`${bounds.label}: complete switch fits inside drawer`);assert.equal(bounds.dotWithin,true,`${bounds.label}: thumb fits inside switch`);assert.equal(bounds.clickable,true,`${bounds.label}: full control receives pointer events`);
  }
  const master=media.getByRole('switch',{name:'启用背景音乐与音效',exact:true});await master.click();assert.equal(await master.getAttribute('aria-checked'),'false');await master.click();assert.equal(await master.getAttribute('aria-checked'),'true');
  await media.getByRole('switch',{name:'启用暂停背景音乐',exact:true}).click();
  const wav=Buffer.alloc(44+1600);wav.write('RIFF',0);wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(1600,40);
  await media.getByLabel('上传共用暂停音乐',{exact:true}).setInputFiles({name:'pause.wav',mimeType:'audio/wav',buffer:wav});await media.getByLabel('试听共用暂停音乐',{exact:true}).waitFor();assert.equal((await get()).media.pause.enabled,false,'Media settings stay private until Save');assert.equal(await media.getByLabel('试听共用暂停音乐',{exact:true}).evaluate(audio=>audio.paused&&audio.muted&&!audio.autoplay),true);
  const splitPause=media.getByRole('switch',{name:'技术暂停与战术暂停使用不同音乐',exact:true});
  await splitPause.click();
  for(const [label,name,amplitude] of [['技术暂停音乐','technical.wav',2],['战术暂停音乐','tactical.wav',4]]){
    const track=Buffer.from(wav);track.writeInt16LE(amplitude,44);
    await media.getByLabel('上传'+label,{exact:true}).setInputFiles({name,mimeType:'audio/wav',buffer:track});
    await media.getByLabel('试听'+label,{exact:true}).waitFor();
  }
  await splitPause.click();
  assert.equal(await media.getByLabel('上传技术暂停音乐',{exact:true}).count(),0);
  await splitPause.click();
  await media.getByLabel('试听技术暂停音乐',{exact:true}).waitFor();
  await media.getByLabel('试听战术暂停音乐',{exact:true}).waitFor();
  await page.screenshot({path:path.join(out,'media-drawer.png')});await save();let settings=await get();assert.equal(settings.media.pause.enabled,true);assert.match(settings.media.pause.asset,/^\/uploads\//);assert.equal(settings.logic.conditions[0].name,'赛事播出');assert.deepEqual(leases,[],'Demo, editor previews and management pages never acquire automatic audio playback');
  assert.equal(settings.media.pause.splitKinds,true);
  assert.match(settings.media.pause.technical,/^\/uploads\//);
  assert.match(settings.media.pause.tactical,/^\/uploads\//);
  assert.notEqual(settings.media.pause.technical,settings.media.pause.tactical);
  const pauseSection=media.locator('.media-section').filter({has:page.getByRole('heading',{name:'暂停背景音乐',exact:true})});await pauseSection.locator('.media-scene-condition>summary').click();await button('自定义暂停播放条件').click();await save();assert.equal((await get()).media.pause.when.path,'timeout');await button('恢复暂停默认播放条件').click();await save();settings=await get();assert.equal(Object.hasOwn(settings.media.pause,'when'),false,'Restore default must remove an already-saved optional condition');
  const exported=await fetch(target+'/api/layouts/export');assert.equal(exported.status,200);const imported=await fetch(target+'/api/layouts/import',{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:Buffer.from(await exported.arrayBuffer())});assert.equal(imported.status,200);const collection=await imported.json(),stored=collection.items.find(item=>collection.importedIds.includes(item.id)).configuration;assert.deepEqual(stored.logic,settings.logic);assert.deepEqual(stored.media,settings.media);assert.equal(stored.canvas.nodes['scoreboard.event'].logic.when.fieldId,fieldId);
  assert.deepEqual(errors,[]);console.log(JSON.stringify({passed:true,actualCanvasVisibility:true,draftIsolation:true,studioSwitchLiveHud:true,namedConditionLibrary:true,mediaUploadDraft:true,previewNeverAutoplays:true,settingsAndAudioPackageRoundTrip:true,errors}));
}catch(error){fs.writeFileSync(path.join(out,'failure.json'),JSON.stringify({error:error.stack,errors,leases},null,2));throw error;}
finally{await browser?.close();await vite?.close();await service?.close();fs.rmSync(dataDir,{recursive:true,force:true});}
