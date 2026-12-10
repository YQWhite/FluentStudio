const { execFile } = require('node:child_process');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const { createInterface } = require('node:readline');

const encodeCommand = script => Buffer.from(script, 'utf16le').toString('base64');
const powerShell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const presentMonSha256 = 'b2a706bc6ad475749e3b7e3409263aa1e6906d45bdcf993f6dbc0f660188f1af';

function captureCommand(sourcePath, nonce) {
  if (!/^[a-z]:[\\/]/i.test(sourcePath) || !/^[a-f0-9]{32}$/.test(nonce)) throw new Error('Invalid capture parameters');
  const source = Buffer.from(sourcePath, 'utf8').toString('base64');
  return `
$ErrorActionPreference = 'Stop'
$source = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${source}'))
$system = [Environment]::SystemDirectory
$trace = 'FluentStudio-${nonce}'
$tool = [IO.Path]::Combine($system, $trace + '.exe')
$pipe = [IO.Pipes.NamedPipeClientStream]::new('.', $trace, [IO.Pipes.PipeDirection]::InOut, [IO.Pipes.PipeOptions]::Asynchronous, [Security.Principal.TokenImpersonationLevel]::Identification)
$capture = $null
$writer = $null
$created = $false
$running = $false
function New-CaptureProcess([string] $arguments) {
  $info = [Diagnostics.ProcessStartInfo]::new($tool, $arguments)
  $info.WorkingDirectory = $system
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $info.EnvironmentVariables['PATH'] = $system
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  return [Diagnostics.Process]::Start($info)
}
try {
  $pipe.Connect(5000)
  $writer = [IO.StreamWriter]::new($pipe, [Text.UTF8Encoding]::new($false), 4096, $true)
  $startByte = [byte[]]::new(1)
  $start = $pipe.ReadAsync($startByte, 0, 1)
  if (!$start.Wait(1800000) -or $start.Result -ne 1 -or $startByte[0] -ne 1) { return }
  $reader = [IO.File]::Open($source, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
  try {
    if ($reader.Length -ne 980320) { throw 'Unexpected PresentMon size' }
    $hash = [Security.Cryptography.SHA256]::Create()
    try { $digest = [BitConverter]::ToString($hash.ComputeHash($reader)).Replace('-', '').ToLowerInvariant() }
    finally { $hash.Dispose() }
    if ($digest -ne '${presentMonSha256}') { throw 'PresentMon integrity check failed' }
    # Create and execute a private copy in the Windows system directory, outside user-writable app paths.
    $reader.Position = 0
    $copy = [IO.File]::Open($tool, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    $created = $true
    try { $reader.CopyTo($copy) } finally { $copy.Dispose() }
  } finally { $reader.Dispose() }
  $capture = New-CaptureProcess ('--process_name cs2.exe --v1_metrics --output_stdout --no_console_stats --no_track_input --no_track_gpu --no_track_display --session_name ' + $trace + ' --timed 1800 --terminate_after_timed')
  $running = $true
  $warning = $capture.StandardError.ReadToEndAsync()
  $stop = $pipe.ReadAsync([byte[]]::new(1), 0, 1)
  $line = $capture.StandardOutput.ReadLineAsync()
  $watch = [Diagnostics.Stopwatch]::StartNew()
  $nextFlush = 100
  while (!$stop.IsCompleted -and $watch.Elapsed.TotalSeconds -lt 1805) {
    if (!$line.Wait(100)) { $writer.Flush(); continue }
    if ($null -eq $line.Result) { break }
    $writer.WriteLine($line.Result)
    if ($watch.ElapsedMilliseconds -ge $nextFlush) {
      $writer.Flush()
      $nextFlush = $watch.ElapsedMilliseconds + 100
    }
    $line = $capture.StandardOutput.ReadLineAsync()
  }
  if (!$stop.IsCompleted) {
    if ($warning.Wait(500) -and $warning.Result -match 'access denied|administrative privileges|local group') { $writer.WriteLine('!permission') }
    elseif ($capture.HasExited -and $capture.ExitCode -ne 0) { $writer.WriteLine('!unavailable') }
  }
} catch {
  if ($writer -and $pipe.IsConnected) { try { $writer.WriteLine('!unavailable') } catch {} }
} finally {
  if ($running) {
    try {
      $cleanup = New-CaptureProcess ('--session_name ' + $trace + ' --terminate_existing_session')
      try { if (!$cleanup.WaitForExit(2500)) { $cleanup.Kill() } } finally { $cleanup.Dispose() }
    } catch {}
    try { if (!$capture.WaitForExit(1500)) { $capture.Kill(); $capture.WaitForExit(1500) | Out-Null } } catch {}
    $capture.Dispose()
  }
  if ($created) { try { [IO.File]::Delete($tool) } catch {} }
  if ($writer) { try { $writer.Dispose() } catch {} }
  $pipe.Dispose()
}
`;
}

function launchElevatedCapture(executable, { onLine, onStatus }, launch = execFile) {
  const nonce = crypto.randomBytes(16).toString('hex');
  const address = '\\\\.\\pipe\\FluentStudio-' + nonce;
  let connection, stopped = false, connected = false, startRequested = false, failed = false, timer;
  const server = net.createServer(socket => {
    if (stopped || connected) { socket.destroy(); return; }
    connected = true;
    clearTimeout(timer);
    connection = socket;
    socket.on('error', () => socket.destroy());
    server.close();
    onStatus('waiting');
    if (startRequested) socket.write(Buffer.from([1]));
    createInterface({ input: socket }).on('line', line => {
      if (stopped) return;
      if (line === '!permission' || line === '!unavailable') {
        failed = true;
        onStatus(line.slice(1));
      } else onLine(line);
    });
    socket.on('close', () => {
      if (!stopped && !failed) finish('unavailable');
      else close();
    });
  });
  const finish = status => {
    if (!stopped) onStatus(status);
    close();
  };
  function close() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    connection?.destroy();
    if (server.listening) server.close();
  }
  server.on('error', () => finish('unavailable'));
  onStatus('requesting');
  server.listen(address, () => {
    if (stopped) { server.close(); return; }
    let command;
    try { command = encodeCommand(captureCommand(executable, nonce)); }
    catch { finish('unavailable'); return; }
    const launcher = `
$ErrorActionPreference = 'Stop'
try {
  $ps = [IO.Path]::Combine([Environment]::SystemDirectory, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  Start-Process -FilePath $ps -WorkingDirectory ([Environment]::SystemDirectory) -ArgumentList '-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand ${command}' -Verb RunAs -WindowStyle Hidden
} catch {
  $issue = $_.Exception
  while ($null -ne $issue) {
    if ($issue -is [ComponentModel.Win32Exception] -and $issue.NativeErrorCode -eq 1223) { exit 122 }
    $issue = $issue.InnerException
  }
  exit 1
}
`;
    launch(powerShell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodeCommand(launcher)],
      { windowsHide: true, timeout: 120000, maxBuffer: 4096 }, error => {
        if (stopped || connected) return;
        if (error) finish(error.code === 122 ? 'cancelled' : 'unavailable');
        else timer = setTimeout(() => finish('unavailable'), 10000);
      });
  });
  return {
    // 采集请求可能先于协助进程就绪，先记下启动意图，连接建立后补发。
    begin() {
      if (stopped || startRequested) return;
      startRequested = true;
      connection?.write(Buffer.from([1]));
    },
    close,
  };
}

module.exports = { launchElevatedCapture, captureCommand };
