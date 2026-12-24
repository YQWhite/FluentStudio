import { withLayoutSaveGuard } from './helpers/layout-save.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { exportLayoutPackage, importLayoutPackage } from '../server/layout-package.mjs';
import { defaults, validateSettings } from '../shared/model.mjs';
import { captureLayout, validateLayoutLibrary } from '../shared/layout-library.mjs';
import { createCanvasElement } from '../shared/canvas-elements.mjs';
import { startServer } from '../server/index.mjs';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1kAAAAASUVORK5CYII=','base64');
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function temporary(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fluent-layout-package-')),services=[];t.after(async()=>{for(const service of services)await service.close();fs.rmSync(dir,{recursive:true,force:true});});return{dir,services};}
function settingsFixture({font=false}={}){
  const settings=structuredClone(defaults);settings.teams.A.logo='';settings.teams.B.logo='';
  const fontBytes=fs.existsSync('C:/Windows/Fonts/arial.ttf')?fs.readFileSync('C:/Windows/Fonts/arial.ttf'):Buffer.from([0,1,0,0,0,0,0,0]);
  const image='/uploads/source.png',fontPath='/uploads/'+sha(fontBytes)+'.ttf';
  settings.canvas.elements=[createCanvasElement('image',{id:'custom_image',asset:image,width:200,height:120}),createCanvasElement('text',{id:'custom_text',text:'自定义布局文字',...(font?{fontFamily:'custom',fontAsset:fontPath}:{})})];
  settings.canvas.nodes={scoreboard:{x:0.1,css:'background-image: url("'+image+'");'},custom_image:{x:.3,y:.2},custom_text:{x:.4,y:.5}};
  settings.library={players:[{steamId:'76561198000000001',name:'选手甲',realName:'Real Name',country:'CN',avatar:image,portrait:image,cameraUrl:'',cameraEnabled:false}],teams:[]};
  settings.players={'76561198000000001':{name:'别名甲',avatar:image}};
  settings.sponsors={enabled:true,interval:10,items:[{id:'sponsor',name:'赞助商',image}]};
  validateSettings(settings);
  return{settings,assets:new Map([[image,png],...(font?[[fontPath,fontBytes]]:[])])};
}
test('full UI archives retain external camera URLs containing asset paths while packaging local images',async t=>{
  const {dir}=temporary(t),{settings,assets}=settingsFixture();
  const url='https://camera.example/watch/assets/player.html?logo=/uploads/remote.png';
  settings.library.players[0].cameraUrl=url;settings.library.players[0].cameraEnabled=true;
  settings.futureExtension={remote:'//camera.example/assets/photo.png',css:'background-image:url("/uploads/source.png")'};
  const item={id:'layout-remote',name:'Remote camera',configuration:captureLayout(settings)};
  const payload=await exportLayoutPackage({layouts:[item],readAsset:reference=>{assert.ok(assets.has(reference),reference);return assets.get(reference);}});
  const [restored]=await importLayoutPackage(payload,{validateConfiguration:validateSettings,uploadDir:path.join(dir,'uploads')});
  assert.equal(restored.configuration.library.players[0].cameraUrl,url);
  assert.equal(restored.configuration.futureExtension.remote,'//camera.example/assets/photo.png');
  assert.match(restored.configuration.futureExtension.css,/uploads\/[a-f0-9]{64}\.png/);
});
function layout(settings,id='layout-one',name='主布局'){return{id,name,createdAt:1,updatedAt:2,configuration:captureLayout(settings)};}
function crc32(bytes){let crc=-1;for(const byte of bytes){crc^=byte;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^(0xedb88320&-(crc&1));}return(crc^-1)>>>0;}
function zip(entries){let offset=0;const chunks=[],table=[];for(const entry of entries){const name=Buffer.from(entry.path),body=Buffer.from(entry.body),compressed=deflateRawSync(body),local=Buffer.alloc(30),central=Buffer.alloc(46),crc=crc32(body);local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt16LE(entry.flags||0x800,6);local.writeUInt16LE(8,8);local.writeUInt32LE(crc,14);local.writeUInt32LE(compressed.length,18);local.writeUInt32LE(entry.declaredSize??body.length,22);local.writeUInt16LE(name.length,26);central.writeUInt32LE(0x02014b50);central.writeUInt16LE(0x314,4);central.writeUInt16LE(20,6);central.writeUInt16LE(entry.flags||0x800,8);central.writeUInt16LE(8,10);central.writeUInt32LE(crc,16);central.writeUInt32LE(compressed.length,20);central.writeUInt32LE(entry.declaredSize??body.length,24);central.writeUInt16LE(name.length,28);central.writeUInt32LE(((entry.mode??0o100644)<<16)>>>0,38);central.writeUInt32LE(offset,42);chunks.push(local,name,compressed);table.push(central,name);offset+=local.length+name.length+compressed.length;}const directory=Buffer.concat(table),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);return Buffer.concat([...chunks,directory,end]);}
function minimalManifest(){return{format:'fluent-studio-layouts',version:1,layouts:[{id:'layout-one',name:'One',configuration:{canvas:{version:1,nodes:{},groups:[],elements:[]}}}],assets:[]};}
const manifestZip=(manifest,assets=[])=>zip([{path:'manifest.json',body:JSON.stringify(manifest)},...assets]);

