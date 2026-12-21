import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { clientVersion } from './client-version.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
function option(name) { const index = args.indexOf(name); if (index < 0) return null; if (!args[index+1] || args[index+1].startsWith('--')) throw new Error(`Missing ${name}`); return args[index+1]; }
const version = option('--version') || clientVersion(root, option('--channel') || 'lts');
if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) throw new Error('Installer version must be major.minor.patch.');
const channel = option('--channel') ?? 'lts';
if (channel !== 'lts' && channel !== 'replay') throw new Error('Installer channel must be lts or replay.');
const releases = path.join(root, channel === 'replay' ? 'build-replay' : 'build-online', 'releases');
const basename = `${channel === 'replay' ? 'Fluent-Studio-Replay' : 'Fluent-Studio'}-${version}-win32-x64`;
const explicitOutput = option('--output');
const input = path.resolve(option('--input') || path.join(releases, `${basename}.zip`));
const output = path.resolve(explicitOutput || path.join(releases, `${basename}-Setup.exe`));
// 等 PowerShell 写完安装器及其元数据并成功退出，再复制默认 LTS 交付件。
await new Promise((resolve,reject)=>{
  const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(root,'scripts/build-installer.ps1'),'-InputZip',input,'-Destination',output,'-Version',version,'-Channel',channel],{cwd:root,windowsHide:true,stdio:'inherit'});
  child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(new Error(`Native installer build failed (${code})`)));
});
if (channel === 'lts' && !explicitOutput) {
  const primary=path.resolve(root,'..','Fluent Studio Setup.exe');
  const temporary=primary+'.building-'+process.pid;
  try { fs.copyFileSync(output,temporary); fs.renameSync(temporary,primary); }
  finally { if(fs.existsSync(temporary))fs.unlinkSync(temporary); }
  const metadata=JSON.parse(fs.readFileSync(output+'.json','utf8'));
  fs.writeFileSync(primary+'.json',JSON.stringify({...metadata,file:path.basename(primary)},null,2)+'\n');
  console.log(JSON.stringify({primaryInstaller:primary,sha256:metadata.sha256,size:metadata.size}));
}
