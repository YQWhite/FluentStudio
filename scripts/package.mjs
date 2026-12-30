import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { smallModel } from '../server/whisper-small.mjs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { stageApplication } from './package-core.mjs';
import { prepareEasyTier } from './prepare-easytier.mjs';
import { prepareReplayFfmpeg } from './prepare-replay-ffmpeg.mjs';
import { buildUpdateLauncher } from './build-update-launcher.mjs';
import { prepareDiagnostics } from './prepare-diagnostics.mjs';
import { buildRecognizer } from './build-recognizer.mjs';
const require = createRequire(import.meta.url), root = path.resolve(import.meta.dirname, '..');
const args = new Set(process.argv.slice(2));
for (const arg of args) if (!['--replay', '--release-only', '--skip-build', '--stage-only', '--unpacked-only'].includes(arg)) throw new Error('Unsupported packaging option: ' + arg + '. Client publication is a separate operation.');
const replay = args.has('--replay'), variant = replay ? 'replay' : 'studio', productName = replay ? 'Fluent Studio Replay' : 'Fluent Studio';
const directory = path.join(root, 'build-open-source', args.has('--unpacked-only') ? variant + '-preview' : variant), stage = path.join(directory, 'app');
function run(command, commandArgs, cwd = root) { return new Promise((resolve, reject) => { const child = spawn(command, commandArgs, { cwd, windowsHide: true, stdio: 'inherit', env: { ...process.env, NO_PROXY: process.env.NO_PROXY || '127.0.0.1,localhost' } }); child.once('error', reject); child.once('exit', code => code === 0 ? resolve() : reject(new Error(path.basename(command) + ' failed (' + code + ')'))); }); }
if (!args.has('--skip-build')) {
  await run(process.execPath, [path.join(root, 'node_modules/typescript/bin/tsc'), '--noEmit']);
  await run(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'build']);
  await run(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'build', '--config', path.join(root, 'vite.lan.config.ts')]);
}
const relative = path.relative(path.join(root, 'build-open-source'), stage);
if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Invalid build directory');
if (fs.existsSync(stage)) fs.rmSync(stage, { recursive: true, force: true });
const publicFile = path.join(root, '.local/cloud-public-key.pem');
const result = stageApplication({ root, stage, replay, publicKey: fs.existsSync(publicFile) ? fs.readFileSync(publicFile, 'utf8') : '' });
fs.mkdirSync(directory, { recursive: true }); fs.writeFileSync(path.join(directory, 'package-report.json'), JSON.stringify(result, null, 2));
if (args.has('--stage-only')) { console.log(JSON.stringify(result)); process.exit(0); }
// Install only the native application's production dependency closure in the isolated stage.
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
await run(process.platform === 'win32' ? 'cmd.exe' : npm, process.platform === 'win32' ? ['/d', '/s', '/c', 'npm.cmd ci --omit=dev --ignore-scripts --no-audit --no-fund'] : ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], stage);
const native = path.join(directory, 'replay-native');
await run('dotnet', ['publish', path.join(root, 'native/ReplayWorker/ReplayWorker.csproj'), '-c', 'Release', '-r', 'win-x64', '--self-contained', 'true', '-p:IncludeNativeLibrariesForSelfExtract=true', '-p:EnableCompressionInSingleFile=true', '-o', native]);
const launcher = await buildUpdateLauncher({ directory: path.join(directory, 'update-launcher') });
fs.mkdirSync(path.join(stage, '.local'), { recursive: true }); fs.writeFileSync(path.join(stage, '.local/update-launcher.exe'), Buffer.from(launcher.base64, 'base64'));
const easyTier = await prepareEasyTier(path.join(directory, 'easytier'));
const extraResources = [{ from: native, to: 'replay', filter: ['Fluent.ReplayWorker.exe'] }, { from: easyTier, to: 'easytier' }];
if (replay) extraResources.push({ from: await prepareReplayFfmpeg(path.join(directory, 'ffmpeg')), to: 'replay' });
else {
  extraResources.push({ from: buildRecognizer(), to: 'voice-recognizer', filter: ['Fluent.Recognizer.exe'] });
  if (process.env.FLUENT_WHISPER_SMALL_FILE) {
    const from = path.resolve(process.env.FLUENT_WHISPER_SMALL_FILE);
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(from)) hash.update(chunk);
    if (hash.digest('hex') !== smallModel.sha) throw new Error('Invalid Whisper Small model');
    extraResources.push({ from, to: 'voice-recognizer/' + smallModel.filename });
  }
  extraResources.push({ from: path.join(root, 'vendor/whisper.cpp'), to: 'voice-recognizer', filter: ['LICENSE', 'LICENSE-Whisper.txt', 'NOTICE.md'] });
  const assets = path.join(root, 'observer-assets');
  for (const file of ['data/cinematics.json', 'data/datasets/default_pro_dataset.json', 'models/checkpoints/fluent_kill_transformer.json', 'models/checkpoints/fluent_kill_transformer.pt', 'models/checkpoints/yuzi_dual_112_192.json']) fs.accessSync(path.join(assets, file));
  extraResources.push({ from: assets, to: 'observer-assets', filter: ['data/cinematics.json', 'data/datasets/default_pro_dataset.json', 'models/checkpoints/fluent_kill_transformer.json', 'models/checkpoints/fluent_kill_transformer.pt', 'models/checkpoints/yuzi_dual_112_192.json', 'hlae/*.cfg', 'hlae/*.mjs', '**/LICENSE*', '**/NOTICE*'] });
  for (const name of ['demoparser2', 'demoparser2-win32-x64-msvc']) extraResources.push({ from: path.join(root, 'node_modules/@laihoe', name), to: 'observer-assets/node_modules/@laihoe/' + name });
  const present = await prepareDiagnostics(root);
  extraResources.push({ from: present, to: 'diagnostics', filter: ['PresentMon.exe', '*LICENSE*'] });
}
const { build, Platform, Arch } = await import('electron-builder');
await build({ projectDir: stage, targets: Platform.WINDOWS.createTarget(['dir'], Arch.x64), config: { appId: replay ? 'studio.fluent.observer.replay' : 'studio.fluent.observer.online', productName,
  electronVersion: require('electron/package.json').version, electronDist: path.join(root, 'node_modules/electron/dist'), directories: { app: stage, output: path.join(directory, 'package') }, npmRebuild: false, asar: true,
  files: ['package.json', 'dist/**', 'electron/**', 'server/**', 'shared/**', 'public/**', 'scripts/update-helper.ps1', '.local/update-launcher.exe', 'client/config.json', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'THIRD_PARTY_LICENSES.txt'], extraResources,
  win: { target: 'dir', icon: path.join(root, 'public/icon.ico'), signExecutable: false } } });
