import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { startServer } from '../server/index.mjs';

// Product footage only: stock settings, stock demoFrame and existing local assets.
// No generated players, portraits, logos, desktop recording or production access.
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const output=path.resolve(root,'..','宣传片','素材','新版'),rawDir=path.join(output,'raw');fs.mkdirSync(rawDir,{recursive:true});
const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'fluent-promo-v2-'));
const metadata={capturedAt:new Date().toISOString(),version:JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).version,width:1920,height:1080,source:'Unmodified stock demo players, teams, local assets and Mirage background. Only account identity is an anonymous fixture.',shots:[],clips:[],errors:[]};
const account={development:true,cloudConfigured:true,usageEnabled:true,user:{id:'promo',loginId:'studio_demo',email:'demo@example.test',nickname:'Fluent Studio',tier:'flagship'},usage:{allowed:true,unlimited:true,remainingSeconds:null,totalSeconds:null,sessionUsedSeconds:0},policy:{}};
let service,vite,browser,activeContext,debugPage;
function writeMetadata(){fs.writeFileSync(path.join(output,'metadata.json'),JSON.stringify(metadata,null,2));}
// 等子进程的 close 事件再读取完整输出，供调用方解析 ffprobe 结果，失败时保留 stderr。
async function processResult(command,args){return new Promise((resolve,reject)=>{const child=spawn(command,args,{windowsHide:true,stdio:['ignore','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);child.on('error',reject);child.on('close',code=>code===0?resolve(stdout):reject(new Error(`${command} failed (${code}): ${stderr}`)));});}
try{
  service=await startServer({port:0,dataDir});const backend=`http://127.0.0.1:${service.port}`;
  async function api(route,body,method=body===undefined?'GET':'POST'){const response=await fetch(backend+route,{method,headers:{'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});assert.equal(response.status,200,await response.clone().text());return response.json();}
  await api('/api/mode',{mode:'demo'});await api('/api/demo',{scenario:'normal'});
  const proxy={target:backend,configure(instance){instance.on('proxyReq',req=>req.removeHeader('origin'));instance.on('proxyReqWs',req=>req.removeHeader('origin'));}};
  vite=await createServer({root,server:{host:'127.0.0.1',port:0,hmr:false,proxy:{'/api':proxy,'/uploads':proxy,'/socket.io':{...proxy,ws:true}}},logLevel:'error'});await vite.listen();const base=`http://127.0.0.1:${vite.httpServer.address().port}`;
  browser=await chromium.launch({headless:true,args:['--mute-audio']});
  // 创建页面前装好本地演示账号和错误监听，使截图和录像共用同一套视口与账号状态。
  async function context(record=false){const next=await browser.newContext({viewport:{width:1920,height:1080},deviceScaleFactor:1,locale:'zh-CN',colorScheme:'dark',...(record?{recordVideo:{dir:rawDir,size:{width:1920,height:1080}}}:{})});await next.route('**/api/account',route=>route.fulfill({json:account}));next.on('page',page=>{page.on('pageerror',error=>metadata.errors.push(error.message));page.on('dialog',dialog=>dialog.accept());});return next;}
  async function settle(page,ms=350){await page.evaluate(()=>document.fonts.ready);await page.waitForTimeout(ms);}
  async function shot(page,name,description){await settle(page);await page.mouse.move(1915,1060);const stamp=new Date().toISOString();await page.screenshot({path:path.join(output,name+'.png')});metadata.shots.push({filename:name+'.png',capturedAt:stamp,description,viewport:page.viewportSize()});writeMetadata();console.log('SHOT_READY '+path.join(output,name+'.png'));}
  async function choose(page,id){await page.getByRole('tab',{name:'图层',exact:true}).click();const search=page.getByRole('textbox',{name:'搜索图层',exact:true});await search.fill(id);await page.locator(`[data-layer-id="${id}"] .canvas-layer-name`).click();await search.fill('');}
  // 先切换后端场景再打开预览。暂停包装与常规场景使用各自的页面节点判断画面是否就绪。
  async function hud(page,scenario='normal'){await api('/api/demo',{scenario});await page.goto(base+'/preview');await page.locator('.overlay-stage').waitFor();if(scenario==='pause')await page.locator('.timeout-badge').waitFor();else{await page.locator('.scoreboard').waitFor();await page.locator('.player-row').first().waitFor();await page.locator('.radar-canvas').waitFor();}await settle(page,600);}
  // 画布外壳就绪后，仍须等待预览 iframe 挂载目标图层，才能选择它并开始采集。
  async function editor(page){await api('/api/demo',{scenario:'normal'});await page.goto(base);await page.locator('.sidebar nav').getByRole('button',{name:/画布编辑/}).click();const frame=page.frameLocator('iframe[title="画布实时预览"]');await frame.locator('[data-ui-node="focus.name"]').waitFor();await choose(page,'focus.name');await settle(page);return frame;}
  // 先配置单项条件，再切换到「全部满足」，编辑器会保留原条件作为组合规则的第一项。
  async function logic(page){const frame=await editor(page);await page.getByRole('tab',{name:'属性',exact:true}).click();await page.getByRole('button',{name:'自定义显示规则',exact:true}).click();const logic=page.locator('.canvas-inspector .canvas-logic-editor');await logic.getByLabel('条件类型',{exact:true}).selectOption('state');await logic.getByLabel('比赛状态字段',{exact:true}).selectOption('hasObservedPlayer');await logic.getByLabel('条件类型',{exact:true}).selectOption('all');await logic.getByRole('button',{name:'再加一个条件',exact:true}).click();const card=logic.locator('.logic-condition-card').nth(1);await card.getByLabel('子条件类型',{exact:true}).selectOption('state');await card.getByLabel('比赛状态字段',{exact:true}).selectOption('visibleFocus');await logic.scrollIntoViewIfNeeded();await settle(page);return frame;}

  const stills=await context();const page=await stills.newPage();debugPage=page;
  await hud(page);await shot(page,'hud','Actual default HUD, G2 / Falcons, stock player photographs and Mirage.');
  await page.goto(base);await page.locator('.monitor-screen iframe').waitFor();await page.frameLocator('.monitor-screen iframe').locator('.scoreboard').waitFor();await shot(page,'overview','Actual control overview with anonymous demonstration account.');
  await page.locator('.sidebar nav').getByRole('button',{name:/比赛准备/}).click();await page.locator('.match-preparation').waitFor();await shot(page,'match_setup','Original match setup, stock team names, rules and logos.');
  await editor(page);await shot(page,'editor','Current canvas designer with real focus player name selected.');
  await logic(page);await shot(page,'logic','Actual editable conditions: observed player exists AND focus module is enabled.');
  await page.locator('.canvas-toolbar').getByRole('button',{name:'音频',exact:true}).click();await page.locator('.canvas-media-drawer').waitFor();await shot(page,'media','Actual background music settings; no fabricated audio assets or autoplay.');
  await hud(page,'pause');await page.locator('.timeout-badge').waitFor();await shot(page,'timeout','Original built-in tactical timeout scenario and equipment table.');
  // The built-in round fixture ends 12:7. A configurable 6-round half makes
  // that same fixture a clinched map, so the real GG rule can be photographed.
  // Player identities, scores, photographs and team logos remain the fixture.
  await api('/api/settings',{broadcast:{showGG:true},matchRules:{regulationHalf:6}},'PATCH');await hud(page,'round');await page.locator('[data-ui-node="scoreboard.gg"]').waitFor();await settle(page,900);await shot(page,'endGG','Stock round fixture (12:7), GG enabled and configurable half length 6 to trigger the real end-of-match rule; no invented match/player data.');
  await api('/api/settings',{broadcast:{showGG:false},matchRules:{regulationHalf:12}},'PATCH');await stills.close();console.log('STILLS_COMPLETE '+output);

  // 先关闭录制上下文，等 Playwright 写完原始 WebM，再按实际时长裁取末段，跳过导航和场景准备。
  async function record(name,seconds,setup,action,description){
    activeContext=await context(true);const createdAt=Date.now(),motion=await activeContext.newPage();debugPage=motion;
    await setup(motion);await settle(motion,350);const started=Date.now();await motion.mouse.move(1905,1050);if(action)await action(motion);
    await motion.waitForTimeout(Math.max(0,seconds+.5-(Date.now()-started)/1000)*1000);const stopped=Date.now(),raw=await motion.video().path();await activeContext.close();activeContext=null;
    const rawDuration=Number((await processResult('ffprobe',['-v','error','-show_entries','format=duration','-of','default=noprint_wrappers=1:nokey=1',raw])).trim());
    const trimStart=Math.max(0,rawDuration-seconds-.15),filename=name+'.webm';
    await processResult('ffmpeg',['-hide_banner','-loglevel','error','-y','-ss',trimStart.toFixed(3),'-i',raw,'-t',String(seconds),'-an','-c:v','libvpx-vp9','-deadline','realtime','-cpu-used','6','-threads','2','-crf','27','-b:v','0','-r','30','-pix_fmt','yuv420p',path.join(output,filename)]);
    const duration=Number((await processResult('ffprobe',['-v','error','-show_entries','format=duration','-of','default=noprint_wrappers=1:nokey=1',path.join(output,filename)])).trim());
    metadata.clips.push({filename,description,width:1920,height:1080,durationSeconds:duration,audio:false,rawFilename:path.relative(output,raw),rawDurationSeconds:rawDuration,captureStartedAt:new Date(started).toISOString(),captureEndedAt:new Date(stopped).toISOString(),captureReadyOffsetSeconds:(started-createdAt)/1000,trimStartSeconds:trimStart,trimDurationSeconds:seconds});writeMetadata();console.log('CLIP_READY '+path.join(output,filename)+' '+duration+'s');
  }
  await record('hud_motion',10,page=>hud(page,'motion'),async()=>{await api('/api/demo',{scenario:'motion'});},'Actual 10Hz built-in motion scenario with players, ammunition, map movement and utility.');
  await record('timeout',8,page=>hud(page,'pause'),null,'Original tactical timeout with countdown and equipment rows.');
  await record('canvas_edit',10,editor,async page=>{
    const frame=page.frameLocator('iframe[title="画布实时预览"]');await page.getByRole('checkbox',{name:'吸附',exact:true}).uncheck();const box=await frame.locator('[data-ui-node="focus.name"]').boundingBox();
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2,{steps:12});await page.waitForTimeout(500);await page.mouse.down();await page.mouse.move(box.x+box.width/2+110,box.y+box.height/2-45,{steps:40});await page.mouse.up();await page.waitForTimeout(850);
    const handle=await page.getByRole('button',{name:'调整文字区域大小',exact:true}).boundingBox();await page.mouse.move(handle.x+handle.width/2,handle.y+handle.height/2,{steps:12});await page.mouse.down();await page.mouse.move(handle.x+handle.width/2+75,handle.y+handle.height/2+12,{steps:30});await page.mouse.up();await page.waitForTimeout(700);
    await page.getByRole('button',{name:'新增直线',exact:true}).click();const canvas=await page.locator('.canvas-viewport').boundingBox();await page.mouse.move(canvas.x+canvas.width*.35,canvas.y+canvas.height*.38,{steps:12});await page.mouse.down();await page.mouse.move(canvas.x+canvas.width*.58,canvas.y+canvas.height*.38,{steps:40});await page.mouse.up();await page.waitForTimeout(1000);
  },'Actual canvas interaction: move the real player-name frame, resize the text area and draw a line. No changes are saved.');
  await record('logic_rules',7,logic,async page=>{const logic=page.locator('.canvas-inspector .canvas-logic-editor');await logic.getByLabel('条件不满足时',{exact:true}).scrollIntoViewIfNeeded();await page.waitForTimeout(900);await logic.getByLabel('条件不满足时',{exact:true}).selectOption('hide');await page.waitForTimeout(1000);await logic.getByLabel('规则说明',{exact:true}).scrollIntoViewIfNeeded();},'Actual AND conditions and if/else visibility cards in the canvas inspector.');
  await record('studio_setup',7,async page=>{await api('/api/demo',{scenario:'normal'});await page.goto(base);await page.locator('.sidebar nav').getByRole('button',{name:/比赛准备/}).click();await page.locator('.match-preparation').waitFor();},async page=>{await page.waitForTimeout(1600);await page.locator('.sidebar nav').getByRole('button',{name:/导播总览/}).click();await page.locator('.media-settings').scrollIntoViewIfNeeded();await page.waitForTimeout(900);await page.getByRole('switch',{name:'启用暂停背景音乐',exact:true}).click();await page.waitForTimeout(800);},'Original match preparation and main-page music controls, with no audio uploaded or played.');
  assert.deepEqual(metadata.errors,[]);writeMetadata();console.log(JSON.stringify({passed:true,output,clips:metadata.clips.map(({filename,durationSeconds})=>({filename,durationSeconds})),shots:metadata.shots.length,errors:metadata.errors}));
}catch(error){if(debugPage&&!debugPage.isClosed())await debugPage.screenshot({path:path.join(output,'capture-debug.png')}).catch(()=>{});metadata.error=error.stack;writeMetadata();throw error;}
finally{await activeContext?.close();await browser?.close();await vite?.close();await service?.close();assert.equal(path.dirname(dataDir),os.tmpdir());fs.rmSync(dataDir,{recursive:true,force:true});}
