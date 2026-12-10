const childProcess = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const distroav = Object.freeze({
  name: 'DistroAV',
  file: 'distroav-6.2.2-windows-x64-Installer.exe',
  source: 'https://github.com/DistroAV/DistroAV/releases/download/6.2.2/distroav-6.2.2-windows-x64-Installer.exe',
  assetPath: '/github-production-release-asset/71643008/f1edc457-8af2-457b-88e7-55df8a25d1cf',
  mirror: 'https://fluentapi.shamirocloud.cn/v1/client/replay/distroav',
  mirrorPath: '/fluentstudio/dependencies/distroav/6.2.2/distroav-6.2.2-windows-x64-Installer.exe',
  size: 3329790,
  sha256: '86087f8ac1f51886794e2a903e64e36341aca0a463a5278b88b2c760a06a6f7e',
});
const ndiRuntime = Object.freeze({
  name: 'NDI Runtime',
  file: 'NDI-6-Runtime-6.4.0.2.exe',
  // Vendor target of https://ndi.link/NDIRedistV6. A vendor update must be verified and repinned.
  source: 'https://downloads.ndi.tv/SDK/NDI_SDK/NDI%206%20Runtime.exe',
  size: 11277792,
  sha256: '5972cca54649039318ff5f167fd9940270cafc09678b01e0c35695382270a144',
});

const runningObs = "Get-Process -Name obs,obs32,obs64 -ErrorAction SilentlyContinue";
const probe = String.raw`
function Inspect-Component($paths) {
  foreach ($file in $paths) {
    if ($file -and [IO.File]::Exists($file)) {
      $version = [Diagnostics.FileVersionInfo]::GetVersionInfo($file).ProductVersion
      return @{ installed = $true; version = $version; path = $file }
    }
  }
  return @{ installed = $false; version = $null; path = $null }
}

$running = @(${runningObs})
$roots = @()
foreach ($hive in @([Microsoft.Win32.RegistryHive]::LocalMachine,[Microsoft.Win32.RegistryHive]::CurrentUser)) {
  foreach ($view in @([Microsoft.Win32.RegistryView]::Registry64,[Microsoft.Win32.RegistryView]::Registry32)) {
    $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, $view)
    try {
      $key = $base.OpenSubKey('SOFTWARE\OBS Studio')
      if ($key) { $roots += $key.GetValue(''); $key.Close() }
    } finally { $base.Close() }
  }
}
foreach ($root in @($env:ProgramW6432,$env:ProgramFiles,$env:LOCALAPPDATA,"$env:LOCALAPPDATA\Programs")) {
  if ($root) { $roots += [IO.Path]::Combine($root, 'obs-studio') }
}
$obs = Inspect-Component (@($running | ForEach-Object Path) + @(
  $roots | Where-Object { $_ } | ForEach-Object { [IO.Path]::Combine($_, 'bin\64bit\obs64.exe') }
))
$obsRoot = if ($obs.installed) { [IO.Path]::GetFullPath([IO.Path]::Combine($obs.path, '..\..\..')) }
$x64 = $false
if ($obs.installed) {
  $reader = New-Object IO.BinaryReader ([IO.File]::Open($obs.path, 'Open', 'Read', 'ReadWrite'))
  try {
    $reader.BaseStream.Position = 60
    $reader.BaseStream.Position = $reader.ReadInt32()
    $x64 = $reader.ReadUInt32() -eq 0x4550 -and $reader.ReadUInt16() -eq 0x8664
  } finally { $reader.Dispose() }
}

$pluginRoots = @("$env:ProgramData\obs-studio\plugins", "$env:APPDATA\obs-studio\plugins")
if ($obsRoot) { $pluginRoots += "$obsRoot\plugins" }
$distroav = Inspect-Component @(
  foreach ($root in $pluginRoots) {
    "$root\distroav\distroav.dll"
    "$root\distroav\bin\64bit\distroav.dll"
  }
  if ($obsRoot) { "$obsRoot\obs-plugins\64bit\distroav.dll" }
)
$legacy = Inspect-Component @(
  foreach ($root in $pluginRoots) {
    "$root\obs-ndi\obs-ndi.dll"
    "$root\obs-ndi\bin\64bit\obs-ndi.dll"
  }
  if ($obsRoot) { "$obsRoot\obs-plugins\64bit\obs-ndi.dll" }
)
# Read live registry values so an Electron process started before installation sees the runtime.
$runtimePath = [Environment]::GetEnvironmentVariable('NDI_RUNTIME_DIR_V6', 'User')
if (!$runtimePath) { $runtimePath = [Environment]::GetEnvironmentVariable('NDI_RUNTIME_DIR_V6', 'Machine') }
if (!$runtimePath) { $runtimePath = $env:NDI_RUNTIME_DIR_V6 }
$ndi = Inspect-Component @(
  if ($runtimePath) { [IO.Path]::Combine($runtimePath, 'Processing.NDI.Lib.x64.dll') }
)
@{ obsRunning = $running.Count -gt 0; obsX64 = $x64; legacyPlugin = $legacy.installed
   components = @{ obs = $obs; distroav = $distroav; ndiRuntime = $ndi } } | ConvertTo-Json -Compress -Depth 4
`;

