import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { defaults, validateSettings } from '../shared/model.mjs';
import { captureLayout } from '../shared/layout-library.mjs';
import { validateTournament, validateTournaments } from '../shared/tournaments.mjs';

const root = path.resolve(import.meta.dirname, '..'), MiB = 1024 ** 2;
const [mode, modulePath, dataDir] = process.argv.slice(2);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const summary = samples => {
  const sorted = [...samples].sort((a, b) => a - b);
  return { samples: sorted.length, min: sorted[0] ?? 0, median: sorted[Math.floor(sorted.length / 2)] ?? 0, p95: sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * .95) - 1)] ?? 0, max: sorted.at(-1) ?? 0 };
};
function subtract(after, before) {
  return Object.fromEntries(Object.entries(after || {}).map(([key, value]) => [key, typeof value === 'number' ? value - (before?.[key] || 0) : subtract(value, before?.[key])]));
}
function largeTournaments() {
  const players = Array.from({ length: 128 }, (_, index) => ({ steamId: '76561198000000' + String(index).padStart(3, '0'), name: 'P'.repeat(90), team: index % 2 ? 'A' : 'B', kills: 12, deaths: 5, assists: 2, damage: 3000, adr: 120 }));
  const sample = validateTournament({ id: 'benchmark-cup', matches: [{ id: 'sample', mapResults: [{ id: 'map-one', map: 'de_mirage', scoreA: 13, scoreB: 7, players }] }] });
  const map = sample.matches[0].mapResults[0], count = Math.floor((7.75 * MiB - 8192) / Buffer.byteLength(JSON.stringify(map)));
  const matches = Array.from({ length: Math.ceil(count / 30) }, (_, index) => ({ id: 'match-' + index, scoreA: 1, scoreB: 0, mapResults: Array.from({ length: Math.min(30, count - index * 30) }, (_, offset) => ({ ...map, id: 'map-' + offset })) }));
  const result = validateTournaments({ version: 1, items: [{ id: 'benchmark-cup', name: 'Benchmark tournament', matches }] });
  const size = Buffer.byteLength(JSON.stringify(result)); assert.ok(size > 7.5 * MiB && size < 8 * MiB, size);
  return result;
}
async function serve() {
  const api = await import(pathToFileURL(modulePath).href), counters = { notifications: 0, syncSettingsWrites: 0, syncWriteMs: 0, syncSettingsRenames: 0, syncRenameMs: 0 };
  const originalWrite = fs.writeFileSync, originalRename = fs.renameSync, settingsPath = path.join(dataDir, 'settings.json');
  fs.writeFileSync = function (filename, ...args) {
    if (typeof filename !== 'string' || !filename.startsWith(settingsPath + '.') || !filename.endsWith('.tmp')) return originalWrite.call(this, filename, ...args);
    const started = performance.now(); counters.syncSettingsWrites++;
    try { return originalWrite.call(this, filename, ...args); } finally { counters.syncWriteMs += performance.now() - started; }
  };
  fs.renameSync = function (from, to, ...args) {
    if (path.resolve(to) !== settingsPath) return originalRename.call(this, from, to, ...args);
    const started = performance.now(); counters.syncSettingsRenames++;
    try { return originalRename.call(this, from, to, ...args); } finally { counters.syncRenameMs += performance.now() - started; }
  };
  const service = await api.startServer({ port: 0, dataDir, distDir: path.join(dataDir, 'dist'), onConfigurationChanged: () => counters.notifications++ });
  let delays = [], last = performance.now(), validationBefore, countersBefore, sequenceBefore;
  const diagnostics = () => service.readConfigurationDiagnostics?.() || api.readBenchmarkValidationDiagnostics?.() || {};
  const heartbeat = setInterval(() => { const now = performance.now(); delays.push(Math.max(0, now - last - 5)); last = now; }, 5);
  service.setDiagnosticsActive(true);
  process.on('message', async message => {
    try {
      if (message.type === 'reset') {
        delays = []; last = performance.now(); validationBefore = diagnostics(); countersBefore = { ...counters }; sequenceBefore = service.readDiagnostics().sequence;
        process.send({ type: 'reset' });
      } else if (message.type === 'finish') {
        clearInterval(heartbeat);
        const result = { counters: subtract(counters, countersBefore), validation: subtract(diagnostics(), validationBefore), processedGsiPackets: service.readDiagnostics().sequence - sequenceBefore, serverHeartbeatDelayMs: summary(delays), persistedSettingsBytes: fs.statSync(settingsPath).size };
        await service.close(); fs.writeFileSync = originalWrite; fs.renameSync = originalRename;
        process.send({ type: 'result', result }, () => process.exit(0));
      }
    } catch (error) { process.send({ type: 'error', error: error.stack }); process.exit(1); }
  });
  process.send({ type: 'ready', port: service.port, token: fs.readFileSync(path.join(dataDir, 'gsi-token'), 'utf8') });
}
function message(child, type) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { dispose(); reject(new Error(`Settings benchmark timed out awaiting ${type}`)); }, 60000);
    const dispose = () => { clearTimeout(timeout); child.off('message', receive); child.off('exit', exited); };
    const receive = value => { if (value.type === type || value.type === 'error') { dispose(); value.type === 'error' ? reject(new Error(value.error)) : resolve(value); } };
    const exited = code => { dispose(); reject(new Error(`Settings benchmark exited ${code} awaiting ${type}`)); };
    child.on('message', receive); child.on('exit', exited);
  });
}
async function measure(module, directory) {
  const child = spawn(process.execPath, [import.meta.filename, '--server', module, directory], { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let output = ''; child.stdout.on('data', data => output += data); child.stderr.on('data', data => output += data);
  let timer;
  try {
    const ready = await message(child, 'ready'), base = `http://127.0.0.1:${ready.port}`;
    const request = async (route, body, method = 'POST') => {
      const started = performance.now(), response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      await response.arrayBuffer(); assert.equal(response.status, 200, route); return performance.now() - started;
    };
    const gsi = { auth: { token: ready.token }, provider: { name: 'Counter-Strike', timestamp: 1 }, map: { name: 'de_mirage', phase: 'warmup', round: 0, team_ct: { score: 0 }, team_t: { score: 0 } }, round: { phase: 'freezetime' }, allplayers: {} };
    for (let index = 0; index < 10; index++) gsi.allplayers['76561198000000' + String(index).padStart(3, '0')] = { name: 'Player ' + index, team: index < 5 ? 'CT' : 'T', state: { health: 100, armor: 100, money: 800 }, match_stats: { kills: 0, deaths: 0, assists: 0 }, position: '0, 0, 0' };
    await request('/gsi', gsi); await request('/api/settings', { broadcast: { title: 'Warmup' } }, 'PATCH');
    const reset = message(child, 'reset'); child.send({ type: 'reset' }); await reset;
    const save = [], gsiLatency = [], pending = new Set(), failures = [];
    timer = setInterval(() => {
      const flight = request('/gsi', gsi).then(value => gsiLatency.push(value), error => failures.push(error)).finally(() => pending.delete(flight)); pending.add(flight);
    }, 20);
    const started = performance.now();
    for (let index = 0; index < 12; index++) { save.push(await request('/api/settings', { broadcast: { title: 'Benchmark title ' + index } }, 'PATCH')); await pause(25); }
    await pause(100); clearInterval(timer); timer = null; await Promise.all(pending); if (failures.length) throw failures[0];
    const elapsedMs = performance.now() - started, finished = message(child, 'result'); child.send({ type: 'finish' }); const { result } = await finished;
    assert.equal(result.counters.notifications, 12); assert.equal(result.counters.syncSettingsWrites, 12); assert.equal(result.counters.syncSettingsRenames, 12); assert.equal(result.processedGsiPackets, gsiLatency.length);
    return { elapsedMs, saveHttpLatencyMs: summary(save), gsiHttpLatencyMs: summary(gsiLatency), ...result };
  } catch (error) { throw new Error(error.message + '\n' + output, { cause: error }); }
  finally { clearInterval(timer); if (child.exitCode === null) child.kill(); }
}
async function main() {
  const parent = path.resolve(os.tmpdir()), directory = fs.mkdtempSync(path.join(parent, 'fluent-settings-benchmark-'));
  const baseline = path.join(root, 'server', `.baseline-${crypto.randomUUID()}.mjs`), baselineInput = path.join(root, '.local/review-settings-baseline.txt');
  const results = [];
  try {
    const saved = fs.readFileSync(baselineInput, 'utf8');
    assert.ok(saved.includes('  validateSettings,\n') || saved.includes('  validateSettings,\r\n'));
    const instrumented = saved.replace('  validateSettings,', '  validateSettings as benchmarkBaseValidateSettings,') + `\nconst benchmarkValidationDiagnostics={passes:0,sections:{}};\nfunction validateSettings(value){benchmarkValidationDiagnostics.passes++;return benchmarkBaseValidateSettings(value,{onValidate:key=>{benchmarkValidationDiagnostics.sections[key]=(benchmarkValidationDiagnostics.sections[key]||0)+1;}});}\nexport function readBenchmarkValidationDiagnostics(){return structuredClone(benchmarkValidationDiagnostics);}\n`;
    fs.writeFileSync(baseline, instrumented, { flag: 'wx' });
    const large = largeTournaments();
    for (const count of [1, 30]) for (const size of ['empty', 'near-8-MiB']) {
      const settings = structuredClone(defaults); settings.schemaVersion = 2; settings.mapScoreSync = false;
      settings.layoutLibrary = { version: 2, activeId: 'layout-benchmark-0', items: Array.from({ length: count }, (_, index) => ({ id: 'layout-benchmark-' + index, name: 'Benchmark ' + index, createdAt: 1, updatedAt: 1, configuration: captureLayout(settings) })) };
      settings.tournaments = size === 'empty' ? { version: 1, items: [] } : large; validateSettings(settings);
      const source = JSON.stringify(settings), tournamentBytes = Buffer.byteLength(JSON.stringify(settings.tournaments));
      for (const [revision, module] of [['baseline', baseline], ['current', path.join(root, 'server/index.mjs')]]) {
        const target = path.join(directory, `${count}-${size}-${revision}`); fs.mkdirSync(target); fs.writeFileSync(path.join(target, 'settings.json'), source);
        const measured = await measure(module, target); results.push({ revision, layouts: count, tournamentFixture: size, tournamentBytes, initialSettingsBytes: Buffer.byteLength(source), ...measured });
        process.stderr.write(`${count} layouts/${size}/${revision}: save p95 ${measured.saveHttpLatencyMs.p95.toFixed(1)} ms, GSI p95 ${measured.gsiHttpLatencyMs.p95.toFixed(1)} ms, max heartbeat ${measured.serverHeartbeatDelayMs.max.toFixed(1)} ms, validation passes ${measured.validation.passes}\n`);
      }
    }
    process.stdout.write(JSON.stringify({ measuredAt: new Date().toISOString(), node: process.version, platform: process.platform, arch: process.arch, baseline: '.local/review-settings-baseline.txt', baselineSha256: crypto.createHash('sha256').update(fs.readFileSync(baselineInput)).digest('hex'), notes: ['Independent parent HTTP driver sends GSI every 20 ms while each child server commits 12 small title patches.', 'Each before/after pair begins with identical settings bytes; 1 and 30 layouts are crossed with empty and near-8-MiB canonical tournament collections.', 'One warmup save and GSI packet precede the measured counters.', 'Baseline imports current sibling modules and adds a diagnostic-only validateSettings wrapper; no trusted context is passed.', 'Save latency includes HTTP body parsing, validation, capture, synchronous JSON serialization/write/rename, notification and full response consumption.', 'Synchronous disk persistence remains in both implementations. Local single-run samples are not general performance guarantees.'], results }, null, 2) + '\n');
  } finally {
    if (path.dirname(baseline) !== path.join(root, 'server') || !/^\.baseline-[a-f0-9-]+\.mjs$/.test(path.basename(baseline))) throw new Error('Unsafe settings baseline cleanup');
    await fsp.rm(baseline, { force: true });
    if (path.dirname(directory) !== parent || !path.basename(directory).startsWith('fluent-settings-benchmark-')) throw new Error('Unsafe settings fixture cleanup');
    await fsp.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}
if (mode === '--server') await serve(); else await main();
