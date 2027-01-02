import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import * as asar from '@electron/asar';
const root = path.resolve(import.meta.dirname, '..'), replay = process.argv.includes('--replay'), variant = replay ? 'replay' : 'studio';
const directory = path.join(root, 'build-open-source', variant), unpacked = path.join(directory, 'package/win-unpacked'), archive = path.join(unpacked, 'resources/app.asar');
if (!replay) {
  process.argv.push('--verify');
  await import('./package-studio.mjs');
  process.exit(0);
}
const files = asar.listPackage(archive).map(file => file.replaceAll('\\', '/'));
function extract(filename) {
  let current = path.normalize(filename); const seen = new Set();
  for (;;) {
    assert.ok(!seen.has(current), 'ASAR file links must not form a cycle'); seen.add(current);
    const info = asar.statFile(archive, current, false);
    if (!info.link) return asar.extractFile(archive, current);
    current = path.normalize(info.link);
  }
}
for (const file of ['/dist/index.html', '/dist/lan-console/index.html', '/electron/main.cjs', '/server/index.mjs', '/server/archive-worker.mjs', '/shared/native-i18n.cjs', '/THIRD_PARTY_LICENSES.txt', '/.local/update-launcher.exe']) assert.ok(files.includes(file), file);
assert.equal(files.some(file => /\.jsc$|\/ui\.enc$|bytecode-loader|client\/bootstrap/.test(file)), false);
const pkg = JSON.parse(asar.extractFile(archive, 'package.json').toString());
assert.equal(extract('client/release-notes.txt').toString(), fs.readFileSync(path.join(root, 'docs', `UPDATE-${replay ? 'REPLAY-' : ''}${pkg.version}.txt`), 'utf8').trim());
assert.ok(!fs.existsSync(path.join(unpacked, 'resources/voice-recognizer/ggml-small-q5_1.bin')));
assert.equal(pkg.productName, replay ? 'Fluent Studio Replay' : 'Fluent Studio'); assert.equal(pkg.license, 'MIT');
assert.ok(!pkg.dependencies.bytenode && !pkg.dependencies['javascript-obfuscator']);
const main = asar.extractFile(archive, 'electron/main.cjs').toString(), bridge = asar.extractFile(archive, 'server/account-bridge.cjs').toString();
assert.ok(main.includes('frame: false')); assert.ok(main.includes('createAccountBridge')); assert.ok(!main.includes('main.jsc'));
assert.ok(!bridge.includes('/v1/usage/')); assert.ok(!bridge.includes('/v1/desktop/startup'));
assert.equal(asar.extractFile(archive, '.local/update-launcher.exe').subarray(0, 2).toString(), 'MZ');
for (const locale of ['zh-CN','zh-TW','en-US','ja-JP','ko-KR','ru-RU']) { const catalog = JSON.parse(extract('public/locales/' + locale + '.json').toString()); assert.equal(catalog.locale, locale); assert.ok(Object.keys(catalog.messages).length > 5000); }
for (const file of ['resources/replay/Fluent.ReplayWorker.exe', 'resources/easytier/easytier-core.exe']) assert.ok(fs.existsSync(path.join(unpacked, file)), file);
if (replay) for (const file of ['ffmpeg.exe','ffprobe.exe']) assert.ok(fs.existsSync(path.join(unpacked, 'resources/replay', file)), file);
else for (const file of ['resources/diagnostics/PresentMon.exe', 'resources/observer-assets/data/cinematics.json', 'resources/observer-assets/models/checkpoints/fluent_kill_transformer.pt']) assert.ok(fs.existsSync(path.join(unpacked, file)), file);
const releases = path.join(directory, 'releases'), installer = (replay ? 'Fluent-Studio-Replay-' : 'Fluent-Studio-') + pkg.version + '-open-source-win32-x64-Setup.exe';
assert.ok(installer); const installerPath = path.join(releases, installer), metadata = JSON.parse(fs.readFileSync(installerPath + '.json'));
const hash = crypto.createHash('sha256'); for await (const chunk of fs.createReadStream(installerPath)) hash.update(chunk);
assert.equal(hash.digest('hex'), metadata.sha256); assert.equal(fs.statSync(installerPath).size, metadata.size);
const report = { passed: true, variant, productName: pkg.productName, version: pkg.version, files: files.length, encryptedUI: false, bytecode: false, installer: installerPath, sha256: metadata.sha256, size: metadata.size, published: false };
fs.writeFileSync(path.join(directory, 'verification.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report));