test('legacy complete v2 archives gain automation defaults without losing their settings or canvas',async t=>{
  const{dir}=temporary(t),settings=structuredClone(defaults);settings.schemaVersion=1;delete settings.logic;delete settings.media;delete settings.broadcast.showGG;settings.teams.A.logo='';settings.teams.B.logo='';settings.event='LEGACY FULL UI';settings.canvas.nodes={'focus.name':{frame:{width:130,height:30,overflow:'clip',wrap:false},prefix:'NAME '}};
  const configuration=structuredClone(settings);delete configuration.layoutLibrary;
  delete configuration.focus.defaultAvatarCT;delete configuration.focus.defaultAvatarT;
  const bytes=manifestZip({format:'fluent-studio-layouts',version:2,layouts:[{id:'layout-old-v2',name:'Old full UI',configuration}],assets:[]});
  const[item]=await importLayoutPackage(bytes,{validateConfiguration:validateSettings,uploadDir:path.join(dir,'uploads')});
  assert.equal(item.configuration.schemaVersion,2);assert.equal(item.configuration.event,'LEGACY FULL UI');assert.deepEqual(item.configuration.canvas,settings.canvas);assert.deepEqual(item.configuration.logic,defaults.logic);assert.deepEqual(item.configuration.media,defaults.media);assert.equal(item.configuration.broadcast.showGG,false);assert.equal(item.configuration.focus.defaultAvatarCT,'');assert.equal(item.configuration.focus.defaultAvatarT,'');validateSettings(item.configuration);
});

test('real ZIP export/import restores multiple layouts, custom elements/CSS and SteamID-bound media across data directories',async t=>{
  const {dir}=temporary(t),{settings,assets}=settingsFixture(),one=layout(settings),second=structuredClone(one);second.id='layout-two';second.name='另一布局';second.configuration.canvas.nodes.custom_image.x=.8;
  const bytes=await exportLayoutPackage({layouts:[one,second],readAsset:async reference=>assets.get(reference)});assert.equal(bytes.readUInt32LE(0),0x04034b50);
  const imported=await importLayoutPackage(bytes,{validateConfiguration:validateSettings,uploadDir:path.join(dir,'second','uploads')});assert.equal(imported.length,2);assert.equal(imported[1].configuration.canvas.nodes.custom_image.x,.8);
  const first=imported[0].configuration,rewritten=first.canvas.elements.find(item=>item.id==='custom_image').asset;
  assert.notEqual(rewritten,'/uploads/source.png');assert.deepEqual(fs.readFileSync(path.join(dir,'second',rewritten.slice(1))),png);
  assert.equal(first.library.players[0].steamId,'76561198000000001');assert.equal(first.library.players[0].avatar,rewritten);assert.equal(first.library.players[0].portrait,rewritten);assert.equal(first.players['76561198000000001'].avatar,rewritten);assert.equal(first.sponsors.items[0].image,rewritten);assert.ok(first.canvas.nodes.scoreboard.css.includes(rewritten));
  assert.equal(fs.readdirSync(path.join(dir,'second','uploads')).length,1,'Repeated references share one content-addressed asset');
});

test('custom font files survive packaging, path rewriting and validation',async t=>{
  const {dir}=temporary(t),{settings,assets}=settingsFixture({font:true});
  const bytes=await exportLayoutPackage({layouts:[layout(settings)],readAsset:async reference=>assets.get(reference)});
  const imported=await importLayoutPackage(bytes,{validateConfiguration:validateSettings,uploadDir:path.join(dir,'uploads')});
  const font=imported[0].configuration.canvas.elements.find(item=>item.id==='custom_text').fontAsset;
  assert.match(font,/^\/uploads\/[a-f0-9]{24,64}\.ttf$/);assert.equal(sha(fs.readFileSync(path.join(dir,font.slice(1)))),sha([...assets.values()].at(-1)));validateSettings(imported[0].configuration);
});

