import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const root=path.resolve(import.meta.dirname,'..');
const pause=milliseconds=>new Promise(resolve=>setTimeout(resolve,milliseconds));
function run(command,args,timeout=30000){return new Promise((resolve,reject)=>{const child=spawn(command,args,{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']});let output='';child.stdout.on('data',data=>{output+=data;});child.stderr.on('data',data=>{output+=data;});const timer=setTimeout(()=>{child.kill();reject(new Error('Installer fixture timed out: '+output));},timeout);child.once('error',error=>{clearTimeout(timer);reject(error);});child.once('exit',(code,signal)=>{clearTimeout(timer);resolve({code,signal,output});});});}
function zip(files){const local=[],central=[];let offset=0;function crc32(bytes){let value=-1;for(const byte of bytes){value^=byte;for(let bit=0;bit<8;bit++)value=(value>>>1)^(0xedb88320&-(value&1));}return(value^-1)>>>0;}for(const [name,value]of Object.entries(files)){const filename=Buffer.from(name),data=Buffer.from(value),crc=crc32(data),header=Buffer.alloc(30),record=Buffer.alloc(46);header.writeUInt32LE(0x04034b50);header.writeUInt16LE(20,4);header.writeUInt16LE(0x800,6);header.writeUInt32LE(crc,14);header.writeUInt32LE(data.length,18);header.writeUInt32LE(data.length,22);header.writeUInt16LE(filename.length,26);record.writeUInt32LE(0x02014b50);record.writeUInt16LE(20,4);record.writeUInt16LE(20,6);record.writeUInt16LE(0x800,8);record.writeUInt32LE(crc,16);record.writeUInt32LE(data.length,20);record.writeUInt32LE(data.length,24);record.writeUInt16LE(filename.length,28);record.writeUInt32LE(offset,42);local.push(header,filename,data);central.push(record,filename);offset+=header.length+filename.length+data.length;}const table=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(Object.keys(files).length,8);end.writeUInt16LE(Object.keys(files).length,10);end.writeUInt32LE(table.length,12);end.writeUInt32LE(offset,16);return Buffer.concat([...local,table,end]);}
const windows=process.platform==='win32';
test('native installer builds, validates, installs atomically and uninstalls only its manifest in isolated folders', {skip:!windows,timeout:120000}, async t=>{
  // Windows runner TEMP may use an 8.3 user name (RUNNER~1). The .NET and
  // WScript integrations expand it, so create the entire fixture under the
  // same canonical parent before comparing the registered paths exactly.
  const temporaryRoot=fs.realpathSync.native(os.tmpdir());
  const directory=fs.mkdtempSync(path.join(temporaryRoot,'fluent-installer-test-'));
  const source=path.join(directory,'fixture.zip'),setup=path.join(directory,'Setup.exe'),app=path.join(directory,'app');
  const base={'Fluent Studio.exe':'fake-product-executable','resources/app.asar':'fake-protected-bytes','layout-file.ico':'fixture-layout-icon','config-package.ico':'fixture-config-icon','使用说明.txt':'测试安装说明'};
  fs.writeFileSync(source,zip(base));
  let processFixture;
  try{
    await t.test('C# compiles to a native PE with a bounded, hashed embedded ZIP',async()=>{
      const result=await run(process.execPath,['scripts/build-installer.mjs','--input',source,'--output',setup,'--version','2.5.1']);assert.equal(result.code,0,result.output);
      const exe=fs.readFileSync(setup),footer=exe.subarray(-80);assert.equal(exe.subarray(0,2).toString(),'MZ');assert.deepEqual(footer.subarray(0,32),Buffer.concat([Buffer.from('FLUENT_STUDIO_SETUP_V1'),Buffer.alloc(10)]));
      const offset=Number(footer.readBigUInt64LE(32)),size=Number(footer.readBigUInt64LE(40));assert.equal(offset+size,exe.length-80);const payload=exe.subarray(offset,offset+size);assert.deepEqual(crypto.createHash('sha256').update(payload).digest(),footer.subarray(48));
      const archive=await require('unzipper').Open.buffer(payload);assert.ok(archive.files.some(file=>file.path==='Uninstall Fluent Studio.exe'));const manifest=archive.files.find(file=>file.path==='.fluent-install-files.json');const metadata=JSON.parse((await manifest.buffer()).toString());assert.equal(metadata.version,'2.5.1');assert.ok(metadata.files.includes('.fluent-install-files.json'));assert.ok(metadata.files.includes('resources/app.asar'));assert.ok(metadata.files.includes('config-package.ico'));
      const disk=JSON.parse(fs.readFileSync(setup+'.json','utf8'));assert.equal(disk.packageFormat,'installer');assert.equal(disk.size,exe.length);
    });
    function install(filename=setup,target=app,extra=[]){return run(filename,['/silent','/dir',target,'/no-launch','/no-registry','/no-shortcuts','/test-root',directory,'/log',path.join(directory,'error.log'),...extra]);}
    function uiSmoke(extra=[]){return run(setup,['/silent','/ui-smoke','/dir',path.join(directory,'ui-never-installed'),'/test-root',directory,...extra]);}
    await t.test('bootstrap metadata targets .NET Framework 4.8 rather than the build host framework',async()=>{
      const result=await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',`$assembly=[Reflection.Assembly]::ReflectionOnlyLoadFrom('${setup}');$target=[Reflection.CustomAttributeData]::GetCustomAttributes($assembly) | Where-Object {$_.AttributeType.FullName -eq 'System.Runtime.Versioning.TargetFrameworkAttribute'};if($target.ConstructorArguments[0].Value -ne '.NETFramework,Version=v4.8'){throw 'Wrong target framework'};if($assembly.EntryPoint.DeclaringType.FullName -ne 'FluentStudioInstaller.Bootstrap'){throw 'UI dependencies remain in the entry point'};if($assembly.GetManifestResourceNames() -notcontains 'FluentStudioInstaller.Icon'){throw 'Embedded icon is missing'};foreach($name in @('PresentationCore','PresentationFramework','WindowsBase','System.Xaml')){if($assembly.GetReferencedAssemblies().Name -contains $name){throw ('WPF dependency remains: '+$name)}}`]);
      assert.equal(result.code,0,result.output);
    });
    await t.test('native startup exercises keyboard and accessibility without loading WPF or installing files',async()=>{
      const before=new Set(fs.readdirSync(directory));const result=await uiSmoke();assert.equal(result.code,0,result.output);
      const filename=fs.readdirSync(directory).find(name=>!before.has(name)&&/^setup-.*\.log$/.test(name));assert.ok(filename);
      const log=fs.readFileSync(path.join(directory,filename),'utf8');assert.match(log,/target=\.NETFramework,Version=v4\.8/);assert.match(log,/\[render-mode\] NativeControls/);assert.match(log,/\[ui-loaded\]/);assert.match(log,/\[accessibility-probe\] native-controls-ready/);assert.match(log,/\[ui-dependencies\] WPF-loaded=0/);assert.match(log,/\[process-exit\] code=0/);
      assert.equal(fs.existsSync(path.join(directory,'ui-never-installed')),false);
    });
    await t.test('an unwritable requested log path falls back without crashing the installer',async()=>{
      const before=new Set(fs.readdirSync(directory));const result=await uiSmoke(['/log',directory]);assert.equal(result.code,0,result.output);
      const filename=fs.readdirSync(directory).find(name=>!before.has(name)&&/^setup-.*\.log$/.test(name));assert.ok(filename);assert.match(fs.readFileSync(path.join(directory,filename),'utf8'),/\[ui-loaded\]/);
    });
    for(const phase of ['loader','dispatcher'])await t.test(`${phase} startup failures return an error and leave an actionable log`,async()=>{
      const log=path.join(directory,phase+'-startup.log'),previous=process.env.FLUENT_INSTALLER_TEST_FAIL_STARTUP;let result;
      process.env.FLUENT_INSTALLER_TEST_FAIL_STARTUP=phase;
      try{result=await uiSmoke(['/log',log]);}finally{if(previous===undefined)delete process.env.FLUENT_INSTALLER_TEST_FAIL_STARTUP;else process.env.FLUENT_INSTALLER_TEST_FAIL_STARTUP=previous;}
      assert.equal(result.code,1,result.output);const detail=fs.readFileSync(log,'utf8');assert.match(detail,phase==='loader'?/\[bootstrap-error\].*FileNotFoundException/:/\[ui-thread-error\].*InvalidOperationException/);
      assert.equal(fs.existsSync(path.join(directory,'ui-never-installed')),false);
    });
    await t.test('offline silent install preserves unrelated profile data and writes Unicode names',async()=>{
      const profile=path.join(directory,'profile');fs.mkdirSync(profile);fs.writeFileSync(path.join(profile,'account.bin'),'preserve-profile');
      const result=await install();assert.equal(result.code,0,result.output+(fs.existsSync(path.join(directory,'error.log'))?fs.readFileSync(path.join(directory,'error.log'),'utf8'):''));
      assert.equal(fs.readFileSync(path.join(app,'resources/app.asar'),'utf8'),base['resources/app.asar']);assert.equal(fs.readFileSync(path.join(app,'使用说明.txt'),'utf8'),base['使用说明.txt']);assert.equal(fs.readFileSync(path.join(profile,'account.bin'),'utf8'),'preserve-profile');assert.equal(fs.readFileSync(path.join(app,'Uninstall Fluent Studio.exe')).subarray(0,2).toString(),'MZ');
      assert.equal(fs.readFileSync(path.join(app,'config-package.ico'),'utf8'),base['config-package.ico']);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(app,'.fluent-install-history.json'),'utf8')),{previousVersion:null,currentVersion:'2.5.1'});
    });
    await t.test('native controls render offscreen to a preview',async()=>{
      const png=path.join(directory,'installer-preview.png');const result=await run(setup,['/silent','/render-test',png,'/dir',path.join(directory,'render-never-installed'),'/test-root',directory,'/log',path.join(directory,'render-error.log')]);assert.equal(result.code,0,result.output+(fs.existsSync(path.join(directory,'render-error.log'))?fs.readFileSync(path.join(directory,'render-error.log'),'utf8'):''));assert.ok(fs.statSync(png).size>1000);
      if(process.env.FLUENT_INSTALLER_PREVIEW){const output=path.resolve(process.env.FLUENT_INSTALLER_PREVIEW);assert.ok(output.startsWith(path.join(root,'.local')+path.sep));fs.copyFileSync(png,output);}
    });
    await t.test('the install button completes asynchronous extraction with responsive native UI',async()=>{
      const target=path.join(directory,'ui-install'),log=path.join(directory,'ui-install.log');
      const result=await run(setup,['/silent','/ui-install-smoke','/dir',target,'/test-root',directory,'/log',log]);
      assert.equal(result.code,0,result.output+(fs.existsSync(log)?fs.readFileSync(log,'utf8'):''));
      const detail=fs.readFileSync(log,'utf8');assert.match(detail,/\[install-start\]/);assert.match(detail,/\[install-complete\] success/);assert.match(detail,/\[ui-dependencies\] WPF-loaded=0/);
      assert.equal(fs.readFileSync(path.join(target,'resources/app.asar'),'utf8'),base['resources/app.asar']);
    });
    await t.test('a failed replacement restores the original directory atomically',async()=>{
      process.env.FLUENT_INSTALLER_TEST_FAIL_COMMIT='1';let result;try{result=await install();}finally{delete process.env.FLUENT_INSTALLER_TEST_FAIL_COMMIT;}assert.equal(result.code,1);assert.equal(fs.readFileSync(path.join(app,'resources/app.asar'),'utf8'),base['resources/app.asar']);assert.ok(fs.existsSync(path.join(app,'Uninstall Fluent Studio.exe')));
    });
    await t.test('a replacement keeps the previous installation and unknown files in a backup',async()=>{
      const oldManifest=path.join(app,'.fluent-install-files.json'),old=JSON.parse(fs.readFileSync(oldManifest,'utf8'));old.version='2.5.0';fs.writeFileSync(oldManifest,JSON.stringify(old));
      fs.writeFileSync(path.join(app,'original-extra.txt'),'retain-in-backup');const result=await install();assert.equal(result.code,0,result.output);const backup=fs.readdirSync(directory).find(name=>name.startsWith('.fluent-backup-'));assert.ok(backup);assert.equal(fs.readFileSync(path.join(directory,backup,'original-extra.txt'),'utf8'),'retain-in-backup');assert.equal(fs.existsSync(path.join(app,'original-extra.txt')),false);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(app,'.fluent-install-history.json'),'utf8')),{previousVersion:'2.5.0',currentVersion:'2.5.1'});
    });
    await t.test('corruption and unsafe install destinations fail before the existing app changes',async()=>{
      const corrupt=path.join(directory,'Corrupt.exe'),bytes=fs.readFileSync(setup);bytes[bytes.length-1]^=1;fs.writeFileSync(corrupt,bytes);assert.equal((await install(corrupt)).code,1);assert.equal(fs.readFileSync(path.join(app,'resources/app.asar'),'utf8'),base['resources/app.asar']);
      const occupied=path.join(directory,'unrelated');fs.mkdirSync(occupied);fs.writeFileSync(path.join(occupied,'keep.txt'),'keep');assert.equal((await install(setup,occupied)).code,1);assert.equal(fs.readFileSync(path.join(occupied,'keep.txt'),'utf8'),'keep');
      assert.equal((await install(setup,path.join(os.tmpdir(),'outside-installer-test-boundary'))).code,1);
    });
    await t.test('an actual running fixture is rejected without terminating it',async()=>{
      fs.copyFileSync(process.execPath,path.join(app,'Fluent Studio.exe'));processFixture=spawn(path.join(app,'Fluent Studio.exe'),['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});await pause(400);assert.equal((await install()).code,1);assert.equal(processFixture.exitCode,null);processFixture.kill();await new Promise(resolve=>processFixture.once('exit',resolve));processFixture=null;
    });
    await t.test('registration and shortcuts use only an isolated HKCU test key and temporary links',async()=>{
      const result=await install(setup,app,['/test-integrations']);assert.equal(result.code,0,result.output);
      const key='HKCU:\\Software\\ShamiroCloud\\FluentStudioInstallerTests\\'+path.basename(directory);
      const expected=Buffer.from(JSON.stringify({key,version:'2.5.1',app,shortcut:path.join(directory,'Fluent Studio.lnk'),executable:path.join(app,'Fluent Studio.exe'),uninstall:'"'+path.join(app,'Uninstall Fluent Studio.exe')+'"'})).toString('base64');
      const inspect=await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',`
$ErrorActionPreference='Stop'
$expected=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${expected}')) | ConvertFrom-Json
$p=Get-ItemProperty -LiteralPath $expected.key
$s=New-Object -ComObject WScript.Shell
$d=$s.CreateShortcut($expected.shortcut)
try {
  $checks=@(
    @{field='DisplayVersion';actual=$p.DisplayVersion;expected=$expected.version},
    @{field='InstallLocation';actual=$p.InstallLocation;expected=$expected.app},
    @{field='DisplayIcon';actual=$p.DisplayIcon;expected=$expected.executable},
    @{field='UninstallString';actual=$p.UninstallString;expected=$expected.uninstall},
    @{field='Shortcut.TargetPath';actual=$d.TargetPath;expected=$expected.executable},
    @{field='Shortcut.WorkingDirectory';actual=$d.WorkingDirectory;expected=$expected.app}
  )
  $mismatches=@($checks | Where-Object {$_.actual -ne $_.expected})
  if($mismatches.Count) {
    $diagnostic=@{mismatches=$mismatches;allFields=$checks;shortcutExists=(Test-Path -LiteralPath $expected.shortcut);targetExists=(Test-Path -LiteralPath $expected.executable);targetFullName=(Get-Item -LiteralPath $expected.executable).FullName;temp=[IO.Path]::GetTempPath();os=[Environment]::OSVersion.VersionString}
    throw ('Registration mismatch: '+($diagnostic | ConvertTo-Json -Compress -Depth 5))
  }
  Set-ItemProperty -LiteralPath $expected.key -Name DisplayVersion -Value 'old'
} finally {
  [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($d)
  [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($s)
}`]);assert.equal(inspect.code,0,inspect.output);
      const refresh=await run(path.join(app,'Uninstall Fluent Studio.exe'),['/refresh-registration','/silent','/test-root',directory,'/test-integrations']);assert.equal(refresh.code,0,refresh.output);
      const version=await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',`if((Get-ItemProperty -LiteralPath '${key}').DisplayVersion -ne '2.5.1'){throw 'Registration was not refreshed'}`]);assert.equal(version.code,0,version.output);assert.ok(fs.existsSync(path.join(directory,'StartMenu/Fluent Studio.lnk')));
      const association=await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',`$classes='${key}\\Classes';$extension=Get-Item -LiteralPath ($classes+'\\.fluentlayout');if($extension.GetValue('') -ne 'FluentStudio.Layout'){throw 'Layout extension missing'};$icon=(Get-Item -LiteralPath ($classes+'\\FluentStudio.Layout\\DefaultIcon')).GetValue('');if($icon -ne '"${path.join(app,'layout-file.ico')}",0'){throw 'Layout icon mismatch'};$command=(Get-Item -LiteralPath ($classes+'\\FluentStudio.Layout\\shell\\open\\command')).GetValue('');if($command -ne '"${path.join(app,'Fluent Studio.exe')}" "%1"'){throw 'Layout command quoting mismatch'};$configExtension=Get-Item -LiteralPath ($classes+'\\.fluentconfig');if($configExtension.GetValue('') -ne 'FluentStudio.Configuration'){throw 'Config extension missing'};$configIcon=(Get-Item -LiteralPath ($classes+'\\FluentStudio.Configuration\\DefaultIcon')).GetValue('');if($configIcon -ne '"${path.join(app,'config-package.ico')}",0'){throw 'Config icon mismatch'};$configCommand=(Get-Item -LiteralPath ($classes+'\\FluentStudio.Configuration\\shell\\open\\command')).GetValue('');if($configCommand -ne '"${path.join(app,'Fluent Studio.exe')}" "%1"'){throw 'Config command quoting mismatch'};$cameraExtension=Get-Item -LiteralPath ($classes+'\\.fluentcampath');if($cameraExtension.GetValue('') -ne 'FluentStudio.CameraPaths'){throw 'Camera path extension missing'};$cameraIcon=(Get-Item -LiteralPath ($classes+'\\FluentStudio.CameraPaths\\DefaultIcon')).GetValue('');if($cameraIcon -ne '"${path.join(app,'fluentcampath.ico')}",0'){throw 'Camera path icon mismatch'};$cameraCommand=(Get-Item -LiteralPath ($classes+'\\FluentStudio.CameraPaths\\shell\\open\\command')).GetValue('');if($cameraCommand -ne '"${path.join(app,'Fluent Studio.exe')}" "%1"'){throw 'Camera path command quoting mismatch'};Set-Item -LiteralPath ($classes+'\\.fluentlayout') -Value 'OtherApplication.Layout';Set-Item -LiteralPath ($classes+'\\.fluentconfig') -Value 'OtherApplication.Configuration';Set-Item -LiteralPath ($classes+'\\.fluentcampath') -Value 'OtherApplication.CameraPaths'`]);assert.equal(association.code,0,association.output);
      assert.equal((await run(path.join(app,'Uninstall Fluent Studio.exe'),['/refresh-registration','/silent','/test-root',directory,'/test-integrations'])).code,0);
      const preserved=await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',`$layout='${key}\\Classes\\.fluentlayout';$config='${key}\\Classes\\.fluentconfig';$camera='${key}\\Classes\\.fluentcampath';if((Get-Item -LiteralPath $layout).GetValue('') -ne 'OtherApplication.Layout'){throw 'Another layout default was overwritten'};if((Get-Item -LiteralPath $config).GetValue('') -ne 'OtherApplication.Configuration'){throw 'Another config default was overwritten'};if((Get-Item -LiteralPath $camera).GetValue('') -ne 'OtherApplication.CameraPaths'){throw 'Another camera path default was overwritten'};Set-Item -LiteralPath $layout -Value 'FluentStudio.Layout';Set-Item -LiteralPath $config -Value 'FluentStudio.Configuration';Set-Item -LiteralPath $camera -Value 'FluentStudio.CameraPaths'`]);assert.equal(preserved.code,0,preserved.output);
    });
    await t.test('uninstall removes only recorded program files and keeps unlisted files and profile data',async()=>{
      const unrelated=path.join(app,'user-note.txt');fs.writeFileSync(unrelated,'leave-user-file');
      const result=await run(path.join(app,'Uninstall Fluent Studio.exe'),['/silent','/test-root',directory,'/test-integrations']);assert.equal(result.code,0,result.output);
      for(let attempt=0;attempt<100&&(fs.existsSync(path.join(app,'Uninstall Fluent Studio.exe'))||fs.existsSync(path.join(directory,'Fluent Studio.lnk')));attempt++)await pause(100);
      assert.equal(fs.existsSync(path.join(app,'resources/app.asar')),false);assert.equal(fs.existsSync(path.join(app,'Uninstall Fluent Studio.exe')),false);assert.equal(fs.readFileSync(unrelated,'utf8'),'leave-user-file');assert.equal(fs.readFileSync(path.join(directory,'profile/account.bin'),'utf8'),'preserve-profile');assert.equal(fs.existsSync(path.join(directory,'Fluent Studio.lnk')),false);
      assert.equal(fs.existsSync(path.join(app,'config-package.ico')),false);
      const removed=await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',`if(Test-Path -LiteralPath 'HKCU:\\Software\\ShamiroCloud\\FluentStudioInstallerTests\\${path.basename(directory)}'){throw 'Test registration retained'}`]);assert.equal(removed.code,0,removed.output);
    });
    await t.test('the independent Replay package also builds and starts with the shared compatible bootstrap',async()=>{
      const replaySource=path.join(directory,'replay.zip'),replaySetup=path.join(directory,'ReplaySetup.exe'),replayLog=path.join(directory,'replay-startup.log');
      fs.writeFileSync(replaySource,zip({'Fluent Studio Replay.exe':'replay-fixture','resources/app.asar':'replay-protected-fixture'}));
      const built=await run(process.execPath,['scripts/build-installer.mjs','--channel','replay','--input',replaySource,'--output',replaySetup,'--version','2.5.1']);assert.equal(built.code,0,built.output);
      const started=await run(replaySetup,['/silent','/ui-smoke','/dir',path.join(directory,'replay-never-installed'),'/test-root',directory,'/log',replayLog]);assert.equal(started.code,0,started.output);assert.match(fs.readFileSync(replayLog,'utf8'),/\[ui-loaded\]/);assert.match(fs.readFileSync(replayLog,'utf8'),/\[ui-dependencies\] WPF-loaded=0/);assert.equal(fs.existsSync(path.join(directory,'replay-never-installed')),false);
    });
  }finally{
    if(processFixture){processFixture.kill();await pause(200);}
    await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',`$key='HKCU:\\Software\\ShamiroCloud\\FluentStudioInstallerTests\\${path.basename(directory)}';if(Test-Path -LiteralPath $key){Remove-Item -LiteralPath $key -Recurse -Force}`]);
    assert.equal(path.dirname(path.resolve(directory)),temporaryRoot);assert.ok(path.basename(directory).startsWith('fluent-installer-test-'));await fsp.rm(directory,{recursive:true,force:true,maxRetries:20,retryDelay:100});
  }
});
