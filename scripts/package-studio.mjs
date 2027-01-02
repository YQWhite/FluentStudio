import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createPackage, listPackage } from '@electron/asar';
import { prepareDiagnostics } from './prepare-diagnostics.mjs';
import { prepareEasyTier } from './prepare-easytier.mjs';
import { buildRecognizer } from './build-recognizer.mjs';
const root=path.resolve(import.meta.dirname,'..'), require=createRequire(import.meta.url);
process.chdir(root);
const flags=new Set(process.argv.slice(2));
const pkg=JSON.parse(fs.readFileSync('package.json')),version=pkg.version;
const basename='Fluent-Studio-'+version+'-open-source-win32-x64';
const directory=path.resolve('build-open-source/studio'), releases=path.join(directory,'releases');
const app=path.join(directory,'package/win-unpacked'), product='Fluent Studio.exe';
const res=path.join(app,'resources'), release=path.join(releases,basename+'-Setup.exe');
const notes=fs.readFileSync('docs/UPDATE-'+version+'.txt','utf8').trim();
const sha=filename=>crypto.createHash('sha256').update(fs.readFileSync(filename)).digest('hex');
function run(file,args,cwd=root){execFileSync(file,args,{cwd,stdio:'inherit',windowsHide:true});}
function copy(src,dest){fs.mkdirSync(path.dirname(dest),{recursive:true});fs.cpSync(src,dest,{recursive:true,filter:f=>!f.endsWith('.map')});}
function ensureRtcArchive(archive){
  const checksum='0a83761d3bf08e665d95f933107489d20024bba71730910ac4775b0cbd736f31';
  if(fs.existsSync(archive) && sha(archive)===checksum)return;
  fs.mkdirSync(path.dirname(archive),{recursive:true});
  const temp=archive+'.'+process.pid+'.part';
  const hosts=['download.agora.io','download.shengwang.cn'];
  if(!process.env.GITHUB_ACTIONS)hosts.reverse();
  for(const host of hosts){
    const url='https://'+host+'/sdk/release/Shengwang_Native_SDK_for_Windows_v4.7.0_FULL.zip';
    try{
      run('curl.exe',['-fsSL','--proto','=https','--proto-redir','=https','--connect-timeout','15','--retry','1','--max-time','240',url,'-o',temp]);
      assert.equal(sha(temp),checksum,'RTC SDK checksum mismatch');
      fs.renameSync(temp,archive);
      return;
    }catch(error){
      console.warn('RTC SDK download failed from '+host+': '+error.message);
    }finally{
      fs.rmSync(temp,{force:true});
    }
  }
  throw new Error('Unable to obtain the pinned RTC SDK from either download host');
}
async function prepareHeaders(){
  const archive=path.resolve('.local/studio-rtc.zip');
  ensureRtcArchive(archive);
  const zip=await require('unzipper').Open.file(archive);
  for(const entry of zip.files){
    const m=entry.path.match(/^Shengwang_Native_SDK_for_Windows_FULL\/sdk\/high_level_api\/include\/([\w.-]+\.h)$/);
    if(!m){
      const dll=entry.path.match(/^Shengwang_Native_SDK_for_Windows_FULL\/sdk\/x86_64\/([\w.-]+\.dll)$/);
      if(dll && fs.readFileSync('studio/src/rtc/SHA256SUMS','utf8').split(/\r?\n/).some(l=>l.endsWith('  '+dll[1]))){
        fs.mkdirSync('studio/src/rtc/x86_64',{recursive:true});
        fs.writeFileSync('studio/src/rtc/x86_64/'+dll[1],await entry.buffer());
      }
      continue;
    }
    fs.mkdirSync('studio/src/rtc/high_level_api/include',{recursive:true});
    fs.writeFileSync('studio/src/rtc/high_level_api/include/'+m[1],await entry.buffer());
  }
}
function verify(){
  for(const f of [product,'resources/dist/index.html','resources/dist/lan-console/index.html','resources/voice-recognizer/Fluent.Recognizer.exe','resources/voice-recognizer/ggml-tiny-q5_1.bin','resources/observer-assets/data/cinematics.json','resources/easytier/easytier-core.exe','resources/replay/Fluent.ReplayWorker.exe','resources/diagnostics/PresentMon.exe','resources/rtc/agora_rtc_sdk.dll'])assert.ok(fs.statSync(path.join(app,f)).size>0,f);
  for(const f of fs.readdirSync(app,{recursive:true}))assert(!/(^|[\\/])(node_modules|electron|node\.exe|electron\.exe|libnode\.dll)$|\.(node|cjs|map|pdb)$|ggml-small/i.test(f),f);
  assert.deepEqual(listPackage(path.join(res,'app.asar')).map(f=>f.replaceAll('\\','/')),['/package.json']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(res,'studio-runtime.json'))).version,version);
  assert.equal(fs.readFileSync(path.join(res,'release-notes.txt'),'utf8'),notes);
  // Windows checkout may use CRLF while the packaged PEM is serialized with LF.
  const normalizePem = (pem) => pem.trim().replaceAll('\r\n', '\n');
  const packagedKey = JSON.parse(fs.readFileSync(path.join(res,'config.json'))).publicKey;
  const pinnedKey = fs.readFileSync('.github/client-verification-key.pem','utf8');
  assert.ok(normalizePem(packagedKey) === normalizePem(pinnedKey), 'Studio update verification key mismatch');
  if(!flags.has('--unpacked-only')){
    const meta=JSON.parse(fs.readFileSync(release+'.json'));
    assert.equal(meta.version,version);assert.equal(meta.size,fs.statSync(release).size);assert.equal(meta.sha256,sha(release));
    fs.writeFileSync(path.join(directory,'verification.json'),JSON.stringify({passed:true,variant:'studio',runtime:'rust-webview2',...meta},null,2));
  }
  console.log('Verified Studio '+version+' (Rust/WebView2)');
}
if(flags.has('--verify')){verify();process.exit(0);}
await prepareHeaders();
if(!flags.has('--skip-build')){
  run('cmd.exe',['/d','/c','npm.cmd ci --ignore-scripts --no-audit --no-fund'],'studio/frontend');
  run('cmd.exe',['/d','/c','npm.cmd run build'],'studio/frontend');
  run('cargo',['build','--locked','--release','-j','6'],'studio');
}
for (const filename of ['studio/tauri.conf.json','studio/frontend/package.json'])assert.equal(JSON.parse(fs.readFileSync(filename)).version,version);
assert.equal(fs.readFileSync('studio/Cargo.toml','utf8').match(/^version = "([^"]+)"/m)[1],version);
fs.mkdirSync(directory,{recursive:true});
const build=fs.mkdtempSync(path.join(directory,'rust-'));
const worker=path.join(directory,'replay-native');
run('dotnet',['publish','native/ReplayWorker/ReplayWorker.csproj','-c','Release','-r','win-x64','--self-contained','true','-p:IncludeNativeLibrariesForSelfExtract=true','-p:EnableCompressionInSingleFile=true','-o',worker]);
const easy=await prepareEasyTier(path.join(directory,'easytier')), diagnostic=await prepareDiagnostics(root),recognizer=buildRecognizer();
const stage=path.join(build,'app'), resources=path.join(stage,'resources');
copy('studio/target/release/fluent-studio.exe',path.join(stage,product));
for(const f of ['layout-file.ico','config-package.ico','fluentcampath.ico'])copy('studio/frontend/public/'+f,path.join(stage,f));
for(const [src,to] of [['studio/frontend/dist','dist'],['studio/assets-native/client/config.json','config.json'],['studio/assets-native/licenses','licenses'],['studio/src/director/demoparser/LICENSE','licenses/demoparser.txt'],['studio/src/oopz-sdk-LICENSE','licenses/oopz-sdk.txt'],[easy,'easytier'],[diagnostic+'/PresentMon.exe','diagnostics/PresentMon.exe'],[diagnostic+'/PresentMon-LICENSE.txt','diagnostics/PresentMon-LICENSE.txt'],[worker+'/Fluent.ReplayWorker.exe','replay/Fluent.ReplayWorker.exe'],['studio/src/listen/assets','voice-recognizer'],[recognizer+'/Fluent.Recognizer.exe','voice-recognizer/Fluent.Recognizer.exe']])copy(src,path.join(resources,to));
for(const f of ['LICENSE','LICENSE-Whisper.txt','NOTICE.md'])copy('vendor/whisper.cpp/'+f,path.join(resources,'voice-recognizer',f));
for(const f of ['data/cinematics.json','data/datasets/default_pro_dataset.json','models/checkpoints/fluent_kill_transformer.json','models/checkpoints/fluent_kill_transformer.pt','models/checkpoints/yuzi_dual_112_192.json','hlae/fluent_campath_recorder.cfg','hlae/fluent_observer_hlae.mjs'])copy('observer-assets/'+f,path.join(resources,'observer-assets',f));
for(const line of fs.readFileSync('studio/src/rtc/SHA256SUMS','utf8').trim().split(/\r?\n/)){
  const [hash,name]=line.split('  '),source='studio/src/rtc/x86_64/'+name;
  assert.equal(sha(source),hash,name);copy(source,path.join(resources,'rtc',name));
}
copy('studio/src/rtc/SHA256SUMS',path.join(resources,'rtc/SHA256SUMS'));
copy('studio/src/rtc/x86_64/NOTICE.txt',path.join(resources,'rtc/NOTICE.txt'));
fs.writeFileSync(path.join(resources,'release-notes.txt'),notes);
const metadata={name:pkg.name,version,productName:'Fluent Studio',runtime:'rust-webview2'};
fs.writeFileSync(path.join(resources,'studio-runtime.json'),JSON.stringify(metadata));
// 2.14.x requires an ASAR to recognize the installation. It contains metadata only.
const compat=path.join(build,'compat');fs.mkdirSync(compat);
fs.writeFileSync(path.join(compat,'package.json'),JSON.stringify(metadata));
await createPackage(compat,path.join(resources,'app.asar'));
fs.mkdirSync(path.dirname(app),{recursive:true});
if(fs.existsSync(app))fs.renameSync(app,path.join(build,'previous-unpacked'));
fs.renameSync(stage,app);
if(!flags.has('--unpacked-only')){
  fs.mkdirSync(releases,{recursive:true});
  const zip=path.join(build,basename+'.zip'),setup=path.join(build,basename+'-Setup.exe');
  run(process.execPath,['scripts/create-update-package.mjs','--client',app,'--output',zip,'--channel','lts']);
  run(process.execPath,['scripts/build-installer.mjs','--input',zip,'--output',setup,'--version',version,'--channel','lts']);
  for(const f of [zip,zip+'.json',setup,setup+'.json']){
    const dest=path.join(releases,path.basename(f));
    if(fs.existsSync(dest))throw Error('Release file already exists: '+dest);
    fs.renameSync(f,dest);
  }
}
verify();
