import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { startServer } from '../server/index.mjs';

const out=path.resolve('test-results/canvas-logic-media-ui');fs.mkdirSync(out,{recursive:true});
fs.writeFileSync(path.join(out,'index.html'),'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body><div id="root"></div><script type="module" src="./harness.tsx"></script></body></html>');
fs.writeFileSync(path.join(out,'harness.tsx'),`
import React,{useState}from'react';import{createRoot}from'react-dom/client';import CanvasLogicEditor from'../../src/studio/CanvasLogicEditor';import MediaSettings from'../../src/studio/MediaSettings';import{defaults,merge}from'../../shared/model.mjs';import{mediaDefaults}from'../../shared/media-control.mjs';import'../../src/styles/base.css';import'../../src/styles/studio.css';import'../../src/styles/canvas-editor.css';
function App(){const[settings,setSettings]=useState({...structuredClone(defaults),media:structuredClone(mediaDefaults),logic:{version:1,conditions:[]}}),[value,setValue]=useState(undefined),[mode,setMode]=useState('logic');window.settings=settings;window.logic=value;window.mode=setMode;window.messages=[];return <main style={{padding:24,maxWidth:1100,margin:'auto'}}><h1>显示规则与音频</h1>{mode==='media'?<MediaSettings settings={settings} onChange={patch=>setSettings({...merge(settings,patch),...(patch.media?{media:patch.media}:{})})}/>:<div className="canvas-editor" style={{position:'static',display:'block',width:420,height:'auto',padding:16}}><CanvasLogicEditor nodeId={mode==='library'?undefined:'scoreboard'} nodeName="顶部分数板" settings={settings} value={value} onChange={setValue} onSettingsChange={patch=>setSettings(merge(settings,patch))} onMessage={text=>window.messages.push(text)}/></div>}</main>}createRoot(document.getElementById('root')).render(<App/>);
`);
const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'fluent-logic-media-ui-'));let service,vite,browser;const errors=[],uploads=[];
try{
  service=await startServer({port:0,dataDir});const target=`http://127.0.0.1:${service.port}`,proxy={target,configure(instance){instance.on('proxyReq',request=>request.removeHeader('origin'));}};
  vite=await createServer({server:{port:0,host:'127.0.0.1',hmr:false,proxy:{'/api':proxy,'/uploads':proxy}},logLevel:'error'});await vite.listen();
  browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1100}});page.on('pageerror',error=>errors.push(error.message));page.on('dialog',dialog=>dialog.accept());
  page.on('request',request=>{if(new URL(request.url()).pathname==='/api/audio')uploads.push({type:request.headers()['content-type'],size:request.postDataBuffer()?.length,name:new URL(request.url()).searchParams.get('name')});});
  await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}/test-results/canvas-logic-media-ui/index.html`);
  const label=name=>page.getByLabel(name,{exact:true}),button=name=>page.getByRole('button',{name,exact:true});
  async function fill(name,value){await label(name).fill(String(value));await label(name).blur();await page.evaluate(()=>new Promise(requestAnimationFrame));}
  await page.getByText('当前：使用原有显示规则',{exact:true}).waitFor();await button('自定义显示规则').click();await label('条件类型').selectOption('gsi');
  await fill('GSI 字段路径','player.state.health');await label('条件判断方式').selectOption('gt');assert.equal(await page.evaluate(()=>window.logic.when.value),0,'Choosing numeric operators produces a usable numeric default');
  await fill('条件比较值','42');assert.equal(await page.evaluate(()=>window.logic.when.value),42);
  await label('条件判断方式').selectOption('eq');await label('比较值类型').selectOption('boolean');await label('条件比较值').selectOption('false');assert.equal(await page.evaluate(()=>window.logic.when.value),false);
  await label('比较值类型').selectOption('null');assert.equal(await page.evaluate(()=>window.logic.when.value),null);await label('条件判断方式').selectOption('missing');assert.equal(await page.evaluate(()=>Object.hasOwn(window.logic.when,'value')),false);
  await label('条件类型').selectOption('all');await button('再加一个条件').click();const cards=page.locator('.logic-condition-card');assert.equal(await cards.count(),2);
  await cards.nth(1).getByLabel('子条件类型',{exact:true}).selectOption('state');await cards.nth(1).getByLabel('比赛状态字段',{exact:true}).selectOption('timeout');assert.equal(await page.evaluate(()=>window.logic.when.items[1].value),true,'Boolean state conditions test true, rather than merely existing');
  await cards.nth(1).getByLabel('子条件类型',{exact:true}).selectOption('not');assert.equal(await page.evaluate(()=>window.logic.when.items[1].item.path),'timeout');
  await label('条件类型').selectOption('any');assert.equal(await page.evaluate(()=>window.logic.when.items.length),2);await label('条件满足时').selectOption('hide');await label('条件不满足时').selectOption('show');
  await label('规则说明').waitFor();assert.ok((await label('规则说明').textContent()).includes('否则显示此图层'));
  await page.locator('.logic-library>summary').click();await button('新建主界面开关').click();assert.equal(await page.evaluate(()=>window.settings.studio.fields.at(-1).type),'toggle');assert.equal(await page.evaluate(()=>window.logic.when.kind),'switch');
  await button('新建命名条件').click();await fill('条件名称','暂停音乐条件');await page.locator('.logic-library-entry').getByLabel('条件类型',{exact:true}).selectOption('state');await page.locator('.logic-library-entry').getByLabel('比赛状态字段',{exact:true}).selectOption('timeout');
  await button('用于当前图层').click();assert.equal(await page.evaluate(()=>window.logic.when.kind),'condition');await page.locator('.canvas-logic-editor').screenshot({path:path.join(out,'node-conditions.png')});
  await button('恢复默认显示规则').click();assert.equal(await page.evaluate(()=>window.logic),undefined);
  await page.evaluate(()=>window.mode('library'));await label('编辑命名条件').waitFor();await fill('条件名称','<img src=x onerror=alert(1)>');assert.equal(await page.locator('.canvas-logic-editor img').count(),0);assert.equal(await page.evaluate(()=>window.settings.logic.conditions[0].name),'<img src=x onerror=alert(1)>');
  await page.evaluate(()=>window.mode('media'));await label('启用背景音乐与音效').waitFor();assert.equal(await label('启用暂停背景音乐').getAttribute('aria-checked'),'false');
  await label('启用暂停背景音乐').click();await label('CT / T 暂停使用不同音乐').click();await label('上传CT 暂停音乐').waitFor({state:'attached'});await label('上传T 暂停音乐').waitFor({state:'attached'});
  const wav=Buffer.alloc(44+1600);wav.write('RIFF',0);wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(1600,40);
  await label('上传CT 暂停音乐').setInputFiles({name:'pause-ct.wav',mimeType:'audio/wav',buffer:wav});await page.waitForFunction(()=>window.settings.media.pause.CT.startsWith('/uploads/'));assert.equal(uploads.at(-1).type,'application/octet-stream');assert.equal(Buffer.from(await(await fetch(target+await page.evaluate(()=>window.settings.media.pause.CT))).arrayBuffer()).length,wav.length);assert.equal(uploads.at(-1).name,'pause-ct.wav');
  const audio=label('试听CT 暂停音乐');assert.equal(await audio.evaluate(element=>element.paused),true);assert.equal(await audio.evaluate(element=>element.muted),true);assert.equal(await audio.getAttribute('preload'),'none');assert.equal(await audio.getAttribute('autoplay'),null);await audio.evaluate(element=>element.play());assert.equal(await audio.evaluate(element=>element.paused),false);await audio.evaluate(element=>element.pause());
  await audio.evaluate(element=>element.play());await label('启用暂停背景音乐').click();await page.waitForFunction(()=>document.querySelector('audio[aria-label="试听CT 暂停音乐"]').paused);await label('启用暂停背景音乐').click();
  await label('CT 暂停音乐试听静音').uncheck();assert.equal(await audio.evaluate(element=>element.muted),false);await label('下次暂停继续上次进度').click();assert.equal(await page.evaluate(()=>window.settings.media.pause.resume),false);
  await fill('淡入时长（秒）','1.2');await fill('淡出时长（秒）','2.4');assert.equal(await page.evaluate(()=>window.settings.media.fadeInMs),1200);assert.equal(await page.evaluate(()=>window.settings.media.fadeOutMs),2400);
  await label('音频总音量').fill('35');assert.equal(await page.evaluate(()=>window.settings.media.volume),.35);
  await label('启用回合胜利音效').click();await label('比赛结束使用单独音效').click();await label('上传比赛结束音效').waitFor({state:'attached'});
  const pauseSection=page.locator('.media-section').filter({has:page.getByRole('heading',{name:'暂停背景音乐',exact:true})});await pauseSection.locator('.media-scene-condition>summary').click();await button('自定义暂停播放条件').click();assert.equal(await page.evaluate(()=>window.settings.media.pause.when.path),'timeout');await button('恢复暂停默认播放条件').click();assert.equal(await page.evaluate(()=>Object.hasOwn(window.settings.media.pause,'when')),false);
  const winSection=page.locator('.media-section').filter({has:page.getByRole('heading',{name:'回合胜利音效',exact:true})});await winSection.locator('.media-scene-condition>summary').click();await button('自定义轮胜播放条件').click();assert.equal(await page.evaluate(()=>window.settings.media.roundWin.when.kind),'any');await button('恢复轮胜默认播放条件').click();assert.equal(await page.evaluate(()=>Object.hasOwn(window.settings.media.roundWin,'when')),false);
  await page.route('**/api/audio?name=bad.wav',route=>route.fulfill({status:400,json:{error:'<b>音频内容校验失败</b>'}}));await label('上传比赛结束音效').setInputFiles({name:'bad.wav',mimeType:'audio/wav',buffer:wav});await page.getByText('<b>音频内容校验失败</b>',{exact:true}).waitFor();assert.equal(await page.locator('.media-settings-error b').count(),0);
  await page.locator('.media-custom-rules>summary').click();await button('新增音频规则').click();const rule=label('音频规则 1');await rule.getByLabel('条件类型',{exact:true}).selectOption('all');await rule.getByRole('button',{name:'再加一个条件',exact:true}).click();assert.equal(await page.evaluate(()=>window.settings.media.rules[0].when.items.length),2);
  await label('音频规则 1 播放时机').selectOption('enter');await label('音频规则 1 循环播放').uncheck();await label('音频规则 1 继续上次进度').check();await fill('音频规则 1 优先级','88');assert.equal(await page.evaluate(()=>window.settings.media.rules[0].priority),88);
  await page.screenshot({path:path.join(out,'media-settings.png'),fullPage:true});await label('启用背景音乐与音效').click();assert.equal(await label('启用暂停背景音乐').isDisabled(),true);assert.equal(await page.evaluate(()=>window.settings.media.pause.CT.startsWith('/uploads/')),true,'Disabling retains uploaded audio and scenario choices');
  assert.deepEqual(errors,[]);console.log(JSON.stringify({passed:true,defaultAndCustomRules:true,typedComparisons:true,allAnyNot:true,namedConditions:true,studioSwitch:true,mediaScenarios:true,rawAudioUpload:true,explicitMutedPreview:true,fadeVolume:true,customMediaConditions:true,safeErrors:true,errors}));
}catch(error){fs.writeFileSync(path.join(out,'failure.json'),JSON.stringify({error:error.stack,errors,uploads},null,2));throw error;}
finally{await browser?.close();await vite?.close();await service?.close();fs.rmSync(dataDir,{recursive:true,force:true});}