test('full UI capture preserves all editable settings and only excludes recursive library state',()=>{
  const {settings}=settingsFixture();settings.teams.A.name='UI TEAM';settings.teams.A.series=2;settings.output.displayId='source-monitor';settings.broadcast.scene='lineup';settings.broadcast.title='UI TITLE';
  const value=captureLayout(settings);assert.equal(value.teams.A.name,'UI TEAM');assert.equal(value.teams.A.series,2);assert.equal(value.output.displayId,'source-monitor');assert.equal(value.broadcast.scene,'lineup');assert.equal(value.broadcast.title,'UI TITLE');assert.equal(value.layoutLibrary,undefined);
  assert.equal(validateLayoutLibrary({version:2,activeId:'layout-one',items:[layout(settings)]},validateSettings).version,2);
  assert.throws(()=>validateLayoutLibrary({version:2,activeId:'layout-missing',items:[layout(settings)]},validateSettings));
  assert.throws(()=>validateLayoutLibrary({version:2,activeId:'layout-one',items:[layout(settings),layout(settings)]},validateSettings));
});

test('full UI documents reject incomplete snapshots and recursive libraries while legacy partial layout guards remain',()=>{
  const {settings}=settingsFixture();const complete=layout(settings);
  for(const patch of [{layoutLibrary:{version:2,activeId:null,items:[]}},{studio:undefined}]){const item=structuredClone(complete);item.configuration={...item.configuration,...patch};assert.throws(()=>validateLayoutLibrary({version:2,activeId:item.id,items:[item]},validateSettings));}
  for(const configuration of [{canvas:{version:1,nodes:{},groups:[],elements:[]}},{canvas:settings.canvas,teams:{A:{name:'Not allowed in legacy appearance'}}}]){assert.throws(()=>validateLayoutLibrary({version:configuration.teams?1:2,activeId:'layout-one',items:[{...complete,configuration}]},validateSettings));}
});

test('malformed ZIP, traversal, duplicate files, symlinks and oversized declared entries are rejected before extraction',async t=>{
  const{dir}=temporary(t),manifest=minimalManifest(),file={path:'manifest.json',body:JSON.stringify(manifest)};
  const cases=[Buffer.from('not a zip'),zip([{path:'../manifest.json',body:file.body}]),zip([file,file]),zip([{...file,mode:0o120777}]),zip([{...file,declaredSize:17*1024*1024}]),zip([file,{path:'assets/outside.exe',body:'MZxx'}])];
  for(let i=0;i<cases.length;i++){const destination=path.join(dir,'case'+i);await assert.rejects(importLayoutPackage(cases[i],{validateConfiguration:validateSettings,uploadDir:destination}));assert.equal(fs.existsSync(destination),false,'Failed validation must not write assets');}
});

test('missing assets, wrong digest, mismatched media and unsafe SVG/external file references cannot be imported',async t=>{
  const{dir}=temporary(t);const assetPath='/uploads/source.png',entry='assets/'+sha(png)+'.png';
  const create=(body=png)=>{const manifest=minimalManifest();manifest.layouts[0].configuration.canvas.elements=[createCanvasElement('image',{id:'custom_photo',asset:assetPath})];manifest.assets=[{path:assetPath,entry,sha256:sha(png),size:png.length}];return{manifest,assets:[{path:entry,body}]};};
  const missing=create();missing.assets=[];const wrong=create(Buffer.from(png.map((byte,index)=>index===20?byte^1:byte)));const badMedia=create(Buffer.alloc(png.length,0));badMedia.manifest.assets[0].sha256=sha(badMedia.assets[0].body);
  const svg=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),unsafeSvg=minimalManifest();unsafeSvg.assets=[{path:'/uploads/a.svg',entry:'assets/'+sha(svg)+'.svg',sha256:sha(svg),size:svg.length}];
  const external=minimalManifest();external.layouts[0].configuration.canvas.elements=[{...createCanvasElement('image',{id:'custom_photo'}),asset:'file:///C:/Windows/private.png'}];
  const cases=[manifestZip(missing.manifest,missing.assets),manifestZip(wrong.manifest,wrong.assets),manifestZip(badMedia.manifest,badMedia.assets),manifestZip(unsafeSvg,[{path:unsafeSvg.assets[0].entry,body:svg}]),manifestZip(external)];
  for(let i=0;i<cases.length;i++)await assert.rejects(importLayoutPackage(cases[i],{validateConfiguration:validateSettings,uploadDir:path.join(dir,'bad'+i)}));
  await assert.rejects(exportLayoutPackage({layouts:[layout(settingsFixture().settings)],readAsset:async()=>null}),/找不到/);
});

