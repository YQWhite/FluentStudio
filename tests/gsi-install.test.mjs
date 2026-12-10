import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { gsiConfig } from '../server/index.mjs';
const { CFG_FILENAME, OBSERVER_CFG_FILENAME, OBSERVER_SCRIPT_FILENAME, parseVdf, extractLibraryPaths, collectWindowsHints, createGsiInstaller } = createRequire(import.meta.url)('../electron/gsi-install.cjs');
const win = path.win32;
const replayConfig = 'gamestate_integration_fluent_replay.cfg';
const cinematic = 'cinematic.cfg', bootstrap = 'fluent_broadcast.cfg', script = 'fluent_events.mjs';
const cinematicSha256 = '8a345265545d00747088163612f0c07dc2d2364f90ed4ba1c7cb9a1a6f0f16c4';
const cfgPath = (root, filename) => win.join(root, 'game/csgo/cfg', filename);
const token = '1234567890abcdef1234567890abcdef1234567890abcdef';
const config = (port = 43199, value = token) => gsiConfig(port, value);
const fail = (code, filename) => Object.assign(new Error(`${code}: ${filename}`), { code });

// 模拟 Windows 路径、链接和写入错误，测试安装时不接触真实的 Steam 目录。
function memoryFs() {
  const entries = new Map(), links = new Map(), denied = new Set(), readDenied = new Set(), writes = [], reads = [];
  const normalize = (value) => win.normalize(value).replace(/\\+$/, (tail) => /^[A-Za-z]:\\+$/.test(value) ? '\\' : '');
  const key = (value) => normalize(value).toLowerCase();
  function resolved(value) {
    let result = normalize(value);
    for (let pass = 0; pass < 8; pass++) {
      let changed = false;
      for (const [source, target] of links) {
        if (key(result) === source || key(result).startsWith(source + '\\')) { result = target + result.slice(source.length); changed = true; break; }
      }
      if (!changed) return result;
    }
    throw fail('ELOOP', value);
  }
  function ensureDirectory(value) {
    const filename = normalize(value); if (entries.has(key(filename))) return;
    const parent = win.dirname(filename); if (parent !== filename) ensureDirectory(parent);
    entries.set(key(filename), { filename, kind: 'directory' });
  }
  function put(value, content) { ensureDirectory(win.dirname(value)); entries.set(key(value), { filename: normalize(value), kind: 'file', content: Buffer.from(content) }); }
  function info(value, follow = true) {
    const filename = follow ? resolved(value) : normalize(value); const entry = entries.get(key(filename));
    if (!entry) throw fail('ENOENT', value);
    return { size: entry.content ? Buffer.byteLength(entry.content) : 0, isFile: () => entry.kind === 'file', isDirectory: () => entry.kind === 'directory', isSymbolicLink: () => entry.kind === 'link' };
  }
  function writable(value) {
    const normalized = key(value);
    for (const item of denied) if (normalized === item || normalized.startsWith(item + '\\')) throw fail('EACCES', value);
  }
  const api = {
    async stat(value) { reads.push(['stat', value]); return info(value); },
    async lstat(value) { reads.push(['lstat', value]); return info(value, false); },
    async realpath(value) { const result = resolved(value); if (!entries.has(key(result))) throw fail('ENOENT', value); return entries.get(key(result)).filename; },
    async readFile(value, encoding) { reads.push(['read', value]); if (readDenied.has(key(value))) throw fail('EACCES', value); const entry = entries.get(key(resolved(value))); if (entry?.kind !== 'file') throw fail('ENOENT', value); return encoding ? entry.content.toString(encoding) : Buffer.from(entry.content); },
    async access(value) { info(value); writable(value); },
    async mkdir(value) { writable(value); writes.push(['mkdir', value]); ensureDirectory(value); },
    async writeFile(value, content, options) { writable(value); if (options?.flag === 'wx' && entries.has(key(value))) throw fail('EEXIST', value); writes.push(['write', value]); put(value, content); },
    async open(value, flag) { await api.writeFile(value, '', { flag }); return { writeFile: async (bytes) => put(value, bytes), close: async () => {} }; },
    async rename(source, target) { writable(target); if (api.failRename) throw fail('EACCES', target); const entry = entries.get(key(source)); if (!entry) throw fail('ENOENT', source); writes.push(['rename', source, target]); entries.delete(key(source)); put(target, api.corruptAfterRename ? 'tampered-config' : entry.content); },
    async unlink(value) { writes.push(['unlink', value]); if (!entries.delete(key(value))) throw fail('ENOENT', value); },
  };
  return {
    api, entries, links, writes, reads, put, directory: ensureDirectory,
    denyWrite(value) { denied.add(key(value)); }, denyRead(value) { readDenied.add(key(value)); },
    symlink(value, target) { ensureDirectory(win.dirname(value)); entries.set(key(value), { filename: normalize(value), kind: 'link' }); links.set(key(value), normalize(target)); },
    read(value) { return entries.get(key(resolved(value)))?.content?.toString(); },
    bytes(value) { return entries.get(key(resolved(value)))?.content; },
    remove(value) { for (const entry of [...entries.keys()]) if (entry === key(value) || entry.startsWith(key(value) + '\\')) entries.delete(entry); },
    paths() { return [...entries.values()].map((entry) => entry.filename); },
  };
}
function game(fs, root, { executable = true, cfg = true, legacy = false } = {}) {
  if (legacy) { fs.put(win.join(root, 'csgo', 'gameinfo.txt'), 'legacy Source1'); fs.put(win.join(root, 'csgo.exe'), 'legacy'); return; }
  fs.directory(win.join(root, 'game', 'csgo'));
  if (executable) fs.put(win.join(root, 'game', 'bin', 'win64', 'cs2.exe'), 'Source2 CS2');
  else fs.put(win.join(root, 'game', 'csgo', 'gameinfo.gi'), '"GameInfo" { "game" "Counter-Strike 2" }');
  if (cfg) fs.directory(win.join(root, 'game', 'csgo', 'cfg'));
}
function manifest(fs, library, folder) { fs.put(win.join(library, 'steamapps', 'appmanifest_730.acf'), `"AppState" { "appid" "730" "installdir" "${folder}" }`); }
const standardGame = (library) => win.join(library, 'steamapps', 'common', 'Counter-Strike Global Offensive');
// 将目录发现和文件操作接到测试替身，保留实际安装器的判断。
function installer(fs, hints = { steamRoots: [], driveRoots: [], gameDirectories: [], supported: true }, overrides = {}) {
  return createGsiInstaller({ fs: fs.api, pathApi: win, getConfigContent: () => config(), getBroadcastFiles: async () => ({}), discoverHints: async () => hints, now: () => 1777777777777, ...overrides });
}

