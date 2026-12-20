// No BrowserWindow is created: this verifies the actual Electron V8 bytecode
// runtime can validate and extract an updater ZIP, including bundled promises.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { build } from "esbuild";
import { buildUpdateLauncher } from './build-update-launcher.mjs';
const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = fs.mkdtempSync(
  path.join(os.tmpdir(), "fluent-updater-bytecode-"),
);
function zip(files) {
  const locals = [],
    records = [];
  let offset = 0;
  function crc32(data) {
    let crc = -1;
    for (const byte of data) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++)
        crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    return (crc ^ -1) >>> 0;
  }
  for (const [filename, contents] of Object.entries(files)) {
    const name = Buffer.from(filename),
      data = Buffer.from(contents),
      crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(0x314, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(0x800, 8);
    record.writeUInt32LE(crc, 16);
    record.writeUInt32LE(data.length, 20);
    record.writeUInt32LE(data.length, 24);
    record.writeUInt16LE(name.length, 28);
    record.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    record.writeUInt32LE(offset, 42);
    locals.push(local, name, data);
    records.push(record, name);
    offset += local.length + name.length + data.length;
  }
  const table = Buffer.concat(records),
    end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(table.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, table, end]);
}
function run(args) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    delete env.NODE_EXTRA_CA_CERTS;
    const child = spawn(require("electron"), args, {
      cwd: directory,
      env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (data) => {
      output += data;
    });
    child.stderr.on("data", (data) => {
      output += data;
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Electron bytecode probe timed out: " + output));
    }, 20000);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve(output);
      else
        reject(
          new Error(
            `Electron bytecode probe failed ${code ?? signal}: ${output}`,
          ),
        );
    });
  });
}
try {
  const launcher = await buildUpdateLauncher({directory});
  const source = path.join(directory, "updater.cjs"),
    binary = path.join(directory, "updater.jsc");
  await build({
    absWorkingDir: root,
    entryPoints: ["electron/updater.cjs"],
    outfile: source,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node24",
    minify: true,
    sourcemap: false,
    legalComments: "none",
    external: ["electron", "original-fs"],
    define: {
      __FLUENT_UPDATE_LAUNCHER__: JSON.stringify(launcher.base64),
      __FLUENT_UPDATE_HELPER__: JSON.stringify(
        fs.readFileSync(path.join(root, "scripts/update-helper.ps1"), "utf8"),
      ),
    },
  });
  await run([path.join(root, "scripts/compile-main.cjs"), source, binary]);
  fs.unlinkSync(source);
  const healthSource = path.join(directory,'HealthClient.cs'), healthExe = path.join(directory,'HealthClient.exe');
  fs.writeFileSync(healthSource, `using System;using System.IO;using System.Text;using System.Diagnostics;using System.Threading;using System.Collections.Generic;using System.Runtime.InteropServices;using System.Web.Script.Serialization;class HealthClient{[StructLayout(LayoutKind.Sequential)]struct STARTUPINFO{public int cb;public IntPtr lpReserved,lpDesktop,lpTitle;public int dwX,dwY,dwXSize,dwYSize,dwXCountChars,dwYCountChars,dwFillAttribute,dwFlags;public short wShowWindow,cbReserved2;public IntPtr lpReserved2,hStdInput,hStdOutput,hStdError;}[DllImport("kernel32.dll",EntryPoint="GetStartupInfoW")]static extern void GetStartupInfo(out STARTUPINFO info);[STAThread]static void Main(string[]args){int at=Array.IndexOf(args,"--fluent-update-plan");if(at<0)return;var json=new JavaScriptSerializer();var plan=json.Deserialize<Dictionary<string,object>>(File.ReadAllText(args[at+1],Encoding.UTF8));STARTUPINFO info;GetStartupInfo(out info);File.WriteAllText(Path.Combine(Convert.ToString(plan["transactionDir"]),"application-show.json"),json.Serialize(new{flags=info.dwFlags,show=info.wShowWindow,windowCreated=false}),new UTF8Encoding(false));File.WriteAllText(Path.Combine(Convert.ToString(plan["transactionDir"]),"health.json"),json.Serialize(new{token=plan["token"],version=plan["version"],pid=Process.GetCurrentProcess().Id}),new UTF8Encoding(false));Thread.Sleep(600);}}`);
  const framework=path.join(process.env.WINDIR || 'C:\\Windows','Microsoft.NET/Framework64/v4.0.30319');
  await new Promise((resolve,reject)=>{const child=spawn(path.join(framework,'csc.exe'),['/nologo','/target:winexe','/out:'+healthExe,'/reference:'+path.join(framework,'System.Web.Extensions.dll'),healthSource],{windowsHide:true,stdio:['ignore','pipe','pipe']});let output='';child.stdout.on('data',data=>output+=data);child.stderr.on('data',data=>output+=data);child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(new Error(output)));});
  const archive = zip({
    "Fluent Studio.exe": "fake executable from signed bytecode test",
    "resources/app.asar": "fake protected application bytes",
  });
  fs.writeFileSync(path.join(directory, "update.zip"), archive);
  const stub = Buffer.alloc(256), footer = Buffer.alloc(80);
  stub.write('MZ'); footer.write('FLUENT_STUDIO_SETUP_V1', 'ascii');
  footer.writeBigUInt64LE(BigInt(stub.length), 32); footer.writeBigUInt64LE(BigInt(archive.length), 40);
  crypto.createHash('sha256').update(archive).digest().copy(footer, 48);
  const installer = Buffer.concat([stub, archive, footer]);
  fs.writeFileSync(path.join(directory, 'setup.exe'), installer);
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const payload = {
    version: "2.5.1",
    channel: "lts",
    platform: "win32",
    arch: "x64",
    url: "https://fluentapi.shamirocloud.cn/v1/client/releases/download?version=2.5.1",
    sha256: crypto.createHash("sha256").update(installer).digest("hex"),
    size: installer.length,
    publishedAt: Date.now() - 1000,
    notes: "Isolated bytecode fixture",
    packageFormat: "installer",
  };
  fs.writeFileSync(
    path.join(directory, "fixture.json"),
    JSON.stringify({
      envelope: {
        payload,
        signature: crypto
          .sign(null, Buffer.from(JSON.stringify(payload)), privateKey)
          .toString("base64"),
      },
      publicKey: publicKey.export({ type: "spki", format: "pem" }),
      healthExePath: healthExe,
    }),
  );
  const harness = path.join(directory, "harness.cjs");
  const harnessSource = String.raw`
const {app}=require('electron');
const fs=require('original-fs'),path=require('node:path'),assert=require('node:assert/strict');
app.disableHardwareAcceleration();
app.whenReady().then(async()=>{
  require(BYTENODE_PATH);
  const native=require('./updater.jsc'),fixture=require('./fixture.json');
  const options={apiUrl:'https://fluentapi.shamirocloud.cn',publicKey:fixture.publicKey,currentVersion:'2.5.0'};
  assert.equal(native.validateReleaseEnvelope(fixture.envelope,options).version,'2.5.1');
  await native.extractInstallerPayload(path.join(__dirname,'setup.exe'),path.join(__dirname,'decoded.zip'));
  await native.extractUpdateZip(path.join(__dirname,'decoded.zip'),path.join(__dirname,'staged'));
  assert.equal(fs.readFileSync(path.join(__dirname,'staged/resources/app.asar'),'utf8'),'fake protected application bytes');
  const release=fixture.envelope.payload;
  let directFetches=0;
  const fetchImpl=async url=>{
    const parsed=new URL(url);
    if(parsed.pathname.endsWith('/latest'))return Response.json(fixture.envelope);
    if(parsed.pathname.endsWith('/download-link'))return Response.json({version:release.version,size:release.size,sha256:release.sha256,filename:'Setup.exe',expiresAt:Date.now()+300000,url:'https://cn-nb2.rains3.com/fluentstudio/releases/lts/win32/x64/'+release.version+'/'+release.sha256+'.exe?fixture=yes'});
    assert.equal(parsed.hostname,'cn-nb2.rains3.com');directFetches++;return new Response(fs.readFileSync(path.join(__dirname,'setup.exe')));
  };
  const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\ufeff/,''));
  const transactions=()=>fs.readdirSync(__dirname).filter(name=>/^\.fluent-update-[a-f0-9]{32}$/.test(name)).map(name=>path.join(__dirname,name));
  const first=native.createUpdater({...options,appDir:path.join(__dirname,'staged'),dataDir:__dirname,fetchImpl,prepareToQuit:async()=>{throw new Error('PROBE_HANDSHAKE_COMPLETE')}});
  await first.check();assert.equal(first.getState().phase,'available');await first.install();
  if(first.getState().error!=='PROBE_HANDSHAKE_COMPLETE'){
    for(const folder of transactions())for(const name of ['helper-launch.log','helper-launch-diagnostic.json'])if(fs.existsSync(path.join(folder,name)))process.stderr.write(name+': '+fs.readFileSync(path.join(folder,name),'utf8')+'\n');
  }
  assert.equal(first.getState().error,'PROBE_HANDSHAKE_COMPLETE');
  const cancelled=transactions()[0];assert.ok(fs.existsSync(path.join(cancelled,'helper-ready.json')));
  const until=Date.now()+5000;while(!fs.existsSync(path.join(cancelled,'result.json'))){if(Date.now()>until)throw new Error('Helper did not cancel');await new Promise(resolve=>setTimeout(resolve,80));}
  assert.equal(read(path.join(cancelled,'result.json')).status,'cancelled');first.close();
  const appDir=path.join(__dirname,'lifecycle-app');fs.mkdirSync(appDir);fs.writeFileSync(path.join(appDir,'old-marker.txt'),'previous version');
  const next=native.createUpdater({...options,appDir,dataDir:__dirname,fetchImpl,prepareToQuit:async()=>{
    const folder=transactions().find(folder=>read(path.join(folder,'plan.json')).appDir===appDir),planFile=path.join(folder,'plan.json'),plan=read(planFile);
    fs.copyFileSync(fixture.healthExePath,path.join(plan.stageDir,'Fluent Studio.exe'));
    fs.writeFileSync(path.join(__dirname,'lifecycle-transaction.json'),JSON.stringify({folder,appDir}));
  },quit:()=>{assert.equal(directFetches,2);process.stdout.write(JSON.stringify({ok:true,electron:process.versions.electron,bytecodeBytes:fs.statSync(path.join(__dirname,'updater.jsc')).size,signatureVerified:true,installerExtracted:true,zipExtracted:true,directS3Download:true,defaultHelperSpawnHandshake:true,parentElectronExiting:true})+'\n');app.exit(0)}});
  await next.check();await next.install();assert.equal(next.getState().phase,'installing',next.getState().error);await new Promise(()=>{});
}).catch(error=>{process.stderr.write(error.stack+'\n');app.exit(1)});
`;
  fs.writeFileSync(harness,harnessSource.replace('BYTENODE_PATH',JSON.stringify(require.resolve('bytenode'))));
  process.stdout.write(await run([harness]));
  const lifecycle=JSON.parse(fs.readFileSync(path.join(directory,'lifecycle-transaction.json'),'utf8'));
  const deadline=Date.now()+12000;
  while(!fs.existsSync(path.join(lifecycle.folder,'result.json'))){if(Date.now()>deadline)throw new Error('Helper did not survive the parent Electron exit');await new Promise(resolve=>setTimeout(resolve,80));}
  const report=JSON.parse(fs.readFileSync(path.join(lifecycle.folder,'result.json'),'utf8').replace(/^\ufeff/,''));
  if(report.status!=='installed')throw new Error('Native helper lifecycle failed: '+JSON.stringify(report));
  if(!fs.existsSync(path.join(lifecycle.folder,'old-app/old-marker.txt'))||!fs.existsSync(path.join(lifecycle.appDir,'resources/app.asar')))throw new Error('Native replacement did not complete');
  const applicationShow=JSON.parse(fs.readFileSync(path.join(lifecycle.folder,'application-show.json'),'utf8'));
  if(applicationShow.show!==1 || !(applicationShow.flags&1) || applicationShow.windowCreated)throw new Error('Replacement startup was not normal: '+JSON.stringify(applicationShow));
  await new Promise(resolve=>setTimeout(resolve,800));
  process.stdout.write(JSON.stringify({ok:true,defaultHelperSurvivedParentExit:true,realFilesystemSwap:true,newProcessHealthAcknowledged:true,previousVersionBackedUp:true,applicationShowNormal:true,testWindowCreated:false})+'\n');

} finally {
  if (
    path.dirname(directory) !== os.tmpdir() ||
    !path.basename(directory).startsWith("fluent-updater-bytecode-")
  )
    throw new Error("Unexpected bytecode probe directory");
  // result.json 已写入时，Windows 仍可能短暂占用辅助进程或新启动程序的文件。
  // 等待系统释放句柄后再清理；持续失败仍让构建报错。
  await fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
