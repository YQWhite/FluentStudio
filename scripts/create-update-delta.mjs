import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { clientVersion } from './client-version.mjs';
const require = createRequire(import.meta.url);
const { readUpdateZip, materializeDelta, compareVersions, extractUpdateZip, extractInstallerPayload, DELTA_INDEX, DELTA_BLOCK_SIZE, MAX_DELTA_PATCH } = require('../electron/updater.cjs');
const root = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2), options = {};
if (args.length % 2) throw new Error('Delta options require values');
for (let index = 0; index < args.length; index += 2) {
  const name = args[index];
  if (!['--from','--channel','--base','--target','--output'].includes(name) || Object.hasOwn(options,name) || !args[index+1] || args[index+1].startsWith('--')) throw new Error('Invalid delta option: ' + name);
  options[name] = args[index+1];
}
const channel = options['--channel'] || 'lts';
const replay = channel === 'replay';
const releases = path.join(root, 'build-open-source', replay ? 'replay/releases' : 'studio/releases');
const legacyReleases = path.join(root, replay ? 'build-replay/releases' : 'build-online/releases');
const product = replay ? 'Fluent-Studio-Replay' : 'Fluent-Studio';
const exeName = product.replaceAll('-', ' ') + '.exe';
const installer = version => path.join(legacyReleases, `${product}-${version}-win32-x64-Setup.exe`);
const version = clientVersion(root, channel);
const from = options['--from'];
if (!['lts','replay'].includes(channel) || !from || compareVersions(version,from) <= 0) throw new Error('Usage: create-update-delta.mjs --from <version> [--channel lts|replay] [--base setup.exe] [--target setup.exe] [--output delta.zip]');
const filename = options['--output'] ? path.resolve(options['--output']) : path.join(releases, `${product}-${from}-to-${version}-win32-x64-Delta.zip`);
// 摘要和可选的复制共用一次流读取。传入的输出句柄由本函数关闭，读写失败时也会释放。
async function digest(input, output) {
  const sha256 = crypto.createHash('sha256');
  let size = 0;
  try {
    for await (const chunk of input) {
      size += chunk.length;
      sha256.update(chunk);
      if (output) await output.writeFile(chunk);
    }
  } finally { await output?.close(); }
  return { size, sha256: sha256.digest('hex') };
}
function resolveInstaller(value, explicit) {
  if (explicit) return path.resolve(explicit);
  const packaged = path.join(releases, `${product}-${value}-open-source-win32-x64-Setup.exe`);
  return fs.existsSync(packaged) ? packaged : installer(value);
}
const setup = resolveInstaller(version, options['--target']);
const baseline = resolveInstaller(from, options['--base']);
const setupInfo = await fsp.stat(setup);
const temp = await fsp.mkdtemp(path.join(os.tmpdir(), 'fluent-delta-'));
try {
  const payload = path.join(temp, 'payload'), base = path.join(temp, 'base');
  const targetZip = path.join(temp, 'target.zip'), baseZip = path.join(temp, 'base.zip');
  // Use the actual Setup payloads, including versioned uninstall files and manifests.
  await Promise.all([extractInstallerPayload(setup, targetZip), extractInstallerPayload(baseline, baseZip)]);
  await fsp.mkdir(payload);
  const previous = new Map((await readUpdateZip(baseZip)).entries.filter(({entry}) => entry.type === 'File').map(({entry,relative}) => [relative,entry]));
  const entries = (await readUpdateZip(targetZip)).entries.filter(({entry}) => entry.type === 'File');
  const files = [];
  for (const { entry, relative } of entries) {
    if (relative.toLowerCase() === DELTA_INDEX) throw new Error('Reserved delta manifest filename');
    const value = await digest(entry.stream()), old = previous.get(relative);
    const changed = !old || old.uncompressedSize !== value.size || (await digest(old.stream())).sha256 !== value.sha256;
    let blocks;
    if (changed) {
      const output = path.join(payload, ...relative.split('/'));
      await fsp.mkdir(path.dirname(output), { recursive: true });
      // Reuse matching blocks of large same-size binaries (the Electron EXE
      // changes only in the version/ASAR-integrity resources on most releases).
      if (old?.uncompressedSize === value.size && value.size >= 4 * 1024 * 1024 && value.size <= 320 * 1024 * 1024) {
        const before = await old.buffer(), after = await entry.buffer();
        const slices = [], indices = [];
        let bytes = 0;
        for (let offset = 0; offset < after.length; offset += DELTA_BLOCK_SIZE) {
          const end = Math.min(offset + DELTA_BLOCK_SIZE, after.length);
          const block = after.subarray(offset, end);
          if (!block.equals(before.subarray(offset, end))) {
            bytes += block.length;
            if (bytes > MAX_DELTA_PATCH || bytes > after.length / 2) break;
            slices.push(block);
            indices.push(offset / DELTA_BLOCK_SIZE);
          }
        }
        if (indices.length && bytes <= MAX_DELTA_PATCH && bytes <= after.length / 2) {
          await fsp.writeFile(output, Buffer.concat(slices, bytes), { flag: 'wx' });
          blocks = indices;
        }
      }
      if (!blocks) {
        const written = await digest(entry.stream(), await fsp.open(output, 'wx'));
        if (written.sha256 !== value.sha256) throw new Error('ZIP changed while reading');
      }
    }
    files.push({ path: relative, ...value, changed, ...(blocks && { blocks }) });
  }
  await fsp.writeFile(path.join(payload, DELTA_INDEX), JSON.stringify({ schema: 1, from, version, files }), { flag: 'wx' });
  const tempZip = path.join(temp, 'delta.zip');
  await new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(root,'scripts/zip-update-delta.ps1'),payload,tempZip], { windowsHide:true, stdio:'inherit' });
    child.once('error',reject); child.once('exit',code=>code===0?resolve():reject(new Error(`Delta ZIP creation failed (${code})`)));
  });
  await extractUpdateZip(baseZip, base, { exeName });
  await materializeDelta(tempZip, base, path.join(temp, 'verified'), { from, version, exeName });
  const size = (await fsp.stat(tempZip)).size;
  if (size >= setupInfo.size) throw new Error('Delta is not smaller than the full installer; publish without this base.');
  await fsp.mkdir(path.dirname(filename), { recursive:true });
  await fsp.copyFile(tempZip, filename, fs.constants.COPYFILE_EXCL);
  const integrity = await digest(fs.createReadStream(filename));
  const [baseIntegrity,targetIntegrity] = await Promise.all([digest(fs.createReadStream(baseline)),digest(fs.createReadStream(setup))]);
  const report = { from, version, channel, changed: files.filter(file => file.changed).length, total: files.length, ...integrity, baseSha256:baseIntegrity.sha256, targetSha256:targetIntegrity.sha256, fullSize: setupInfo.size, filename, reconstructed: true };
  await fsp.writeFile(filename + '.json', JSON.stringify(report,null,2) + '\n');
  console.log(JSON.stringify(report));
} finally { await fsp.rm(temp, { recursive: true, force: true }); }
