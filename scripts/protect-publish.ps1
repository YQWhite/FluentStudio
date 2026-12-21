param(
    [ValidateSet('lts','replay')][string]$Channel = 'lts',
    [string]$SshHost = 'shamiro',
    [string]$RemoteRoot = '/opt/fluentstudio',
    [string]$RemoteData = '/var/lib/fluentstudio',
    [string]$ServiceUser = 'fluentstudio'
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'remote-command.ps1')
$projectRoot = Split-Path -Parent $PSScriptRoot
$taskBuildRoot = if ($Channel -eq 'replay') { 'build-replay' } else { 'build-online' }
$bundlePath = Join-Path $projectRoot ($taskBuildRoot + '\cloud-ui\ui.bundle.gz')
$buildInfoPath = Join-Path $projectRoot ($taskBuildRoot + '\cloud-ui\build.json')
if (-not (Test-Path -LiteralPath $bundlePath)) { throw 'UI bundle is missing. Run the protected build first.' }
$buildInfo = Get-Content -LiteralPath $buildInfoPath -Raw | ConvertFrom-Json
if ($buildInfo.version -notmatch '^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?$') { throw 'Invalid version.' }
if ($SshHost -notmatch '^[a-zA-Z0-9@._-]+$') { throw 'Invalid SSH host.' }
if ($ServiceUser -notmatch '^[a-z_][a-z0-9_-]*$') { throw 'Invalid service user.' }
if ($RemoteRoot -notmatch '^/[a-zA-Z0-9/_-]+$' -or $RemoteData -notmatch '^/[a-zA-Z0-9/_-]+$') { throw 'Remote paths must be absolute paths without spaces or shell characters.' }
$incomingName = 'ui-' + $buildInfo.version + '-' + [Guid]::NewGuid().ToString('N') + '.bundle.gz'
$remoteIncoming = "$RemoteRoot/incoming/$incomingName"
Write-Host 'Uploading UI to the server through SSH...'
Invoke-FluentRemoteCommand 'ssh' @('-o','BatchMode=yes','-o','ConnectTimeout=15',$SshHost,"umask 077 && mkdir -p '$RemoteRoot/incoming'")
Invoke-FluentRemoteCommand 'scp' @('-o','BatchMode=yes','-o','ConnectTimeout=15',$bundlePath,"${SshHost}:$remoteIncoming")
Invoke-FluentRemoteCommand 'ssh' @('-o','BatchMode=yes','-o','ConnectTimeout=15',$SshHost,"chmod 600 '$remoteIncoming' && cd '$RemoteRoot/api' && FLUENT_DATA_DIR='$RemoteData' node cli.mjs publish '$remoteIncoming' --remove-source && chown -R '${ServiceUser}:${ServiceUser}' '$RemoteData/ui'")
Write-Host ('UI v' + $buildInfo.version + ' published. The server holds encryption/signing keys; the client contains only the public verification key.')