test('Valve KeyValues parser handles comments, escaped and literal paths, case, duplicate keys and malformed input', () => {
  const parsed = parseVdf(String.raw`﻿ // ignored root comment
    "libraryfolders" {
      "0" "C:\\Program Files (x86)\\Steam"
      "1" { "path" "D:\\SteamLibrary" "label" "a \"quoted\" library" "apps" { "730" "1" } }
      /* block */ "2" { "path" "E:\new\tools" }
      "uri" "http://127.0.0.1:43199/gsi"
    }`);
  assert.deepEqual(extractLibraryPaths(parsed), ['C:\\Program Files (x86)\\Steam', 'D:\\SteamLibrary', 'E:\\new\\tools'].map((value) => value.replaceAll('\\\\', '\\')));
  assert.equal(parsed.libraryfolders['1'].label, 'a "quoted" library');
  assert.equal(parsed.libraryfolders.uri, 'http://127.0.0.1:43199/gsi');
  assert.equal(Object.getPrototypeOf(parseVdf('"__proto__" "safe"')), null);
  assert.deepEqual(parseVdf('"path" "one" "path" "two"').path, ['one', 'two']);
  for (const invalid of ['"root" { "key" "value"', '"key"', '"unterminated', '/* missing', '"root" }']) assert.throws(() => parseVdf(invalid));
});

