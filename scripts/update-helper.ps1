param([Parameter(Mandatory=$true)][string]$PlanPath)
$ErrorActionPreference = 'Stop'
$planFile = [IO.Path]::GetFullPath($PlanPath)
$transaction = Split-Path -Parent $planFile
$logPath = Join-Path $transaction 'helper.log'
$resultPath = Join-Path $transaction 'result.json'
$movedOld = $false
$movedNew = $false
$newProcess = $null
# Publish JSON markers only after the complete UTF-8 file is closed. The client
# and this helper observe these files concurrently on Windows.
function Write-AtomicJson([string]$filename, $value) {
    $temporary = Join-Path (Split-Path -Parent $filename) ('.' + [IO.Path]::GetFileName($filename) + '.' + [Guid]::NewGuid().ToString('N') + '.tmp')
    $bytes = [Text.UTF8Encoding]::new($false).GetBytes((ConvertTo-Json -InputObject $value -Compress))
    $stream = $null
    try {
        $stream = [IO.File]::Open($temporary, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
        $stream.Write($bytes, 0, $bytes.Length)
        $stream.Flush($true)
        $stream.Dispose()
        $stream = $null
        if ([IO.File]::Exists($filename)) { [IO.File]::Replace($temporary, $filename, $null) }
        else { [IO.File]::Move($temporary, $filename) }
    } catch {
        if ($stream) { $stream.Dispose() }
        if ([IO.File]::Exists($temporary)) { Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue }
        throw
    }
}
# 事务目录保留结果供诊断。用户数据目录存在时也写一份，供客户端下次启动读取。
function Write-Result([string]$status, [string]$message) {
    $report = @{status=$status; message=$message; time=[DateTime]::UtcNow.ToString('o'); version=$plan.version; appDir=$plan.appDir}
    Write-AtomicJson $resultPath $report
    if ($plan.userDataDir -and (Test-Path -LiteralPath $plan.userDataDir)) {
        Write-AtomicJson (Join-Path $plan.userDataDir 'update-result.json') $report
    }
}
function Full([string]$value) { return [IO.Path]::GetFullPath($value).TrimEnd('\','/') }
function Same([string]$left, [string]$right) { return [string]::Equals((Full $left), (Full $right), [StringComparison]::OrdinalIgnoreCase) }
function Assert-PlainDirectory([string]$directory) {
    $entry = Get-Item -LiteralPath $directory -Force
    if (-not $entry.PSIsContainer -or ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Update directory must be a real directory.' }
}
# 给 Windows 文件句柄释放留出时间。目录切换和失败回滚共用这段有界重试。
function Move-Retry([string]$source, [string]$destination) {
    for ($attempt=0; $attempt -lt 30; $attempt++) {
        try { Move-Item -LiteralPath $source -Destination $destination -ErrorAction Stop; return }
        catch { if ($attempt -eq 29) { throw }; Start-Sleep -Milliseconds 250 }
    }
}
# Start-Process 接收拼接后的参数串。带空格或引号的值按 Windows 规则转义，以保留参数边界。
function Quote-Argument([string]$value) {
    if ($value -notmatch '[\s"]') { return $value }
    return '"' + ([regex]::Replace($value, '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"'
}
# 新版本携带健康确认参数启动，恢复旧版本时沿用原启动参数。
function Launch-App([bool]$withHealth) {
    $arguments = @($plan.launchArgs)
    if ($withHealth) { $arguments += @('--fluent-update-plan', $planFile, '--fluent-update-token', [string]$plan.token) }
    # The installer host stays hidden; the application must be shown after an
    # explicitly confirmed update, including a recovered previous version.
    $parameters = @{FilePath=(Join-Path $appDir $plan.exeName); WorkingDirectory=$appDir; PassThru=$true; WindowStyle='Normal'}
    if ($arguments.Count) { $parameters.ArgumentList = (($arguments | ForEach-Object { Quote-Argument ([string]$_) }) -join ' ') }
    return Start-Process @parameters
}
try {
    if ((Split-Path -Leaf $planFile) -ne 'plan.json' -or (Split-Path -Leaf $transaction) -notmatch '^\.fluent-update-[a-f0-9]{32}$') { throw 'Invalid update transaction.' }
    Assert-PlainDirectory $transaction
    $plan = Get-Content -LiteralPath $planFile -Raw -Encoding UTF8 | ConvertFrom-Json
    $appDir = Full $plan.appDir
    $appParent = Split-Path -Parent $appDir
    $stage = Join-Path $transaction 'new-app'
    $backup = Join-Path $transaction 'old-app'
    if (-not (Same $plan.transactionDir $transaction) -or -not (Same (Split-Path -Parent $transaction) $appParent) -or -not (Same $plan.stageDir $stage) -or -not (Same $plan.backupDir $backup)) { throw 'Update paths are not isolated siblings.' }
    if ($appDir -eq [IO.Path]::GetPathRoot($appDir).TrimEnd('\') -or $plan.exeName -ne [IO.Path]::GetFileName($plan.exeName) -or $plan.token -notmatch '^[a-f0-9]{64}$' -or $plan.version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid update plan.' }
    Assert-PlainDirectory $appParent
    Assert-PlainDirectory $appDir
    Assert-PlainDirectory $stage
    if ((Test-Path -LiteralPath $backup) -or -not (Test-Path -LiteralPath (Join-Path $stage $plan.exeName)) -or -not (Test-Path -LiteralPath (Join-Path $stage 'resources\app.asar'))) { throw 'Prepared update is incomplete.' }
    Write-AtomicJson (Join-Path $transaction 'helper-ready.json') @{token=$plan.token}
    $deadline = [DateTime]::UtcNow.AddSeconds(120)
    while (-not (Test-Path -LiteralPath (Join-Path $transaction 'commit.json'))) {
        if (Test-Path -LiteralPath (Join-Path $transaction 'cancel.json')) { Write-Result 'cancelled' 'Cancelled before replacement.'; exit 0 }
        if ([DateTime]::UtcNow -gt $deadline) { throw 'Update confirmation timed out.' }
        Start-Sleep -Milliseconds 100
    }
    $commit = Get-Content -LiteralPath (Join-Path $transaction 'commit.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($commit.token -ne $plan.token) { throw 'Invalid update commit.' }
    $oldProcess = Get-Process -Id ([int]$plan.appPid) -ErrorAction SilentlyContinue
    if ($oldProcess -and $plan.appStartedAt -gt 0) {
        $created = [DateTimeOffset]$oldProcess.StartTime.ToUniversalTime()
        if ([Math]::Abs($created.ToUnixTimeMilliseconds() - [double]$plan.appStartedAt) -gt 5000) { $oldProcess = $null }
    }
    if ($oldProcess -and -not $oldProcess.WaitForExit(120000)) { throw 'The original application did not exit; files were not replaced.' }
    if (Test-Path -LiteralPath (Join-Path $transaction 'cancel.json')) { Write-Result 'cancelled' 'Cancelled before replacement.'; exit 0 }
    Move-Retry $appDir $backup
    $movedOld = $true
    Move-Retry $stage $appDir
    $movedNew = $true
    $newProcess = Launch-App $true
    Write-AtomicJson (Join-Path $transaction 'launched.json') @{pid=$newProcess.Id; token=$plan.token}
    $healthDeadline = [DateTime]::UtcNow.AddSeconds([Math]::Max(2,[Math]::Min(120,[int]$plan.healthTimeoutSeconds)))
    while ([DateTime]::UtcNow -lt $healthDeadline) {
        $healthFile = Join-Path $transaction 'health.json'
        if (Test-Path -LiteralPath $healthFile) {
            try {
                $health = Get-Content -LiteralPath $healthFile -Raw -Encoding UTF8 | ConvertFrom-Json
                if ($health.token -eq $plan.token -and $health.version -eq $plan.version -and [int]$health.pid -eq $newProcess.Id) { Write-Result 'installed' 'The new client confirmed successful startup. Previous version retained for recovery.'; exit 0 }
            } catch { }
        }
        if ($newProcess.HasExited) { throw 'The new client exited before confirming successful startup.' }
        Start-Sleep -Milliseconds 150
    }
    throw 'The new client did not confirm successful startup.'
} catch {
    $failure = $_.Exception.Message
    Add-Content -LiteralPath $logPath -Value $failure -Encoding UTF8
    if ($movedOld) {
        try {
            # Only the process started by this transaction can be terminated.
            if ($newProcess -and -not $newProcess.HasExited) { $newProcess.Kill(); $newProcess.WaitForExit(10000) | Out-Null }
            if ($movedNew -and (Test-Path -LiteralPath $appDir)) { Move-Retry $appDir (Join-Path $transaction 'failed-app') }
            if (-not (Test-Path -LiteralPath $appDir) -and (Test-Path -LiteralPath $backup)) { Move-Retry $backup $appDir }
            Write-Result 'rolled-back' $failure
            if (Test-Path -LiteralPath (Join-Path $appDir $plan.exeName)) { $restored = Launch-App $false }
        } catch { Write-Result 'rollback-error' ($failure + '; rollback: ' + $_.Exception.Message) }
    } else { Write-Result 'error' $failure }
    exit 1
}
