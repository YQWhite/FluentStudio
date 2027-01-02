const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict');
const {io}=require('../frontend/node_modules/socket.io-client');
const root=path.resolve(__dirname,'..'),exe=path.resolve(root,'../build-open-source/studio/package/win-unpacked/Fluent Studio.exe');
fs.mkdirSync(path.join(root,'target/tests'),{recursive:true});
const profile=fs.mkdtempSync(path.join(root,'target/tests/service-'));
const port=39827,url='http://127.0.0.1:'+port;
const sleep=n=>new Promise(r=>setTimeout(r,n));
async function until(fn,ms=4800){let at=Date.now();while(Date.now()-at<ms){if(await fn())return;await sleep(25)}throw Error('timeout '+String(fn).slice(0,100))}
let proc,clients=[];
const successes=[];
const ok=x=>{console.log('PASS',x);successes.push(x)};
async function launch(){
 proc=spawn(exe,['--headless'],{cwd:path.dirname(exe),windowsHide:true,env:{...process.env,FLUENT_BACKGROUND_NETWORK:'0',FLUENT_DISABLE_HOTKEYS:'1',FLUENT_INSTANCE_DIR:profile,FLUENT_PORT:String(port)},stdio:'ignore'});
 await until(async()=>{if(proc.exitCode!==null)throw Error('exit '+proc.exitCode);return fetch(url+'/api/health').then(r=>r.ok,()=>false)});
}
async function stop(){for(const s of clients)s.disconnect();clients=[];if(proc?.exitCode===null){let closed=once(proc,'exit');proc.kill();await closed}}
async function api(route,body,method=body?'POST':'GET',expect=200,headers={}){
 let r=await fetch(url+route,{method,headers:{'content-type':Buffer.isBuffer(body)?'application/octet-stream':'application/json',...headers},body:Buffer.isBuffer(body)?body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
 if(r.status!==expect)throw Error(method+' '+route+' returned '+r.status+' '+(await r.text()).slice(0,170));
 if(r.headers.get('content-type')?.includes('application/json'))return r.json();return Buffer.from(await r.arrayBuffer())
}
function connect(scope,transports,ns=''){
 const s=io(url+ns,{auth:{scope},transports,forceNew:true,reconnection:false});clients.push(s);
 const events=[];s.onAny((k,v)=>events.push([k,v]));s.on('connect_error',e=>console.log('socket',e.message));return {s,events}
}
(async()=>{
 await launch();ok('release headless boot');
 for(const name of ['/','/overlay','/preview','/observer-hud'])assert.match((await api(name)).toString(),/html/i);
 const cfg=(await api('/api/gsi-config')).toString(),token=cfg.match(/"token" "([a-f0-9]+)"/)[1];assert.equal(token.length,48);assert(cfg.includes(':'+port+'/gsi'));ok('capture pages + GSI config');
 await api('/gsi',{provider:{}},'POST',401);await api('/api/mode',{mode:'demo'},'POST',403,{Origin:'https://invalid.example'});ok('GSI auth + Origin');
 const ctrl=connect('control',['websocket']),obs=connect('output',['polling']),edit=connect('editor',['websocket']),director=connect('',['websocket'],'/observer');
 await until(()=>[ctrl,obs,edit].every(c=>c.events.some(e=>e[0]==='settings'))&&director.events.some(e=>e[0]==='director:tick'));
 assert.deepEqual(ctrl.events.slice(0,7).map(e=>e[0]),['hud-output','client-background','client-preferences','settings','finished-map','match','gsi']);
 assert.deepEqual(ctrl.events.find(e=>e[0]==='events')[1],[]);
 edit.s.emit('editor:scene',{scene:'overtime'});await until(()=>edit.events.some(e=>e[0]==='editor:frame'&&e[1].match.round===25));ok('Socket.IO control, polling OBS, editor, observer');
 const gsi={provider:{},auth:{token},map:{name:'de_mirage',phase:'live',team_ct:{score:3},team_t:{score:1}},round:{phase:'live'}};
 await api('/gsi',gsi);let state=await api('/api/state');assert.equal(state.match.score.CT,3);assert(!JSON.stringify(state.gsi).includes(token));assert.equal(state.status.packets,1);
 await until(()=>obs.events.some(e=>e[0]==='match'&&e[1].score.CT===3));ok('live GSI to OBS');
 await api('/api/hud-output',{enabled:false},'PUT');await until(()=>obs.events.some(e=>e[0]==='hud-output'&&!e[1].enabled));obs.events.length=0;
 await api('/api/mode',{mode:'demo'});await api('/api/demo',{scenario:'stress'});await until(()=>ctrl.events.some(e=>e[0]==='match'&&e[1].grenades.length===40));assert(!obs.events.some(e=>e[0]==='match'));assert.equal((await api('/gsi',gsi)).ignored,'demo mode');
 await api('/api/hud-output',{enabled:true},'PUT');await until(()=>obs.events.some(e=>e[0]==='match'&&e[1].grenades.length===40));ok('HUD off + restore snapshot + demo isolation');
 await api('/api/events',{id:'test',attackerSteamId:'demo-1',victimSteamId:'demo-2',weapon:'awp'});await until(()=>obs.events.some(e=>e[0]==='events'&&e[1].some(k=>k.id==='test')));ok('killfeed');
 await api('/api/settings',{radar:{fps:1000}},'PATCH',400);await api('/api/settings',{event:'RUST TEST',radar:{fps:15}},'PATCH');
 assert.equal((await api('/api/settings')).event,'RUST TEST');await until(()=>obs.events.some(e=>e[0]==='settings'&&e[1].event==='RUST TEST'));ok('validated settings + fanout');
 for(const k of ['account','settings/compatibility','library-missing','layouts','tournaments','data-source','result-push','realtime-push','preflight','chat-display','observer/status','observer/maps','observer/strategy','observer/cinematics','director-radar']){await api('/api/'+k,undefined,'GET',k==='library-missing'?404:200)}
 ok('account, compatibility, layouts, tournaments, feeds, preflight, chat and director reads');
 let zip=await api('/api/config/export');assert.equal(zip[0],80);await api('/api/settings',{event:'CHANGED'},'PATCH');const result=await api('/api/config/import',zip);assert(result.backupName);assert.equal((await api('/api/settings')).event,'RUST TEST');assert(fs.existsSync(path.join(profile,'data',result.backupName,'settings.json')));ok('package roundtrip + backup');
 await api('/api/config/import',Buffer.alloc(40),'POST',400);assert.equal((await api('/api/settings')).event,'RUST TEST');ok('malformed package rollback');
 await api('/api/hud-output',{enabled:false},'PUT');await stop();await launch();assert.equal((await api('/api/settings')).event,'RUST TEST');assert.equal((await api('/api/hud-output')).enabled,false);assert.equal((await api('/api/gsi-config')).toString(),cfg);ok('restart persistence');
 const health=JSON.parse(require('node:child_process').execFileSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',path.join(__dirname,'voice-health.ps1')],{env:{...process.env,FLUENT_INSTANCE_DIR:profile},windowsHide:true,encoding:'utf8'}));
 assert(health.nativeRtc);assert.deepEqual(health.bots.map(b=>b.signedIn),[false,false]);ok('voice health without credentials');
 const uuid=require('node:crypto').randomUUID;const fallback=uuid(),full=uuid();
 for(const route of ['/api/media/lease','/api/listenin/lease']){
 assert((await api(route,{clientId:fallback,output:'fallback'})).owner);
 assert((await api(route,{clientId:full,output:'obs'})).owner);
 assert.equal((await api(route,{clientId:fallback,output:'fallback'})).owner,false);
 }
 await api('/api/media/release',{clientId:full});assert((await api('/api/media/lease',{clientId:fallback})).owner);
 let talk=await api('/api/listenin');assert(Array.isArray(talk.clips)&&talk.teams.length>=2);
 talk=await api('/api/listenin',{action:'preferences',recognition:false,retentionMinutes:120});assert.equal(talk.preferences.recognition,false);
 await api('/api/listenin',{action:'preview',teamId:'A',start:0,end:1},'POST',400);
 await api('/api/listenin',{action:'stop'});await api('/api/listenin',{action:'history'});
 ok('audio priority + listen-in history and validation');
 const layouts=await api('/api/layouts'),created=await api('/api/layouts',{name:'Fixture layout'}),id=created.createdId;
 assert(id);let collection=await api('/api/layouts/'+id+'/activate',{});assert.equal(collection.activeId,id);
 const conflict=await api('/api/layouts/'+id+'/save',{expectedWorkCopy:'stale'},'POST',409);assert.equal(conflict.code,'WORK_COPY_CONFLICT');
 const layoutZip=await api('/api/layouts/export?ids='+id);assert.equal(layoutZip[0],80);
 await api('/api/layouts/'+layouts.activeId+'/activate',{});await api('/api/layouts/'+id,undefined,'DELETE');
 await api('/api/layouts/import',layoutZip);ok('layout create, activate, stale edit, export, delete, import');
 const sid=i=>'76561198000000'+String(i).padStart(3,'0');
 const cup={id:'cup-one',name:'Test Cup',stages:[{id:'playoffs',name:'Playoffs',format:'single-elimination'}],
 teams:['a','b','c','d'].map((id,i)=>({id,name:id.toUpperCase(),roster:[sid(i+1)]})),players:[1,2,3,4].map(i=>({steamId:sid(i)})),
 matches:[{id:'semi-1',stageId:'playoffs',teamAId:'a',teamBId:'b',bestOf:3},{id:'semi-2',stageId:'playoffs',teamAId:'c',teamBId:'d',bestOf:3},{id:'final',stageId:'playoffs',sourceA:{matchId:'semi-1',outcome:'winner'},sourceB:{matchId:'semi-2',outcome:'winner'}}]};
 await api('/api/tournaments/cup-one',{tournament:cup},'PUT');
 const loaded=await api('/api/tournaments/cup-one/load',{matchId:'semi-1'});assert.equal(loaded.active.matchId,'semi-1');
 assert.equal((await api('/api/settings')).teams.A.roster[0],sid(1));
 await api('/api/tournaments/unload',{});await api('/api/tournaments/cup-one/result',{matchId:'semi-1',scoreA:2,scoreB:1});
 const table=await api('/api/tournament-standings?id=cup-one&stage=playoffs');assert.equal(table.find(t=>t.teamId==='a').won,1);
 const saved=(await api('/api/settings')).tournaments.items.find(x=>x.id==='cup-one');assert.equal(saved.matches.find(m=>m.id==='final').teamAId,'a');
 await api('/api/tournaments/cup-one',undefined,'DELETE');ok('tournament save, roster binding, load, unload, result, advancement and delete');
 await api('/api/mode',{mode:'live'});
 await api('/gsi',{...gsi,allplayers:{[sid(1)]:{name:'First',team:'CT',state:{health:100}},[sid(2)]:{name:'Second',team:'T',state:{health:100}}}});
 const digest=require('node:crypto').createHash('sha256').update('fluent-hlae-v1:'+token).digest('hex');
 const w=new (require('ws'))('ws://127.0.0.1:'+port+'/broadcast-events?token='+digest);await once(w,'open');
 w.send(JSON.stringify({type:'player_chat',id:'hlae-msg-1',steamId:sid(1),text:'ready'}));
 await until(async()=> (await api('/api/chat-display')).messages.length>0);
 const chat=await api('/api/chat-display',{action:'show',duration:3,ids:['hlae-msg-1']});
 assert.equal(chat.program.messages[0].text,'ready');assert.equal((await api('/api/chat-display',{action:'hide'})).program,null);
 await api('/api/chat-display',{action:'clear'});w.close();ok('HLAE chat to screen, hide, clear');
 const bad=await api('/api/hud-output',{enabled:true,unexpected:true},'PUT',400);assert(bad.error);
 await api('/api/account/sso-begin',{},'POST',404);await api('/api/account/logout',{},'POST');
 await api('/api/director-radar',{playerSize:20,iconSize:18,highlightHeldUtility:true,showTrajectories:false},'PUT');assert.equal((await api('/api/director-radar')).options.playerSize,20);
 await api('/api/director-radar',{playerSize:1},'PUT',400);ok('desktop SSO isolation and radar validation');
 await api('/api/hud-output',{enabled:true},'PUT');
 const view=connect('output',['websocket']);await until(()=>view.events.some(e=>e[0]==='match'));
 const prev=await api('/api/settings');assert(prev.schemaVersion);
 for(const scenario of ['normal','bomb','plant','pause','technical','stress','motion','overtime','round','defuse','results','clutch-layouts','killfeed']){
 await api('/api/demo',{scenario});await api('/api/mode',{mode:'demo'});await delayFrame();
 const f=(await api('/api/state')).match;assert(f._program?.revision&&f._program.scoreboard&&f._program.visible,scenario);assert.equal(f.players.length,10,scenario)
 }
 function delayFrame(){return sleep(130)}
 ok('13 demo scenarios with native HUD snapshots');
 await api('/api/mode',{mode:'live'});await stop();
 const store=path.join(profile,'data/settings.json');const savedConfig=fs.readFileSync(store);
 const protectedBytes=Buffer.from('{"schemaVersion":900,"event":"newer"}');fs.writeFileSync(store,protectedBytes);await launch();
 assert.equal((await api('/api/settings/compatibility')).readOnly,true);await api('/api/settings',{event:'overwrite'},'PATCH',409);assert.deepEqual(fs.readFileSync(store),protectedBytes);await stop();
 fs.writeFileSync(store,'{broken');await launch();assert.equal((await api('/api/health')).settingsReadOnly,true);await api('/api/settings',{event:'overwrite'},'PATCH',409);assert.equal(fs.readFileSync(store,'utf8'),'{broken');await stop();
 fs.writeFileSync(store,savedConfig);ok('future and malformed settings protected across restart');
 fs.writeFileSync(path.join(profile,'result.json'),JSON.stringify({profile,successes},null,2))
})().catch(e=>{console.error(e,profile);process.exitCode=1}).finally(stop)
