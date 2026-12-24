import { withLayoutSaveGuard } from './helpers/layout-save.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../server/index.mjs';
import { defaults } from '../shared/model.mjs';
import { createStudioField, getStudioValue, validateStudio } from '../shared/studio-fields.mjs';

const field=(type,id,metadata={})=>createStudioField(type,{id:'field_'+id,label:id,...metadata});
const studio=(fields,values={})=>({version:1,fields,values});
function controls(){return[
  field('text','caption',{label:'节目标题',group:'节目包装',section:'overview',position:2,order:7,defaultValue:'默认标题'}),
  field('number','count',{label:'计数',section:'match',position:1,order:1,min:0,max:100,step:1,defaultValue:10}),
  field('toggle','enabled',{section:'radar',position:3,defaultValue:true}),
  field('select','choice',{section:'output',position:4,defaultValue:0,options:[{label:'数字零',value:0},{label:'布尔关闭',value:false},{label:'其他',value:'other'}]}),
  field('text','stage_proxy',{label:'赛事阶段代理',settingPath:'stage',section:'overview',position:0,defaultValue:'阶段默认值'}),
  field('text','team_proxy',{label:'A队名代理',settingPath:'teams.A.name',section:'customize',position:6,defaultValue:'队名默认值'}),
];}
async function fixture(t,initial){
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'fluent-studio-api-')),settingsPath=path.join(dataDir,'settings.json');
  if(initial)fs.writeFileSync(settingsPath,typeof initial==='string'?initial:JSON.stringify(initial));
  let service=await startServer({port:0,dataDir,distDir:path.join(dataDir,'dist')});
  t.after(async()=>{await service?.close();fs.rmSync(dataDir,{recursive:true,force:true});});
  async function call(route,body,method=body===undefined?'GET':'POST',raw=false){
    if(!raw)body=await withLayoutSaveGuard(`http://127.0.0.1:${service.port}`,route,body);
    const response=await fetch(`http://127.0.0.1:${service.port}${route}`,{method,headers:{'Content-Type':raw?'application/octet-stream':'application/json'},...(body===undefined?{}:{body:raw?body:typeof body==='string'?body:JSON.stringify(body)})});
    const bytes=Buffer.from(await response.arrayBuffer()),isJson=response.headers.get('Content-Type')?.includes('application/json');
    return{response,data:isJson?JSON.parse(bytes.toString()):null,bytes};
  }
  return{dataDir,settingsPath,call,get:async()=>{const result=await call('/api/settings');assert.equal(result.response.status,200);return result.data;},patch:async body=>call('/api/settings',body,'PATCH'),disk:()=>fs.readFileSync(settingsPath),restart:async()=>{await service.close();service=null;service=await startServer({port:0,dataDir,distDir:path.join(dataDir,'dist')});}};
}
async function install(h,fields=controls(),values={field_caption:'初始标题',field_count:3,field_enabled:false,field_choice:0}){
  const response=await h.patch({studio:studio(fields,values)});assert.equal(response.response.status,200,response.data?.error);return response.data;
}

test('real API persists full Studio definitions and typed values and reloads them without migration loss',async t=>{
  const h=await fixture(t),fields=controls(),saved=await install(h,fields);
  assert.deepEqual(saved.studio,studio(fields,{field_caption:'初始标题',field_count:3,field_enabled:false,field_choice:0}));
  const fromDisk=JSON.parse(h.disk());assert.deepEqual(fromDisk.studio,saved.studio);
  await h.restart();const restored=await h.get();assert.deepEqual(restored.studio,saved.studio);assert.equal(getStudioValue(restored,'field_enabled'),false);assert.equal(getStudioValue(restored,'field_choice'),0);assert.equal(restored.studio.fields[0].position,2);assert.equal(restored.studio.fields[0].order,7);
});