async function powershell(script, { timeout = 15000, env = process.env } = {}) {
  const system = process.env.SystemRoot || 'C:\\Windows';
  const executable = path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const command = Buffer.from("$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.Encoding]::UTF8;\n" + script, 'utf16le');
  const args = ['-NoProfile', '-NonInteractive', '-EncodedCommand', command.toString('base64')];
  const stdout = await new Promise((resolve, reject) => {
    childProcess.execFile(executable, args, { windowsHide: true, encoding: 'utf8', timeout, env },
      (error, output) => error ? reject(error) : resolve(output));
  });
  return JSON.parse(stdout.trim());
}

function result(code, message, state, installedThisRun = []) {
  return {
    ok: code === 'ready' || code === 'installed',
    code, message, obsRunning: state?.obsRunning ?? null, components: state?.components ?? null, installedThisRun,
  };
}

function versionAtLeast(actual, minimum) {
  const parts = actual?.match(/^\d+(?:\.\d+)*/)?.[0].split('.').map(Number) ?? [];
  for (const [index, required] of minimum.entries()) {
    const found = parts[index] ?? 0;
    if (found !== required) return found > required;
  }
  return true;
}

// 只在缺少组件且环境兼容时允许自动安装。已装齐的环境可在 OBS 运行时继续使用。
function assess(state, installedThisRun = []) {
  const { obs, distroav: plugin, ndiRuntime: runtime } = state.components;
  const report = (code, message) => result(code, message, state, installedThisRun);
  if (!obs.installed) return report('obs_missing', '请先安装 Windows x64 版 OBS Studio。');
  if (!state.obsX64) return report('unsupported_obs', '当前 OBS Studio 不是 x64 版，无法使用此安装程序。');
  if (!plugin.installed && !versionAtLeast(obs.version, [31, 1, 1])) {
    return report('unsupported_obs', 'DistroAV 6.2.2 需要 OBS Studio 31.1.1 或更新版本。');
  }
  if (state.legacyPlugin) return report('legacy_plugin', '检测到旧版 OBS-NDI 插件。请在 OBS 停止后手动移除旧插件，再重新检查。');
  if (runtime.installed && !plugin.installed && !versionAtLeast(runtime.version, [6, 3])) {
    return report('runtime_incompatible', '当前 NDI Runtime 版本过旧。请手动更新至 6.3 或更高版本，再安装 DistroAV。');
  }
  if (plugin.installed && runtime.installed) {
    return installedThisRun.length ? report('installed', '本机回放环境安装完成。') : report('ready', '本机已安装 DistroAV 和 NDI Runtime。');
  }
  if (state.obsRunning) return report('obs_running', 'OBS 正在运行。请在直播或录制结束后关闭 OBS，再安装缺少的组件。');
  return report('missing_components', '本机缺少 DistroAV 或 NDI Runtime。');
}

