param([string]$ClientDirectory, [string]$Destination, [ValidateSet('Fluent Studio.exe','Fluent Studio Replay.exe')][string]$ExeName = 'Fluent Studio.exe')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type -AssemblyName System.IO.Compression
$taskClientRoot = [System.IO.Path]::GetFullPath($ClientDirectory)
$taskPackagePath = [System.IO.Path]::GetFullPath($Destination)
if (-not (Test-Path -LiteralPath (Join-Path $taskClientRoot $ExeName))) { throw 'Protected client EXE missing.' }
if (-not (Test-Path -LiteralPath (Join-Path $taskClientRoot 'resources\app.asar'))) { throw 'Protected client ASAR missing.' }
[System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($taskPackagePath)) | Out-Null
if (Test-Path -LiteralPath $taskPackagePath) { throw 'Release archive already exists; publish a new version rather than changing an existing package.' }
$taskStream=[System.IO.File]::Open($taskPackagePath,[System.IO.FileMode]::CreateNew)
$taskArchive=[System.IO.Compression.ZipArchive]::new($taskStream,[System.IO.Compression.ZipArchiveMode]::Create,$false,[System.Text.Encoding]::UTF8)
try {
    $taskPrefix=$taskClientRoot.TrimEnd('\','/')+[System.IO.Path]::DirectorySeparatorChar
    foreach ($taskFile in Get-ChildItem -LiteralPath $taskClientRoot -File -Recurse -Force) {
        if (($taskFile.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -or -not $taskFile.FullName.StartsWith($taskPrefix,[System.StringComparison]::OrdinalIgnoreCase)) { throw 'Release contains an invalid path.' }
        $taskEntry=$taskFile.FullName.Substring($taskPrefix.Length).Replace('\','/')
        [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($taskArchive,$taskFile.FullName,$taskEntry,[System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
    }
} finally { $taskArchive.Dispose(); $taskStream.Dispose() }
Write-Output ('Created flat update archive: ' + $taskPackagePath)
