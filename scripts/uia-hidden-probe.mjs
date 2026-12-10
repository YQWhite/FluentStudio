import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
const require = createRequire(import.meta.url);
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-uia-probe-'));
const output = path.resolve('test-results', 'uia-hidden-probe.json');
let child;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function runPs(filename, args = []) {
  return new Promise((resolve, reject) => {
    const process = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', filename, ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '', error = ''; process.stdout.on('data', (chunk) => text += chunk); process.stderr.on('data', (chunk) => error += chunk);
    process.once('error', reject); process.once('exit', (code) => code === 0 ? resolve(JSON.parse(text.replace(/^\ufeff/, ''))) : reject(new Error(error || text)));
  });
}
try {
  fs.writeFileSync(path.join(temporary, 'preload.cjs'), "const{contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('probe',{clicked:()=>ipcRenderer.send('probe-click')});");
  fs.writeFileSync(path.join(temporary, 'index.html'), '<!doctype html><meta charset="utf-8"><title>Isolated Fluent UIA Probe</title><button id="probe-button" style="margin:25px;padding:18px" onclick="window.probe.clicked()">Fluent UIA Probe Button</button>');
  fs.writeFileSync(path.join(temporary, 'main.cjs'), `const{app,BrowserWindow,ipcMain}=require('electron'),fs=require('node:fs'),path=require('node:path');app.disableHardwareAcceleration();app.commandLine.appendSwitch('force-renderer-accessibility');app.setPath('userData',path.join(__dirname,'user-data'));let win;ipcMain.on('probe-click',()=>fs.writeFileSync(path.join(__dirname,'clicked.json'),JSON.stringify({clicked:true,time:Date.now()})));app.whenReady().then(async()=>{win=new BrowserWindow({width:360,height:180,x:16,y:16,show:false,focusable:!process.argv.includes('--not-focusable'),skipTaskbar:true,title:'Isolated Fluent UIA Probe',webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}});await win.loadFile(path.join(__dirname,'index.html'));const bytes=win.getNativeWindowHandle();fs.writeFileSync(path.join(__dirname,'ready.json'),JSON.stringify({pid:process.pid,hwnd:bytes.length===8?bytes.readBigUInt64LE().toString():String(bytes.readUInt32LE()),electron:process.versions.electron}));let last='';setInterval(()=>{let command='';try{command=fs.readFileSync(path.join(__dirname,'command.txt'),'utf8')}catch{}if(command===last)return;last=command;if(command==='show-bottom'){win.showInactive();win.moveBottom()}if(command==='quit')app.quit()},100)});`);
  const ps = path.join(temporary, 'inspect.ps1');
  fs.writeFileSync(ps, `param([string]$WindowHandle,[int]$ExpectedPid,[switch]$MoveBottom)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @'
using System;using System.Runtime.InteropServices;
public static class ProbeWindow{[DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();[DllImport("user32.dll")]public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);[DllImport("user32.dll")]public static extern bool IsWindowVisible(IntPtr h);[DllImport("user32.dll")]public static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int cx,int cy,uint flags);}
'@
$target=[IntPtr]::new([long]::Parse($WindowHandle));$targetPid=[uint32]0;[void][ProbeWindow]::GetWindowThreadProcessId($target,[ref]$targetPid)
if($targetPid-ne$ExpectedPid){throw 'Refusing to inspect a window outside the isolated probe'}
$before=[ProbeWindow]::GetForegroundWindow().ToInt64();$beforePid=[uint32]0;[void][ProbeWindow]::GetWindowThreadProcessId([IntPtr]::new($before),[ref]$beforePid)
if($MoveBottom){[void][ProbeWindow]::SetWindowPos($target,[IntPtr]::new(1),0,0,0,0,0x0013)}
$root=[System.Windows.Automation.AutomationElement]::FromHandle($target)
$condition=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Button)
$button=$null;$count=0;$deadline=[DateTime]::UtcNow.AddSeconds(6)
do{$all=$root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition);$count=$all.Count;foreach($candidate in $all){if($candidate.Current.Name-eq'Fluent UIA Probe Button'){$button=$candidate;break}};if(-not$button){Start-Sleep -Milliseconds 200}}while(-not$button-and[DateTime]::UtcNow-lt$deadline)
$invoked=$false;$invokeError=$null
if($button){try{$pattern=$button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern);$pattern.Invoke();$invoked=$true}catch{$invokeError=$_.Exception.Message}}
$after=[ProbeWindow]::GetForegroundWindow().ToInt64();$afterPid=[uint32]0;[void][ProbeWindow]::GetWindowThreadProcessId([IntPtr]::new($after),[ref]$afterPid)
@{buttonCount=$count;buttonFound=($null-ne$button);invoked=$invoked;invokeError=$invokeError;windowVisible=[ProbeWindow]::IsWindowVisible($target);targetHandle=$target.ToInt64();foregroundBefore=$before;foregroundAfter=$after;foregroundPidBefore=$beforePid;foregroundPidAfter=$afterPid;foregroundBecameProbe=($afterPid-eq$ExpectedPid);offscreen=if($button){$button.Current.IsOffscreen}else{$null}}|ConvertTo-Json -Compress
`, { encoding: 'utf8' });
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS; delete env.NODE_EXTRA_CA_CERTS;
  child = spawn(require('electron'), [path.join(temporary, 'main.cjs'), '--force-renderer-accessibility', ...(process.argv.includes('--not-focusable') ? ['--not-focusable'] : [])], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env });
  let diagnostic = ''; child.stdout.on('data', (chunk) => diagnostic += chunk); child.stderr.on('data', (chunk) => diagnostic += chunk);
  const deadline = Date.now() + 15000;
  while (!fs.existsSync(path.join(temporary, 'ready.json'))) { if (Date.now() > deadline || child.exitCode !== null) throw new Error('Own Electron did not become ready: ' + diagnostic); await delay(100); }
  const info = JSON.parse(fs.readFileSync(path.join(temporary, 'ready.json'), 'utf8'));
  const args = ['-WindowHandle', info.hwnd, '-ExpectedPid', String(info.pid)];
  const hidden = await runPs(ps, args); await delay(350);
  hidden.markerWritten = fs.existsSync(path.join(temporary, 'clicked.json'));
  const results = { focusable: !process.argv.includes('--not-focusable'), electron: info.electron, isolatedProbePid: info.pid, hidden, bottomInactive: null };
  if (!hidden.markerWritten) {
    fs.writeFileSync(path.join(temporary, 'command.txt'), 'show-bottom'); await delay(500);
    const bottom = await runPs(ps, [...args, '-MoveBottom']); await delay(350);
    bottom.markerWritten = fs.existsSync(path.join(temporary, 'clicked.json')); results.bottomInactive = bottom;
  }
  fs.mkdirSync(path.dirname(output), { recursive: true }); fs.writeFileSync(output, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
} finally {
  if (child && child.exitCode === null) {
    fs.writeFileSync(path.join(temporary, 'command.txt'), 'quit');
    for (let i = 0; i < 30 && child.exitCode === null; i++) await delay(100);
    if (child.exitCode === null) child.kill();
  }
  if (path.dirname(temporary) !== os.tmpdir() || !path.basename(temporary).startsWith('fluent-uia-probe-')) throw new Error('Unexpected probe cleanup path');
  fs.rmSync(temporary, { recursive: true, force: true });
}