test('Windows hint collection reads loaded user registry keys/processes without recursive disk or profile scans', async () => {
  let script;
  const hints = await collectWindowsHints({ platform: 'win32', env: { 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramFiles: 'C:\\Program Files', SystemDrive: 'C:' }, runPowerShell: async (input) => {
    script = input; return JSON.stringify({ steamRoots: [{ path: 'H:\\OtherUserSteam', source: 'loaded SID registry' }], gameDirectories: [{ path: 'D:\\CS2\\game\\bin\\win64\\cs2.exe', source: 'process' }], driveRoots: ['C:\\', 'D:\\'] });
  } });
  assert.ok(hints.steamRoots.some((item) => item.path.includes('OtherUserSteam')));
  assert.ok(hints.steamRoots.some((item) => item.path === 'C:\\Program Files (x86)\\Steam'));
  assert.match(script, /HKEY_CURRENT_USER/); assert.match(script, /WOW6432Node/); assert.match(script, /HKEY_USERS/); assert.match(script, /Get-Process -Name steam,cs2/);
  assert.doesNotMatch(script, /-Recurse|NTUSER\.DAT|LoadHive|Set-Item|Start-Process/);
  const fallback = await collectWindowsHints({ platform: 'win32', env: { SystemDrive: 'Q:' }, runPowerShell: async () => { throw new Error('access denied'); } });
  assert.equal(fallback.driveRoots[0], 'Q:\\'); assert.equal(fallback.issues.length, 1);
  assert.equal((await collectWindowsHints({ platform: 'linux' })).supported, false);
});

test('discovery follows multiple accounts and recursive Steam libraries, respects manifest installdir, ignores offline and legacy games', async () => {
  const fs = memoryFs(), first = 'C:\\Program Files (x86)\\Steam', other = 'H:\\其他账号\\Steam', extra = 'E:\\CustomLibrary', recursive = 'F:\\RecursiveLibrary';
  game(fs, standardGame(first), { executable: false }); game(fs, standardGame(other));
  const custom = win.join(extra, 'steamapps', 'common', 'CS2 比赛安装'); game(fs, custom); manifest(fs, extra, 'CS2 比赛安装');
  game(fs, standardGame(recursive), { executable: false });
  fs.put(win.join(first, 'steamapps/libraryfolders.vdf'), String.raw`"libraryfolders" { "0" { "path" "C:\\Program Files (x86)\\Steam" } "1" { "path" "E:\\CustomLibrary" } "2" { "path" "Z:\\OfflineLibrary" } }`);
  fs.put(win.join(extra, 'config/libraryfolders.vdf'), String.raw`"LibraryFolders" { "1" "F:\\RecursiveLibrary" "TimeNextStatsReport" "1234" }`);
  game(fs, standardGame('D:\\SteamLibrary'), { legacy: true });
  const scan = await installer(fs, { steamRoots: [{ path: first, source: 'HKCU Steam' }, { path: first.toUpperCase() + '\\steam.exe', source: 'Steam process' }, { path: other, source: 'Loaded other user SID' }], driveRoots: ['C:\\', 'D:\\'], supported: true }).scan();
  assert.equal(scan.candidates.length, 4);
  assert.ok(scan.candidates.some((item) => item.installDir === custom));
  assert.ok(scan.candidates.some((item) => item.installDir === standardGame(recursive)));
  assert.ok(scan.candidates.some((item) => item.installDir === standardGame(other)));
  assert.equal(scan.candidates.some((item) => item.installDir.startsWith('D:') || item.installDir.startsWith('Z:')), false);
  assert.ok(scan.candidates.every((item) => item.status === 'missing' && item.writable));
  assert.equal(scan.promptRequired, true); assert.equal(fs.writes.length, 0, 'Discovery cannot write to game folders');
});

