import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { startServer } from '../server/index.mjs';
import { createStudioField } from '../shared/studio-fields.mjs';

const out = path.resolve('test-results/studio-fields-ui');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'index.html'), '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body><div id="root"></div><script type="module" src="./harness.tsx"></script></body></html>');
fs.writeFileSync(path.join(out, 'harness.tsx'), `
import React,{useState}from'react';import{createRoot}from'react-dom/client';
import StudioFieldsEditor from'../../src/studio/StudioFieldsEditor';import StudioPageSlots from'../../src/studio/StudioPageSlots';
import{CanvasElementProperties,CanvasBuiltinProperties}from'../../src/studio/CanvasElementProperties';
import{applyStudioValues,getStudioValue,studioDefaults}from'../../shared/studio-fields.mjs';import{createCanvasElement}from'../../shared/canvas-elements.mjs';
import{connect,useSettings}from'../../src/state/store';import{refreshAccount}from'../../src/state/account';
import'../../src/styles/base.css';import'../../src/styles/studio.css';import'../../src/styles/canvas-editor.css';
connect({control:true});refreshAccount();window.added=[];window.messages=[];function liveValue(settings,id){try{return getStudioValue(settings,id)}catch{return undefined}}
function App(){const live=useSettings(),[mode,setMode]=useState('editor'),[settings,setSettings]=useState(null),[element,setElement]=useState(createCanvasElement('setting',{settingPath:'event'})),[node,setNode]=useState({id:'scoreboard.event',name:'赛事名称',text:true,kind:'text'}),[override,setOverride]=useState({});const current=settings||live;window.current=current;window.element=element;window.override=override;window.mode=setMode;window.settings=setSettings;window.node=(next)=>{setNode(next);setOverride({})};return <main style={{padding:24,maxWidth:1200,margin:'auto'}}><h1>Studio 控件测试</h1>{mode==='editor'?<div className="canvas-editor" style={{position:'static',display:'block',width:380,height:'auto',minHeight:0}}><StudioFieldsEditor studio={current.studio||studioDefaults} settings={current} onChange={studio=>{const before=current.studio||studioDefaults;const values=Object.fromEntries(Object.entries(studio.values).filter(([id,value])=>{const field=before.fields.find(field=>field.id===id);return !Object.is(value,field?.settingPath?liveValue(current,id):before.values[id])}));setSettings(applyStudioValues({...current,studio},values))}} onMessage={text=>window.messages.push(text)} onAddElement={source=>window.added.push(source)}/></div>:mode==='slots'?<div id="slots" className="settings-layout"><StudioPageSlots section="overview" settings={live}><section data-original="a">原有卡片 A</section><><section data-original="b">原有卡片 B</section><section data-original="c">原有卡片 C</section></></StudioPageSlots></div>:mode==='custom'?<div className="canvas-editor" style={{position:'static',display:'block',width:380,height:'auto',minHeight:0}}><CanvasElementProperties element={element} settings={current} onChange={setElement} onRemove={()=>{}}/></div>:<div className="canvas-editor" style={{position:'static',display:'block',width:380,height:'auto',minHeight:0}}><CanvasBuiltinProperties node={node} settings={current} value={override} onChange={patch=>setOverride({...override,...patch})}/></div>}</main>};createRoot(document.getElementById('root')).render(<App/>);
`);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-studio-fields-ui-'));
let service, vite, browser;
const errors = [], calls = [];
try {
  service = await startServer({ port: 0, dataDir });
  const target = `http://127.0.0.1:${service.port}`;
  async function request(route, body, method = body === undefined ? 'GET' : 'PATCH') {
    const response = await fetch(target + route, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    assert.equal(response.status, 200, await response.clone().text()); return response.json();
  }
  const proxy = { target, configure(instance) { instance.on('proxyReq', (req) => req.removeHeader('origin')); instance.on('proxyReqWs', (req) => req.removeHeader('origin')); } };
  vite = await createServer({ server: { port: 0, host: '127.0.0.1', hmr: false, proxy: { '/api': proxy, '/uploads': proxy, '/socket.io': { ...proxy, ws: true } } }, logLevel: 'error' });
  await vite.listen();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  page.on('pageerror', (error) => errors.push(error.message)); page.on('dialog', (dialog) => dialog.accept());
  page.on('request', (request) => { if (request.url().endsWith('/api/settings') && request.method() === 'PATCH') calls.push(request.postDataJSON()); });
  await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}/test-results/studio-fields-ui/index.html`);
  const label = (name) => page.getByLabel(name, { exact: true });
  async function advanced() { const panel=page.locator('.studio-editor-advanced'); if (await panel.count() && await panel.getAttribute('open')===null) await panel.locator('summary').click(); }
  async function fill(name, value) { if (!await label(name).isVisible()) await advanced(); await label(name).fill(String(value)); await label(name).blur(); await page.evaluate(()=>new Promise(requestAnimationFrame)); }
  async function state() { return page.evaluate(() => window.current); }
  const choose = async (id) => { await label('编辑自定义控件').selectOption(id); await page.waitForFunction(id=>document.querySelector('.studio-editor-details [data-studio-field="'+id+'"]')!==null,id); await advanced(); };
  await page.getByText('先添加一个控件，为你的主页面安排常用设置。').waitFor();
  const ids = {};
  for (const type of ['text','textarea','number','toggle','select','color','image']) {
    await label('新增控件类型').selectOption(type); await page.getByRole('button', { name: '添加控件', exact: true }).click();
    await fill('控件显示名称', '测试 ' + type); ids[type] = await label('编辑自定义控件').inputValue();
    assert.equal((await state()).studio.fields.find((field) => field.id === ids[type]).type, type);
  }
  assert.equal((await state()).studio.fields.length, 7);
  await choose(ids.text); await fill('控件默认值', '默认文字'); await fill('控件当前值', '<img src=x onerror=alert(1)>');
  assert.equal((await state()).studio.values[ids.text], '<img src=x onerror=alert(1)>');
  await fill('控件分组名称', '比赛包装'); await label('控件显示页面').selectOption('output'); await fill('页面卡片插入位置', 2); await fill('组内控件顺序', 9);
  assert.deepEqual((({section,group,position,order})=>({section,group,position,order}))((await state()).studio.fields.find((field)=>field.id===ids.text)),{section:'output',group:'比赛包装',position:2,order:9});
  await page.getByRole('button', { name: '添加到画布', exact: true }).click(); assert.deepEqual(await page.evaluate(()=>window.added.at(-1)), {fieldId:ids.text});
  await page.getByRole('button', { name: '当前值恢复默认', exact: true }).click(); assert.equal((await state()).studio.values[ids.text], undefined); await page.waitForFunction(()=>document.querySelector('input[aria-label="控件当前值"]').value==='默认文字');
  await choose(ids.textarea); await fill('控件当前值','第一行\n第二行'); assert.equal((await state()).studio.values[ids.textarea],'第一行\n第二行');
  await choose(ids.number); await fill('控件默认值', 5); await fill('数字最小值', 1); await fill('数字最大值', 10); await fill('数字步长', 0.5); await fill('控件当前值', 8.5);
  assert.equal((await state()).studio.values[ids.number],8.5); await fill('控件当前值',99); await page.getByRole('alert').getByText(/数字不在允许范围/).waitFor(); assert.equal((await state()).studio.values[ids.number],8.5);
  await choose(ids.toggle); await page.getByRole('switch',{name:'控件当前值',exact:true}).click(); assert.equal((await state()).studio.values[ids.toggle],true);
  await choose(ids.select); await label('选项 1 取值类型').selectOption('number'); assert.equal((await state()).studio.fields.find(field=>field.id===ids.select).defaultValue,0);
  await page.getByRole('button',{name:'添加选项',exact:true}).click(); await label('选项 2 取值类型').selectOption('boolean');
  await label('控件当前值').selectOption('1'); assert.equal((await state()).studio.values[ids.select],false); await label('控件当前值').selectOption('0'); assert.equal((await state()).studio.values[ids.select],0);
  await choose(ids.color); await fill('控件当前值','#ab12ef'); assert.equal((await state()).studio.values[ids.color],'#ab12ef'); await fill('控件当前值','invalid'); await page.getByRole('alert').getByText(/六位十六进制/).waitFor();
  await choose(ids.image); assert.equal(await label('上传控件当前值').count(),1);
  const png = await page.evaluate(() => { const c=document.createElement('canvas');c.width=80;c.height=50;const x=c.getContext('2d');x.fillStyle='#c6ff00';x.fillRect(0,0,80,50);return c.toDataURL('image/png').split(',')[1]; });
  await label('上传控件当前值').setInputFiles({name:'studio-image.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});
  await page.getByRole('dialog',{name:'裁剪控件当前值',exact:true}).waitFor(); await page.getByRole('button',{name:'应用裁剪并上传',exact:true}).click();
  await page.getByRole('dialog').waitFor({state:'detached'}); assert.match((await state()).studio.values[ids.image],/^\/uploads\//);
  await page.getByRole('button',{name:'使用已有设置',exact:true}).click(); await label('已有设置字段').selectOption('event'); await page.getByRole('button',{name:'创建此设置的控件',exact:true}).click(); await advanced();
  const proxyId=await label('编辑自定义控件').inputValue(), originalEvent=(await state()).event;
  assert.equal((await state()).studio.fields.find(field=>field.id===proxyId).settingPath,'event');
  await fill('控件当前值','代理修改赛事'); assert.equal((await state()).event,'代理修改赛事');
  await page.getByRole('button',{name:'当前值恢复默认',exact:true}).click(); assert.equal((await state()).event,originalEvent);
  await page.evaluate(()=>window.settings({...window.current,event:'源设置的最新值'})); await page.waitForFunction(()=>document.querySelector('input[aria-label="控件当前值"]').value==='源设置的最新值');
  await fill('控件分组名称','代理组'); assert.equal((await state()).event,'源设置的最新值'); assert.equal((await state()).studio.values[proxyId],'源设置的最新值','Editing proxy metadata must not write a stale cached value back to its source');
  await page.evaluate(()=>window.settings({...window.current,event:'再次更新的源',studio:{...window.current.studio,values:{...window.current.studio.values,[window.current.studio.fields.find(field=>field.settingPath==='event').id]:window.current.studio.fields.find(field=>field.settingPath==='event').defaultValue}}}));
  await page.getByRole('button',{name:'当前值恢复默认',exact:true}).click(); assert.equal((await state()).event,originalEvent,'Reset must use the live source rather than an equal stale cache');
  await fill('控件当前值','独立前的值'); await page.getByRole('button',{name:'解除已有设置关联',exact:true}).click();
  assert.equal((await state()).studio.fields.find(field=>field.id===proxyId).settingPath,undefined); assert.equal((await state()).studio.values[proxyId],'独立前的值');
  await label('已有设置字段').selectOption('event'); await page.getByRole('button',{name:/^添加已有配置元素/}).click(); assert.deepEqual(await page.evaluate(()=>window.added.at(-1)),{settingPath:'event'}); await choose(proxyId);
  await page.getByRole('button',{name:'删除控件',exact:true}).click(); assert.equal((await state()).studio.fields.length,7); assert.equal((await state()).studio.values[proxyId],undefined);
  await label('已有设置字段').selectOption('radar.fps'); await page.getByRole('button',{name:'创建此设置的控件',exact:true}).click(); await advanced(); assert.equal(await label('选项 1 取值类型').isDisabled(),true,'A proxy must retain the original source choices'); await page.getByRole('button',{name:'删除控件',exact:true}).click();
  await label('已有设置字段').selectOption('veto[0].score'); await page.getByRole('button',{name:'创建此设置的控件',exact:true}).click();
  await page.evaluate(()=>window.settings({...window.current,veto:[]})); await page.getByText('关联设置暂不可用。解除已有设置关联后，可继续编辑此控件。',{exact:true}).waitFor(); assert.equal(await label('控件当前值').isDisabled(),true); await advanced();
  await page.getByRole('button',{name:'解除已有设置关联',exact:true}).click(); assert.equal(await label('控件当前值').isDisabled(),false); await page.getByRole('button',{name:'删除控件',exact:true}).click();
  await page.locator('.studio-fields-editor').screenshot({path:path.join(out,'field-editor.png')});
  // A single source can be a text or image setting without duplicating values or creating blanket replacements.
  await page.evaluate(()=>window.mode('custom')); await label('画布数据来源').selectOption('custom'); await label('绑定自定义控件').selectOption(ids.text);
  assert.equal(await label('设置字段当前值').textContent(),'默认文字'); assert.equal(await label('元素字体').count(),1);
  await label('绑定自定义控件').selectOption(ids.image); await label('图片填充方式').waitFor(); assert.equal(await label('元素字体').count(),0); assert.equal(await label('上传自定义图片').count(),0);
  assert.equal(await label('绑定字段当前值').textContent(),'已读取图片素材'); await page.locator('.canvas-custom-properties').screenshot({path:path.join(out,'setting-image.png')});
  await label('画布数据来源').selectOption('setting'); await label('绑定已有设置字段').selectOption('stage'); assert.equal(await label('元素字体').count(),1); assert.equal((await page.evaluate(()=>window.element)).fieldId,undefined);
  await page.evaluate(()=>window.mode('builtin')); assert.equal(await label('画布数据来源').inputValue(),'default');
  await label('画布数据来源').selectOption('custom'); await label('绑定自定义控件').selectOption(ids.text); assert.deepEqual(await page.evaluate(()=>window.override.binding),{source:'custom',fieldId:ids.text});
  assert.equal(await label('绑定自定义控件').locator(`option[value="${ids.image}"]`).count(),0,'Text nodes only offer text-compatible inputs');
  await page.getByRole('button',{name:'解除绑定，恢复原有数据',exact:true}).click(); assert.equal(await label('画布数据来源').inputValue(),'default');
  await page.evaluate(()=>window.node({id:'focus.avatar',name:'焦点头像',kind:'steam-image'})); await page.getByText('选手专属图片',{exact:true}).waitFor(); await label('画布数据来源').selectOption('custom');
  assert.equal(await label('绑定自定义控件').inputValue(),ids.image); assert.equal(await label('绑定自定义控件').locator('option').count(),2); assert.equal(await label('上传替换图层图片').count(),0,'Player images retain their SteamID profile instead of blanket image upload');
  await page.getByRole('button',{name:'解除绑定，恢复原有数据',exact:true}).click(); assert.equal(await label('画布数据来源').inputValue(),'default');
  // Real local API, WebSocket propagation, precise card insertion and values-only PATCH.
  const fields=[createStudioField('text',{id:'field_front',label:'开场标题',section:'overview',group:'赛前包装',position:0,order:2,defaultValue:'开场'}),createStudioField('select',{id:'field_choice',label:'取值类型保留',section:'overview',group:'赛前包装',position:0,order:1,defaultValue:0,options:[{label:'零',value:0},{label:'关闭',value:false}]}),createStudioField('text',{id:'field_middle',label:'中间标题',section:'overview',group:'中间卡片',position:2,defaultValue:'中间'}),createStudioField('text',{id:'field_end',label:'末尾标题',section:'overview',group:'尾部卡片',position:100,defaultValue:'末尾'}),createStudioField('text',{id:'field_proxy',label:'跨页赛事',section:'overview',group:'赛前包装',position:0,order:3,settingPath:'event',defaultValue:originalEvent})];
  await request('/api/settings',{studio:{version:1,fields,values:{field_front:'保留的值'}}}); await page.evaluate(()=>{window.settings(null);window.mode('slots')});
  await label('开场标题').waitFor();
  assert.deepEqual(await page.locator('#slots').evaluate(node=>[...node.children].map(child=>child.getAttribute('data-original')||child.querySelector('h3')?.textContent)),['赛前包装','a','b','中间卡片','c','尾部卡片']);
  assert.deepEqual(await page.locator('.studio-custom-card').first().locator('[data-studio-field]').evaluateAll(nodes=>nodes.map(node=>node.dataset.studioField)),['field_choice','field_front','field_proxy']);
  await label('取值类型保留').selectOption('1'); await page.waitForFunction(()=>document.querySelector('select[aria-label="取值类型保留"]').disabled===false);
  let saved=await request('/api/settings'); assert.equal(saved.studio.values.field_choice,false); assert.equal(saved.studio.values.field_front,'保留的值'); assert.deepEqual(calls.at(-1),{studio:{values:{field_choice:false}}});
  await fill('跨页赛事','源设置同步'); await page.waitForFunction(()=>document.querySelector('input[aria-label="跨页赛事"]').disabled===false); saved=await request('/api/settings'); assert.equal(saved.event,'源设置同步'); assert.equal(saved.studio.fields.length,5); assert.equal(saved.studio.values.field_front,'保留的值');
  await page.locator('#slots').screenshot({path:path.join(out,'page-slots.png')});
  await request('/api/settings',{studio:{version:1,fields:[],values:{}}}); await page.locator('.studio-custom-card').waitFor({state:'detached'}); assert.deepEqual(await page.locator('#slots').evaluate(node=>[...node.children].map(child=>child.dataset.original)),['a','b','c']);
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({passed:true,fieldTypes:7,typedOptions:true,defaultAndCurrent:true,rangeErrors:true,croppedImages:true,existingSettingProxy:true,canvasTextAndImageBinding:true,builtinUnbind:true,cardInsertion:true,singleValuePatch:true,noDefaultDomChanges:true,errors}));
} catch(error){fs.writeFileSync(path.join(out,'failure.json'),JSON.stringify({error:error.stack,calls,errors},null,2));throw error;}
finally{await browser?.close();await vite?.close();await service?.close();fs.rmSync(dataDir,{recursive:true,force:true});}