function supportedPlatform() {
  return process.platform === 'win32' && process.arch === 'x64';
}

async function checkReplayEnvironment() {
  if (!supportedPlatform()) return result('unsupported_platform', '仅支持 Windows x64 客户端安装回放组件。');
  try {
    return assess(await powershell(probe));
  } catch {
    return result('check_failed', '未能检查本机 OBS 和 NDI 安装状态。');
  }
}

async function installerResponse(source, signal, redirectHost, redirectPath, requireRedirect = false) {
  const response = await fetch(source, { signal, redirect: 'manual' });
  if (response.status === 200 && !requireRedirect) return response;
  const location = response.headers.get('location');
  await response.body?.cancel();
  if (![301, 302, 303, 307, 308].includes(response.status) || !location || !redirectHost) {
    throw new Error('download_failed');
  }
  const url = new URL(location);
  if (url.origin !== 'https://' + redirectHost || url.pathname !== redirectPath || url.username || url.password || url.hash) {
    throw new Error('download_failed');
  }
  return fetch(url, { signal, redirect: 'error' });
}

async function verifiedBytes(installer, source, redirectHost, redirectPath, requireRedirect) {
  const response = await installerResponse(source, AbortSignal.timeout(60000), redirectHost, redirectPath, requireRedirect);
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    throw new Error('download_failed');
  }
  const bytes = Buffer.alloc(installer.size);
  let length = 0;
  for await (const chunk of response.body) {
    if (chunk.length > bytes.length - length) throw new Error('verification_failed');
    bytes.set(chunk, length);
    length += chunk.length;
  }
  if (length !== bytes.length || createHash('sha256').update(bytes).digest('hex') !== installer.sha256) {
    throw new Error('verification_failed');
  }
  return bytes;
}

async function downloadInstaller(installer) {
  if (installer === distroav) {
    try {
      return await verifiedBytes(installer, installer.mirror, 'cn-nb2.rains3.com', installer.mirrorPath, true);
    } catch {
      return verifiedBytes(installer, installer.source, 'release-assets.githubusercontent.com', installer.assetPath);
    }
  }
  return verifiedBytes(installer, installer.source);
}

async function launchInstaller(key, installer, file) {
  const switches = ['/NORESTART', '/NOCLOSEAPPLICATIONS', '/NORESTARTAPPLICATIONS', '/RESTARTEXITCODE=3010'];
  // Leave the NDI installer's license and consent screens enabled.
  if (installer === distroav) switches.push('/SP-', '/VERYSILENT', '/SUPPRESSMSGBOXES', '/MERGETASKS=!RemoveOBSNDI,!AddFirewallEntry');
  const script = String.raw`
$mutex = [Threading.Mutex]::new($false, 'Global\FluentStudio.ReplayEnvironment.Install')
$locked = $false
try {
  try { $locked = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
  if (!$locked) { '{"code":"install_in_progress"}'; return }
  $state = & {
${probe}
  } | ConvertFrom-Json
  if ($state.components.${key}.installed) { '{"code":"already_installed"}'; return }
  if ($state.obsRunning) { '{"code":"obs_running"}'; return }
  # Hold the verified file open without write/delete sharing through elevation.
  $stream = [IO.File]::Open($env:FLUENT_REPLAY_INSTALLER, 'Open', 'Read', 'Read')
  try {
    $hash = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash
    if ($hash -ne '${installer.sha256}') { '{"code":"verification_failed"}'; return }
    if (${runningObs}) { '{"code":"obs_running"}'; return }
    try {
      $process = Start-Process -FilePath $env:FLUENT_REPLAY_INSTALLER -WorkingDirectory ([IO.Path]::GetDirectoryName($env:FLUENT_REPLAY_INSTALLER)) -ArgumentList '${switches.join(' ')}' -Verb RunAs -PassThru -Wait
      @{ code = 'finished'; exitCode = $process.ExitCode } | ConvertTo-Json -Compress
    } catch {
      for ($errorCause = $_.Exception; $errorCause; $errorCause = $errorCause.InnerException) {
        if ($errorCause -is [ComponentModel.Win32Exception] -and $errorCause.NativeErrorCode -eq 1223) {
          '{"code":"uac_cancelled"}'; return
        }
      }
      '{"code":"elevation_failed"}'
    }
  } finally { $stream.Dispose() }
} finally {
  if ($locked) { $mutex.ReleaseMutex() }
  $mutex.Dispose()
}
`;
  // Wait for the installer to finish or for the user to answer the UAC prompt.
  return powershell(script, { timeout: 0, env: { ...process.env, FLUENT_REPLAY_INSTALLER: file } });
}

