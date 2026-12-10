const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const coordinator = 'udp://shamirocloud.cn:50084';
const publicPort = 42533;
const binaries = Object.freeze({
  'easytier-core.exe': 'da7eb2d24b5416f3d3407636949e964a0750e3f9dc53a828cb6799a57ead445d',
  'easytier-cli.exe': 'd8783e851e944b44a9b71b39fd02f227ec0a2a82b3165c55ead5dd32dcde53a1',
  'wintun.dll': 'e5da8447dc2c320edc0fc52fa01885c103de8c118481f683643cacc3220dafce',
});
const newPairingCode = () => 'FLR1-' + crypto.randomBytes(24).toString('base64url');
function pairNetwork(code, role) {
  const clean = typeof code === 'string' ? code.trim() : '';
  if (!/^FLR1-[A-Za-z0-9_-]{32}$/.test(clean)) throw new Error('请输入主机生成的完整远程配对码');
  const digest = label => crypto.createHash('sha256').update(label + '\0' + clean).digest();
  const group = digest('fluent-replay-network');
  // Give each room a small private subnet instead of routing an entire RFC1918 range.
  const base = `10.214.${group[0]}.`, last = group[1] & 252;
  const main = base + (last + 1), replay = base + (last + 2);
  return { code: clean, name: 'fluent-replay-' + group.toString('hex', 2, 18),
    secret: digest('fluent-replay-secret').toString('hex'), ip: role === 'main' ? main : replay,
    peer: role === 'main' ? replay : main };
}
function clientConfig(room, adapter) {
  const direct = net.isIPv4(room.publicBind) || net.isIPv4(room.publicPeer);
  const bind = net.isIPv4(room.publicBind) ? `udp://${room.publicBind}:${publicPort}` : 'udp://0.0.0.0:0';
  const peer = net.isIPv4(room.publicPeer) ? `udp://${room.publicPeer}:${publicPort}` : direct ? '' : coordinator;
  return `instance_name = "${adapter}"
ipv4 = "${room.ip}/30"
listeners = ["${bind}"]
${peer ? `[[peer]]\nuri = "${peer}"\n` : ''}

[network_identity]
network_name = "${room.name}"
network_secret = "${room.secret}"

[flags]
dev_name = "${adapter}"
disable_encryption = false
p2p_only = true
disable_relay_data = true
relay_network_whitelist = "none"
disable_relay_kcp = true
disable_relay_quic = true
disable_tcp_hole_punching = true
disable_upnp = true
`;
}

// 增删本次配对的 NDI 外部源时保留已有地址和用户配置，返回值表示本次是否实际修改文件。
function ndiExternalSource(file, ip, add) {
  if (!/^10\.214\./.test(ip) || !net.isIPv4(ip)) throw new Error('无效的副机虚拟地址');
  let config;
  try { config = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (!add) return false;
    config = {};
  }
  const object = value => value && typeof value === 'object' && !Array.isArray(value);
  if (!object(config) || (config.ndi != null && !object(config.ndi)) ||
      (config.ndi?.networks != null && !object(config.ndi.networks)) ||
      (config.ndi?.networks?.ips != null && typeof config.ndi.networks.ips !== 'string'))
    throw new Error('无法识别 NDI 外部源配置');
  const networks = ((config.ndi ??= {}).networks ??= {});
  const list = (networks.ips || '').split(',').map(value => value.trim()).filter(Boolean);
  if (list.includes(ip) === add) return false;
  networks.ips = (add ? [...list, ip] : list.filter(value => value !== ip)).join(',');
  const tmp = file + '.fluent-' + crypto.randomUUID();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n', { flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
  return true;
}

const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const encode = value => Buffer.from(value, 'utf16le').toString('base64');
const payload = value => Buffer.from(value, 'utf8').toString('base64');