test('concurrent one-field page PATCHes retain every other Studio value',async t=>{
  const h=await fixture(t);await install(h);
  const values={field_caption:'并发文字',field_count:0,field_enabled:true,field_choice:false};
  const results=await Promise.all(Object.entries(values).map(([id,value])=>h.patch({studio:{values:{[id]:value}}})));
  for(const result of results)assert.equal(result.response.status,200,result.data?.error);
  const current=await h.get();for(const[id,value]of Object.entries(values))assert.equal(getStudioValue(current,id),value,id);
  assert.equal(current.studio.fields.length,6);assert.deepEqual(JSON.parse(h.disk()).studio.values,current.studio.values);
});

test('stage/team proxy values update original fields and subsequent native edits are visible immediately through proxies',async t=>{
  const h=await fixture(t);await install(h);
  const proxy=await h.patch({studio:{values:{field_stage_proxy:'代理设置的阶段',field_team_proxy:'PROXY TEAM A'}}});assert.equal(proxy.response.status,200);assert.equal(proxy.data.stage,'代理设置的阶段');assert.equal(proxy.data.teams.A.name,'PROXY TEAM A');
  const native=await h.patch({stage:'原比赛页面的阶段',teams:{A:{name:'NATIVE TEAM A'}}});assert.equal(native.response.status,200);
  assert.equal(getStudioValue(native.data,'field_stage_proxy'),'原比赛页面的阶段');assert.equal(getStudioValue(native.data,'field_team_proxy'),'NATIVE TEAM A');
  const disk=JSON.parse(h.disk());assert.equal(disk.stage,'原比赛页面的阶段');assert.equal(disk.teams.A.name,'NATIVE TEAM A');
});

test('numeric enum, boolean and array-leaf proxies retain their source types through real page PATCHes',async t=>{
  const h=await fixture(t),fields=[field('select','fps',{settingPath:'radar.fps',defaultValue:30,options:[15,30,60].map(value=>({label:String(value),value}))}),field('toggle','auto_side',{settingPath:'matchRules.autoSides',defaultValue:true}),field('text','map_score',{settingPath:'veto[0].score',defaultValue:''})];
  await install(h,fields,{});const update=await h.patch({studio:{values:{field_fps:15,field_auto_side:false,field_map_score:'0 : 0'}}});assert.equal(update.response.status,200,update.data?.error);
  assert.equal(update.data.radar.fps,15);assert.equal(update.data.matchRules.autoSides,false);assert.equal(update.data.veto[0].score,'0 : 0');assert.equal(getStudioValue(update.data,'field_fps'),15);assert.equal(getStudioValue(update.data,'field_auto_side'),false);
  const bytes=h.disk();assert.equal((await h.patch({studio:{values:{field_fps:'15'}}})).response.status,400);assert.deepEqual(h.disk(),bytes);
  const native=await h.patch({radar:{fps:60}});assert.equal(native.response.status,200);assert.equal(getStudioValue(native.data,'field_fps'),60);
});

test('replacing the full field collection removes deleted fields and their values rather than merging stale entries back',async t=>{
  const h=await fixture(t);await install(h);
  const fields=controls().filter(field=>field.id!=='field_count'),values={field_caption:'保留',field_enabled:false,field_choice:0};
  const result=await h.patch({studio:studio(fields,values)});assert.equal(result.response.status,200,result.data?.error);assert.equal(result.data.studio.fields.some(field=>field.id==='field_count'),false);assert.equal(Object.hasOwn(result.data.studio.values,'field_count'),false);assert.throws(()=>getStudioValue(result.data,'field_count'));
  const empty=await h.patch({studio:studio([],{})});assert.equal(empty.response.status,200,empty.data?.error);assert.deepEqual(empty.data.studio,studio([],{}));assert.deepEqual(JSON.parse(h.disk()).studio,studio([],{}));
});

