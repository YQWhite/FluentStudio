/* CS2 GSI and broadcast discovery are read-only. Replay can install automatically into a fresh setup. */
const nodeFs = require('node:fs');
const nodePath = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { buildBroadcastEventScript } = require('./broadcast-files.cjs');
const runFile = promisify(execFile);
const CFG_FILENAME = 'gamestate_integration_fluent.cfg';
const CINEMATIC_FILENAME = 'cinematic.cfg';
const BOOTSTRAP_FILENAME = 'fluent_broadcast.cfg';
const EVENT_SCRIPT_FILENAME = 'fluent_events.mjs';
const OBSERVER_SCRIPT_FILENAME = 'fluent_observer_hlae.mjs';
const OBSERVER_CFG_FILENAME = 'fluent_campath_recorder.cfg';
const CINEMATIC_URL = 'https://fluentapi.shamirocloud.cn/v1/client/broadcast-assets/cinematic-cfg';
const CINEMATIC_SHA256 = '8a345265545d00747088163612f0c07dc2d2364f90ed4ba1c7cb9a1a6f0f16c4';
const CINEMATIC_STORAGE_ORIGIN = 'https://cn-nb2.rains3.com';
const CINEMATIC_STORAGE_PATH = `/fluentstudio/dependencies/broadcast-assets/cinematic-cfg/${CINEMATIC_SHA256}/${CINEMATIC_FILENAME}`;
// Match the supplied cinematic.cfg bytes, including CRLF and no trailing newline.
const bundledCinematic = Buffer.from([
  '// 空镜',
  'mirv_input cfg ksens 1',
  'mirv_input cfg msens 0.05',
  'mirv_input cfg smooth halfTime 0.5',
  '',
  'alias "afx_smooth_on" "mirv_input cfg smooth enabled 1; mirv_input cfg offsetMode ownLast; mirv_input cfg mouseMoveSupport 1; mirv_input camera"',
  'alias "afx_smooth_off" "mirv_input end; mirv_input cfg offsetMode last; mirv_input cfg mouseMoveSupport 0; mirv_input cfg smooth enabled 0"',
  '',
  'bind "k" "afx_smooth_off" // K键 关闭',
  'bind "l" "afx_smooth_on" // L键 开启',
].join('\r\n'), 'utf8');
const MAX_TEXT_BYTES = 4 * 1024 * 1024;
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

async function downloadBroadcastFiles({ url }) {
  const signal = AbortSignal.timeout(4000);
  let response = await fetch(url, { redirect: 'manual', credentials: 'omit', signal });
  if (response.status === 302) {
    const location = response.headers.get('location');
    await response.body?.cancel();
    if (!location) return {};
    const asset = new URL(location);
    if (asset.origin !== CINEMATIC_STORAGE_ORIGIN || asset.pathname !== CINEMATIC_STORAGE_PATH || asset.username || asset.password || asset.hash) return {};
    response = await fetch(asset.href, { redirect: 'error', credentials: 'omit', signal });
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    return {};
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { [CINEMATIC_FILENAME]: Buffer.concat(chunks, length) };
    length += value.byteLength;
    if (length > bundledCinematic.length) {
      await reader.cancel();
      return {};
    }
    chunks.push(value);
  }
}

// 镜像不可用或内容校验失败时使用随应用提供的同版本文件，离线也能完成配置。
async function getCinematicBytes(getBroadcastFiles) {
  let mirror;
  try { mirror = (await getBroadcastFiles({ url: CINEMATIC_URL, sha256: CINEMATIC_SHA256 }))?.[CINEMATIC_FILENAME]; } catch { }
  if (mirror instanceof Uint8Array && sha256(mirror) === CINEMATIC_SHA256) return Buffer.from(mirror);
  if (sha256(bundledCinematic) === CINEMATIC_SHA256) return bundledCinematic;
  throw new Error('无法校验 cinematic.cfg，请稍后重新安装 CS2 广播配置。');
}