// Keep the elevated process tied to a pipe. Copy hash-verified code to an administrator-owned
// directory before loading it, so swapping files in the per-user app install cannot elevate code.
function elevatedCommand(directory, room, nonce, role) {
  const name = 'FluentReplay-' + nonce;
  const cfg = payload(clientConfig(room, name));
  const entries = Object.entries(binaries).map(([file, hash]) => `Copy-Verified '${file}' '${hash}'`).join('\n');
  const ndiPorts = "'5960-5999','6960-6999','7960-7999'";
  const ports = role === 'main' ? "'42532'," + ndiPorts : ndiPorts;
  const direct = net.isIPv4(room.publicBind) || net.isIPv4(room.publicPeer);
  const allowPublic = net.isIPv4(room.publicBind) && net.isIPv4(room.peerEgress)
    ? `New-NetFirewallRule -Name "$tag-public" -DisplayName 'Fluent Replay public endpoint (session)' -Direction Inbound -Action Allow -Protocol UDP -LocalPort ${publicPort} -LocalAddress '${room.publicBind}' -RemoteAddress '${room.peerEgress}' -Program $core | Out-Null` : '';
  return `
$ErrorActionPreference = 'Stop'
$env:PATH = [Environment]::SystemDirectory
$env:PSModulePath = [IO.Path]::Combine($PSHOME,'Modules')
Get-ChildItem Env:ET_* | ForEach-Object { Remove-Item -LiteralPath ('Env:' + $_.Name) }
$from = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${payload(directory)}'))
$tag = '${name}'
$dir = [IO.Path]::Combine([Environment]::SystemDirectory, $tag)
$pipe = [IO.Pipes.NamedPipeClientStream]::new('.', $tag, [IO.Pipes.PipeDirection]::InOut, [IO.Pipes.PipeOptions]::Asynchronous, [Security.Principal.TokenImpersonationLevel]::Identification)
$writer = $null
$engine = $null
$created = $false
function Copy-Verified($name, $expected) {
  $inputFile = [IO.File]::Open([IO.Path]::Combine($from,$name),'Open','Read','Read')
  try {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $actual = [BitConverter]::ToString($sha.ComputeHash($inputFile)).Replace('-','').ToLowerInvariant() } finally { $sha.Dispose() }
    if ($actual -ne $expected) { throw 'integrity' }
    $inputFile.Position = 0
    $target = [IO.File]::Open([IO.Path]::Combine($dir,$name),'CreateNew','Write','None')
    try { $inputFile.CopyTo($target) } finally { $target.Dispose() }
  } finally { $inputFile.Dispose() }
}
try {
  $pipe.Connect(5000)
  $writer = [IO.StreamWriter]::new($pipe,[Text.UTF8Encoding]::new($false))
  $writer.AutoFlush = $true
  $control = [byte[]]::new(1)
  $stop = $pipe.ReadAsync($control,0,1)
  if (Test-Path -LiteralPath $dir) { throw 'collision' }
  [IO.Directory]::CreateDirectory($dir) | Out-Null
  $created = $true
  ${entries}
  $config = [IO.Path]::Combine($dir,'node.toml')
  [IO.File]::WriteAllBytes($config,[Convert]::FromBase64String('${cfg}'))
  $rpc = '127.0.0.1:0'
  ${direct ? `$reservation = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
  $reservation.Start()
  try { $rpc = $reservation.LocalEndpoint.ToString() } finally { $reservation.Stop() }` : ''}
  $core = [IO.Path]::Combine($dir,'easytier-core.exe')
  $engine = Start-Process -FilePath $core -WorkingDirectory $dir -ArgumentList ('-c "' + $config + '" --console-log-level off -r ' + $rpc) -PassThru -WindowStyle Hidden
  $timer = [Diagnostics.Stopwatch]::StartNew()
  do {
    if ($stop.Wait(250) -or $engine.HasExited) { return }
    $adapter = Get-NetIPAddress -IPAddress '${room.ip}' -ErrorAction SilentlyContinue | Where-Object { $_.InterfaceAlias -eq $tag -and $_.AddressState -eq 'Preferred' } | Select-Object -First 1
  } until ($adapter -or $timer.Elapsed.TotalSeconds -ge 18)
  if (!$adapter) { throw 'adapter' }
  New-NetFirewallRule -Name "$tag-tcp" -DisplayName 'Fluent Replay P2P (session)' -Direction Inbound -Action Allow -Protocol TCP -LocalPort ${ports} -InterfaceAlias $tag -LocalAddress '${room.ip}' -RemoteAddress '${room.peer}' | Out-Null
  New-NetFirewallRule -Name "$tag-udp" -DisplayName 'Fluent Replay P2P (session)' -Direction Inbound -Action Allow -Protocol UDP -LocalPort ${ndiPorts} -InterfaceAlias $tag -LocalAddress '${room.ip}' -RemoteAddress '${room.peer}' | Out-Null
  ${allowPublic}
  $writer.WriteLine('ready')
  while (!$engine.HasExited) {
    if (!$stop.Wait(750)) { continue }
    if ($stop.Result -ne 1 -or $control[0] -ne 2 -or $rpc -eq '127.0.0.1:0') { break }
    $cli = Start-Process -FilePath ([IO.Path]::Combine($dir,'easytier-cli.exe')) -WorkingDirectory $dir -ArgumentList @('-p',$rpc,'connector','add','${coordinator}') -PassThru -WindowStyle Hidden
    try {
      if (!$cli.WaitForExit(4000)) { $cli.Kill(); throw 'connector timeout' }
      if ($cli.ExitCode -ne 0) { throw 'connector failed' }
    } finally { $cli.Dispose() }
    $writer.WriteLine('fallback')
    $stop = $pipe.ReadAsync($control,0,1)
  }
} catch {
  if ($writer) { try { $writer.WriteLine('failed') } catch {} }
} finally {
  if ($engine) { try { if (!$engine.HasExited) { $engine.Kill(); $engine.WaitForExit(3000) | Out-Null }; $engine.Dispose() } catch {} }
  Remove-NetFirewallRule -Name "$tag-tcp","$tag-udp","$tag-public" -ErrorAction SilentlyContinue
  if ($created) {
    foreach ($name in @('node.toml','easytier-core.exe','easytier-cli.exe','wintun.dll')) {
      try { [IO.File]::Delete([IO.Path]::Combine($dir,$name)) } catch {}
    }
    try { [IO.Directory]::Delete($dir) } catch {}
  }
  if ($writer) { $writer.Dispose() }
  $pipe.Dispose()
}
`;
}