test('invalid types, typed select strings, prototype paths and readonly bindings reject without altering saved bytes',async t=>{
  const h=await fixture(t);await install(h);assert.equal((await h.patch({studio:{values:{field_choice:false,field_count:0,field_enabled:false}}})).response.status,200);
  const before=h.disk(),fields=controls();
  const invalid=[
    {studio:{values:{field_count:'0'}}},{studio:{values:{field_enabled:0}}},{studio:{values:{field_choice:'0'}}},{studio:{values:{field_choice:'false'}}},{studio:{values:{field_unknown:0}}},
    {studio:studio([{...fields[4],settingPath:'output.displayId'}],{})},
    {studio:studio([{...fields[4],settingPath:'teams["__proto__"].name'}],{})},
    {studio:studio([{...fields[3],options:[{label:'仅数字零',value:0}],defaultValue:false}],{})},
    '{"studio":{"values":{"__proto__":true}}}',
    '{"studio":{"values":{"field_count":1e400}}}',
  ];
  for(const body of invalid){const response=await h.patch(body);assert.equal(response.response.status,400,JSON.stringify(body));assert.deepEqual(h.disk(),before,'Rejected request must leave original settings bytes intact');}
  assert.equal({}.polluted,undefined);const current=await h.get();assert.equal(getStudioValue(current,'field_count'),0);assert.equal(getStudioValue(current,'field_enabled'),false);assert.equal(getStudioValue(current,'field_choice'),false);
});

test('future read-only settings reject Studio mutations and retain exact original data',async t=>{
  const source={...structuredClone(defaults),schemaVersion:99,studio:studio(controls(),{field_count:0})},bytes=JSON.stringify(source),h=await fixture(t,bytes);
  const result=await h.patch({studio:{values:{field_count:12}}});assert.equal(result.response.status,409);assert.equal(result.data.code,'SETTINGS_READ_ONLY');assert.equal(h.disk().toString(),bytes);
});

test('main-page control changes refresh only the active full UI snapshot; inactive definition/source saves remain isolated',async t=>{
  const h=await fixture(t);await install(h);
  const created=await h.call('/api/layouts',{name:'非活动 UI'});assert.equal(created.response.status,200,created.data?.error);const active=created.data.activeId,inactive=created.data.createdId;
  const main=await h.patch({studio:{values:{field_caption:'活动 UI 标题',field_stage_proxy:'ACTIVE STAGE'}}});assert.equal(main.response.status,200);
  const library=(await h.call('/api/layouts')).data,activeBefore=library.items.find(item=>item.id===active).configuration,inactiveBefore=library.items.find(item=>item.id===inactive).configuration;
  assert.equal(getStudioValue(activeBefore,'field_caption'),'活动 UI 标题');assert.equal(activeBefore.stage,'ACTIVE STAGE');assert.equal(getStudioValue(inactiveBefore,'field_caption'),'初始标题');
  const extra=field('textarea','inactive_note',{defaultValue:'非活动默认值',section:'setup',group:'专用面板',position:9,order:80}),defs=[...controls(),extra];
  const saved=await h.call('/api/layouts/'+inactive+'/save',{configuration:{studio:studio(defs,{field_caption:'INACTIVE CAPTION',field_count:0,field_enabled:false,field_choice:false,field_inactive_note:'非活动取值'}),stage:'INACTIVE STAGE',teams:{A:{name:'INACTIVE TEAM'}}}});assert.equal(saved.response.status,200,saved.data?.error);
  const current=await h.get();assert.equal(current.layoutLibrary.activeId,active);assert.equal(current.stage,'ACTIVE STAGE');assert.equal(getStudioValue(current,'field_caption'),'活动 UI 标题');assert.equal(current.studio.fields.some(field=>field.id===extra.id),false);
  const edited=saved.data.items.find(item=>item.id===inactive).configuration;assert.equal(edited.stage,'INACTIVE STAGE');assert.equal(edited.teams.A.name,'INACTIVE TEAM');assert.equal(getStudioValue(edited,extra.id),'非活动取值');assert.deepEqual(saved.data.items.find(item=>item.id===active).configuration,activeBefore);
  const {field_count:removed,...remainingValues}=edited.studio.values;
  const deleted=await h.call('/api/layouts/'+inactive+'/save',{configuration:{studio:studio(defs.filter(field=>field.id!=='field_count'),remainingValues)}});assert.equal(deleted.response.status,200,deleted.data?.error);const deletedConfig=deleted.data.items.find(item=>item.id===inactive).configuration;
  assert.equal(deletedConfig.studio.fields.some(field=>field.id==='field_count'),false);assert.equal(Object.hasOwn(deletedConfig.studio.values,'field_count'),false);assert.equal(getStudioValue(await h.get(),'field_count'),3,'Inactive field deletion leaves the active definition and value intact');
  const activate=await h.call('/api/layouts/'+inactive+'/activate',{});assert.equal(activate.response.status,200,activate.data?.error);const switched=await h.get();assert.equal(switched.stage,'INACTIVE STAGE');assert.equal(switched.teams.A.name,'INACTIVE TEAM');assert.equal(getStudioValue(switched,'field_caption'),'INACTIVE CAPTION');assert.equal(getStudioValue(switched,extra.id),'非活动取值');
});