test('CS2 process path and secondary partition conventional library are discovered without directory enumeration', async () => {
  const fs = memoryFs(), processGame = 'J:\\移动游戏\\CS2', driveGame = standardGame('R:\\SteamLibrary');
  game(fs, processGame); game(fs, driveGame);
  const state = await installer(fs, { steamRoots: [], driveRoots: ['R:\\'], gameDirectories: [{ path: win.join(processGame, 'game/bin/win64/cs2.exe'), source: 'CS2 process' }], supported: true }).scan();
  assert.equal(state.candidates.length, 2); assert.equal(fs.api.readdir, undefined);
});

test('the running CS2 copy is selected ahead of another correctly configured installation', async () => {
  const fs = memoryFs(), oldRoot = standardGame('D:\\SteamLibrary'), activeRoot = 'E:\\Match CS2';
  game(fs, oldRoot); game(fs, activeRoot);
  const setup = installer(fs);
  await setup.install({ candidateId: (await setup.scan({ directory: oldRoot })).selectedId });
  fs.writes.length = 0;
  const service = installer(fs, { steamRoots: ['D:\\SteamLibrary'], gameDirectories: [win.join(activeRoot, 'game/bin/win64/cs2.exe')], supported: true });
  const scan = await service.scan(); assert.equal(scan.candidates.length, 2);
  assert.equal(scan.candidates.find((item) => item.id === scan.selectedId).installDir, activeRoot);
  assert.equal(scan.status, 'missing'); assert.equal(scan.promptRequired, true); assert.equal(fs.writes.length, 0);
});

test('manual cfg folder selection resolves the validated game and install atomically uses current actual GSI token and port', async () => {
  const fs = memoryFs(), root = 'L:\\Custom CS2'; game(fs, root, { cfg: false });
  const otherConfig = win.join(root, 'game/csgo/cfg/gamestate_integration_otherapp.cfg'); fs.put(otherConfig, 'UNCHANGED_OTHER_APP');
  const service = installer(fs);
  const selected = await service.scan({ directory: win.join(root, 'game/csgo/cfg') });
  assert.equal(selected.candidates.length, 1); assert.equal(selected.status, 'missing'); assert.equal(fs.writes.length, 0);
  const installed = await service.install({ candidateId: selected.selectedId });
  assert.equal(installed.installed, true); assert.equal(installed.changed, true); assert.equal(installed.restartRequired, true); assert.equal(installed.backupPath, null);
  assert.equal(installed.scan.promptRequired, false); assert.equal(installed.candidate.status, 'installed');
  assert.equal(fs.read(installed.candidate.filePath), config()); assert.equal(fs.read(otherConfig), 'UNCHANGED_OTHER_APP');
  assert.ok(fs.writes.some(([operation, , target]) => operation === 'rename' && target === installed.candidate.filePath));
  const writtenFiles = fs.writes.filter(([operation]) => ['write', 'rename'].includes(operation)).flatMap(([, ...paths]) => paths);
  assert.ok(writtenFiles.every((filename) => win.dirname(filename) === installed.candidate.cfgDir
    && (win.basename(filename).startsWith('.fluent-gsi-') || [CFG_FILENAME, cinematic, script, bootstrap].includes(win.basename(filename)))));
  assert.equal(JSON.stringify(installed).includes(token), false, 'Native scan/install results never disclose the GSI token');
  const writes = fs.writes.length; const unchanged = await service.install({ candidateId: installed.candidate.id });
  assert.equal(unchanged.changed, false); assert.equal(unchanged.restartRequired, false); assert.equal(fs.writes.length, writes);
});

test('stale URI, token, missing data, or malformed Fluent config is backed up before replacement; other configs stay untouched', async () => {
  for (const old of [config(3199), config(43199, 'abcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdef'), config().replace('"allplayers_position" "1"', '"allplayers_position" "0"'), 'corrupt-config']) {
    const fs = memoryFs(), root = standardGame('D:\\SteamLibrary'); game(fs, root);
    const filename = win.join(root, 'game/csgo/cfg', CFG_FILENAME); fs.put(filename, old);
    const other = win.join(root, 'game/csgo/cfg/gamestate_integration_obs.cfg'); fs.put(other, 'other-app');
    const service = installer(fs, { steamRoots: ['D:\\SteamLibrary'], supported: true });
    const state = await service.scan(); assert.equal(state.status, 'stale');
    const result = await service.install({ candidateId: state.selectedId });
    assert.ok(result.backupPath.endsWith('.bak')); assert.equal(fs.read(result.backupPath), old);
    assert.equal(fs.read(filename), config()); assert.equal(fs.read(other), 'other-app');
    assert.equal(fs.paths().some((value) => value.endsWith('.tmp')), false);
  }
});