function startReplayP2p(directory, room, role, onClose) {
  if (process.platform !== 'win32' || !directory || !Object.keys(binaries).every(name => fs.existsSync(path.join(directory, name))))
    throw new Error('缺少 EasyTier 组件，请安装包含远程回放组件的客户端');
  if (Object.values(os.networkInterfaces()).flat().some(nic => nic?.address === room.ip || nic?.address === room.peer))
    throw new Error('远程回放虚拟地址与当前网络冲突，请在主机重新生成配对码');
  const nonce = crypto.randomBytes(8).toString('hex');
  const address = '\\\\.\\pipe\\FluentReplay-' + nonce;
  let conn, timer, stopped = false, started = false, resolve, reject;
  const ready = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  // 就绪前通过启动 Promise 返回失败，就绪后由关闭回调通知控制器连接已断开。
  const finish = message => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    server.close();
    conn?.destroy();
    if (started) onClose?.(message);
    else reject(new Error(message || '远程网络启动已取消'));
  };
  const server = net.createServer(socket => {
    if (stopped || conn) { socket.destroy(); return; }
    conn = socket;
    server.close();
    let response = '';
    socket.setEncoding('utf8');
    socket.on('data', data => {
      response += data;
      if (response.length > 128 || response.includes('failed')) {
        finish('无法创建 EasyTier 网络，请确认已允许管理员授权，并检查 Windows 防火墙');
      } else if (/(?:^|\n)ready\r?\n/.test(response) && !started) {
        clearTimeout(timer); started = true; resolve();
      }
    });
    socket.on('error', () => finish('EasyTier 连接已停止'));
    socket.on('close', () => finish('EasyTier 连接已停止'));
  });
  server.once('error', () => finish('无法启动 EasyTier 网络助手'));
  server.listen(address, () => {
    if (stopped) return;
    timer = setTimeout(() => finish('启动 EasyTier 超时，请检查是否允许了管理员授权'), 75000);
    const command = encode(elevatedCommand(directory, room, nonce, role));
    const run = `
try {
  Start-Process -FilePath '${powershell.replace(/'/g, "''")}' -WorkingDirectory ([Environment]::SystemDirectory) -ArgumentList ('-NoProfile -NonInteractive -EncodedCommand ' + $env:FLUENT_REPLAY_P2P_COMMAND) -Verb RunAs -WindowStyle Hidden -ErrorAction Stop
} catch {
  $issue = $_.Exception
  while ($issue) {
    if ($issue -is [ComponentModel.Win32Exception] -and $issue.NativeErrorCode -eq 1223) { exit 122 }
    $issue = $issue.InnerException
  }
  exit 1
}
`;
    try {
      execFile(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encode(run)], {
        windowsHide: true, timeout: 75000, maxBuffer: 4096,
        env: { ...process.env, FLUENT_REPLAY_P2P_COMMAND: command },
      }, error => {
        if (error && !started) finish(error.code === 122 ? '已取消 EasyTier 管理员授权' : '未能启动 EasyTier 管理员助手');
      });
    } catch { finish('未能启动 EasyTier 管理员助手'); }
  });
  let fallbackSent = false;
  return { ready, close: () => finish(''), fallback() {
    if (!started || stopped || fallbackSent) return;
    fallbackSent = true;
    conn.write(Buffer.from([2]));
  } };
}

module.exports = { binaries, newPairingCode, pairNetwork, clientConfig, ndiExternalSource, startReplayP2p, elevatedCommand };