test('saving proxy values directly inside an inactive UI updates its own source fields without touching active settings',async t=>{
  const h=await fixture(t);await install(h);const created=(await h.call('/api/layouts',{name:'代理 UI'})).data,inactive=created.createdId;const before=await h.get();
  const saved=await h.call('/api/layouts/'+inactive+'/save',{configuration:{studio:{values:{field_stage_proxy:'INACTIVE PROXY STAGE',field_team_proxy:'INACTIVE PROXY TEAM'}}}});assert.equal(saved.response.status,200,saved.data?.error);
  const item=saved.data.items.find(item=>item.id===inactive);assert.equal(item.configuration.stage,'INACTIVE PROXY STAGE');assert.equal(item.configuration.teams.A.name,'INACTIVE PROXY TEAM');assert.equal(getStudioValue(item.configuration,'field_stage_proxy'),'INACTIVE PROXY STAGE');
  const active=await h.get();assert.equal(active.stage,before.stage);assert.equal(active.teams.A.name,before.teams.A.name);assert.deepEqual(active.studio,before.studio);
});

test('full main-page Studio definition edits do not replay unchanged cached proxy values over newer native source edits',async t=>{
  const h=await fixture(t);await install(h);
  assert.equal((await h.patch({studio:{values:{field_stage_proxy:'PROXY A'}}})).response.status,200);
  const native=await h.patch({stage:'NATIVE B'});assert.equal(native.response.status,200);assert.equal(native.data.studio.values.field_stage_proxy,'PROXY A');
  const expanded=structuredClone(native.data.studio);expanded.fields.push(field('text','added',{defaultValue:'NEW CONTROL',section:'setup',position:15}));
  const definitionEdit=await h.patch({studio:expanded});assert.equal(definitionEdit.response.status,200,definitionEdit.data?.error);
  assert.equal(definitionEdit.data.stage,'NATIVE B');assert.equal(getStudioValue(definitionEdit.data,'field_stage_proxy'),'NATIVE B');assert.equal(getStudioValue(definitionEdit.data,'field_added'),'NEW CONTROL');
  const explicitChange=structuredClone(definitionEdit.data.studio);explicitChange.values.field_stage_proxy='EXPLICIT C';const changed=await h.patch({studio:explicitChange});assert.equal(changed.response.status,200);assert.equal(changed.data.stage,'EXPLICIT C');
});