test('permission denied is reported as non-writable and never silently claims installation', async () => {
  const fs = memoryFs(), root = standardGame('D:\\SteamLibrary'); game(fs, root);
  fs.denyWrite(win.join(root, 'game/csgo/cfg'));
  const service = installer(fs, { steamRoots: ['D:\\SteamLibrary'], supported: true }); const state = await service.scan();
  assert.equal(state.status, 'unreadable'); assert.equal(state.candidates[0].writable, false); assert.match(state.candidates[0].reason, /权限/);
  await assert.rejects(() => service.install({ candidateId: state.selectedId }), /权限/); assert.equal(fs.writes.length, 0);
});

test('an already correct but read-only setup remains installed and is not rewritten', async () => {
  const fs = memoryFs(), root = standardGame('D:\\SteamLibrary'); game(fs, root);
  const service = installer(fs, { steamRoots: ['D:\\SteamLibrary'], supported: true });
  await service.install({ candidateId: (await service.scan()).selectedId });
  fs.denyWrite(win.join(root, 'game/csgo/cfg'));
  fs.writes.length = 0;
  const state = await service.scan();
  assert.equal(state.status, 'installed'); assert.equal(state.candidates[0].writable, false); assert.equal(state.promptRequired, false);
  const result = await service.install({ candidateId: state.selectedId }); assert.equal(result.changed, false); assert.equal(fs.writes.length, 0);
});

test('atomic rename failure preserves existing config and backup while cleaning only the generated temp file', async () => {
  const fs = memoryFs(), root = standardGame('D:\\SteamLibrary'); game(fs, root);
  const filename = win.join(root, 'game/csgo/cfg', CFG_FILENAME), old = config(3199); fs.put(filename, old);
  const service = installer(fs, { steamRoots: ['D:\\SteamLibrary'], supported: true }); const state = await service.scan(); fs.api.failRename = true;
  await assert.rejects(() => service.install({ candidateId: state.selectedId }), /拒绝/);
  assert.equal(fs.read(filename), old); assert.equal(fs.paths().some((name) => name.endsWith('.bak')), true);
  assert.equal(fs.paths().some((name) => name.endsWith('.tmp')), false);
  assert.ok(fs.writes.filter(([op]) => op === 'unlink').every(([, name]) => name.includes('.fluent-gsi-') && name.endsWith('.tmp')));
});

test('manual legacy/missing installations, fake IDs and moved installs cannot become write targets', async () => {
  const fs = memoryFs(), old = 'D:\\Legacy CSGO'; game(fs, old, { legacy: true });
  const service = installer(fs); assert.equal((await service.scan({ directory: old })).status, 'not-found');
  await assert.rejects(() => service.install({ candidateId: 'C:\\Windows\\System32' }), /选择/); assert.equal(fs.writes.length, 0);
  const root = 'D:\\Current CS2'; game(fs, root); const selected = await service.scan({ directory: root }); fs.remove(root);
  await assert.rejects(() => service.install({ candidateId: selected.selectedId }), /移动|不可用/); assert.equal(fs.writes.length, 0);
});

test('cfg junctions and managed file symlinks are rejected before writes', async () => {
  for (const configFile of [null, CFG_FILENAME, cinematic, script, bootstrap]) {
    const fs = memoryFs(), root = standardGame('D:\\SteamLibrary'); game(fs, root);
    fs.directory('E:\\Outside'); fs.put('E:\\Outside\\target.cfg', 'outside');
    if (configFile) fs.symlink(win.join(root, 'game/csgo/cfg', configFile), 'E:\\Outside\\target.cfg');
    else fs.symlink(win.join(root, 'game/csgo/cfg'), 'E:\\Outside');
    const service = installer(fs, { steamRoots: ['D:\\SteamLibrary'], supported: true }); const state = await service.scan();
    assert.equal(state.status, 'unreadable'); assert.equal(state.candidates[0].writable, false);
    await assert.rejects(() => service.install({ candidateId: state.selectedId })); assert.equal(fs.writes.length, 0); assert.equal(fs.read('E:\\Outside\\target.cfg'), 'outside');
  }
});

