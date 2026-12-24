import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { clientVersion } from './client-version.mjs';
const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const args = process.argv.slice(2);
const options = Object.fromEntries(Array.from({ length: Math.floor(args.length / 2) }, (_, index) => args.slice(index * 2, index * 2 + 2)));
const channel = options['--channel'] || 'lts';
if (args.length % 2 || Object.keys(options).some(name => !['--client', '--channel', '--output'].includes(name)) || !['lts', 'replay'].includes(channel))
  throw new Error('Usage: create-update-package.mjs [--client <protected directory>] [--channel lts|replay] [--output <archive>]');
const replay = channel === 'replay';
pkg.version = clientVersion(root, channel);
const productName = replay ? 'Fluent Studio Replay' : 'Fluent Studio';
const client = options['--client'] ? path.resolve(options['--client']) : replay ? path.join(root, 'build-replay/package/win-unpacked') : path.resolve(root, '..', '客户端');
const asar = await import('@electron/asar');
const info = JSON.parse(asar.extractFile(path.join(client, 'resources/app.asar'), 'package.json').toString());
if (info.version !== pkg.version || info.productName !== productName) throw new Error('Protected client does not match the channel or source version. Build first.');
const output = options['--output'] ? path.resolve(options['--output']) : path.join(root, replay ? 'build-replay/releases' : 'build-online/releases', `${productName.replaceAll(' ', '-')}-${pkg.version}-win32-x64.zip`);
// 等 PowerShell 关闭归档并成功退出，再检查 ZIP 根目录结构并计算发布摘要。
await new Promise((resolve, reject) => {
  const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(root,'scripts/create-update-package.ps1'), '-ClientDirectory',client,'-Destination',output,'-ExeName',productName + '.exe'], { windowsHide: true, stdio:'inherit' });
  child.once('error',reject); child.once('exit',code => code === 0 ? resolve() : reject(new Error(`Package creation failed (${code})`)));
});
const zip = await require('unzipper').Open.file(output);
if (!zip.files.some(file => file.path === productName + '.exe') || !zip.files.some(file => file.path === 'resources/app.asar')) throw new Error('Release must have a flat client root');
const hash = crypto.createHash('sha256');
for await (const chunk of fs.createReadStream(output)) hash.update(chunk);
const metadata = { version:pkg.version,channel,platform:'win32',arch:'x64',packageFormat:'zip',size:fs.statSync(output).size,sha256:hash.digest('hex'),file:path.basename(output) };
fs.writeFileSync(output + '.json', JSON.stringify(metadata,null,2)+'\n');
console.log(JSON.stringify(metadata));
