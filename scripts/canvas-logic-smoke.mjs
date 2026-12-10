import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';
import { createServer as createViteServer } from 'vite';import { chromium } from 'playwright';
import { startServer } from '../server/index.mjs';import { createStudioField } from '../shared/studio-fields.mjs';import { createCanvasElement } from '../shared/canvas-elements.mjs';
import { layout } from '../shared/layout.mjs';
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'fluent-canvas-logic-'));const evidence=path.resolve('test-results/canvas-logic');let service,vite,browser,page;const errors=[];
const always={kind:'state',path:'always',op:'eq',value:true};const rule=(when,then='show',otherwise='hide')=>({when,then,else:otherwise});
try{
 service=await startServer({port:0,dataDir:directory});const target=`http://127.0.0.1:${service.port}`;
 async function request(route,body,method=body===undefined?'GET':'POST'){const response=await fetch(target+route,{method,headers:{'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});assert.equal(response.status,200,await response.clone().text());return response.json();}
 await request('/api/mode',{mode:'demo'});const proxy={target,configure(instance){instance.on('proxyReq',req=>req.removeHeader('origin'));instance.on('proxyReqWs',req=>req.removeHeader('origin'));}};
 vite=await createViteServer({server:{port:0,host:'127.0.0.1',hmr:false,proxy:{'/api':proxy,'/uploads':proxy,'/socket.io':{...proxy,ws:true}}}});await vite.listen();const base=`http://127.0.0.1:${vite.httpServer.address().port}`;
 browser=await chromium.launch({headless:true});page=await browser.newPage({viewport:{width:1920,height:1080}});page.setDefaultTimeout(12_000);page.on('pageerror',error=>errors.push(error.stack||error.message));await page.goto(base+'/overlay');
 for(const selector of ['.scoreboard','.radar-module','.roster.left','.roster.right','.focus-card','.veto-strip'])await page.locator(selector).waitFor();
 await request('/api/settings',{visible:{scoreboard:false}},'PATCH');await page.locator('.scoreboard').waitFor({state:'detached'});
 let canvas={version:1,nodes:{scoreboard:{logic:rule(always)}},groups:[],elements:[]};await request('/api/settings',{canvas},'PATCH');await page.locator('.scoreboard').waitFor();
 await request('/api/demo',{scenario:'pause'});await page.locator('.timeout-shell.is-present').waitFor();await page.locator('.scoreboard').waitFor();await page.locator('.roster.left').waitFor({state:'detached'});
 const tacticalBadge = page.locator('.timeout-badge[data-kind="tactical"][data-side="T"]');
 await tacticalBadge.waitFor();
 assert.match(await tacticalBadge.locator('> b').textContent(), /^\d+$/);
 await request('/api/demo', { scenario: 'technical' });
 const technicalBadge = page.locator('.timeout-badge[data-kind="technical"][data-side="neutral"]');
 await technicalBadge.getByLabel('不限时').waitFor();
 assert.equal(await technicalBadge.locator('strong').textContent(), 'TECHNICAL');
 for (const [selector, rect] of [
   ['.economy-summary', layout.economySummary],
   ['.equipment-table.left', layout.equipmentLeft],
   ['.equipment-table.right', layout.equipmentRight],
   ['.timeout-brand', layout.timeoutBrand],
 ]) {
   const node = page.locator(selector);
   await node.waitFor();
   await node.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)));
   const { x, y, width, height } = await node.boundingBox();
   assert.deepEqual([x, y, width, height].map(Math.round), [rect.x, rect.y, rect.w, rect.h], selector);
 }
 assert.equal(await page.locator('.equipment-row').count(), 10);
 await request('/api/demo', { scenario: 'normal' });
 await page.locator('.timeout-shell').waitFor({ state: 'detached' });
 await page.locator('.roster.left').waitFor();
 const toggle=createStudioField('toggle',{id:'field_visibility',label:'显示测试图形',defaultValue:false});const shape=createCanvasElement('rectangle',{id:'custom_logic_test',shape:{fill:'#c9ff30'}});
 canvas={...canvas,elements:[shape],nodes:{...canvas.nodes,[shape.id]:{x:.4,y:.4,logic:rule({kind:'switch',fieldId:toggle.id})}}};await request('/api/settings',{canvas,studio:{version:1,fields:[toggle],values:{[toggle.id]:false}}},'PATCH');
 await page.locator(`[data-ui-node="${shape.id}"]`).waitFor({state:'attached'});await page.waitForFunction(id=>getComputedStyle(document.querySelector(`[data-ui-node="${id}"]`)).display==='none',shape.id);
 await request('/api/settings',{studio:{version:1,fields:[toggle],values:{[toggle.id]:true}}},'PATCH');
 await page.locator(`[data-ui-node="${shape.id}"]`).waitFor();
 delete canvas.nodes.scoreboard;
 canvas={...canvas,nodes:{...canvas.nodes,'scoreboard.event':{logic:rule({kind:'gsi',path:'player.state.health',op:'lt',value:50},'hide','show')}}};await request('/api/settings',{canvas,visible:{scoreboard:true},broadcast:{motion:'full',showGG:true}},'PATCH');await request('/api/mode',{mode:'live'});
 const token=/"token" "([a-f0-9]+)"/.exec(await(await fetch(target+'/api/gsi-config')).text())[1];
 async function packet(health,ct=8,t=7,gameOver=false,phase='live',{ ctTimeouts=3, roundPhase=gameOver?'over':'live' }={}) {
   const player={steamid:'76561198000000001',name:'Test player',team:'CT',observer_slot:0,state:{health,armor:100,money:800},weapons:{weapon_0:{name:'weapon_m4a1',type:'Rifle',state:'active',ammo_clip:30,ammo_reserve:90}},match_stats:{kills:2,deaths:1,assists:0}};
   await request('/gsi',{
     auth:{token},provider:{name:'Isolated logic fixture',appid:730},
     map:{name:'de_mirage',mode:'competitive',phase:gameOver?'gameover':'live',round:23,team_ct:{score:ct,timeouts_remaining:ctTimeouts},team_t:{score:t,timeouts_remaining:3}},
     round:{phase:roundPhase,win_team:'CT'},
     phase_countdowns:{phase,phase_ends_in:phase==='paused'?'0':phase==='timeout_ct'?'23':'90'},
     player,allplayers:{[player.steamid]:player},
   });
 }
 await packet(77, 8, 7, false, 'freezetime');
 await packet(77, 8, 7, false, 'timeout_ct');
 const neutralBadge = page.locator('.timeout-badge[data-kind="unconfirmed"][data-side="neutral"]');
 assert.equal(await neutralBadge.locator('strong').textContent(), 'PAUSED');
 await packet(77, 8, 7, false, 'timeout_ct', { roundPhase: 'paused' });
 await technicalBadge.getByLabel('不限时').waitFor();
 for (const selector of ['.scoreboard', '.radar-module', '.roster.left', '.veto-strip']) {
   await page.locator(selector).waitFor({ state: 'hidden' });
 }
 await packet(77, 8, 7, false, 'freezetime');
 await packet(77, 8, 7, false, 'timeout_ct', { ctTimeouts: 2 });
 await page.locator('.timeout-badge[data-kind="tactical"][data-side="CT"]').waitFor();
 await packet(77, 8, 7, false, 'freezetime');
 await page.locator('.timeout-shell').waitFor({ state: 'detached' });
 await page.locator('.scoreboard').waitFor();
 await packet(77);await page.locator('.score-event > span:first-child').waitFor();await packet(25);await page.waitForFunction(()=>getComputedStyle(document.querySelector('.score-event > span:first-child')).display==='none');await packet(77);await page.locator('.score-event > span:first-child').waitFor();
 await packet(77,13,11,true);const gg=page.locator('[data-ui-node="scoreboard.gg"]');await gg.waitFor();assert.equal(await gg.textContent(),'GG');assert.equal(await gg.locator('span').count(),2);assert.equal(await gg.locator('span').first().evaluate(node=>getComputedStyle(node).animationName),'fluent-gg-land');
 await page.emulateMedia({reducedMotion:'reduce'});await page.waitForFunction(()=>getComputedStyle(document.querySelector('.score-gg > span')).animationName==='none');fs.mkdirSync(evidence,{recursive:true});await page.locator('.scoreboard').screenshot({path:path.join(evidence,'gameover-gg.png')});await page.emulateMedia({reducedMotion:'no-preference'});
 await request('/api/settings',{broadcast:{showGG:false}},'PATCH');await gg.waitFor({state:'detached'});await page.locator('.score-clock > strong').waitFor();
 const bad=await fetch(target+'/api/settings',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({canvas:{...canvas,nodes:{...canvas.nodes,scoreboard:{logic:rule({kind:'layer',nodeId:'scoreboard',op:'visible'})}}}})});assert.equal(bad.status,400,'Self references cannot reach persistent settings');
 await request('/api/settings',{canvas:{...canvas,nodes:{...canvas.nodes,'scoreboard.event':{}}}},'PATCH');await page.locator('.score-event > span:first-child').waitFor();assert.equal(await page.locator('.score-event > span:first-child').evaluate(node=>node.style.display),'','Removing a rule restores the native display style');
 assert.equal((await request('/api/settings')).studio.values[toggle.id],true);assert.deepEqual(errors,[]);fs.mkdirSync(evidence,{recursive:true});await page.screenshot({path:path.join(evidence,'rules-and-gg-restored.png')});const result={ok:true,headless:true,defaultHud:true,userShowOverridesBuiltInSwitch:true,pauseDefaultAndOverride:true,studioToggleVisibility:true,gsiChildVisibility:true,ggAfterGameOver:true,ggReducedMotion:true,ggSwitchRestoresClock:true,selfReferenceRejected:true,ruleRemovalRestoresDisplay:true,errors};fs.writeFileSync(path.join(evidence,'result.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));
}finally{await browser?.close();await vite?.close();await service?.close();assert.equal(path.dirname(directory),os.tmpdir());assert.ok(path.basename(directory).startsWith('fluent-canvas-logic-'));fs.rmSync(directory,{recursive:true,force:true});}