let installation;
function installReplayEnvironment() {
  if (!installation) installation = runInstallation().finally(() => { installation = null; });
  return installation;
}

// 先装 NDI Runtime，再装 DistroAV。下载完成后和安装退出后都重新探测，分别确认当前环境与安装结果。
async function runInstallation() {
  if (!supportedPlatform()) return checkReplayEnvironment();
  const installedThisRun = [];
  let state, temp;
  try {
    state = await powershell(probe);
    for (const [key, installer] of Object.entries({ ndiRuntime, distroav })) {
      let status = assess(state, installedThisRun);
      if (status.code !== 'missing_components') return status;
      if (state.components[key].installed) continue;
      const fail = (code, message) => result(code, message, state, installedThisRun);
      let bytes;
      try {
        bytes = await downloadInstaller(installer);
      } catch (error) {
        if (error.message === 'verification_failed') {
          return fail('verification_failed', installer.name + ' 安装包与已验证版本不符。请更新客户端或通过官方渠道安装。');
        }
        return fail('download_failed', '无法下载 ' + installer.name + ' 安装包。请检查网络后重试。');
      }
      state = await powershell(probe);
      status = assess(state, installedThisRun);
      if (status.code !== 'missing_components') return status;
      if (state.components[key].installed) continue;
      temp ??= await fs.mkdtemp(path.join(os.tmpdir(), 'fluent-replay-install-'));
      const file = path.join(temp, installer.file);
      await fs.writeFile(file, bytes, { flag: 'wx' });
      const outcome = await launchInstaller(key, installer, file);
      state = await powershell(probe);
      if (outcome.code === 'already_installed') continue;
      if (outcome.code === 'finished' && state.components[key].installed) installedThisRun.push(key);
      if (outcome.code === 'install_in_progress') return fail('install_in_progress', '另一客户端正在安装回放组件，请等待安装完成后再检查。');
      if (outcome.code === 'obs_running') {
        return fail('obs_running', 'OBS 已打开。请在直播或录制结束后关闭 OBS，再继续安装。');
      }
      if (outcome.code === 'uac_cancelled') return fail('uac_cancelled', '已取消管理员授权。再次安装时请允许 Windows 提示。');
      if (outcome.code === 'verification_failed') return fail('verification_failed', installer.name + ' 安装包校验失败。');
      if (outcome.code !== 'finished') return fail('elevation_failed', '无法以管理员身份启动 ' + installer.name + ' 安装程序。');
      if (outcome.exitCode === 3010) return fail('restart_required', '请重启 Windows，然后再次检查回放环境。');
      if (outcome.exitCode === 2 || outcome.exitCode === 5) return fail('installer_cancelled', '已取消 ' + installer.name + ' 安装。');
      if (outcome.exitCode !== 0) return fail('installer_failed', installer.name + ' 安装失败（退出码 ' + outcome.exitCode + '）。');
      if (!state.components[key].installed) return fail('install_unverified', '安装结束后未检测到 ' + installer.name + '。');
    }
    return assess(state, installedThisRun);
  } catch {
    return result(state ? 'install_failed' : 'check_failed', state ? '回放组件安装未完成。请再次检查本机环境。' : '未能检查本机 OBS 和 NDI 安装状态。', state, installedThisRun);
  } finally {
    if (temp) await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { checkReplayEnvironment, installReplayEnvironment };
