import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const out = path.resolve('test-results/studio-fields-guide'); fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'index.html'), '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body><div id="root"></div><script type="module" src="./harness.tsx"></script></body></html>');
fs.writeFileSync(path.join(out, 'harness.tsx'), `
import React,{useState,useEffect}from'react';import{createRoot}from'react-dom/client';
import StudioFieldsEditor from'../../src/studio/StudioFieldsEditor';import{CanvasElementProperties,CanvasBuiltinProperties}from'../../src/studio/CanvasElementProperties';
import{defaults}from'../../shared/model.mjs';import{createStudioField,applyStudioValues,getStudioValue}from'../../shared/studio-fields.mjs';import{createCanvasElement}from'../../shared/canvas-elements.mjs';
import'../../src/styles/base.css';import'../../src/styles/studio.css';import'../../src/styles/canvas-editor.css';
const field=createStudioField('text',{id:'field_stage',label:'赛事阶段',group:'转播信息',defaultValue:'初赛'}),image=createStudioField('image',{id:'field_brand',label:'比赛图片',defaultValue:'/assets/maps/mirage-1.jpg'}),custom=createCanvasElement('setting',{id:'custom_linked',fieldId:field.id,name:'中央标题'});window.calls=[];window.messages=[];
function App(){const[settings,setSettings]=useState({...structuredClone(defaults),studio:{version:1,fields:[field,image],values:{field_stage:'决赛'}},canvas:{version:1,nodes:{'scoreboard.stage':{binding:{source:'custom',fieldId:field.id}}},groups:[],elements:[custom]}}),[selected,setSelected]=useState({id:'scoreboard.stage',name:'比赛阶段',text:true,kind:'text'}),[focused,setFocused]=useState(null),[mode,setMode]=useState('guide'),[element,setElement]=useState(createCanvasElement('setting',{fieldId:field.id})),[binding,setBinding]=useState({binding:{source:'custom',fieldId:field.id}});window.settings=settings;window.setSettings=setSettings;window.selected=setSelected;window.focused=setFocused;window.mode=setMode;window.element=element;window.setElement=setElement;window.override=binding;useEffect(()=>{const open=e=>{window.calls.push({action:'open',source:e.detail});setFocused(e.detail);setMode('guide')};window.addEventListener('fluent-open-studio-field',open);return()=>window.removeEventListener('fluent-open-studio-field',open)},[]);return <div className="canvas-editor" style={{overflow:'auto'}}><header className="canvas-toolbar"><b>画布编辑 · 主界面控件引导</b></header><div style={{display:'flex',alignItems:'flex-start',gap:25,padding:18}}><div id="guide-panel" style={{width:360,flex:'none',height:'calc(100vh - 100px)',overflow:'auto',background:'#1b2022',border:'1px solid #47513e',borderRadius:6}}>{mode==='guide'?<StudioFieldsEditor studio={settings.studio} settings={settings} selectedNode={selected} focusedSource={focused} onChange={studio=>{const values=Object.fromEntries(Object.entries(studio.values).filter(([id,value])=>{const old=settings.studio.fields.find(field=>field.id===id);let previous=settings.studio.values[id];if(old?.settingPath){try{previous=getStudioValue(settings,id)}catch{previous=undefined}}return !Object.is(value,previous)}));setSettings(applyStudioValues({...settings,studio},values))}} onMessage={text=>window.messages.push(text)} onAddElement={source=>{window.calls.push({action:'add',source});const element=createCanvasElement('setting',{...source,name:'新显示内容'});setSettings({...settings,canvas:{...settings.canvas,elements:[...settings.canvas.elements,element]}})}} onBindSelected={source=>{window.calls.push({action:'bind',id:selected.id,source});setSettings({...settings,canvas:{...settings.canvas,nodes:{...settings.canvas.nodes,[selected.id]:{binding:'fieldId'in source?{source:'custom',fieldId:source.fieldId}:{source:'setting',path:source.settingPath}}}}})}} onSelectNode={id=>{window.calls.push({action:'select',id});setSelected({id,name:id==='custom_linked'?'中央标题':'比赛阶段',kind:'setting'})}} onPreviewPage={section=>window.calls.push({action:'preview',section})}/>:mode==='custom'?<CanvasElementProperties settings={settings} element={element} onChange={setElement} onRemove={()=>{}}/>:<CanvasBuiltinProperties settings={settings} node={selected} value={binding} onChange={patch=>setBinding({...binding,...patch})}/>}</div><aside style={{width:260,padding:20,color:'#8d9b81'}}><h2>画面内容</h2><p>赛事阶段由主界面控件驱动。</p><p>初学者可以按左侧 1 → 2 → 3 操作。</p></aside></div></div>};createRoot(document.getElementById('root')).render(<App/>);
`);
const errors = []; let browser;
const vite = await createServer({ server: { port: 0, host: '127.0.0.1', hmr: false }, logLevel: 'error' }); await vite.listen();
try {
  browser = await chromium.launch({ headless: true }); const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', error => errors.push(error.message)); page.on('dialog', dialog => dialog.accept());
  await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}/test-results/studio-fields-guide/index.html`);
  const label = name => page.getByLabel(name, { exact: true });
  const button = name => page.getByRole('button', { name, exact: true });
  async function fill(name, value) { await label(name).fill(value); await label(name).blur(); await page.evaluate(() => new Promise(requestAnimationFrame)); }
  await label('第一步 选择内容').waitFor(); await label('第二步 放到主界面').waitFor(); await label('第三步 放到画面').waitFor();
  assert.equal(await page.locator('.studio-editor-advanced').getAttribute('open'), null);
  assert.equal(await label('所选内容当前值').textContent(), '决赛'); assert.equal(await label('已连接的画面元素').locator('li').count(), 2);
  await fill('控件当前值', '总决赛'); assert.equal(await label('所选内容当前值').textContent(), '总决赛');
  await button('连接到“比赛阶段”').click(); assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), { action: 'bind', id: 'scoreboard.stage', source: { fieldId: 'field_stage' } });
  await button('定位图层 中央标题').click(); assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), { action: 'select', id: 'custom_linked' });
  await button('预览主界面位置').click(); assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), { action: 'preview', section: 'overview' });
  await label('控件显示页面').selectOption('output'); await button('放到末尾').click();
  assert.equal(await label('主界面位置预览').locator('.studio-page-original').count(), 1); assert.equal(await label('主界面位置预览').locator('.studio-page-control').last().textContent(), '转播信息赛事阶段总决赛');
  await button('预览主界面位置').click(); assert.equal(await page.evaluate(() => window.calls.at(-1).section), 'output');
  await page.evaluate(() => window.selected({ id: 'focus.avatar', name: '焦点头像', kind: 'steam-image' })); assert.equal(await button('连接到“焦点头像”').isDisabled(), true);
  await page.evaluate(() => window.focused({ fieldId: 'field_brand' })); await page.waitForFunction(() => document.querySelector('select[aria-label="编辑自定义控件"]').value === 'field_brand');
  assert.equal(await button('连接到“焦点头像”').isDisabled(), false); await button('连接到“焦点头像”').click(); assert.deepEqual(await page.evaluate(() => window.calls.at(-1).source), { fieldId: 'field_brand' });
  await page.evaluate(() => window.selected({ id: 'focus.avatar', name: '焦点头像', kind: 'steam-image', locked: true })); await page.waitForFunction(() => document.querySelector('.studio-bind-selected')?.disabled === true);
  await label('编辑自定义控件').selectOption('field_stage'); await page.locator('#guide-panel').screenshot({ path: path.join(out, 'three-step-guide.png') });
  await page.setViewportSize({width:1280,height:1650}); await page.locator('#guide-panel').evaluate(panel=>panel.scrollTop=0); await page.locator('#guide-panel').screenshot({path:path.join(out,'complete-guide.png')}); await page.setViewportSize({width:1280,height:900});
  await button('使用已有设置').click(); await label('已有设置字段').selectOption('event'); await button('创建此设置的控件').click();
  const proxyId = await label('编辑自定义控件').inputValue(); assert.equal(await page.evaluate(id => window.settings.studio.fields.find(field => field.id === id).settingPath, proxyId), 'event');
  await fill('控件当前值', 'FRIENDLY CUP'); assert.equal(await page.evaluate(() => window.settings.event), 'FRIENDLY CUP');
  const advanced = page.locator('.studio-editor-advanced'); await advanced.locator('summary').click(); await label('控件默认值').waitFor();
  await fill('控件分组名称', '比赛管理'); await advanced.locator('summary').click(); assert.equal(await advanced.getAttribute('open'), null);
  await page.evaluate(() => { window.selected({ id: 'scoreboard.stage', name: '比赛阶段', text: true, kind: 'text' }); window.mode('builtin'); });
  await label('当前图层内容关系').waitFor(); await button('编辑此主界面控件').click();
  assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), { action: 'open', source: { fieldId: 'field_stage' } });
  await page.waitForFunction(() => document.querySelector('select[aria-label="编辑自定义控件"]').value === 'field_stage');
  await label('编辑自定义控件').selectOption('field_brand'); await page.evaluate(()=>window.focused({fieldId:'field_stage'})); await page.waitForFunction(()=>document.querySelector('select[aria-label="编辑自定义控件"]').value==='field_stage');
  await page.evaluate(() => window.mode('builtin')); await button('解除绑定，恢复原有数据').click(); assert.equal(await label('画布数据来源').inputValue(), 'default');
  await label('画布数据来源').selectOption('setting'); await label('绑定已有设置字段').selectOption('stage'); await button('安排主界面输入位置').click();
  assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), { action: 'open', source: { settingPath: 'stage' } }); assert.equal(await label('已有设置字段').inputValue(), 'stage');
  await button('创建此设置的控件').click(); assert.equal(await label('控件当前值').inputValue(), await page.evaluate(() => window.settings.stage));
  for (const type of ['line', 'rectangle', 'ellipse', 'polygon', 'curve']) {
    await page.evaluate(async type => { const { createCanvasElement } = await import('/shared/canvas-elements.mjs'); window.setElement(createCanvasElement(type)); window.mode('custom'); }, type);
    await label('图形不透明度 %').waitFor(); assert.equal(await label('元素字体').count(), 0); assert.equal(await label('GSI 字段路径').count(), 0); assert.equal(await label('元素背景颜色').count(), 0); assert.equal(await label('元素宽度').count(), 1);
  }
  await page.evaluate(() => { window.mode('guide'); window.focused({ fieldId: 'field_stage' }); }); await page.setViewportSize({ width: 900, height: 720 });
  await label('第三步 放到画面').scrollIntoViewIfNeeded(); assert.equal(await page.locator('#guide-panel').evaluate(panel => panel.scrollHeight > panel.clientHeight), true);
  await button('预览主界面位置').click(); assert.equal(await page.evaluate(() => window.calls.at(-1).action), 'preview');
  await page.locator('#guide-panel').screenshot({ path: path.join(out, 'guide-small-height.png') });
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, threeSteps: true, relationshipAndBoundLayers: true, selectedLayerBindAndTypeGuard: true, locationPreview: true, advancedCollapsed: true, existingSourceProxy: true, bindingJump: true, shapesHaveOwnProperties: true, smallHeightUsable: true, errors }));
} catch (error) { fs.writeFileSync(path.join(out, 'failure.json'), JSON.stringify({ error: error.stack, errors }, null, 2)); throw error; }
finally { await browser?.close(); await vite.close(); }
