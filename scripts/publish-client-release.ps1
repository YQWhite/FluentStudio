param(
    [ValidateSet('lts','replay')][string]$Channel='lts',
    [string]$SshHost='shamiro',
    [string]$NotesFile,
    [ValidateSet('optional','silent','required')][string]$Policy='optional',
    [string[]]$DeltaFrom,
    [switch]$FullOnly
)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'remote-command.ps1')
$taskRoot=Split-Path -Parent $PSScriptRoot
$taskVersionFile = if ($Channel -eq 'replay') { 'replay-version.json' } else { 'package.json' }
$taskPackage=Get-Content -LiteralPath (Join-Path $taskRoot $taskVersionFile) -Raw | ConvertFrom-Json
$taskVersion=$taskPackage.version
if ($taskVersion -notmatch '^\d+\.\d+\.\d+$') { throw 'LTS version must be major.minor.patch.' }
$taskBuildRoot = if ($Channel -eq 'replay') { 'build-replay' } else { 'build-online' }
$taskProduct = if ($Channel -eq 'replay') { 'Fluent-Studio-Replay' } else { 'Fluent-Studio' }
$taskInstaller=Join-Path $taskRoot ($taskBuildRoot+'\releases\'+$taskProduct+'-'+$taskVersion+'-win32-x64-Setup.exe')
if (-not (Test-Path -LiteralPath $taskInstaller)) { throw 'Build the native Windows installer before publishing.' }
if (-not $NotesFile) {
    $taskNotesPrefix = if ($Channel -eq 'replay') { 'UPDATE-REPLAY-' } else { 'UPDATE-' }
    $taskPreferredNotes=Join-Path $taskRoot ('docs\'+$taskNotesPrefix+$taskVersion+'.txt')
    $NotesFile=if (Test-Path -LiteralPath $taskPreferredNotes) { $taskPreferredNotes } else { Join-Path $taskRoot ('docs\RELEASE-'+$taskVersion+'.md') }
}
if (-not (Test-Path -LiteralPath $NotesFile)) { throw 'Create versioned release notes before publishing.' }
if ($SshHost -notmatch '^[a-zA-Z0-9@._-]+$') { throw 'Invalid SSH host.' }
if ($FullOnly -and $DeltaFrom) { throw 'Choose explicit delta bases or FullOnly.' }
if ($Channel -eq 'replay') {
    if ($DeltaFrom) { throw 'Replay publishing currently requires a full installer.' }
    $FullOnly = $true
}
if (!$FullOnly -and !$DeltaFrom) {
    $taskCurrent = Invoke-RestMethod -Uri 'https://fluentapi.shamirocloud.cn/v1/client/releases/latest' -TimeoutSec 15
    if ($taskCurrent.payload.version -and $taskCurrent.payload.version -ne $taskVersion) { $DeltaFrom = @($taskCurrent.payload.version) }
}
$taskDeltas = @{}
foreach ($taskBase in $DeltaFrom) {
    if ($taskBase -notmatch '^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$' -or [version]$taskBase -ge [version]$taskVersion -or $taskDeltas.ContainsKey($taskBase)) { throw 'Invalid or duplicated delta baseline.' }
    $taskDelta = Join-Path $taskRoot ('build-online\releases\Fluent-Studio-'+$taskBase+'-to-'+$taskVersion+'-win32-x64-Delta.zip')
    if (-not (Test-Path -LiteralPath $taskDelta)) {
        & node (Join-Path $PSScriptRoot 'create-update-delta.mjs') --from $taskBase
        if ($LASTEXITCODE -ne 0) { throw 'Could not build a delta. Restore its baseline Setup.exe, or select -FullOnly if no delta is applicable.' }
    }
    $taskDeltas[$taskBase] = $taskDelta
}
$taskNonce=[Guid]::NewGuid().ToString('N')
$taskRemote='/opt/fluentstudio/incoming/release-'+$taskVersion+'-'+$taskNonce
Invoke-FluentRemoteCommand 'ssh' @('-o','BatchMode=yes','-o','ConnectTimeout=15',$SshHost,"umask 077 && mkdir -p '$taskRemote'")
Invoke-FluentRemoteCommand 'scp' @('-o','BatchMode=yes','-o','ConnectTimeout=15',$taskInstaller,"${SshHost}:$taskRemote/setup.exe")
Invoke-FluentRemoteCommand 'scp' @('-o','BatchMode=yes','-o','ConnectTimeout=15',$NotesFile,"${SshHost}:$taskRemote/notes.txt")
$taskDeltaArgs = ''
$taskCleanup = "'$taskRemote/setup.exe' '$taskRemote/notes.txt'"
foreach ($taskBase in ($taskDeltas.Keys | Sort-Object)) {
    $taskRemoteDelta = "$taskRemote/from-$taskBase.zip"
    Invoke-FluentRemoteCommand 'scp' @('-o','BatchMode=yes','-o','ConnectTimeout=15',$taskDeltas[$taskBase],"${SshHost}:$taskRemoteDelta")
    $taskDeltaArgs += " --delta '$taskBase' '$taskRemoteDelta'"
    $taskCleanup += " '$taskRemoteDelta'"
}
Invoke-FluentRemoteCommand 'ssh' @('-o','BatchMode=yes','-o','ConnectTimeout=15',$SshHost,"cd /opt/fluentstudio/api && FLUENT_DATA_DIR=/var/lib/fluentstudio /opt/fluentstudio/runtime/node --env-file=/etc/fluentstudio/service.env cli.mjs publish-release '$taskRemote/setup.exe' --version '$taskVersion' --channel '$Channel' --notes-file '$taskRemote/notes.txt' --policy '$Policy'$taskDeltaArgs && rm -f $taskCleanup && rmdir '$taskRemote'")
Write-Output ($Channel+' client '+$taskVersion+' published through the backend to S3.')
if ($Channel -eq 'lts') {
    # Keep the desktop delivery file current after a successful publication.
    $taskPrimary=Join-Path (Split-Path -Parent $taskRoot) 'Fluent Studio Setup.exe'
    $taskPrimaryTemp=$taskPrimary+'.publishing-'+[Guid]::NewGuid().ToString('N')
    $taskPrimaryMetadata=Get-Content -LiteralPath ($taskInstaller+'.json') -Raw | ConvertFrom-Json
    $taskPrimaryMetadata.file=[IO.Path]::GetFileName($taskPrimary)
    $taskPrimaryBackupRoot=Join-Path $taskRoot '.local'
    [IO.Directory]::CreateDirectory($taskPrimaryBackupRoot)|Out-Null
    $taskPrimaryBackup=Join-Path $taskPrimaryBackupRoot ('primary-installer-backup-'+[Guid]::NewGuid().ToString('N')+'.exe')
    try {
        [IO.File]::Copy($taskInstaller,$taskPrimaryTemp)
        if ([IO.File]::Exists($taskPrimary)) { [IO.File]::Replace($taskPrimaryTemp,$taskPrimary,$taskPrimaryBackup) }
        else { [IO.File]::Move($taskPrimaryTemp,$taskPrimary) }
        [IO.File]::WriteAllText($taskPrimary+'.json',($taskPrimaryMetadata|ConvertTo-Json -Depth 4)+[Environment]::NewLine,[Text.UTF8Encoding]::new($false))
        Write-Output ('Desktop installer refreshed: '+$taskVersion)
    } finally { if ([IO.File]::Exists($taskPrimaryTemp)) { [IO.File]::Delete($taskPrimaryTemp) } }
}
