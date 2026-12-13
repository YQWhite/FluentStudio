import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
const require = createRequire(import.meta.url), root = path.resolve(import.meta.dirname, '..');
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fluent-native-language-'));
let child;
try {
  const entry = path.join(directory, 'main.cjs');
  await fs.writeFile(entry, `
    const {app,BrowserWindow,ipcMain}=require('electron');
    const assert=require('node:assert/strict'),path=require('node:path');
    const {createLanguagePreferences}=require(${JSON.stringify(path.join(root, 'electron/language-preferences.cjs'))});
    const {resolveSystemLanguage}=require(${JSON.stringify(path.join(root, 'shared/language-preferences.mjs'))});
    app.disableHardwareAcceleration(); app.setPath('userData',path.join(__dirname,'profile'));
    const languages=['zh-CN','zh-TW','en-US','ja-JP','ko-KR','ru-RU'].map(locale=>({locale,name:locale}));
    app.whenReady().then(async()=>{
      let window;
      try {
        const preferred=app.getPreferredSystemLanguages();
        const create=version=>createLanguagePreferences({directory:app.getPath('userData'),version,languages,preferred:()=>preferred});
        const manager=create('2.12.0-test');
        window=new BrowserWindow({show:false,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,preload:${JSON.stringify(path.join(root, 'electron/preload.cjs'))}}});
        ipcMain.handle('desktop',(event,action,payload)=>{
          if(event.sender!==window.webContents||event.senderFrame!==window.webContents.mainFrame)throw Error('Rejected IPC');
          if(action==='language-state')return manager.snapshot();
          if(action==='language-set')return manager.select(payload.selection);
          throw Error('Unsupported action');
        });
        await window.loadURL('data:text/html,<meta charset="utf-8"><p>Language IPC fixture</p>');
        const run=script=>window.webContents.executeJavaScript(script);
        const first=await run("window.desktop.invoke('language-state')");
        assert.equal(first.needsPrompt,true); assert.equal(first.selection,'system');
        assert.equal(first.locale,resolveSystemLanguage(preferred,languages.map(x=>x.locale)));
        const selected=await run("window.desktop.invoke('language-set',{selection:'ko-KR'})");
        assert.equal(selected.locale,'ko-KR'); assert.equal(selected.needsPrompt,false);
        assert.equal(create('2.12.0-test').snapshot().locale,'ko-KR');
        assert.equal(create('2.12.0-test').snapshot().needsPrompt,false);
        assert.equal(create('2.13.0-test').snapshot().needsPrompt,true);
        assert.equal(await run("window.desktop.invoke('language-set',{selection:'invalid'}).then(()=>false,()=>true)"),true);
        assert.equal(manager.snapshot().locale,'ko-KR');
        const system=await run("window.desktop.invoke('language-set',{selection:'system'})");
        assert.equal(system.locale,first.locale); assert.equal(system.needsPrompt,false);
        console.log(JSON.stringify({passed:true,realElectron:true,hiddenWindow:!window.isVisible(),osLanguage:true,preloadIpc:true,persistence:true,updatePrompt:true,invalidChoiceRejected:true}));
        window.destroy(); app.exit(0);
      }catch(error){console.error(error.stack);window?.destroy();app.exit(1);}
    });
  `);
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  child = spawn(require('electron'), [entry], { windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', data => output += data); child.stderr.on('data', data => output += data);
  const code = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { child.kill(); reject(new Error('Native language smoke timed out')); }, 30000);
    child.once('error', error => { clearTimeout(timeout); reject(error); });
    child.once('exit', code => { clearTimeout(timeout); resolve(code); });
  });
  if (code !== 0 || !output.includes('"passed":true')) throw new Error(output);
  console.log(output.split(/\r?\n/).find(line => line.includes('"passed":true')));
} finally {
  if (child && child.exitCode === null) child.kill();
  if (path.dirname(directory) !== path.resolve(os.tmpdir()) || !path.basename(directory).startsWith('fluent-native-language-')) throw new Error('Unsafe cleanup path');
  await fs.rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