// Valve KeyValues1: braces, quoted/bare tokens, escaped slashes/quotes, and comments.
function parseVdf(input) {
  const text = String(input).replace(/^\uFEFF/, '');
  if (Buffer.byteLength(text) > MAX_TEXT_BYTES) throw new Error('VDF 文件过大');
  let position = 0, count = 0;
  function token() {
    for (;;) {
      while (/\s/.test(text[position] || '') && position < text.length) position++;
      if (text.startsWith('//', position)) { const end = text.indexOf('\n', position + 2); position = end < 0 ? text.length : end + 1; continue; }
      if (text.startsWith('/*', position)) { const end = text.indexOf('*/', position + 2); if (end < 0) throw new Error('VDF 注释未结束'); position = end + 2; continue; }
      break;
    }
    if (position >= text.length) return null;
    if (++count > 200000) throw new Error('VDF 内容过多');
    const first = text[position++];
    if (first === '{' || first === '}') return { value: first, brace: true };
    if (first === '"') {
      let value = '';
      while (position < text.length) {
        const char = text[position++];
        if (char === '"') return { value };
        if (char === '\\') {
          const escaped = text[position];
          if (escaped === '\\' || escaped === '"') { value += escaped; position++; }
          else value += '\\'; // Preserve ordinary unescaped Windows paths, including \new and \tools.
        } else value += char;
      }
      throw new Error('VDF 字符串未结束');
    }
    let value = first;
    while (position < text.length && !/[\s{}]/.test(text[position])) value += text[position++];
    return { value };
  }
  function object(nested, depth) {
    if (depth > 64) throw new Error('VDF 嵌套过深');
    const result = Object.create(null);
    for (;;) {
      const key = token();
      if (key === null) { if (nested) throw new Error('VDF 缺少右括号'); return result; }
      if (key.brace) { if (key.value === '}' && nested) return result; throw new Error('VDF 括号位置无效'); }
      const next = token();
      if (!next || (next.brace && next.value !== '{')) throw new Error('VDF 缺少值');
      const value = next.brace ? object(true, depth + 1) : next.value;
      if (Object.hasOwn(result, key.value)) result[key.value] = Array.isArray(result[key.value]) ? [...result[key.value], value] : [result[key.value], value];
      else result[key.value] = value;
    }
  }
  return object(false, 0);
}
function property(object, name) {
  if (!object || typeof object !== 'object' || Array.isArray(object)) return undefined;
  return Object.entries(object).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
}
function absoluteWindowsPath(value) { return typeof value === 'string' && (/^[A-Za-z]:[\\/]/.test(value) || /^\\\\[^\\]+\\[^\\]+/.test(value)); }
// 兼容 Steam 新旧库清单，旧版用数字键直接存路径，新版将路径放在库条目内。
function extractLibraryPaths(parsed) {
  const output = new Set();
  const visit = (node, libraryContext = false) => {
    if (Array.isArray(node)) { for (const item of node) visit(item, libraryContext); return; }
    if (!node || typeof node !== 'object') return;
    for (const [name, value] of Object.entries(node)) {
      const inLibraries = libraryContext || name.toLowerCase() === 'libraryfolders';
      if (inLibraries && typeof value === 'string' && (name.toLowerCase() === 'path' || /^\d+$/.test(name)) && absoluteWindowsPath(value)) output.add(value);
      if (typeof value === 'object') visit(value, inLibraries);
    }
  };
  visit(parsed);
  return [...output];
}
const WINDOWS_HINTS_SCRIPT = String.raw`
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$steamRoots = [System.Collections.Generic.List[object]]::new()
$gameDirectories = [System.Collections.Generic.List[object]]::new()
$registryKeys = [System.Collections.Generic.List[string]]::new()
foreach ($key in @('Registry::HKEY_CURRENT_USER\Software\Valve\Steam','Registry::HKEY_LOCAL_MACHINE\SOFTWARE\Valve\Steam','Registry::HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\Valve\Steam')) { $registryKeys.Add($key) }
Get-ChildItem -LiteralPath 'Registry::HKEY_USERS' -ErrorAction SilentlyContinue | ForEach-Object {
  if ($_.PSChildName -match '^S-1-5-\d+(?:-\d+)+$') { $registryKeys.Add(('Registry::HKEY_USERS\' + $_.PSChildName + '\Software\Valve\Steam')) }
}
foreach ($key in $registryKeys) {
  foreach ($location in @($key,($key + '\ActiveProcess'))) {
    $entry = Get-ItemProperty -LiteralPath $location -ErrorAction SilentlyContinue
    foreach ($name in @('SteamPath','InstallPath','SteamExe','SteamClientDll','SteamClientDll64')) {
      if ($entry -and $entry.$name) { $steamRoots.Add(@{ path = [string]$entry.$name; source = ('注册表 ' + $location) }) }
    }
  }
}
Get-Process -Name steam,cs2 -ErrorAction SilentlyContinue | ForEach-Object {
  try {
    if ($_.Path) {
      if ($_.ProcessName -eq 'steam') { $steamRoots.Add(@{ path = $_.Path; source = '运行中的 Steam' }) }
      else { $gameDirectories.Add(@{ path = $_.Path; source = '运行中的 CS2' }) }
    }
  } catch { }
}
$drives = @(Get-PSDrive -PSProvider FileSystem -ErrorAction SilentlyContinue | Where-Object { $_.Root -match '^[A-Za-z]:\\$' } | ForEach-Object { $_.Root })
@{ steamRoots = @($steamRoots.ToArray()); gameDirectories = @($gameDirectories.ToArray()); driveRoots = @($drives) } | ConvertTo-Json -Depth 5 -Compress
`;
async function collectWindowsHints({ runPowerShell, env = process.env, platform = process.platform } = {}) {
  const hints = { steamRoots: [], gameDirectories: [], driveRoots: [], issues: [], supported: platform === 'win32' };
  if (platform !== 'win32') return hints;
  try {
    const runner = runPowerShell || ((script) => runFile('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { windowsHide: true, timeout: 10000, maxBuffer: 1024 * 1024, encoding: 'utf8' }));
    const raw = await runner(WINDOWS_HINTS_SCRIPT);
    const result = JSON.parse((typeof raw === 'string' ? raw : raw.stdout).replace(/^\uFEFF/, '').trim());
    for (const name of ['steamRoots', 'gameDirectories', 'driveRoots']) if (Array.isArray(result[name])) hints[name] = result[name];
  } catch { hints.issues.push('部分注册表或进程信息不可读取，已继续检查常见安装目录。'); }
  for (const value of [env['ProgramFiles(x86)'], env.ProgramFiles, env.ProgramW6432]) if (value) hints.steamRoots.push({ path: nodePath.win32.join(value, 'Steam'), source: '常见 Steam 安装目录' });
  if (!hints.driveRoots.length) hints.driveRoots.push(nodePath.win32.parse((env.SystemDrive || 'C:') + '\\').root);
  return hints;
}
function createGsiInstaller({
  getConfigContent, getBroadcastFiles = downloadBroadcastFiles, getObserverAssets, fs = nodeFs.promises,
  pathApi = nodePath.win32, discoverHints = collectWindowsHints, now = Date.now, filename: configFilename = CFG_FILENAME,
} = {}) {
  if (!/^gamestate_integration_[a-z0-9_]+\.cfg$/.test(configFilename)) throw new Error('GSI 文件名无效');
  if (typeof getConfigContent !== 'function') throw new Error('GSI 安装器需要当前本地服务配置');
  let snapshot = null, operations = Promise.resolve(), preferredRoot = null;
  const manualRoots = new Set();
  const normalize = (value) => pathApi.normalize(String(value).trim().replace(/^"(.*)"$/, '$1'));
  const keyFor = (value) => normalize(value).toLowerCase();
  const idFor = (value) => sha256(keyFor(value)).slice(0, 24);
  const contained = (base, target) => { const relative = pathApi.relative(base, target); return !relative.startsWith('..' + pathApi.sep) && relative !== '..' && !pathApi.isAbsolute(relative); };
  async function stat(filename) { try { return await fs.stat(filename); } catch { return null; } }
  async function text(filename) { const info = await stat(filename); if (!info?.isFile() || info.size > MAX_TEXT_BYTES) return null; try { return await fs.readFile(filename, 'utf8'); } catch { return null; } }
  function configShape(content) {
    const parsed = parseVdf(content);
    const roots = Object.values(parsed).filter((value) => value && typeof value === 'object' && !Array.isArray(value));
    if (roots.length !== 1) throw new Error('GSI 配置格式无效');
    const root = roots[0], uri = property(root, 'uri'), token = property(property(root, 'auth'), 'token'), data = property(root, 'data');
    if (typeof uri !== 'string' || typeof token !== 'string' || !data || typeof data !== 'object' || Array.isArray(data)) throw new Error('GSI 配置缺少连接信息');
    return { uri, token, data };
  }
  async function expected() {
    const content = await getConfigContent();
    if (typeof content !== 'string') throw new Error('无法取得本地 GSI 配置');
    const shape = configShape(content); const uri = new URL(shape.uri);
    if (uri.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(uri.hostname) || uri.pathname !== '/gsi' || uri.username || uri.password || uri.search || uri.hash || !/^[A-Za-z0-9_-]{16,256}$/.test(shape.token)) throw new Error('GSI 配置必须连接当前本地服务');
    const port = Number(uri.port || 80);
    if (!port) throw new Error('GSI 配置端口无效');
    const observer = configFilename === CFG_FILENAME ? await getObserverAssets?.() : null;
    const observerFiles = observer == null ? null : {
      script: observerBytes(observer.script, OBSERVER_SCRIPT_FILENAME),
      cfg: observerBytes(observer.cfg, OBSERVER_CFG_FILENAME),
    };
    if (observerFiles?.script.includes('__FLUENT_OBSERVER_WS_URL__')) throw new Error('FluentObserver 脚本缺少当前本地连接信息。');
    return { content, shape, observerFiles, eventScript: Buffer.from(buildBroadcastEventScript({ port, token: shape.token }), 'utf8') };
  }
  function observerBytes(value, filename) {
    if (!Buffer.isBuffer(value) && typeof value !== 'string') throw new Error(`无法读取 FluentObserver 的 ${filename}。`);
    const bytes = Buffer.from(value);
    if (!bytes.length || bytes.length > MAX_TEXT_BYTES || bytes.includes(0)) throw new Error(`FluentObserver 的 ${filename} 内容无效。`);
    return bytes;
  }
  function matches(content, reference) {
    try {
      const actual = configShape(content);
      return actual.uri === reference.uri && actual.token === reference.token && Object.entries(reference.data).every(([key, value]) => property(actual.data, key) === value);
    } catch { return false; }
  }
  async function gameRoot(directory) {
    if (typeof directory !== 'string' || directory.includes('\0') || !pathApi.isAbsolute(directory)) return null;
    let current = normalize(directory);
    if ((await stat(current))?.isFile()) current = pathApi.dirname(current);
    for (let depth = 0; depth <= 4; depth++) {
      const csgo = pathApi.join(current, 'game', 'csgo');
      const executable = await stat(pathApi.join(current, 'game', 'bin', 'win64', 'cs2.exe'));
      const gameInfo = await stat(pathApi.join(csgo, 'gameinfo.gi'));
      if ((await stat(csgo))?.isDirectory() && (executable?.isFile() || gameInfo?.isFile())) {
        try { return normalize(await fs.realpath(current)); } catch { return null; }
      }
      const parent = pathApi.dirname(current); if (parent === current) break; current = parent;
    }
    return null;
  }
  async function lstat(filename) {
    try { return await fs.lstat(filename); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  async function verifyCfgDir(cfgDir) {
    const info = await lstat(cfgDir);
    if (info && (info.isSymbolicLink() || !info.isDirectory())) throw new Error('CS2 cfg 路径必须是游戏安装内的普通目录。');
    const directory = info ? cfgDir : pathApi.dirname(cfgDir);
    if (keyFor(await fs.realpath(directory)) !== keyFor(directory)) {
      throw new Error('CS2 配置目录指向其他位置，请手动检查。');
    }
    return info ? cfgDir : null;
  }
  async function fileBytes(filename) {
    const info = await lstat(filename);
    if (!info) return null;
    const name = pathApi.basename(filename);
    if (info.isSymbolicLink() || !info.isFile()) throw new Error(`${name} 不是普通文件，无法自动覆盖。`);
    if (info.size > MAX_TEXT_BYTES) throw new Error(`${name} 过大，请手动检查文件。`);
    return Buffer.from(await fs.readFile(filename));
  }
  function managedFiles(cfgDir, reference) {
    function scriptLoad(filename) {
      const scriptPath = pathApi.join(cfgDir, filename).replace(/\\/g, '/');
      if (/[\x00-\x1f"\x7f]/.test(scriptPath)) throw new Error('CS2 路径不能安全用于广播启动配置。');
      return `mirv_script_load "${scriptPath}"`;
    }
    const commands = ['exec cinematic.cfg', scriptLoad(EVENT_SCRIPT_FILENAME)];
    const observer = [];
    if (reference.observerFiles) {
      observer.push(
        { name: OBSERVER_CFG_FILENAME, bytes: reference.observerFiles.cfg },
        { name: OBSERVER_SCRIPT_FILENAME, bytes: reference.observerFiles.script },
      );
      commands.push('exec fluent_campath_recorder', scriptLoad(OBSERVER_SCRIPT_FILENAME));
    }
    return [
      { name: configFilename, bytes: Buffer.from(reference.content), matches: (bytes) => matches(bytes.toString('utf8'), reference.shape) },
      { name: CINEMATIC_FILENAME, matches: (bytes) => sha256(bytes) === CINEMATIC_SHA256 },
      { name: EVENT_SCRIPT_FILENAME, bytes: reference.eventScript },
      ...observer,
      { name: BOOTSTRAP_FILENAME, bytes: Buffer.from(commands.join('\r\n') + '\r\n', 'utf8') },
    ];
  }
  // 逐项比较当前服务对应的配置。文件全部匹配时，即使目录只读也可判定为已安装。
  async function inspect(installDir, sources, reference) {
    const root = await gameRoot(installDir); if (!root) return null;
    const cfgDir = pathApi.join(root, 'game', 'csgo', 'cfg'), filename = pathApi.join(cfgDir, configFilename);
    const item = { id: idFor(root), installDir: root, cfgDir, filePath: filename, files: [], status: 'unreadable', writable: false, sources: [...sources] };
    const changes = [];
    try {
      const verifiedDir = await verifyCfgDir(cfgDir);
      for (const asset of managedFiles(cfgDir, reference)) {
        const target = pathApi.join(cfgDir, asset.name);
        const existing = verifiedDir ? await fileBytes(target) : null;
        const current = existing && (asset.matches ? asset.matches(existing) : existing.equals(asset.bytes));
        item.files.push({ name: asset.name, status: current ? 'installed' : existing ? 'stale' : 'missing' });
        if (!current) changes.push({ ...asset, target, existing });
      }
      item.status = !changes.length ? 'installed' : item.files.every((file) => file.status === 'missing') ? 'missing' : 'stale';
      for (const { target, existing } of changes) if (existing) await fs.access(target, nodeFs.constants.W_OK);
      await fs.access(verifiedDir || pathApi.dirname(cfgDir), nodeFs.constants.W_OK);
      item.writable = true;
    } catch (error) {
      if (['EACCES', 'EPERM', 'EROFS'].includes(error.code)) {
        if (item.status === 'missing') item.status = 'unreadable';
        item.reason = item.status === 'installed' ? '现有配置已匹配当前程序；目录为只读，无需更新。' : '当前用户没有配置目录的读写权限。';
      } else {
        item.status = 'unreadable';
        item.reason = error.message;
      }
    }
    return { item, changes };
  }
  // 合并手选目录、Steam 库和运行位置。已明确选择的安装暂时离线时保留选择，避免自动改用另一份安装。
  async function performScan({ directory, preferredId } = {}) {
    const requestedDirectory = directory && normalize(directory);
    if (requestedDirectory) manualRoots.add(requestedDirectory);
    const reference = await expected();
    const hints = await discoverHints(); const issues = [...(hints.issues || [])];
    const steamRoots = new Map(), libraries = new Map(), games = new Map();
    function add(map, value, source) {
      if (typeof value !== 'string' || !pathApi.isAbsolute(value) || value.includes('\0')) return;
      const normalized = normalize(value), key = normalized.toLowerCase();
      if (map.size >= 160 && !map.has(key)) return;
      if (map.has(key)) map.get(key).sources.add(source);
      else map.set(key, { path: normalized, sources: new Set([source]) });
    }
    for (const hint of hints.steamRoots || []) {
      let value = typeof hint === 'string' ? hint : hint.path;
      if (typeof value !== 'string') continue;
      value = value.replace(/^"([^"\r\n]+)"(?:\s.*)?$/, '$1');
      if (/\.(exe|dll)$/i.test(value)) value = pathApi.dirname(value);
      add(steamRoots, value, typeof hint === 'string' ? 'Steam 安装记录' : hint.source || 'Steam 安装记录');
    }
    for (const drive of hints.driveRoots || []) if (/^[A-Za-z]:[\\/]$/.test(drive)) {
      for (const name of ['Steam', 'SteamLibrary', 'SteamGames', 'Games/Steam', 'Games/SteamLibrary', 'Program Files/Steam', 'Program Files (x86)/Steam']) add(steamRoots, pathApi.join(drive, name), '分区常见 Steam 库');
    }
    for (const root of manualRoots) {
      const game = await gameRoot(root);
      if (game) add(games, game, '手动选择');
      else if ((await stat(pathApi.join(root, 'steamapps')))?.isDirectory()) add(steamRoots, root, '手动选择的 Steam 库');
      else issues.push(`所选目录不是可验证的 CS2 安装目录：${root}`);
    }
    for (const root of steamRoots.values()) if ((await stat(pathApi.join(root.path, 'steamapps')))?.isDirectory()) for (const source of root.sources) add(libraries, root.path, source);
    for (const library of libraries.values()) {
      for (const relative of ['steamapps/libraryfolders.vdf', 'config/libraryfolders.vdf']) {
        const filename = pathApi.join(library.path, relative), source = await text(filename);
        if (!source) continue;
        try { for (const value of extractLibraryPaths(parseVdf(source))) add(libraries, value, 'Steam 多库配置'); }
        catch { issues.push(`Steam 库配置无法解析，已跳过：${filename}`); }
      }
      const manifest = await text(pathApi.join(library.path, 'steamapps', 'appmanifest_730.acf'));
      if (manifest) {
        try {
          const app = property(parseVdf(manifest), 'appstate'), folder = property(app, 'installdir');
          if (property(app, 'appid') === '730' && typeof folder === 'string' && folder.trim() && !pathApi.isAbsolute(folder)) {
            const common = pathApi.join(library.path, 'steamapps', 'common'), root = pathApi.resolve(common, folder);
            if (contained(common, root)) add(games, root, 'Steam CS2 安装清单');
          }
        } catch { issues.push(`CS2 安装清单无法解析，已继续检查默认目录：${library.path}`); }
      }
      add(games, pathApi.join(library.path, 'steamapps', 'common', 'Counter-Strike Global Offensive'), 'Steam 库中的 CS2');
    }
    const runningIds = new Set();
    for (const hint of hints.gameDirectories || []) {
      const root = await gameRoot(typeof hint === 'string' ? hint : hint.path);
      if (root) { add(games, root, typeof hint === 'string' ? 'CS2 进程位置' : hint.source || 'CS2 进程位置'); runningIds.add(idFor(root)); }
    }
    if (preferredRoot) add(games, preferredRoot, '此前选定的 CS2');
    const candidates = new Map();
    for (const candidate of games.values()) {
      const { item } = (await inspect(candidate.path, candidate.sources, reference)) || {}; if (!item) continue;
      if (candidates.has(item.id)) candidates.get(item.id).sources = [...new Set([...candidates.get(item.id).sources, ...item.sources])];
      else candidates.set(item.id, item);
    }
    const sorted = [...candidates.values()].sort((a, b) => (a.status === 'installed' ? -1 : 0) - (b.status === 'installed' ? -1 : 0) || a.installDir.localeCompare(b.installDir));
    const manual = requestedDirectory ? await gameRoot(requestedDirectory) : null;
    const library = requestedDirectory && !manual && steamRoots.has(keyFor(requestedDirectory))
      ? pathApi.join(requestedDirectory, 'steamapps', 'common') : null;
    const requested = (manual && candidates.get(idFor(manual)))
      || (library && sorted.find((item) => contained(library, item.installDir)))
      || candidates.get(preferredId);
    if (requested) preferredRoot = requested.installDir;
    const selected = preferredRoot ? candidates.get(idFor(preferredRoot)) : sorted.find((item) => runningIds.has(item.id)) || sorted[0];
    if (preferredRoot && !selected) issues.unshift(`此前选择的 CS2 安装不可用，请重新连接该分区或选择其他目录：${preferredRoot}`);
    snapshot = { supported: hints.supported !== false, status: selected?.status || 'not-found', candidates: sorted, selectedId: selected?.id || null, promptRequired: selected?.status !== 'installed', issues: [...new Set(issues)].slice(0, 12), scannedAt: now() };
    return structuredClone(snapshot);
  }
  async function performInstall({ candidateId, automatic = false } = {}) {
    if (!snapshot) await performScan();
    const selected = snapshot.candidates.find((item) => item.id === candidateId);
    if (!selected) throw new Error('请选择重新扫描后确认的 CS2 安装目录。');
    const reference = await expected();
    const { item, changes } = (await inspect(selected.installDir, selected.sources, reference)) || {};
    if (!item || item.id !== candidateId) throw new Error('所选 CS2 安装已移动或不可用，请重新扫描。');
    const nextScan = () => performScan({ preferredId: automatic ? undefined : item.id });
    if (item.status === 'installed' || automatic && (item.status !== 'missing' || snapshot.selectedId !== item.id)) {
      return { installed: item.status === 'installed', changed: false, candidate: item, backupPath: null, backups: [], restartRequired: false, scan: await nextScan() };
    }
    if (!item.writable) throw new Error(item.reason || '没有写入所选 CS2 配置目录的权限。');
    // Resolve every asset before changing the game folder, and stage all writes before replacing any target.
    const cinematic = changes.find((change) => change.name === CINEMATIC_FILENAME);
    if (cinematic) cinematic.bytes = await getCinematicBytes(getBroadcastFiles);
    const backups = [];
    const pending = new Set();
    const backupSuffix = `${new Date(now()).toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(8).toString('hex')}.bak`;
    async function verifyUnchanged({ target, existing }) {
      if (!await verifyCfgDir(item.cfgDir)) throw new Error('CS2 配置目录已更改，请重新扫描。');
      const current = await fileBytes(target);
      if (existing ? !current?.equals(existing) : current !== null) throw new Error('CS2 配置文件在安装期间已更改，请重新扫描。');
    }
    try {
      if (!await verifyCfgDir(item.cfgDir)) await fs.mkdir(item.cfgDir);
      for (const change of changes) {
        await verifyUnchanged(change);
        if (change.existing) {
          const backupPath = `${change.target}.${backupSuffix}`;
          await fs.writeFile(backupPath, change.existing, { mode: 0o600, flag: 'wx' });
          backups.push({ name: change.name, path: backupPath });
        }
        change.temp = pathApi.join(item.cfgDir, `.fluent-gsi-${crypto.randomBytes(8).toString('hex')}.tmp`);
        // Register the temporary file as ours only after exclusive creation succeeds.
        const handle = await fs.open(change.temp, 'wx', 0o600);
        pending.add(change.temp);
        try { await handle.writeFile(change.bytes); }
        finally { await handle.close(); }
      }
      for (const change of changes) {
        await verifyUnchanged(change);
        await fs.rename(change.temp, change.target);
        pending.delete(change.temp);
      }
    } catch (error) {
      if (['EACCES', 'EPERM', 'EROFS'].includes(error.code)) throw new Error('系统拒绝写入 CS2 配置，请检查 Steam 库权限。');
      throw error;
    } finally {
      if (pending.size && await verifyCfgDir(item.cfgDir).catch(() => null)) {
        for (const temp of pending) await fs.unlink(temp).catch(() => {});
      }
    }
    const next = await nextScan(), installed = next.candidates.find((candidate) => candidate.id === item.id);
    if (installed?.status !== 'installed') throw new Error('CS2 配置未通过写入后的校验，请重新扫描。');
    return { installed: true, changed: true, candidate: installed, backupPath: backups.find((backup) => backup.name === configFilename)?.path || null, backups, restartRequired: true, scan: next };
  }
  async function findLaunchTarget() {
    try {
      const state = await performScan();
      const candidate = state.candidates.find((item) => item.id === state.selectedId);
      if (state.supported && candidate?.status === 'installed') {
        const { installDir, cfgDir } = candidate;
        const executable = pathApi.join(installDir, 'game', 'bin', 'win64', 'cs2.exe');
        const info = await lstat(executable);
        if (info?.isFile() && keyFor(await fs.realpath(executable)) === keyFor(executable)) return { installDir, cfgDir, executable };
      }
    } catch (error) {
      throw new Error('请先在 Fluent Studio 完成 CS2 GSI 与广播配置，再启动观战。', { cause: error });
    }
    throw new Error('请先在 Fluent Studio 完成 CS2 GSI 与广播配置，并确认所选目录包含 cs2.exe。');
  }
  function enqueue(operation) {
    const result = operations.then(operation);
    operations = result.catch(() => {});
    return result;
  }
  return {
    scan: (input) => enqueue(() => performScan(input)),
    install: (input) => enqueue(() => performInstall(input)),
    getLaunchTarget: () => enqueue(findLaunchTarget),
    getSnapshot: () => snapshot && structuredClone(snapshot),
  };
}
module.exports = { CFG_FILENAME, OBSERVER_CFG_FILENAME, OBSERVER_SCRIPT_FILENAME, parseVdf, extractLibraryPaths, collectWindowsHints, createGsiInstaller };
