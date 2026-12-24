import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { build } from 'esbuild';

const require = createRequire(import.meta.url), root = path.resolve(import.meta.dirname, '..');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-archive-bytecode-'));
async function electron(args) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
    const child = spawn(require('electron'), args, { cwd: directory, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', data => output += data); child.stderr.on('data', data => output += data);
    const timeout = setTimeout(() => { child.kill(); reject(new Error('Archive bytecode probe timed out: ' + output)); }, 30000);
    child.once('error', error => { clearTimeout(timeout); reject(error); });
    child.once('exit', (code, signal) => { clearTimeout(timeout); code === 0 ? resolve(output) : reject(new Error(`Archive bytecode failed ${code ?? signal}: ${output}`)); });
  });
}
try {
  const worker = await build({ absWorkingDir: root, entryPoints: ['server/archive-worker.mjs'], bundle: true, write: false, platform: 'node', format: 'cjs', target: 'node24', minify: true, legalComments: 'none' });
  const source = path.join(directory, 'archive.cjs'), binary = path.join(directory, 'archive.jsc');
  await build({ stdin: { contents: "export * from './server/layout-package.mjs';export * from './server/config-package.mjs';export {defaults,validateSettings} from './shared/model.mjs';export {captureLayout} from './shared/layout-library.mjs';", resolveDir: root }, outfile: source, bundle: true, platform: 'node', format: 'cjs', target: 'node24', minify: true, sourcemap: false, legalComments: 'none', define: { __FLUENT_ARCHIVE_WORKER__: JSON.stringify(worker.outputFiles[0].text) }, external: ['original-fs'], alias: { 'css-tree': require.resolve('css-tree') } });
  await electron([path.join(root, 'scripts/compile-main.cjs'), source, binary]); fs.unlinkSync(source);
  const harness = String.raw`
const {app}=require('electron'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
app.disableHardwareAcceleration();app.whenReady().then(async()=>{
  require(BYTENODE);const {exportLayoutPackage,importLayoutPackage,exportConfigurationPackage,importConfigurationPackage,defaults,validateSettings,captureLayout}=require('./archive.jsc');
  const uploadDir=path.join(__dirname,'source');fs.mkdirSync(uploadDir);const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1kAAAAASUVORK5CYII=','base64'),filename=path.join(uploadDir,'fixture.png');fs.writeFileSync(filename,image);
  const settings=structuredClone(defaults);settings.teams.A.logo='';settings.teams.B.logo='';settings.teams.A.logo='/uploads/fixture.png';validateSettings(settings);
  const output=await exportLayoutPackage({layouts:[{id:'layout-bytecode',name:'Bytecode',configuration:captureLayout(settings)}],readAsset:()=>({filename}),fileOutput:true,temporaryDirectory:__dirname});
  const layoutBytes=fs.readFileSync(output.path),restored=path.join(__dirname,'layout-restored'),[layout]=await importLayoutPackage(layoutBytes,{uploadDir:restored,validateConfiguration:validateSettings});assert.equal(fs.readdirSync(restored).length,1);assert.match(layout.configuration.teams.A.logo,/^\/uploads\/[a-f0-9]{64}\.png$/);await output.dispose();assert.equal(fs.existsSync(output.path),false);
  const full=await exportConfigurationPackage({settings,uploadDir,validateConfiguration:validateSettings,fileOutput:true,temporaryDirectory:__dirname}),bytes=fs.readFileSync(full.path),dataDir=path.join(__dirname,'full-restored');fs.mkdirSync(dataDir);let applied;
  await importConfigurationPackage(bytes,{uploadDir:path.join(dataDir,'uploads'),dataDir,validateConfiguration:validateSettings,readSettings:()=>settings,applySettings:value=>{applied=value;}});assert.equal(applied.teams.A.logo,'/uploads/fixture.png');assert.deepEqual(fs.readFileSync(path.join(dataDir,'uploads/fixture.png')),image);await full.dispose();
  const controller=new AbortController();await assert.rejects(exportLayoutPackage({layouts:[{id:'layout-cancel',name:'Cancel',configuration:captureLayout(settings)}],readAsset:()=>{controller.abort();return{filename};},fileOutput:true,signal:controller.signal,temporaryDirectory:__dirname}),{name:'AbortError'});
  assert.equal(fs.readdirSync(__dirname).filter(name=>name.startsWith('.fluent-archive-')).length,0);
  process.stdout.write(JSON.stringify({ok:true,electron:process.versions.electron,bytecodeBytes:fs.statSync(path.join(__dirname,'archive.jsc')).size,embeddedWorker:true,sourceRemoved:true,layoutRoundtrip:true,configurationRoundtrip:true,cancelCleanup:true})+'\n');app.quit();
}).catch(error=>{process.stderr.write(error.stack+'\n');app.exit(1);});`;
  fs.writeFileSync(path.join(directory, 'harness.cjs'), harness.replace('BYTENODE', JSON.stringify(require.resolve('bytenode'))));
  process.stdout.write(await electron([path.join(directory, 'harness.cjs')]));
} finally {
  if (path.dirname(directory) !== os.tmpdir() || !path.basename(directory).startsWith('fluent-archive-bytecode-')) throw new Error('Unsafe archive bytecode cleanup');
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
