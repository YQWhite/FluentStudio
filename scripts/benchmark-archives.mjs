import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { defaults, validateSettings } from '../shared/model.mjs';
import { captureLayout } from '../shared/layout-library.mjs';

const root = path.resolve(import.meta.dirname, '..'), MiB = 1024 * 1024;
const [mode, revision, format, inputDirectory, baselineDirectory] = process.argv.slice(2);
const box = (type, body) => { const bytes = Buffer.alloc(8 + body.length); bytes.writeUInt32BE(bytes.length); bytes.write(type, 4); body.copy(bytes, 8); return bytes; };
function sourceFile(filename, size, index, random) {
  const handler = Buffer.alloc(12); handler.write('soun', 8);
  const prefix = Buffer.concat([box('ftyp', Buffer.from('M4A \0\0\0\0')), box('moov', box('trak', box('mdia', box('hdlr', handler))))]);
  const media = Buffer.alloc(8); media.writeUInt32BE(size - prefix.length); media.write('mdat', 4);
  fs.writeFileSync(filename, Buffer.concat([prefix, media])); fs.truncateSync(filename, size);
  const fd = fs.openSync(filename, 'r+');
  try { if (random) fs.writeSync(fd, random, 0, size - prefix.length - 8, prefix.length + 8); fs.writeSync(fd, Buffer.from([index]), 0, 1, size - 1); }
  finally { fs.closeSync(fd); }
}
async function child() {
  const directory = revision === 'baseline' ? baselineDirectory : root;
  const api = await import(pathToFileURL(path.join(directory, `server/${format === 'layout' ? 'layout' : 'config'}-package.mjs`)).href);
  const settings = structuredClone(defaults); settings.teams.A.logo = ''; settings.teams.B.logo = '';
  const names = fs.readdirSync(inputDirectory), references = names.map(name => '/uploads/' + name);
  settings.futureExtension = { assets: references };
  const totalBytes = names.reduce((sum, name) => sum + fs.statSync(path.join(inputDirectory, name)).size, 0);
  const rssBefore = process.memoryUsage().rss, cpuBefore = process.cpuUsage();
  let last = performance.now(), maxDelay = 0, samples = 0;
  const heartbeat = setInterval(() => { const now = performance.now(); maxDelay = Math.max(maxDelay, now - last - 5); last = now; samples++; }, 5);
  const started = performance.now();
  const output = format === 'layout'
    ? await api.exportLayoutPackage({ layouts: [{ id: 'layout-benchmark', name: 'Benchmark', configuration: captureLayout(settings) }], readAsset: reference => revision === 'baseline' ? fsp.readFile(path.join(inputDirectory, path.basename(reference))) : { filename: path.join(inputDirectory, path.basename(reference)) }, fileOutput: true })
    : await api.exportConfigurationPackage({ settings, uploadDir: inputDirectory, validateConfiguration: validateSettings, fileOutput: true });
  const elapsedMs = performance.now() - started, cpu = process.cpuUsage(cpuBefore);
  await new Promise(resolve => setTimeout(resolve, 15)); clearInterval(heartbeat);
  const result = { revision, format, inputBytes: totalBytes, archiveBytes: Buffer.isBuffer(output) ? output.length : output.size, elapsedMs, throughputMiBPerSecond: totalBytes / MiB / (elapsedMs / 1000), cpuMs: (cpu.user + cpu.system) / 1000, maxMainThreadDelayMs: Math.max(0, maxDelay), heartbeatSamples: samples, rssBeforeBytes: rssBefore, peakRssBytes: process.resourceUsage().maxRSS * 1024, outputMode: Buffer.isBuffer(output) ? 'buffer' : 'temporary-file' };
  if (!Buffer.isBuffer(output)) await output.dispose();
  process.stdout.write(JSON.stringify(result) + '\n');
}
async function runChild(args) {
  return new Promise((resolve, reject) => {
    const processChild = spawn(process.execPath, [import.meta.filename, '--child', ...args], { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    processChild.stdout.on('data', data => stdout += data); processChild.stderr.on('data', data => stderr += data);
    processChild.once('error', reject); processChild.once('exit', code => code === 0 ? resolve(JSON.parse(stdout)) : reject(new Error(stderr || stdout || `Benchmark exited ${code}`)));
  });
}
async function main() {
  const parent = path.join(root, '.local'); fs.mkdirSync(parent, { recursive: true });
  const directory = fs.mkdtempSync(path.join(parent, 'archive-benchmark-')), baseline = path.join(directory, 'baseline'), results = [];
  try {
    fs.mkdirSync(path.join(baseline, 'server'), { recursive: true });
    fs.cpSync(path.join(root, 'shared'), path.join(baseline, 'shared'), { recursive: true });
    for (const name of ['config-package.mjs', 'layout-package.mjs', 'audio-upload.mjs']) fs.writeFileSync(path.join(baseline, 'server', name), execFileSync('git', ['show', `a50ef53:server/${name}`], { cwd: root, maxBuffer: 10 * MiB }));
    for (const spec of [{ name: 'small', count: 2, size: MiB }, { name: 'near-expanded-limit', count: 8, layout: 31.75 * MiB, configuration: 63 * MiB }, { name: 'incompressible', count: 4, size: 16 * MiB, random: true }]) {
      for (const format of ['layout', 'configuration']) {
        const input = path.join(directory, `${spec.name}-${format}`); fs.mkdirSync(input);
        const size = spec.size || spec[format], random = spec.random ? crypto.randomBytes(size) : null;
        for (let index = 0; index < spec.count; index++) sourceFile(path.join(input, `${index}.m4a`), size, index, random);
        for (const revision of ['baseline', 'current']) {
          const measured = await runChild([revision, format, input, baseline]);
          results.push({ workload: spec.name, ...measured });
          process.stderr.write(`${spec.name}/${format}/${revision}: ${measured.elapsedMs.toFixed(1)} ms, delay ${measured.maxMainThreadDelayMs.toFixed(1)} ms, peak RSS ${(measured.peakRssBytes / MiB).toFixed(1)} MiB\n`);
        }
      }
    }
    process.stdout.write(JSON.stringify({ baseline: 'a50ef53', measuredAt: new Date().toISOString(), platform: process.platform, arch: process.arch, node: process.version, notes: ['One fresh process per measurement; identical synthetic accepted media files for each before/after pair.', 'Main-thread delay is a 5 ms heartbeat; peak RSS is OS high-water RSS including workers.', 'Baseline returns Buffer; current uses the temporary-file output used by streaming HTTP exports.', 'These are local single-run measurements, not hardware-independent performance guarantees.'], results }, null, 2) + '\n');
  } finally {
    if (path.dirname(directory) !== parent || !path.basename(directory).startsWith('archive-benchmark-')) throw new Error('Unsafe archive benchmark cleanup');
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}
if (mode === '--child') await child(); else await main();
