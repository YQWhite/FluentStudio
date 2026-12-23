import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { clientVersion } from './client-version.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2), option = name => { const at = args.indexOf(name); return at < 0 ? null : args[at + 1]; };
const channel = option('--channel') || 'all';
assert.ok(['all', 'lts', 'replay'].includes(channel));
assert.equal(process.platform, 'win32', 'The native installer startup smoke requires Windows');
const output = path.resolve(option('--output') || path.join(root, 'test-results/installer-startup'));
fs.mkdirSync(output, { recursive: true });
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-installer-test-release-'));
const sha256 = async filename => { const hash = crypto.createHash('sha256'); for await (const bytes of fs.createReadStream(filename)) hash.update(bytes); return hash.digest('hex'); };
function start(filename, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(filename, args, { windowsHide: true, stdio: 'ignore' });
    const timer = setTimeout(() => { child.kill(); reject(new Error('Installer startup smoke timed out')); }, 20000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => { clearTimeout(timer); resolve(code); });
  });
}
try {
  for (const variant of channel === 'all' ? ['lts', 'replay'] : [channel]) {
    const version = clientVersion(root, variant), product = variant === 'replay' ? 'Fluent-Studio-Replay' : 'Fluent-Studio';
    const filename = path.join(root, variant === 'replay' ? 'build-replay' : 'build-online', 'releases', `${product}-${version}-win32-x64-Setup.exe`);
    const metadata = JSON.parse(fs.readFileSync(filename + '.json', 'utf8'));
    assert.equal(metadata.version, version); assert.equal(metadata.size, fs.statSync(filename).size); assert.equal(metadata.sha256, await sha256(filename));
    const log = path.join(directory, variant + '-startup.log'), target = path.join(directory, variant + '-never-installed');
    const code = await start(filename, ['/silent', '/ui-smoke', '/dir', target, '/test-root', directory, '/log', log]);
    const detail = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : 'No startup log was created';
    fs.writeFileSync(path.join(output, `${variant}-${version}-startup.log`), detail);
    assert.equal(code, 0, detail);
    assert.match(detail, /\[window-handle-created\]/); assert.match(detail, /\[ui-loaded\]/); assert.match(detail, /\[render-mode\] NativeControls/);
    assert.match(detail, /\[accessibility-probe\] native-controls-ready/); assert.match(detail, /\[ui-dependencies\] WPF-loaded=0/);
    assert.equal(fs.existsSync(target), false, 'Startup smoke must never install application files');
    console.log(JSON.stringify({ ok: true, channel: variant, version, nativeControls: true, wpfLoaded: false, accessibilityChecked: true, windowCreated: true, installedFiles: false }));
  }
} finally {
  assert.equal(path.dirname(directory), path.resolve(os.tmpdir())); assert.ok(path.basename(directory).startsWith('fluent-installer-test-release-'));
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