const unpacked = path.join(directory, 'package/win-unpacked');
if (!replay) {
  const speech = path.join(unpacked, 'resources', 'voice-recognizer');
  fs.accessSync(path.join(speech, 'Fluent.Recognizer.exe'));
  if (process.env.FLUENT_WHISPER_SMALL_FILE) fs.accessSync(path.join(speech, smallModel.filename));
}
for (const file of ['layout-file.ico', 'config-package.ico', 'fluentcampath.ico']) fs.copyFileSync(path.join(root, 'public', file), path.join(unpacked, file));
if (args.has('--unpacked-only')) { console.log(unpacked); process.exit(0); }
const pkg = JSON.parse(fs.readFileSync(path.join(stage, 'package.json'))), releases = path.join(directory, 'releases'); fs.mkdirSync(releases, { recursive: true });
const basename = (replay ? 'Fluent-Studio-Replay-' : 'Fluent-Studio-') + pkg.version + '-open-source-win32-x64';
const candidate = path.join(directory, 'candidate-' + process.pid + '-' + Date.now()); fs.mkdirSync(candidate);
await run(process.execPath, [path.join(root, 'scripts/create-update-package.mjs'), '--client', unpacked, '--output', path.join(candidate, basename + '.zip'), '--channel', replay ? 'replay' : 'lts']);
await run(process.execPath, [path.join(root, 'scripts/build-installer.mjs'), '--input', path.join(candidate, basename + '.zip'), '--output', path.join(candidate, basename + '-Setup.exe'), '--version', pkg.version, '--channel', replay ? 'replay' : 'lts']);
for (const extension of ['.zip', '.zip.json', '-Setup.exe', '-Setup.exe.json']) fs.renameSync(path.join(candidate, basename + extension), path.join(releases, basename + extension));
console.log(JSON.stringify({ ...result, unpacked, installer: path.join(releases, basename + '-Setup.exe'), published: false }));
