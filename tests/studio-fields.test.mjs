import test from 'node:test';
import assert from 'node:assert/strict';
import { studioDefaults, studioFieldTypes, createStudioField, validateStudioField, validateStudioFieldId, validateStudio, validateStudioValue, getStudioValue, getSettingCatalog, validateSettingPath, isSettingPath, getSettingValue, setSettingValue, applyStudioValues } from '../shared/studio-fields.mjs';
import { defaults, validateSettings } from '../shared/model.mjs';
import { migrateSettings } from '../shared/settings-migrations.mjs';
import { captureLayout } from '../shared/layout-library.mjs';

const field=(type,id,overrides={})=>createStudioField(type,{id:'field_'+id,label:id,...overrides});
const config=(fields,values={})=>({version:1,fields,values});
const settings=(studio=structuredClone(studioDefaults))=>({...structuredClone(defaults),studio});

test('all seven Studio controls have canonical typed defaults; zero, false and empty strings are preserved',()=>{
  const fields=studioFieldTypes.map(type=>field(type,type));const input=config(fields,{field_number:0,field_toggle:false,field_text:'',field_color:'#123456'}),original=structuredClone(input);
  const result=validateStudio(input);assert.deepEqual(input,original);assert.equal(result.version,1);assert.equal(result.fields.length,7);
  const state=settings(result);assert.equal(getStudioValue(state,'field_number'),0);assert.equal(getStudioValue(state,'field_toggle'),false);assert.equal(getStudioValue(state,'field_text'),'');assert.equal(getStudioValue(state,'field_color'),'#123456');assert.equal(getStudioValue(state,'field_select'),'option_1');
  assert.deepEqual(validateStudio(),studioDefaults);assert.notEqual(result.fields,input.fields);validateSettings({studio:result});
});
test('select values preserve exact string/number/boolean identity and enforce options',()=>{
  const choice=field('select','choice',{options:[{label:'零',value:0},{label:'关闭',value:false},{label:'文字零',value:'0'}],defaultValue:0});
  assert.equal(getStudioValue(settings(config([choice])),'field_choice'),0);assert.equal(getStudioValue(settings(config([choice],{field_choice:false})),'field_choice'),false);
  assert.throws(()=>validateStudioValue(choice,true));assert.throws(()=>validateStudioField({...choice,options:[{label:'A',value:0},{label:'B',value:0}]}));assert.throws(()=>validateStudioField({...choice,options:[]}));
});
test('IDs, metadata bounds, field count, number ranges and unknown keys are strictly validated',()=>{
  const number=field('number','range',{defaultValue:0,min:0,max:100,step:.5,position:100,order:1000});
  assert.equal(validateStudioValue(number,0),0);assert.equal(validateStudioValue(number,.5),.5);
  for(const patch of [{id:'__proto__'},{id:'field_'+('a'.repeat(81))},{position:101},{order:-1},{label:''},{section:'backend'},{min:10,max:2},{step:0},{defaultValue:-1},{unknown:true}])assert.throws(()=>validateStudioField({...number,...patch}));
  for(const value of [NaN,Infinity,'0',false,-1,101])assert.throws(()=>validateStudioValue(number,value));
  assert.equal(validateStudio(config(Array.from({length:128},(_,i)=>field('text','v'+i)))).fields.length,128);
  assert.throws(()=>validateStudio(config(Array.from({length:129},(_,i)=>field('text','v'+i)))));assert.throws(()=>validateStudio(config([number,number])));assert.throws(()=>validateStudio(config([number],{field_unknown:0})));
  assert.throws(()=>validateStudio({version:2,fields:[],values:{}}));assert.throws(()=>validateStudioFieldId('field_bad.name'));
});
test('image/color values accept local assets and reject external URLs, traversal, nested encoding and control characters',()=>{
  const image=field('image','image'),color=field('color','color');
  for(const value of ['','/uploads/avatar.png','/assets/logo.svg','/uploads/with%20space.png'])assert.equal(validateStudioValue(image,value),value);
  for(const value of ['https://example.test/a.png','file:///secret.png','/uploads/../secret','/uploads/%2e%2e/secret','/uploads/%252e%252e/secret','/uploads/a.png?x=1','/uploads/a\\b.png'])assert.throws(()=>validateStudioValue(image,value));
  assert.equal(validateStudioValue(color,'#A0b1C2'),'#A0b1C2');for(const value of ['red','#fff','url(foo)'])assert.throws(()=>validateStudioValue(color,value));
  assert.throws(()=>validateStudioField({...field('text','title'),defaultValue:'line1\nline2'}));assert.equal(validateStudioValue(field('textarea','multi'),'line1\nline2'),'line1\nline2');
});
test('settings catalog enumerates known scalar and array leaves with labels while hiding internal, identity and read-only branches',()=>{
  const state=settings();state.matchRules.autoSides=false;state.veto[0].score='0 : 0';state.players={'76561198000000001':{name:'选手',avatar:'/uploads/a.png'}};state.output.displayId='monitor-secret';state.futureValue='ignored';state.teams.A.futureExtension='ignored';
  const catalog=getSettingCatalog(state),paths=new Set(catalog.map(entry=>entry.path));
  assert.equal(catalog.find(entry=>entry.path==='stage').label,'赛事阶段');assert.equal(catalog.find(entry=>entry.path==='matchRules.autoSides').value,false);assert.ok(paths.has('veto[0].score'));assert.ok(paths.has('players["76561198000000001"].name'));assert.equal(catalog.find(entry=>entry.path==='radar.fps').type,'select');assert.equal(catalog.find(entry=>entry.path==='teams.A.logo').type,'image');
  for(const path of ['schemaVersion','output.displayId','canvas.version','studio.version','layoutLibrary.version','futureValue','teams.A.futureExtension'])assert.equal(paths.has(path),false,path);
  assert.equal(catalog.some(entry=>entry.path.endsWith('.id')||entry.path.endsWith('.steamId')),false);
});
test('safe path access supports numeric arrays and quoted SteamIDs and rejects object/prototype/expression/unknown reads',()=>{
  const state=settings();state.players={'76561198000000001':{name:'选手'}};state.teams.B.series=0;
  assert.equal(validateSettingPath('teams["A"]["name"]'),'teams.A.name');assert.equal(getSettingValue(state,'players["76561198000000001"].name'),'选手');assert.equal(getSettingValue(state,'teams.B.series'),0);assert.equal(getSettingValue(state,'veto[0].score'),defaults.veto[0].score);
  for(const path of ['__proto__.polluted','teams.__proto__.name','teams["constructor"].name','teams.A.name.length','teams.A','veto[0]','veto.length','veto[0+1].score','veto[-1].score','veto[01].score','veto[999999].score','stage.toString()','schemaVersion','output.displayId','studio.values.field_x','canvas.nodes.scoreboard.x','layoutLibrary.items[0].name','teams.A.futureExtension'])assert.throws(()=>getSettingValue(state,path),undefined,path);
  assert.equal(isSettingPath('radar.opacity'),true);assert.equal(isSettingPath('canvas.version'),false);assert.throws(()=>getStudioValue(state,'field_unknown'));
});
test('accessors and inherited properties are never executed or exposed by field getters/catalog/setters',()=>{
  let called=0;const state=settings();Object.defineProperty(state,'stage',{enumerable:true,get(){called++;return'not-safe';}});
  assert.throws(()=>getSettingValue(state,'stage'));assert.throws(()=>setSettingValue(state,'stage','next'));assert.equal(getSettingCatalog(state).some(entry=>entry.path==='stage'),false);assert.equal(called,0);
  const inherited=Object.create({stage:'inherited'});assert.throws(()=>getSettingValue(inherited,'stage'));
  const bad=JSON.parse('{"version":1,"fields":[],"values":{"__proto__":true}}');assert.throws(()=>validateStudio(bad));assert.equal({}.polluted,undefined);
  const accessor=field('text','accessor');Object.defineProperty(accessor,'defaultValue',{enumerable:true,get(){called++;return'bad';}});assert.throws(()=>validateStudio(config([accessor])));assert.equal(called,0);
});
test('setSettingValue is pure, preserves arrays and rejects incompatible types/ranges without invoking unrelated accessors',()=>{
  const state=settings(),original=structuredClone(state),next=setSettingValue(state,'veto[0].score','12 : 3');assert.equal(next.veto[0].score,'12 : 3');assert.deepEqual(state,original);assert.ok(Array.isArray(next.veto));
  assert.equal(setSettingValue(state,'mapScoreSync',false).mapScoreSync,false);assert.equal(setSettingValue(state,'teams.B.series',0).teams.B.series,0);
  for(const [path,value]of [['radar.opacity',2],['radar.fps',999],['output.safeArea',81],['teams.A.side','X'],['teams.A.color','red'],['teams.A.logo','file:///outside'],['stage',false],['mapScoreSync',0]])assert.throws(()=>setSettingValue(state,path,value));
  let called=0;Object.defineProperty(state,'futureGetter',{enumerable:true,get(){called++;return'bad';}});assert.throws(()=>setSettingValue(state,'stage','x'));assert.equal(called,0);
});
test('proxy controls resolve original settings and atomically apply typed values without creating another authoritative value',()=>{
  const stage=field('text','stage',{settingPath:'stage',defaultValue:'fallback',section:'overview'}),number=field('number','counter',{defaultValue:5}),toggle=field('toggle','enabled',{defaultValue:true});
  const state=settings(config([stage,number,toggle],{field_stage:'stale-cache'}));assert.equal(getStudioValue(state,'field_stage'),state.stage);
  const next=applyStudioValues(state,{field_stage:'NEW STAGE',field_counter:0,field_enabled:false});assert.equal(next.stage,'NEW STAGE');assert.equal(getStudioValue(next,'field_stage'),'NEW STAGE');assert.equal(getStudioValue(next,'field_counter'),0);assert.equal(getStudioValue(next,'field_enabled'),false);assert.equal(state.stage,defaults.stage);assert.equal(state.studio.values.field_counter,undefined);
  next.stage='Changed by original settings page';assert.equal(getStudioValue(next,'field_stage'),'Changed by original settings page');
  assert.throws(()=>validateStudioField({...stage,settingPath:'studio.values.field_stage'}));assert.throws(()=>validateStudioField({...stage,settingPath:'radar.size'}));assert.throws(()=>applyStudioValues(state,{field_counter:'0'}));assert.throws(()=>applyStudioValues(state,{field_unknown:0}));
});
test('migration adds Studio defaults and repairs invalid controls/values independently while retaining valid zero and false',()=>{
  const legacy=migrateSettings({event:'Keep this event'});assert.deepEqual(legacy.settings.studio,studioDefaults);assert.equal(legacy.readOnly,false);
  const goodToggle=field('toggle','good_toggle'),goodNumber=field('number','good_number'),broken=field('number','broken',{defaultValue:15,min:10,max:20});broken.defaultValue='bad';broken.label='x'.repeat(81);broken.position=500;
  const state=settings({version:1,fields:[goodToggle,goodNumber,broken,{id:'not-valid',type:'future'},goodToggle],values:{field_good_toggle:false,field_good_number:0,field_broken:'bad',field_unknown:'keep in backup'},futureOption:'preserve'});state.event='KEEP';const original=structuredClone(state);
  const result=migrateSettings(state);assert.equal(result.settings.event,'KEEP');assert.equal(result.settings.studio.fields.length,3);assert.equal(getStudioValue(result.settings,'field_good_toggle'),false);assert.equal(getStudioValue(result.settings,'field_good_number'),0);assert.equal(getStudioValue(result.settings,'field_broken'),10);assert.equal(result.settings.studio.fields[2].min,10);assert.equal(result.settings.studio.fields[2].max,20);assert.equal(result.settings.studio.fields[2].position,0);
  assert.ok(result.issues.some(issue=>issue.path.includes('studio.fields[2]')));assert.ok(Object.keys(result.settings).some(key=>key.startsWith('_fluentMigrationPreserved')));assert.deepEqual(state,original);validateSettings(result.settings);assert.equal(migrateSettings(result.settings).changed,false);
});
test('migration preserves typed select choices and valid sibling values even when some options are malformed',()=>{
  const choice=field('select','choice',{options:[{label:'零',value:0},{label:'否',value:false}],defaultValue:false});choice.options.push({label:'bad',value:{}});
  const result=migrateSettings(settings(config([choice],{field_choice:false})));assert.equal(getStudioValue(result.settings,'field_choice'),false);assert.deepEqual(result.settings.studio.fields[0].options.map(option=>option.value),[0,false]);validateSettings(result.settings);
});
test('legacy partial layout v1 migrates to full v2 with Studio definitions and keeps the original visual configuration',()=>{
  const state=settings(config([field('number','counter')],{field_counter:0}));state.layoutLibrary={version:1,activeId:'layout-old',items:[{id:'layout-old',name:'Old visual',createdAt:0,updatedAt:0,configuration:{canvas:{version:1,nodes:{scoreboard:{x:.25}},groups:[],elements:[]},teams:{A:{color:'#123456'}}}}]};
  const result=migrateSettings(state);assert.equal(result.readOnly,false);assert.equal(result.settings.layoutLibrary.version,2);const saved=result.settings.layoutLibrary.items[0].configuration;assert.equal(saved.canvas.nodes.scoreboard.x,.25);assert.equal(saved.teams.A.name,defaults.teams.A.name);assert.equal(getStudioValue(saved,'field_counter'),0);validateSettings(result.settings);assert.equal(migrateSettings(result.settings).changed,false);
});
test('invalid Studio values in one full saved UI are repaired without dropping that UI or other saved data',()=>{
  const state=settings(config([field('number','counter')],{field_counter:0})),configuration=captureLayout(state);configuration.studio.values.field_counter='wrong';configuration.event='SAVED EVENT';state.layoutLibrary={version:2,activeId:'layout-one',items:[{id:'layout-one',name:'Full UI',createdAt:0,updatedAt:0,configuration}]};
  const result=migrateSettings(state);assert.equal(result.settings.layoutLibrary.items.length,1);assert.equal(result.settings.layoutLibrary.items[0].configuration.event,'SAVED EVENT');assert.equal(getStudioValue(result.settings.layoutLibrary.items[0].configuration,'field_counter'),0);assert.ok(result.issues.some(issue=>issue.path.startsWith('layoutLibrary.items[0].configuration.studio.values')));
});
test('future Studio or layout versions open read-only and preserve the original input',()=>{
  for(const modify of [state=>state.studio.version=2,state=>state.layoutLibrary.version=3]){const state=settings();modify(state);const original=structuredClone(state),result=migrateSettings(state);assert.equal(result.readOnly,true);assert.deepEqual(state,original);}
});