test('post-write verification rejects tampered data instead of reporting installed', async () => {
  const fs = memoryFs(), root = standardGame('D:\\SteamLibrary'); game(fs, root);
  const service = installer(fs, { steamRoots: ['D:\\SteamLibrary'], supported: true }); const state = await service.scan(); fs.api.corruptAfterRename = true;
  await assert.rejects(() => service.install({ candidateId: state.selectedId }), /校验/);
  assert.equal((await service.scan()).status, 'stale');
});

test('invalid service credentials or nonlocal GSI destination cannot be installed', async () => {
  const fs = memoryFs();
  for (const invalid of [config().replace('127.0.0.1', 'example.com'), config().replace(token, 'short'), 'invalid-vdf']) {
    await assert.rejects(() => installer(fs, undefined, { getConfigContent: () => invalid }).scan());
  }
  assert.equal(fs.writes.length, 0);
});

test('existing replay setup reports stale without overwriting, then installs and backs up the old cinematic bytes on request', async () => {
  const fs = memoryFs(), root = 'D:\\CS2 副机';
  game(fs, root);
  fs.put(cfgPath(root, replayConfig), config());
  const original = Buffer.from([0xff, 0x85, 0x0d, 0x0a]);
  fs.put(cfgPath(root, cinematic), original);
  fs.put(cfgPath(root, CFG_FILENAME), 'main config');
  let downloads = 0;
  const service = installer(fs, undefined, { filename: replayConfig, getBroadcastFiles: async () => {
    downloads++;
    return { [cinematic]: Buffer.from('mirror contents with the wrong digest'), 'autoexec.cfg': Buffer.from('unused') };
  } });
  const scan = await service.scan({ directory: root });
  assert.equal(scan.status, 'stale');
  assert.equal(scan.promptRequired, true);
  assert.deepEqual(Object.fromEntries(scan.candidates[0].files.map(({ name, status }) => [name, status])), {
    [replayConfig]: 'installed', [cinematic]: 'stale', [script]: 'missing', [bootstrap]: 'missing',
  });
  assert.equal((await service.install({ candidateId: scan.selectedId, automatic: true })).changed, false);
  assert.equal(fs.writes.length, 0);
  assert.equal(downloads, 0);
  await assert.rejects(() => service.getLaunchTarget(), /GSI 与广播配置/);

  const result = await service.install({ candidateId: scan.selectedId });
  assert.equal(downloads, 1);
  assert.equal(result.scan.promptRequired, false);
  assert.deepEqual(result.backups.map(({ name }) => name), [cinematic]);
  assert.deepEqual(fs.bytes(result.backups[0].path), original);
  const backupWrite = fs.writes.findIndex(([op, name]) => op === 'write' && name === result.backups[0].path);
  assert.ok(backupWrite >= 0 && backupWrite < fs.writes.findIndex(([op]) => op === 'rename'));
  assert.equal(createHash('sha256').update(fs.bytes(cfgPath(root, cinematic))).digest('hex'), cinematicSha256);
  assert.equal(fs.read(cfgPath(root, bootstrap)), 'exec cinematic.cfg\r\nmirv_script_load "D:/CS2 副机/game/csgo/cfg/fluent_events.mjs"\r\n');
  const derivedToken = createHash('sha256').update('fluent-hlae-v1:' + token).digest('hex');
  assert.ok(fs.read(cfgPath(root, script)).includes('ws://127.0.0.1:43199/broadcast-events?token=' + derivedToken));
  assert.ok(!fs.read(cfgPath(root, script)).includes(token));
  assert.equal(fs.read(cfgPath(root, CFG_FILENAME)), 'main config');
  assert.equal(fs.read(cfgPath(root, 'autoexec.cfg')), undefined);
  assert.equal(JSON.stringify(result).includes(derivedToken), false);
});

