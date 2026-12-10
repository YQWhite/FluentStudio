import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { startServer } from '../server/index.mjs';
import { createCanvasElement } from '../shared/canvas-elements.mjs';
import { canvasLayerEffectiveOrder } from '../shared/canvas-layer-order.mjs';

const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'fluent-canvas-layers-')),out=path.resolve('test-results/canvas-layers');fs.mkdirSync(out,{recursive:true});
let service,vite,browser;const errors=[];
try{
  service=await startServer({port:0,dataDir});const target=`http://127.0.0.1:${service.port}`;
  const api=async(route,body,method=body?'PATCH':'GET')=>{const response=await fetch(target+route,{method,headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});assert.equal(response.status,200,await response.clone().text());return response.json();};
  const elements=[['red','红色框','#ff0000'],['green','绿色框','#00ff00'],['blue','蓝色框','#0000ff'],['yellow','黄色框','#ffff00']].map(([id,name,fill])=>createCanvasElement('rectangle',{id:'custom_'+id,name,width:320,height:180,shape:{fill,stroke:'transparent',strokeWidth:0}}));
  await api('/api/settings',{canvas:{version:1,nodes:Object.fromEntries(elements.map((element,index)=>[element.id,{x:.3,y:.3,z:[30,20,25,15][index]}])),elements,groups:[]}});
  await api('/api/mode',{mode:'demo'},'POST');
  const proxy={target,configure(instance){instance.on('proxyReq',request=>request.removeHeader('origin'));instance.on('proxyReqWs',request=>request.removeHeader('origin'));}};
  vite=await createServer({server:{port:0,host:'127.0.0.1',hmr:false,proxy:{'/api':proxy,'/uploads':proxy,'/socket.io':{...proxy,ws:true}}},logLevel:'error'});await vite.listen();
  browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1920,height:1080}});page.on('pageerror',error=>errors.push(error.message));page.on('dialog',dialog=>dialog.accept());
  await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}`);await page.getByRole('button',{name:/画布编辑/}).click();
  const preview=page.frameLocator('iframe[title="画布实时预览"]');await preview.locator('[data-ui-node="custom_red"]').waitFor();await preview.locator('.overlay-stage').evaluate(stage=>{const style=stage.ownerDocument.createElement('style');style.textContent='.overlay-viewport,.overlay-viewport *{pointer-events:auto!important}';stage.ownerDocument.head.append(style);});
  const row=id=>page.locator(`[data-layer-id="custom_${id}"]`),name=id=>row(id).locator('.canvas-layer-name');
  const painted=()=>preview.locator('[data-ui-node="custom_red"]').evaluate(element=>{const r=element.getBoundingClientRect();return element.ownerDocument.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('[data-ui-node]')?.getAttribute('data-ui-node');});
  async function top(id){await page.waitForFunction(async()=>true);for(let at=0;at<20;at++){if(await painted()===id)return;await page.waitForTimeout(50);}assert.equal(await painted(),id);}
  async function drag(source,target,side='inside'){await source.scrollIntoViewIfNeeded();await target.scrollIntoViewIfNeeded();const box=await target.boundingBox();await source.dragTo(target,{targetPosition:{x:box.width/2,y:side==='before'?2:side==='after'?box.height-2:box.height/2}});}
  async function save(){const button=page.locator('.canvas-toolbar').getByRole('button',{name:'保存 UI',exact:true});if(await button.isEnabled())await button.click();await page.waitForFunction(()=>{const button=document.querySelector('.canvas-save');return button?.disabled===true&&!button.textContent.includes('保存中');});return(await api('/api/settings')).canvas;}
  await top('custom_red');await drag(row('green'),row('red'),'before');await top('custom_green');
  await page.getByRole('button',{name:'撤销',exact:true}).click();await top('custom_red');
  await name('red').click();await name('green').click({modifiers:['Control']});await page.getByRole('button',{name:'新建分组',exact:true}).click();
  await page.getByRole('textbox',{name:'分组名称',exact:true}).fill('赛事背景');await page.getByRole('textbox',{name:'分组名称',exact:true}).press('Enter');
  const folder=page.locator('[data-layer-group-id]').filter({has:page.getByRole('button',{name:'重命名分组 赛事背景',exact:true})}),header=folder.locator('.canvas-folder-row');await folder.waitFor();
  assert.equal(await folder.locator('[data-layer-id]').count(),2);await top('custom_red');
  await page.getByRole('button',{name:'折叠分组 赛事背景',exact:true}).click();assert.equal(await folder.locator('[data-layer-id]').count(),0);await page.getByRole('button',{name:'展开分组 赛事背景',exact:true}).click();
  let canvas=await save(),group=canvas.groups[0];const order=canvasLayerEffectiveOrder(canvas);assert.equal(order.indexOf('custom_green'),order.indexOf('custom_red')+1,'Outside blue layer cannot interleave folder members');
  await drag(header,row('blue'),'after');await top('custom_blue');canvas=await save();assert.ok(canvasLayerEffectiveOrder(canvas).indexOf('custom_blue')<canvasLayerEffectiveOrder(canvas).indexOf('custom_red'));
  await drag(row('blue'),header);assert.equal(await folder.locator('[data-layer-id]').count(),3);await top('custom_red');
  await drag(row('blue'),page.locator('[data-layer-group-out]'));assert.equal(await folder.locator('[data-layer-id]').count(),2);
  await page.getByRole('button',{name:'撤销',exact:true}).click();assert.equal(await folder.locator('[data-layer-id]').count(),3);
  await name('green').click();await drag(row('green'),row('red'),'before');await top('custom_green');
  const priority=page.getByRole('spinbutton',{name:'分组 赛事背景 整体层级',exact:true});await priority.fill('-500');await priority.blur();await top('custom_yellow');await priority.fill('500');await priority.blur();await top('custom_green');
  await page.getByRole('button',{name:'重命名分组 赛事背景',exact:true}).click();await page.getByRole('textbox',{name:'分组名称',exact:true}).fill('节目包装');await page.getByRole('textbox',{name:'分组名称',exact:true}).press('Enter');
  canvas=await save();assert.equal(canvas.groups[0].name,'节目包装');assert.equal(canvas.groups[0].z,500);assert.equal(canvas.groups[0].nodes.length,3);
  await page.screenshot({path:path.join(out,'folders-and-priority.png')});
  await page.getByRole('button',{name:'解散 节目包装',exact:true}).click();assert.equal(await page.locator('[data-layer-group-id]').count(),0);await top('custom_green');await page.getByRole('button',{name:'撤销',exact:true}).click();await page.getByRole('button',{name:'解散 节目包装',exact:true}).waitFor();
  canvas=await save();const exported=await fetch(target+'/api/layouts/export');assert.equal(exported.status,200);const imported=await fetch(target+'/api/layouts/import',{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:Buffer.from(await exported.arrayBuffer())});assert.equal(imported.status,200);const library=await imported.json(),stored=library.items.find(item=>library.importedIds.includes(item.id)).configuration.canvas;assert.deepEqual(stored.groups,canvas.groups);
  await page.reload();await page.getByRole('button',{name:/画布编辑/}).click();await page.getByRole('button',{name:'重命名分组 节目包装',exact:true}).waitFor();await preview.locator('.overlay-stage').evaluate(stage=>{const style=stage.ownerDocument.createElement('style');style.textContent='.overlay-viewport,.overlay-viewport *{pointer-events:auto!important}';stage.ownerDocument.head.append(style);});await top('custom_green');
  assert.deepEqual(errors,[]);console.log(JSON.stringify({passed:true,realBrowserDrag:true,actualPaintOrder:true,folderAtomicPriority:true,memberOrder:true,groupDrag:true,dragInOut:true,foldRenameDissolve:true,undo:true,exportImportReload:true,errors}));
}catch(error){fs.writeFileSync(path.join(out,'failure.json'),JSON.stringify({error:error.stack,errors},null,2));throw error;}
finally{await browser?.close();await vite?.close();await service?.close();fs.rmSync(dataDir,{recursive:true,force:true});}
