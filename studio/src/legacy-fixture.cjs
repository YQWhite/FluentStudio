// Test only. Generate a disposable 2.14 profile with fictional sessions.
const {app,session,BrowserWindow,safeStorage}=require('electron');
const path=require('node:path'),fs=require('node:fs');
const dir=path.join(__dirname,'fixture');
fs.mkdirSync(dir);
app.setPath('userData',dir);
app.setPath('sessionData',dir);
app.disableHardwareAcceleration();
app.whenReady().then(async()=>{
  session.defaultSession.protocol.handle('http',()=>new Response('<html></html>',{headers:{'Content-Type':'text/html'}}));
  const w=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
  await w.loadURL('http://127.0.0.1:3199/');
  await w.webContents.executeJavaScript("localStorage.setItem('fluent.client.appearance.v1',JSON.stringify({mode:'light',theme:'christmas'}));localStorage.setItem('clientdev.nav.collapsed','true');");
  session.defaultSession.flushStorageData();
  const save=v=>safeStorage.encryptString(JSON.stringify(v)).toString('base64');
  const slot=id=>save({person_uid:id,device_id:'fixture',private_key:'fixture',jwt_token:'fixture'});
  fs.writeFileSync(path.join(dir,'test.json'),JSON.stringify({studio:save({token:'fixture-2151'}),A:slot('bot-a'),B:slot('bot-b'),preferences:true}));
  app.quit();
}).catch(()=>app.exit(2));