test('HTTP multi-layout save/activate/export/import keeps one active UI and restores its complete match configuration',async t=>{
  const{dir,services}=temporary(t),a=await startServer({port:0,dataDir:path.join(dir,'a'),distDir:path.join(dir,'dist-a')}),b=await startServer({port:0,dataDir:path.join(dir,'b'),distDir:path.join(dir,'dist-b')});services.push(a,b);
  const request=async(service,route,body,method=body===undefined?'GET':'POST')=>{body=await withLayoutSaveGuard('http://127.0.0.1:'+service.port,route,body);const r=await fetch('http://127.0.0.1:'+service.port+route,{method,headers:{'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});return{status:r.status,data:await r.json()};};
  const baseline=(await request(a,'/api/layouts')).data,initial=baseline.activeId;
  const created=(await request(a,'/api/layouts',{name:'第二套'})).data,second=created.createdId;assert.notEqual(second,initial);assert.equal(created.activeId,initial);
  assert.equal((await request(a,'/api/layouts/'+second+'/save',{canvas:{version:1,nodes:{scoreboard:{x:.31}},groups:[],elements:[]}})).status,200);
  assert.equal((await request(a,'/api/settings',{teams:{A:{name:'MATCH TEAM A',series:3},B:{name:'MATCH TEAM B',series:2}}},'PATCH')).status,200);
  const activated=await request(a,'/api/layouts/'+second+'/activate',{});assert.equal(activated.status,200);assert.equal(activated.data.activeId,second);
  const current=(await request(a,'/api/settings')).data;assert.equal(current.teams.A.name,created.items.find(item=>item.id===second).configuration.teams.A.name);assert.equal(current.teams.B.name,created.items.find(item=>item.id===second).configuration.teams.B.name);assert.equal(current.teams.A.series,created.items.find(item=>item.id===second).configuration.teams.A.series);assert.equal(current.teams.B.series,created.items.find(item=>item.id===second).configuration.teams.B.series);assert.equal(current.canvas.nodes.scoreboard.x,.31);
  assert.equal((await request(a,'/api/layouts/'+second,undefined,'DELETE')).status,400);
  // Existing built-in logos are included through the normal public asset reader.
  const exported=await fetch('http://127.0.0.1:'+a.port+'/api/layouts/export?ids='+[initial,second].join(','));assert.equal(exported.status,200);const bytes=Buffer.from(await exported.arrayBuffer());
  const imported=await fetch('http://127.0.0.1:'+b.port+'/api/layouts/import',{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:bytes});assert.equal(imported.status,200);const received=await imported.json();assert.equal(received.importedIds.length,2);assert.equal(new Set(received.items.map(item=>item.id)).size,received.items.length);assert.equal(received.activeId,'layout-default');
});

test('HTTP export refuses an asset reached through a directory symlink outside uploads',async t=>{
  const{dir,services}=temporary(t),dataDir=path.join(dir,'data'),outside=path.join(dir,'outside');fs.mkdirSync(path.join(dataDir,'uploads'),{recursive:true});fs.mkdirSync(outside);fs.writeFileSync(path.join(outside,'private.png'),png);
  fs.symlinkSync(outside,path.join(dataDir,'uploads','linked'),'junction');
  const{settings}=settingsFixture();settings.canvas.elements=[createCanvasElement('image',{id:'custom_outside',asset:'/uploads/linked/private.png'})];settings.canvas.nodes={};settings.players={};settings.library={players:[],teams:[]};settings.sponsors={enabled:false,interval:10,items:[]};
  fs.writeFileSync(path.join(dataDir,'settings.json'),JSON.stringify(settings));const service=await startServer({port:0,dataDir,distDir:path.join(dir,'dist')});services.push(service);
  const response=await fetch('http://127.0.0.1:'+service.port+'/api/layouts/export');assert.equal(response.status,400);assert.deepEqual(fs.readFileSync(path.join(outside,'private.png')),png);
});

test('import refuses an uploads directory symlink and never materializes package files outside its chosen directory',async t=>{
  const{dir}=temporary(t),outside=path.join(dir,'outside'),uploadDir=path.join(dir,'uploads');fs.mkdirSync(outside);fs.symlinkSync(outside,uploadDir,'junction');
  const{settings,assets}=settingsFixture(),bytes=await exportLayoutPackage({layouts:[layout(settings)],readAsset:async reference=>assets.get(reference)});
  await assert.rejects(importLayoutPackage(bytes,{validateConfiguration:validateSettings,uploadDir}));assert.deepEqual(fs.readdirSync(outside),[]);
});