test('full inactive-UI Studio definition edits preserve newer source fields and apply only explicitly changed proxy values',async t=>{
  const h=await fixture(t);await install(h);assert.equal((await h.patch({studio:{values:{field_stage_proxy:'PROXY A'}}})).response.status,200);assert.equal((await h.patch({stage:'NATIVE B'})).response.status,200);
  const created=(await h.call('/api/layouts',{name:'保存源值 B'})).data,id=created.createdId,item=created.items.find(item=>item.id===id);assert.equal(item.configuration.stage,'NATIVE B');assert.equal(item.configuration.studio.values.field_stage_proxy,'PROXY A');
  const full=structuredClone(item.configuration.studio);full.fields.push(field('text','inactive_added',{defaultValue:'ADDED',section:'overview',position:16}));
  const edited=await h.call('/api/layouts/'+id+'/save',{configuration:{studio:full}});assert.equal(edited.response.status,200,edited.data?.error);const saved=edited.data.items.find(item=>item.id===id).configuration;
  assert.equal(saved.stage,'NATIVE B');assert.equal(getStudioValue(saved,'field_stage_proxy'),'NATIVE B');assert.equal(getStudioValue(saved,'field_inactive_added'),'ADDED');
  const active=await h.get();assert.equal(active.stage,'NATIVE B');assert.equal(active.studio.fields.some(field=>field.id==='field_inactive_added'),false);
  const changed=structuredClone(saved.studio);changed.values.field_stage_proxy='INACTIVE EXPLICIT C';const final=await h.call('/api/layouts/'+id+'/save',{configuration:{studio:changed}});assert.equal(final.response.status,200);assert.equal(final.data.items.find(item=>item.id===id).configuration.stage,'INACTIVE EXPLICIT C');assert.equal((await h.get()).stage,'NATIVE B');
});

test('create/save/export/import keeps full Studio options, typed defaults, placement, proxy paths and referenced image bytes',async t=>{
  const h=await fixture(t),target=await fixture(t),png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1kAAAAASUVORK5CYII=','base64');
  const uploaded=await h.call('/api/assets',{data:'data:image/png;base64,'+png.toString('base64')});assert.equal(uploaded.response.status,200,uploaded.data?.error);
  const image=field('image','logo',{defaultValue:uploaded.data.path,section:'customize',group:'视觉素材',position:12,order:42}),defs=[...controls(),image],values={field_caption:'导出标题',field_count:0,field_enabled:false,field_choice:false,field_logo:uploaded.data.path};await install(h,defs,values);
  const created=await h.call('/api/layouts',{name:'完整 Studio UI'});assert.equal(created.response.status,200,created.data?.error);const id=created.data.createdId;
  const saved=await h.call('/api/layouts/'+id+'/save',{configuration:{studio:studio(defs,values),event:'EXPORTED EVENT',stage:'EXPORTED STAGE'}});assert.equal(saved.response.status,200,saved.data?.error);
  const packageResponse=await h.call('/api/layouts/export?ids='+id);assert.equal(packageResponse.response.status,200,packageResponse.data?.error);
  const received=await target.call('/api/layouts/import',packageResponse.bytes,'POST',true);assert.equal(received.response.status,200,received.data?.error);assert.equal(received.data.importedIds.length,1);
  const imported=received.data.items.find(item=>item.id===received.data.importedIds[0]).configuration;validateStudio(imported.studio);
  for(const original of defs.filter(item=>item.type!=='image'))assert.deepEqual(imported.studio.fields.find(item=>item.id===original.id),original);
  assert.equal(getStudioValue(imported,'field_count'),0);assert.equal(getStudioValue(imported,'field_enabled'),false);assert.equal(getStudioValue(imported,'field_choice'),false);assert.equal(getStudioValue(imported,'field_stage_proxy'),'EXPORTED STAGE');assert.equal(imported.event,'EXPORTED EVENT');
  const picture=imported.studio.fields.find(item=>item.id==='field_logo');assert.equal(picture.position,12);assert.equal(picture.order,42);assert.equal(picture.section,'customize');assert.equal(picture.group,'视觉素材');assert.match(picture.defaultValue,/^\/uploads\/[a-f0-9]{64}\.png$/);assert.equal(getStudioValue(imported,'field_logo'),picture.defaultValue);assert.deepEqual(fs.readFileSync(path.join(target.dataDir,picture.defaultValue.slice(1))),png);
  assert.equal((await target.get()).layoutLibrary.activeId,'layout-default','Import does not activate a UI until explicitly selected');
});