test('launch validates the pinned installation, bootstrap, event script and executable on each call', async () => {
  const fs = memoryFs(), pinned = 'F:\\Manual CS2', running = 'G:\\Running CS2';
  for (const root of [pinned, running]) game(fs, root);
  const service = installer(fs, { gameDirectories: [running], supported: true });
  await service.install({ candidateId: (await service.scan()).selectedId });
  const selected = await service.scan({ directory: cfgPath(pinned, '') });
  await service.install({ candidateId: selected.selectedId });
  assert.equal((await service.scan()).selectedId, selected.selectedId);
  const executable = win.join(pinned, 'game/bin/win64/cs2.exe');
  assert.deepEqual(await service.getLaunchTarget(), { installDir: pinned, cfgDir: cfgPath(pinned, ''), executable });

  for (const filename of [bootstrap, script, cinematic]) {
    const target = cfgPath(pinned, filename), current = fs.bytes(target);
    fs.put(target, 'stale asset');
    await assert.rejects(() => service.getLaunchTarget(), /GSI 与广播配置/);
    assert.equal(service.getSnapshot().status, 'stale');
    fs.put(target, current);
  }
  fs.put(win.join(pinned, 'game/csgo/gameinfo.gi'), 'CS2 game info');
  fs.put(win.join(running, 'outside.exe'), 'unverified executable');
  fs.symlink(executable, win.join(running, 'outside.exe'));
  await assert.rejects(() => service.getLaunchTarget(), /cs2\.exe/);
  fs.remove(pinned);
  await assert.rejects(() => service.getLaunchTarget(), /GSI 与广播配置/);
  assert.equal(service.getSnapshot().selectedId, null);
});

test('the flagship main client migrates the observer assets and backs up replaced files before enabling its bootstrap', async () => {
  const fs = memoryFs(), root = 'E:\\CS2 观战', hints = { gameDirectories: [root] };
  game(fs, root);
  const legacy = installer(fs, hints);
  await legacy.install({ candidateId: (await legacy.scan()).selectedId });
  const previousBootstrap = fs.read(cfgPath(root, bootstrap));
  fs.put(cfgPath(root, OBSERVER_CFG_FILENAME), 'legacy recorder settings');

  const observerRoot = new URL('../observer-assets/hlae/', import.meta.url);
  const endpoint = 'ws://127.0.0.1:43199/observer-hlae?token=test-observer-token';
  const assets = {
    script: (await readFile(new URL(OBSERVER_SCRIPT_FILENAME, observerRoot), 'utf8')).replace('__FLUENT_OBSERVER_WS_URL__', JSON.stringify(endpoint)),
    cfg: await readFile(new URL(OBSERVER_CFG_FILENAME, observerRoot)),
  };
  const flagship = installer(fs, hints, { getObserverAssets: async () => assets });
  const scan = await flagship.scan();
  assert.equal(scan.status, 'stale');
  assert.equal(scan.promptRequired, true);
  await assert.rejects(() => flagship.getLaunchTarget(), /GSI 与广播配置/);
  const migration = await flagship.install({ candidateId: scan.selectedId });
  const backups = new Map(migration.backups.map(({ name, path }) => [name, fs.read(path)]));
  assert.equal(backups.get(bootstrap), previousBootstrap);
  assert.equal(backups.get(OBSERVER_CFG_FILENAME), 'legacy recorder settings');
  assert.equal(fs.read(cfgPath(root, bootstrap)), previousBootstrap +
    'exec fluent_campath_recorder\r\nmirv_script_load "E:/CS2 观战/game/csgo/cfg/fluent_observer_hlae.mjs"\r\n');
  assert.deepEqual(fs.bytes(cfgPath(root, OBSERVER_CFG_FILENAME)), assets.cfg);
  assert.equal(fs.read(cfgPath(root, OBSERVER_SCRIPT_FILENAME)), assets.script);
  assert.equal(JSON.stringify(migration).includes(endpoint), false);
  assert.equal((await flagship.getLaunchTarget()).installDir, root);
  const observerWrite = fs.writes.findIndex(([op, , target]) => op === 'rename' && target === cfgPath(root, OBSERVER_SCRIPT_FILENAME));
  const launchWrite = fs.writes.findLastIndex(([op, , target]) => op === 'rename' && target === cfgPath(root, bootstrap));
  assert.ok(observerWrite >= 0 && observerWrite < launchWrite);

  const standard = installer(fs, hints, { getObserverAssets: () => null });
  const standardScan = await standard.scan();
  assert.equal(standardScan.status, 'stale');
  await standard.install({ candidateId: standardScan.selectedId });
  assert.equal(fs.read(cfgPath(root, bootstrap)), previousBootstrap);
});

