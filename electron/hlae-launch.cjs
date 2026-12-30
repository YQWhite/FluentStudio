const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { createHlaeInstaller, RELEASE } = require('./hlae-install.cjs');

const exec = promisify(execFile);
const GAME_OPTIONS = '-steam -insecure -worldwide -allow_third_party_software +exec fluent_broadcast.cfg';
const STEAM_APP_ID = '730';
const reservedOptions = new Set([
  '-steam', '-nosteam', '-insecure', '-secure', '-trusted', '-untrusted',
  '-worldwide', '-perfectworld', '-allow_third_party_software',
  '-game', '-basedir', '-usercon', '+exec', '+execifexists', '+mirv_script_load',
]);

function normalizeLaunchOptions(input) {
  if (typeof input !== 'string' || input.length > 1024 || /[\x00-\x1f\x7f;]/.test(input)) {
    throw new Error('请输入单行 CS2 启动项，最多 1024 个字符。');
  }
  const value = input.trim();
  if (!value) return '';
  // Accept ordinary switches and space-containing values wrapped in quotes.
  const args = value.match(/"[^"\r\n]*"(?= |$)|[^" ]+/g) ?? [];
  if (args.join(' ') !== value.replace(/ +(?=(?:[^"]*"[^"]*")*[^"]*$)/g, ' ') ||
      !/^[+-][a-z_]/i.test(args[0] ?? '') || args.some(arg => arg.startsWith('"') && /\\"$/.test(arg))) {
    throw new Error('请用空格分隔启动项，并给包含空格的参数值加双引号。');
  }
  const reserved = args.map(arg => arg.replace(/^"|"$/g, '').split('=')[0].toLowerCase())
    .find(arg => reservedOptions.has(arg));
  if (reserved) throw new Error(`附加启动项不能覆盖固定参数 ${reserved}。`);
  return args.join(' ');
}

function launchProcess(filename, args, { timeout, ...options }) {
  return new Promise((resolve, reject) => {
    // CS2 can inherit HLAE's handles. Wait for HLAE's exit without creating pipes.
    const child = spawn(filename, args, { ...options, stdio: 'ignore' });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('HLAE launch timed out'));
    }, timeout);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`HLAE exited with code ${code}`));
    });
  });
}

function createHlaeService({
  dataDir,
  chatLogging = false,
  getLaunchTarget,
  readSavedOptions,
  persistOptions,
  fetchFile,
  platform = process.platform,
  runFile = exec,
  launchFile = launchProcess,
}) {
  const installer = createHlaeInstaller({ dataDir, fetchFile });
  const fixedOptions = chatLogging ? GAME_OPTIONS.replace('+exec', '-condebug +exec') : GAME_OPTIONS;
  const supported = platform === 'win32';
  const optionsPath = path.join(dataDir, 'hlae-launch-options.json');
  const system32 = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  let busy = false;

  // 优先读取应用设置，尚未提供该字段时兼容旧的独立配置文件。
  async function readOptions() {
    const configured = readSavedOptions?.();
    if (configured !== undefined) return configured;
    try {
      const saved = JSON.parse(await fs.readFile(optionsPath, 'utf8'));
      return normalizeLaunchOptions(saved.extraOptions);
    } catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError || !error.code) return '';
      throw error;
    }
  }

  async function saveOptions(input) {
    const extraOptions = normalizeLaunchOptions(input);
    if (persistOptions) {
      await persistOptions(extraOptions);
      return extraOptions;
    }
    const temp = optionsPath + '.' + randomUUID() + '.tmp';
    await fs.mkdir(dataDir, { recursive: true });
    try {
      await fs.writeFile(temp, JSON.stringify({ extraOptions }), { flag: 'wx', mode: 0o600 });
      await fs.rename(temp, optionsPath);
    } finally {
      await fs.rm(temp, { force: true }).catch(() => {});
    }
    return extraOptions;
  }

  async function status() {
    return {
      supported, version: RELEASE.version, fixedOptions,
      installation: supported ? await installer.status() : 'missing',
      extraOptions: supported ? await readOptions() : '',
    };
  }

  async function ensureGameClosed() {
    let stdout;
    try {
      ({ stdout } = await runFile(path.win32.join(system32, 'tasklist.exe'),
        ['/FI', 'IMAGENAME eq cs2.exe', '/NH', '/FO', 'CSV'],
        { windowsHide: true, timeout: 5000 }));
    } catch (error) {
      throw new Error('无法检查 CS2 是否正在运行，请稍后重试。', { cause: error });
    }
    if (/^"cs2\.exe",/im.test(stdout)) throw new Error('请先关闭正在运行的 CS2，再启动观战模式。');
  }

  async function steamPath() {
    const reg = path.win32.join(system32, 'reg.exe');
    const keys = [
      ['HKCU\\Software\\Valve\\Steam', 'SteamPath'],
      ['HKLM\\Software\\Valve\\Steam', 'InstallPath', '/reg:32'],
    ];
    for (const [key, name, ...options] of keys) {
      try {
        const { stdout } = await runFile(reg, ['query', key, '/v', name, ...options], { windowsHide: true, timeout: 3000 });
        const value = /^\s*\S+\s+REG_SZ\s+([^\r\n]+)$/im.exec(stdout)?.[1].trim();
        if (value && path.win32.isAbsolute(value)) return path.win32.normalize(value);
      } catch {}
    }
    return path.win32.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Steam');
  }

  async function launch() {
    if (await installer.status() !== 'installed') throw new Error('请先安装并校验 HLAE。');
    // GSI owns CS2 discovery and verifies the bootstrap and its dependencies.
    const { executable } = await getLaunchTarget();
    const extraOptions = await readOptions();
    const steam = await steamPath();
    await ensureGameClosed();
    try {
      // v2.193.2 exposes its official loader through Program.cs's Custom Loader CLI.
      // Pass only the pinned Source 2 component and the verified local CS2 target.
      await launchFile(installer.executable, [
        '-noConfig', '-customLoader', '-autoStart', '-noGui',
        '-hookDllPath', installer.hook,
        '-programPath', executable,
        '-cmdLine', extraOptions ? `${fixedOptions} ${extraOptions}` : fixedOptions,
      ], {
        cwd: installer.root,
        timeout: 60000,
        env: {
          ...process.env,
          SteamPath: steam,
          SteamClientLaunch: '1',
          SteamGameId: STEAM_APP_ID,
          SteamAppId: STEAM_APP_ID,
          SteamOverlayGameId: STEAM_APP_ID,
        },
      });
    } catch (error) {
      throw new Error('HLAE 未能启动 CS2。请确认 Steam 已启动并登录，然后重试。', { cause: error });
    }
    return { supported, version: RELEASE.version, installation: 'installed', fixedOptions, extraOptions, launched: true };
  }

  async function invoke(action, extraOptions) {
    if (action === 'status') return status();
    if (action !== 'install' && action !== 'launch' && action !== 'save-options') throw new Error('未知 HLAE 操作');
    if (!supported) throw new Error('HLAE 观战启动仅支持 Windows 桌面客户端。');
    if (busy) throw new Error('HLAE 正在处理上一项操作，请稍候。');
    busy = true;
    try {
      if (action === 'launch') return await launch();
      if (action === 'save-options') await saveOptions(extraOptions);
      else await installer.install();
      return await status();
    } finally {
      busy = false;
    }
  }

  return { invoke, readOptions };
}

module.exports = { createHlaeService, normalizeLaunchOptions };
