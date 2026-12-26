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
$taskBuildRoot = if ($Channel -eq 'replay') { 'build-open-source\replay' } else { 'build-open-source\studio' }
$taskProduct = if ($Channel -eq 'replay') { 'Fluent-Studio-Replay' } else { 'Fluent-Studio' }
$taskInstaller=Join-Path $taskRoot ($taskBuildRoot+'\releases\'+$taskProduct+'-'+$taskVersion+'-open-source-win32-x64-Setup.exe')
if (-not (Test-Path -LiteralPath $taskInstaller)) { throw 'Build the native Windows installer before publishing.' }
$taskInstallerMetadata=Get-Content -LiteralPath ($taskInstaller+'.json') -Raw | ConvertFrom-Json
$taskInstallerHash=(Get-FileHash -LiteralPath $taskInstaller -Algorithm SHA256).Hash.ToLowerInvariant()
if ($taskInstallerMetadata.version -ne $taskVersion -or $taskInstallerMetadata.sha256 -ne $taskInstallerHash -or $taskInstallerMetadata.size -ne (Get-Item -LiteralPath $taskInstaller).Length) { throw 'Installer metadata does not match the current source version and package.' }
if (-not $NotesFile) {
    $taskNotesPrefix = if ($Channel -eq 'replay') { 'UPDATE-REPLAY-' } else { 'UPDATE-' }
    $taskPreferredNotes=Join-Path $taskRoot ('docs\'+$taskNotesPrefix+$taskVersion+'.txt')
    $NotesFile=if (Test-Path -LiteralPath $taskPreferredNotes) { $taskPreferredNotes } else { Join-Path $taskRoot ('docs\RELEASE-'+$taskVersion+'.md') }
}
if (-not (Test-Path -LiteralPath $NotesFile)) { throw 'Create versioned release notes before publishing.' }
if ($SshHost -notmatch '^[a-zA-Z0-9@._-]+$') { throw 'Invalid SSH host.' }
if ($FullOnly -and $DeltaFrom) { throw 'Choose explicit delta bases or FullOnly.' }
if (!$FullOnly -and !$DeltaFrom) {
    $taskCurrent = Invoke-RestMethod -Uri ('https://fluentapi.shamirocloud.cn/v1/client/releases/latest?channel='+$Channel) -TimeoutSec 15
    if ($taskCurrent.payload.version -and $taskCurrent.payload.version -ne $taskVersion) { $DeltaFrom = @($taskCurrent.payload.version) }
}
$taskDeltas = @{}
foreach ($taskBase in $DeltaFrom) {
    if ($taskBase -notmatch '^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$' -or [version]$taskBase -ge [version]$taskVersion -or $taskDeltas.ContainsKey($taskBase)) { throw 'Invalid or duplicated delta baseline.' }
    $taskDelta = Join-Path $taskRoot ($taskBuildRoot+'\releases\'+$taskProduct+'-'+$taskBase+'-to-'+$taskVersion+'-win32-x64-Delta.zip')
    if (-not (Test-Path -LiteralPath $taskDelta)) {
        try {
            & node (Join-Path $PSScriptRoot 'create-update-delta.mjs') --from $taskBase --channel $Channel --target $taskInstaller --output $taskDelta
            if ($LASTEXITCODE -ne 0) { throw 'Delta validation failed.' }
        } catch { Write-Warning ('Delta unavailable for '+$taskBase+'; publishing the complete installer.'); continue }
    }
    $taskDeltaMetadataPath=$taskDelta+'.json'
    if (-not (Test-Path -LiteralPath $taskDeltaMetadataPath)) { Write-Warning ('Delta has no reconstruction record; using the complete installer for '+$taskBase); continue }
    $taskDeltaMetadata=Get-Content -LiteralPath $taskDeltaMetadataPath -Raw | ConvertFrom-Json
    if (-not $taskDeltaMetadata.reconstructed -or $taskDeltaMetadata.targetSha256 -ne $taskInstallerHash -or $taskDeltaMetadata.from -ne $taskBase -or $taskDeltaMetadata.version -ne $taskVersion -or $taskDeltaMetadata.channel -ne $Channel -or $taskDeltaMetadata.sha256 -ne (Get-FileHash -LiteralPath $taskDelta -Algorithm SHA256).Hash.ToLowerInvariant()) { Write-Warning ('Delta does not match this installer; using the complete package for '+$taskBase); continue }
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
$taskRemoteLog=Join-Path $taskRoot ('.local\publish-'+$Channel+'-'+$taskVersion+'.log')
[IO.Directory]::CreateDirectory((Split-Path -Parent $taskRemoteLog))|Out-Null
$taskPreviousPreference=$ErrorActionPreference
try {
    $ErrorActionPreference='Continue'
    $taskActiveText=& ssh -o BatchMode=yes -o ConnectTimeout=15 $SshHost 'cat /var/lib/fluentstudio/deploy/current.json' 2>$taskRemoteLog
    $taskActiveExit=$LASTEXITCODE
} finally { $ErrorActionPreference=$taskPreviousPreference }
if ($taskActiveExit -ne 0) { throw 'Cannot read the active backend release.' }
$taskActive=($taskActiveText -join [Environment]::NewLine)|ConvertFrom-Json
$taskRemoteApi=$taskActive.release+'/api'
if ($taskRemoteApi -notmatch '^/opt/fluentstudio/releases/[A-Za-z0-9._-]+/api$') { throw 'Invalid active backend path.' }
# Publication is immutable. A lost SSH reply is checked against the public manifest, never blindly repeated.
try {
    $ErrorActionPreference='Continue'
    & ssh -o BatchMode=yes -o ConnectTimeout=15 $SshHost "cd '$taskRemoteApi' && FLUENT_DATA_DIR=/var/lib/fluentstudio /opt/fluentstudio/runtime/node --env-file=/etc/fluentstudio/service.env cli.mjs publish-release '$taskRemote/setup.exe' --version '$taskVersion' --channel '$Channel' --notes-file '$taskRemote/notes.txt' --policy '$Policy' --bundled-ui$taskDeltaArgs" 2>>$taskRemoteLog
    $taskPublishExit=$LASTEXITCODE
} finally { $ErrorActionPreference=$taskPreviousPreference }
$taskPublished=Invoke-RestMethod -Uri ('https://fluentapi.shamirocloud.cn/v1/client/releases/latest?channel='+$Channel) -TimeoutSec 20
if ($taskPublished.payload.version -ne $taskVersion -or $taskPublished.payload.sha256 -ne $taskInstallerHash) { throw ('Published manifest does not match the local installer (SSH exit '+$taskPublishExit+'). See '+$taskRemoteLog) }
Invoke-FluentRemoteCommand 'ssh' @('-o','BatchMode=yes','-o','ConnectTimeout=15',$SshHost,"rm -f $taskCleanup && rmdir '$taskRemote'")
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
