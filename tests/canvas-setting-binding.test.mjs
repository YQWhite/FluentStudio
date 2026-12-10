import test from 'node:test';
import assert from 'node:assert/strict';
import {defaults} from '../shared/model.mjs';
import {createStudioField,validateStudio} from '../shared/studio-fields.mjs';
import {createCanvasElement,validateCanvasElement,validateCanvasBinding,resolveCanvasBinding,canvasElementText,formatCanvasSettingValue} from '../shared/canvas-elements.mjs';
import {canvasDefaults,canvasCss,getCanvasNodeMap,validateCanvas} from '../shared/canvas-layout.mjs';

function settings(){return{...structuredClone(defaults),event:'Config event',stage:'Config stage',studio:validateStudio({version:1,fields:[createStudioField('text',{id:'field_caption',defaultValue:'Default caption'}),createStudioField('number',{id:'field_count',defaultValue:5}),createStudioField('toggle',{id:'field_live',defaultValue:true}),createStudioField('image',{id:'field_picture',defaultValue:'/assets/logos/g2.webp'})],values:{field_count:0,field_live:false}})};}
test('setting elements preserve canonical existing-setting and custom-field bindings without changing default HUD CSS',()=>{
  const config=createCanvasElement('setting');assert.equal(config.settingPath,'event');assert.equal(config.fieldId,undefined);assert.deepEqual(validateCanvasElement(config),config);
  const custom=createCanvasElement('setting',{fieldId:'field_caption'});assert.equal(custom.settingPath,undefined);assert.equal(custom.fieldId,'field_caption');
  const map=getCanvasNodeMap({...canvasDefaults,elements:[config,custom]});assert.equal(map[config.id].kind,'setting');assert.equal(map[config.id].source,'settings');assert.equal(map[custom.id].source,'custom');
  assert.equal(canvasCss(canvasDefaults),'');
});
test('setting values read scalar leaves, preserve zero/false and format missing values without serializing objects',()=>{
  const value=settings();const element=createCanvasElement('setting',{fieldId:'field_count',prefix:'Count ',suffix:' total',defaultText:'Waiting'});
  assert.equal(canvasElementText(element,{},value),'Count 0 total');assert.equal(canvasElementText({...element,fieldId:'field_live'}, {},value),'Count false total');
  assert.equal(canvasElementText({...element,fieldId:'field_caption'}, {},value),'Count Default caption total');
  assert.equal(canvasElementText({...element,fieldId:'field_deleted'}, {},value),'Count Waiting total');
  assert.equal(canvasElementText(createCanvasElement('setting',{settingPath:'stage'}),{},value),'Config stage');
  assert.equal(formatCanvasSettingValue({nested:'never render JSON'},'missing'),'missing');assert.equal(formatCanvasSettingValue(null,'missing'),'missing');assert.equal(formatCanvasSettingValue(Infinity,'missing'),'missing');
  assert.equal(formatCanvasSettingValue('x'.repeat(3000)).length,3000,'valid multiline setting content is not truncated to the fixed text element limit');
  assert.equal(resolveCanvasBinding(value,{source:'setting',path:'teams.A.logo'}).type,'image');assert.equal(resolveCanvasBinding(value,{source:'custom',fieldId:'field_picture'}).type,'image');
  assert.equal(resolveCanvasBinding(value,{source:'setting',path:'teams'}),undefined);
});
test('built-in text/image bindings canonicalize, update source metadata and remove cleanly while unrelated groups reject bindings',()=>{
  const result=validateCanvas({...canvasDefaults,nodes:{'scoreboard.stage':{binding:{source:'custom',fieldId:'field_caption'},prefix:'[',suffix:']'},'scoreboard.logoA':{binding:{source:'setting',path:'teams.B.logo'}}}});
  assert.deepEqual(result.nodes['scoreboard.stage'].binding,{source:'custom',fieldId:'field_caption'});assert.equal(getCanvasNodeMap(result)['scoreboard.stage'].source,'custom');assert.equal(getCanvasNodeMap(result)['scoreboard.logoA'].binding,'teams.B.logo');
  assert.deepEqual(validateCanvas({...result,nodes:{'scoreboard.stage':{binding:undefined}}}).nodes,{});
  assert.throws(()=>validateCanvas({...canvasDefaults,nodes:{scoreboard:{binding:{source:'setting',path:'event'}}}}));
  assert.throws(()=>validateCanvas({...canvasDefaults,nodes:{'focus.camera':{binding:{source:'setting',path:'teams.A.logo'}}}}));
});
test('binding schemas reject ambiguous sources, technical paths, expressions, prototype access and type-inappropriate fields',()=>{
  for(const binding of [{source:'setting',path:'auth.token'},{source:'setting',path:'canvas.nodes'},{source:'setting',path:'event.toString()'},{source:'setting',path:'teams.__proto__.name'},{source:'setting',path:'teams.A.logo',fieldId:'field_picture'},{source:'custom',fieldId:'constructor'},{source:'custom',fieldId:'field_caption',path:'event'},{source:'eval',path:'event'}])assert.throws(()=>validateCanvasBinding(binding));
  assert.throws(()=>createCanvasElement('setting',{settingPath:'event',fieldId:'field_caption'}));assert.throws(()=>createCanvasElement('setting',{settingPath:'teams'}));assert.throws(()=>createCanvasElement('text',{fieldId:'field_caption'}));
  let getterCalls=0;const unsafe={};Object.defineProperty(unsafe,'studio',{get(){getterCalls++;return{};}});assert.equal(resolveCanvasBinding(unsafe,{source:'custom',fieldId:'field_caption'}).value,undefined);assert.equal(getterCalls,0);
  const accessor={path:'event'};Object.defineProperty(accessor,'source',{enumerable:true,get(){getterCalls++;return'setting';}});assert.throws(()=>validateCanvasBinding(accessor));assert.equal(getterCalls,0);
});
