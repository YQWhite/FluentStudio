import { withLayoutSaveGuard } from './helpers/layout-save.mjs';
import { manifestZip } from './helpers/manifest-zip.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {Readable} from 'node:stream';
import openZip from 'unzipper/lib/Open/directory.js';
import {startServer} from '../server/index.mjs';
import {defaults,validateSettings} from '../shared/model.mjs';
import {createStudioField} from '../shared/studio-fields.mjs';
import {createCanvasElement} from '../shared/canvas-elements.mjs';
import {captureLayout,migrateLayoutLibrary,validateLayoutLibrary} from '../shared/layout-library.mjs';
import {exportLayoutPackage,importLayoutPackage} from '../server/layout-package.mjs';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1kAAAAASUVORK5CYII=','base64');
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const one='/uploads/studio-one.png',two='/uploads/studio-two.png';
const alpha='76561198000000001',beta='76561198000000002';
async function temporary(t){const directory=fs.mkdtempSync(path.join(os.tmpdir(),'fluent-studio-ui-package-')),services=[];t.after(async()=>{for(const service of services)await service.close();assert.equal(path.dirname(directory),os.tmpdir());assert.ok(path.basename(directory).startsWith('fluent-studio-ui-package-'));fs.rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});});return{directory,services};}
function fixture(){
  const settings={...structuredClone(defaults),schemaVersion:1,event:'完整赛事',stage:'完整阶段',matchRules:{bestOf:5,autoSides:false,regulationHalf:15,overtimeHalf:5},mapScoreSync:false};
  const font=fs.readFileSync('public/assets/fonts/Oswald-Medium.ttf'),fontPath='/uploads/'+sha(font)+'.ttf';
  settings.focus={showAvatar:false,showAvatarBackground:false,showPortrait:true};settings.visible={...settings.visible,killfeed:true};settings.radar={...settings.radar,size:420,opacity:.66};settings.output={width:2560,height:1440,safeArea:31,displayId:'SOURCE-MONITOR'};
  settings.teams.A={...settings.teams.A,name:'SOURCE TEAM A',short:'STA',series:2,logo:one,roster:[alpha],poolId:'team-source-a'};settings.teams.B={...settings.teams.B,name:'SOURCE TEAM B',short:'STB',series:1,logo:two,roster:[beta]};
  settings.library={players:[{steamId:alpha,name:'Player A',realName:'Real A',country:'CN',avatar:one,portrait:two,cameraUrl:'https://vdo.ninja/?view=fixture-offline-only',cameraEnabled:false},{steamId:beta,name:'Player B',realName:'Real B',country:'HK',avatar:two,portrait:one,cameraUrl:'',cameraEnabled:false}],teams:[{id:'team-source-a',name:'Pool A',short:'PA',color:'#334455',logo:one,roster:[alpha]}]};
  settings.players={[alpha]:{name:'Player A override',avatar:two},[beta]:{name:'Player B override'}};settings.sponsors={enabled:true,interval:9,items:[{id:'studio-sponsor',name:'Sponsor',image:two}]};
  settings.veto=[{map:'Mirage',picker:'SOURCE TEAM A PICK',pickerKey:'A',score:'13 : 8',state:'complete',resultKnown:true},{map:'Ancient',picker:'SOURCE TEAM B PICK',pickerKey:'B',score:'',state:'next',resultKnown:false}];settings.broadcast={...settings.broadcast,scene:'break',title:'方案待机主标题',subtitle:'方案待机副标题',brandText:'方案品牌',location:'上海'};
  settings.studio={version:1,fields:[createStudioField('text',{id:'field_full_title',label:'完整标题',defaultValue:'原始默认标题'}),createStudioField('image',{id:'field_full_image',defaultValue:one}),createStudioField('image',{id:'field_team_proxy',settingPath:'teams.A.logo',defaultValue:one}),createStudioField('number',{id:'field_full_zero',defaultValue:6}),createStudioField('toggle',{id:'field_full_false',defaultValue:true})],values:{field_full_title:'实际标题',field_full_image:two,field_team_proxy:one,field_full_zero:0,field_full_false:false}};
  settings.canvas={version:1,groups:[],elements:[createCanvasElement('setting',{id:'custom_studio_title',fieldId:'field_full_title',prefix:'['}),createCanvasElement('setting',{id:'custom_studio_image',fieldId:'field_full_image'}),createCanvasElement('text',{id:'custom_studio_font',text:'字体',fontFamily:'custom',fontAsset:fontPath})],nodes:{'scoreboard.stage':{binding:{source:'setting',path:'stage'},prefix:'Stage '},'scoreboard.logoA':{binding:{source:'custom',fieldId:'field_full_image'}},custom_studio_title:{x:.2,y:.4},custom_studio_image:{x:.4,y:.2},custom_studio_font:{css:'background-image:url("'+one+'");'}}};
  settings.futureExtension={name:'future settings retained',nested:{zero:0,disabled:false,asset:two}};
  validateSettings(settings);return{settings,assets:new Map([[one,png],[two,Buffer.concat([png,Buffer.from([65])])],[fontPath,font]])};
}
function layout(configuration,id='layout-studio-full'){return{id,name:'完整 UI 方案',createdAt:1,updatedAt:2,configuration};}
async function manifest(bytes){const archive=await openZip({size:async()=>bytes.length,stream:(start,length)=>Readable.from([bytes.subarray(start,length?start+length:undefined)])});return JSON.parse((await archive.files.find(file=>file.path==='manifest.json').buffer()).toString());}
function rewrite(value,mapping){if(typeof value==='string')for(const[before,after]of mapping)value=value.split(before).join(after);else if(Array.isArray(value))return value.map(entry=>rewrite(entry,mapping));else if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,entry])=>[key,rewrite(entry,mapping)]));return value;}
function legacyZip(configuration){const name=Buffer.from('manifest.json'),body=Buffer.from(JSON.stringify({format:'fluent-studio-layouts',version:1,layouts:[layout(configuration,'layout-legacy-import')],assets:[]}));let crc=-1;for(const byte of body){crc^=byte;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^(0xedb88320&-(crc&1));}crc=(crc^-1)>>>0;const local=Buffer.alloc(30),record=Buffer.alloc(46),end=Buffer.alloc(22);local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt32LE(crc,14);local.writeUInt32LE(body.length,18);local.writeUInt32LE(body.length,22);local.writeUInt16LE(name.length,26);record.writeUInt32LE(0x02014b50);record.writeUInt16LE(20,4);record.writeUInt16LE(20,6);record.writeUInt32LE(crc,16);record.writeUInt32LE(body.length,20);record.writeUInt32LE(body.length,24);record.writeUInt16LE(name.length,28);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);end.writeUInt32LE(record.length+name.length,12);end.writeUInt32LE(local.length+name.length+body.length,16);return Buffer.concat([local,name,body,record,name,end]);}
const request=async(service,route,body,method=body===undefined?'GET':'POST')=>{body=await withLayoutSaveGuard('http://127.0.0.1:'+service.port,route,body);const response=await fetch('http://127.0.0.1:'+service.port+route,{method,headers:{'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});return{status:response.status,data:await response.json()};};

test('v2 real HTTP/ZIP transfer snapshots all settings, field defaults/values/proxies and bound media while activation keeps the local monitor',async t=>{
  const{directory,services}=await temporary(t),{settings,assets}=fixture(),source=path.join(directory,'source'),destination=path.join(directory,'destination');fs.mkdirSync(path.join(source,'uploads'),{recursive:true});
  for(const[reference,bytes]of assets)fs.writeFileSync(path.join(source,reference.slice(1)),bytes);fs.writeFileSync(path.join(source,'settings.json'),JSON.stringify(settings));fs.writeFileSync(path.join(source,'account-session.bin'),'NEVER_PACKAGE_ACCOUNT');fs.writeFileSync(path.join(source,'gsi-token'),'NEVER_PACKAGE_GSI');
  const a=await startServer({port:0,dataDir:source}),b=await startServer({port:0,dataDir:destination});services.push(a,b);
  await request(b,'/api/settings',{output:{displayId:'DESTINATION-MONITOR'},event:'Destination event'},'PATCH');
  const saved=(await request(a,'/api/settings')).data,library=(await request(a,'/api/layouts')).data,id=library.activeId;
  const response=await fetch('http://127.0.0.1:'+a.port+'/api/layouts/export?ids='+id);assert.equal(response.status,200);const bytes=Buffer.from(await response.arrayBuffer()),packageManifest=await manifest(bytes);assert.equal(packageManifest.version,3);
  const configuration=packageManifest.layouts[0].configuration,expected=captureLayout(saved);assert.deepEqual(configuration,expected);assert.equal(configuration.layoutLibrary,undefined);assert.equal(configuration.output.displayId,'SOURCE-MONITOR');assert.ok(!JSON.stringify(packageManifest).includes('NEVER_PACKAGE_'));
  const importedResponse=await fetch('http://127.0.0.1:'+b.port+'/api/layouts/import',{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:bytes});assert.equal(importedResponse.status,200);const imported=await importedResponse.json(),importedId=imported.importedIds[0],received=imported.items.find(item=>item.id===importedId);assert.equal(imported.activeId,'layout-default');assert.equal((await request(b,'/api/settings')).data.event,'Destination event','Import does not activate a layout');
  const mapping=packageManifest.assets.map(asset=>[asset.path,'/uploads/'+asset.sha256+path.extname(asset.path)]);assert.deepEqual(received.configuration,rewrite(expected,mapping));
  for(const asset of packageManifest.assets){const output=path.join(destination,'uploads',asset.sha256+path.extname(asset.path));assert.equal(sha(fs.readFileSync(output)),asset.sha256);}
  assert.equal(received.configuration.studio.fields.find(field=>field.id==='field_full_image').defaultValue,mapping.find(([before])=>before===one)[1]);assert.equal(received.configuration.studio.values.field_full_image,mapping.find(([before])=>before===two)[1]);assert.equal(received.configuration.studio.fields.find(field=>field.id==='field_team_proxy').settingPath,'teams.A.logo');assert.equal(received.configuration.studio.values.field_full_zero,0);assert.equal(received.configuration.studio.values.field_full_false,false);
  assert.equal((await request(b,'/api/layouts/'+importedId+'/activate',{})).status,200);const active=(await request(b,'/api/settings')).data,expectedActive=rewrite(expected,mapping);expectedActive.output.displayId='DESTINATION-MONITOR';assert.deepEqual(captureLayout(active),expectedActive);
});

test('saving an inactive full UI preserves active settings and schemas until explicit activation',async t=>{
  const{directory,services}=await temporary(t),service=await startServer({port:0,dataDir:path.join(directory,'data')});services.push(service);
  const baseline=(await request(service,'/api/settings')).data,activeId=(await request(service,'/api/layouts')).data.activeId,created=(await request(service,'/api/layouts',{name:'Inactive complete UI'})).data,id=created.createdId;
  const field=createStudioField('text',{id:'field_inactive',defaultValue:'Inactive default'}),patch={event:'Inactive event',stage:'Inactive stage',studio:{version:1,fields:[field],values:{field_inactive:'Inactive value'}},broadcast:{...baseline.broadcast,scene:'lineup',title:'Inactive title'},matchRules:{...baseline.matchRules,bestOf:5},mapScoreSync:false};
  const changed=await request(service,'/api/layouts/'+id+'/save',{configuration:patch,canvas:{version:1,nodes:{'scoreboard.stage':{binding:{source:'custom',fieldId:'field_inactive'}}},groups:[],elements:[]}});assert.equal(changed.status,200,JSON.stringify(changed.data));assert.equal(changed.data.activeId,activeId);const live=(await request(service,'/api/settings')).data;assert.deepEqual(captureLayout(live),captureLayout(baseline));assert.equal(changed.data.items.find(item=>item.id===id).configuration.studio.values.field_inactive,'Inactive value');
  await request(service,'/api/layouts/'+id+'/activate',{});const activated=(await request(service,'/api/settings')).data;assert.equal(activated.event,'Inactive event');assert.equal(activated.broadcast.scene,'lineup');assert.equal(activated.matchRules.bestOf,5);assert.equal(activated.studio.values.field_inactive,'Inactive value');assert.equal(activated.canvas.nodes['scoreboard.stage'].binding.fieldId,'field_inactive');
});

test('v1 libraries migrate on the current full settings base and keep their old visual overrides',()=>{
  const{settings}=fixture();settings.layoutLibrary={version:1,activeId:'layout-legacy',items:[layout({canvas:{version:1,nodes:{scoreboard:{x:.18}},groups:[],elements:[]},focus:{showPortrait:false},teams:{A:{logo:two}},output:{width:3840,height:2160,safeArea:45},broadcast:{brandText:'Legacy brand'}},'layout-legacy')]};const original=structuredClone(settings);
  const migrated=migrateLayoutLibrary(settings),configuration=migrated.items[0].configuration;assert.equal(migrated.version,2);assert.equal(configuration.event,settings.event);assert.deepEqual(configuration.matchRules,settings.matchRules);assert.deepEqual(configuration.studio,settings.studio);assert.equal(configuration.broadcast.scene,'break');assert.equal(configuration.broadcast.brandText,'Legacy brand');assert.equal(configuration.focus.showPortrait,false);assert.equal(configuration.focus.showAvatar,false);assert.equal(configuration.teams.A.name,'SOURCE TEAM A');assert.equal(configuration.teams.A.logo,two);assert.equal(configuration.output.width,3840);assert.equal(configuration.output.displayId,'SOURCE-MONITOR');assert.equal(configuration.canvas.nodes.scoreboard.x,.18);assert.equal(configuration.layoutLibrary,undefined);assert.deepEqual(settings,original);
});

test('a real legacy v1 ZIP imports over current settings and activates its appearance without losing current Studio fields',async t=>{
  const{directory,services}=await temporary(t),service=await startServer({port:0,dataDir:path.join(directory,'legacy-target')});services.push(service);
  const field=createStudioField('text',{id:'field_legacy_base',defaultValue:'Current default'});await request(service,'/api/settings',{event:'Current event base',stage:'Current stage base',output:{displayId:'LOCAL-SCREEN'},matchRules:{bestOf:5},studio:{version:1,fields:[field],values:{field_legacy_base:'Current actual value'}}},'PATCH');
  const baseline=(await request(service,'/api/settings')).data,bytes=legacyZip({canvas:{version:1,nodes:{scoreboard:{x:.24}},groups:[],elements:[]},focus:{showPortrait:false},output:{width:3840,height:2160,safeArea:40}});
  const response=await fetch('http://127.0.0.1:'+service.port+'/api/layouts/import',{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:bytes});assert.equal(response.status,200);const imported=await response.json(),item=imported.items.find(item=>item.id===imported.importedIds[0]);assert.equal(imported.version,2);assert.equal(item.configuration.event,'Current event base');assert.deepEqual(item.configuration.studio,baseline.studio);assert.equal(item.configuration.matchRules.bestOf,5);assert.equal(item.configuration.focus.showPortrait,false);assert.equal(item.configuration.output.displayId,'LOCAL-SCREEN');assert.equal(item.configuration.layoutLibrary,undefined);
  assert.deepEqual(captureLayout((await request(service,'/api/settings')).data),captureLayout(baseline));await request(service,'/api/layouts/'+item.id+'/activate',{});const active=(await request(service,'/api/settings')).data;assert.equal(active.event,'Current event base');assert.equal(active.canvas.nodes.scoreboard.x,.24);assert.deepEqual(active.studio,baseline.studio);assert.equal(active.output.displayId,'LOCAL-SCREEN');assert.equal(active.output.width,3840);
});

test('every known full-settings section is required by a v2 UI package instead of silently becoming defaults',async t=>{
  const{directory}=await temporary(t),configuration=captureLayout(structuredClone(defaults)),accepted=[];
  for(const key of Object.keys(configuration)){
    const incomplete=structuredClone(configuration);delete incomplete[key];
    await assert.rejects(exportLayoutPackage({layouts:[layout(incomplete)],readAsset:async reference=>fs.readFileSync(path.join('public',reference.slice(1)))}));
    const bytes=manifestZip({format:'fluent-studio-layouts',version:3,layouts:[layout(incomplete)],assets:[]});
    try{await importLayoutPackage(bytes,{validateConfiguration:validateSettings,uploadDir:path.join(directory,'missing-'+key)});accepted.push(key);}catch(error){assert.match(error.message,/UI 方案缺少完整配置|布局缺少画布|较新版本/);}
  }
  assert.deepEqual(accepted,[],'Missing v2 configuration sections were silently accepted: '+accepted.join(', '));
});

test('v2 full settings do not accept nested partial objects through the ordinary PATCH validator',()=>{
  const accepted=[];
  for(const parts of [['teams','A','name'],['output','width'],['broadcast','scene'],['matchRules','bestOf'],['focus','showAvatar'],['canvas','groups']]){
    const configuration=captureLayout(structuredClone(defaults));let parent=configuration;for(const key of parts.slice(0,-1))parent=parent[key];delete parent[parts.at(-1)];
    try{validateLayoutLibrary({version:2,activeId:'layout-full-nested',items:[layout(configuration,'layout-full-nested')]},validateSettings);accepted.push(parts.join('.'));}catch{}
  }
  assert.deepEqual(accepted,[],'Partial nested v2 settings were accepted: '+accepted.join(', '));
});

test('v2 imports reject nested libraries, malformed Studio schemas and prototype keys before writing files',async t=>{
  const{directory}=await temporary(t),configuration=captureLayout(structuredClone(defaults));
  for(const[index,mutate]of [value=>{value.layoutLibrary={version:2,activeId:null,items:[]};},value=>{value.studio={version:1,fields:[{id:'field_bad',type:'html'}],values:{}};},value=>{value.futureExtension=JSON.parse('{"nested":{"__proto__":{"polluted":true}}}');}].entries()){
    const copy=structuredClone(configuration);mutate(copy);await assert.rejects(exportLayoutPackage({layouts:[layout(copy)],readAsset:async reference=>fs.readFileSync(path.join('public',reference.slice(1)))}));const bytes=manifestZip({format:'fluent-studio-layouts',version:3,layouts:[layout(copy)],assets:[]});const destination=path.join(directory,'malformed-'+index);await assert.rejects(importLayoutPackage(bytes,{validateConfiguration:validateSettings,uploadDir:destination}),/UI 方案|工作台|Studio|不安全|原型|自定义/,'Malformed configuration accepted at case '+index);assert.equal(fs.existsSync(destination),false);
  }
  assert.equal({}.polluted,undefined);
});

test('SVG media rejects protocol-relative and entity-obfuscated external references while preserving internal fragments',async()=>{
  const configuration=captureLayout(structuredClone(defaults));configuration.teams.A.logo='/uploads/external-svg.svg';configuration.teams.B.logo='';
  for(const markup of [
    '<image href="//external.example/pixel.png"/>',
    '<image href="&#x68;ttps://external.example/pixel.png"/>',
    '<image href="h&#116;tps://external.example/pixel.png"/>',
    '<image xlink:href="&#47;&#47;external.example/pixel.png"/>',
  ]){
    const bytes=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">'+markup+'</svg>');
    await assert.rejects(exportLayoutPackage({layouts:[layout(configuration)],readAsset:async()=>bytes}),undefined,'External SVG reference accepted: '+markup);
  }
  const internal=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><defs><g id="local"><path d="M0 0L1 1"/></g></defs><use href="#local"/></svg>');
  const bytes=await exportLayoutPackage({layouts:[layout(configuration)],readAsset:async()=>internal});assert.equal(bytes.readUInt32LE(0),0x04034b50);
});