test('replay never requests observer assets, and a broken flagship callback cannot leave partial files', async () => {
  const fs = memoryFs(), root = 'E:\\CS2', hints = { gameDirectories: [root] };
  game(fs, root);
  const broken = () => ({ script: 'const WS_URL = __FLUENT_OBSERVER_WS_URL__;', cfg: 'recorder' });
  const flagship = installer(fs, hints, { getObserverAssets: broken });
  await assert.rejects(() => flagship.scan(), /缺少当前本地连接信息/);
  assert.equal(fs.writes.length, 0);
  const replay = installer(fs, hints, { filename: replayConfig, getObserverAssets: () => assert.fail('replay must not request observer assets') });
  await replay.install({ candidateId: (await replay.scan()).selectedId });
  assert.doesNotMatch(fs.read(cfgPath(root, bootstrap)), /fluent_(observer|campath)/);
  assert.equal(fs.read(cfgPath(root, OBSERVER_SCRIPT_FILENAME)), undefined);
});

test('automatic installation rechecks that a target is still fresh before replacing files', async () => {
  const fs = memoryFs(), root = 'J:\\CS2';
  game(fs, root);
  const service = installer(fs, { gameDirectories: [root] });
  const scan = await service.scan();
  assert.equal(scan.status, 'missing');
  fs.put(cfgPath(root, CFG_FILENAME), config());
  const result = await service.install({ candidateId: scan.selectedId, automatic: true });
  assert.equal(result.scan.status, 'stale');
  assert.equal(result.changed, false);
  assert.equal(fs.writes.length, 0);
});

test('cinematic download follows only one redirect to the pinned HTTPS object and checks the downloaded bytes', async (t) => {
  const { broadcastAssets } = await import('../cloud/broadcast-assets.mjs');
  const asset = broadcastAssets.find(({ filename }) => filename === cinematic);
  const route = 'https://fluentapi.shamirocloud.cn' + asset.route;
  const object = 'https://cn-nb2.rains3.com/fluentstudio/' + asset.key + '?X-Amz-Signature=test';
  let location, secondResponse, requests;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push([url, options.redirect]);
    return url === route ? Response.redirect(location) : secondResponse();
  });
  for (const [redirect, expectedHops, response] of [
    [object, 2, () => new Response('wrong contents')],
    [object, 2, () => Response.redirect('https://untrusted.example/third-hop')],
    [object.replace('cn-nb2.rains3.com', 'cn-nb2.rains3.com.example'), 1],
    [object.replace('https:', 'http:'), 1],
    [object.replace('cinematic.cfg?', 'different.cfg?'), 1],
  ]) {
    location = redirect;
    secondResponse = response;
    requests = [];
    const fs = memoryFs(), root = 'F:\\CS2';
    game(fs, root);
    const service = installer(fs, undefined, { getBroadcastFiles: undefined });
    await service.install({ candidateId: (await service.scan({ directory: root })).selectedId });
    assert.deepEqual(requests, expectedHops === 2 ? [[route, 'manual'], [object, 'error']] : [[route, 'manual']]);
    assert.equal(createHash('sha256').update(fs.bytes(cfgPath(root, cinematic))).digest('hex'), cinematicSha256);
  }
});
