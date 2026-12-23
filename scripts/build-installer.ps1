param(
    [Parameter(Mandatory=$true)][string]$InputZip,
    [Parameter(Mandatory=$true)][string]$Destination,
    [Parameter(Mandatory=$true)][string]$Version,
    [ValidateSet('lts','replay')][string]$Channel='lts'
)
$ErrorActionPreference='Stop'

# 流式计算归档和安装包的摘要，构建机无需额外加载 PowerShell 模块。
function Get-InstallerSha256([string]$Path) {
    $hasher=[Security.Cryptography.SHA256]::Create()
    try {
        $stream=[IO.File]::OpenRead($Path)
        try { return ,($hasher.ComputeHash($stream)) }
        finally { $stream.Dispose() }
    } finally { $hasher.Dispose() }
}

$taskRoot=Split-Path -Parent $PSScriptRoot
$taskReplay=$Channel -eq 'replay'
$taskProduct=if($taskReplay){'Fluent Studio Replay'}else{'Fluent Studio'}
$taskIdentity=if($taskReplay){'FluentStudioReplay'}else{'FluentStudio'}
$taskApplicationName=$taskProduct+'.exe'
$taskUninstallerName='Uninstall '+$taskProduct+'.exe'
if($Version -notmatch '^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$'){throw 'Installer version must be major.minor.patch.'}
$taskInput=[IO.Path]::GetFullPath($InputZip)
$taskOutput=[IO.Path]::GetFullPath($Destination)
if(-not(Test-Path -LiteralPath $taskInput -PathType Leaf)){throw 'Internal protected archive is missing.'}
if(Test-Path -LiteralPath $taskOutput){throw 'Installer already exists. Use a new version or a different test destination.'}
$taskProject=Join-Path $taskRoot 'installer\FluentStudioSetup.csproj'
$taskWork=Join-Path ([IO.Path]::GetTempPath()) ('fluent-installer-build-'+[Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($taskWork)|Out-Null
try {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    Add-Type -AssemblyName System.IO.Compression
    $taskAssembly=Join-Path $taskWork 'AssemblyInfo.cs'
    $taskAssemblyText=@"
using System.Reflection;
[assembly: AssemblyTitle("$taskProduct Setup")]
[assembly: AssemblyProduct("$taskProduct")]
[assembly: AssemblyCompany("ShamiroCloud")]
[assembly: AssemblyDescription("$taskProduct Windows Installer")]
[assembly: AssemblyVersion("$Version.0")]
[assembly: AssemblyFileVersion("$Version.0")]
"@
    [IO.File]::WriteAllText($taskAssembly,$taskAssemblyText,[Text.Encoding]::UTF8)
    $taskManifest=Join-Path $taskWork 'app.manifest'
    [IO.File]::WriteAllText($taskManifest,@"
<?xml version="1.0" encoding="utf-8"?>
<assembly manifestVersion="1.0" xmlns="urn:schemas-microsoft-com:asm.v1">
  <assemblyIdentity version="1.0.0.0" name="ShamiroCloud.$taskIdentity.Setup" />
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3"><security><requestedPrivileges><requestedExecutionLevel level="asInvoker" uiAccess="false" /></requestedPrivileges></security></trustInfo>
  <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1"><application><supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}" /></application></compatibility>
  <application xmlns="urn:schemas-microsoft-com:asm.v3"><windowsSettings><dpiAware xmlns="http://schemas.microsoft.com/SMI/2005/WindowsSettings">true/pm</dpiAware><dpiAwareness xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">PerMonitorV2</dpiAwareness></windowsSettings></application>
</assembly>
"@,[Text.Encoding]::UTF8)
    $taskUninstaller=Join-Path $taskWork $taskUninstallerName
    $taskStub=Join-Path $taskWork 'SetupStub.exe'
    # Pin reference APIs to .NET 4.8, independently of the runtime installed on the build host.
    function Build-InstallerExecutable([string]$Target,[bool]$Uninstall) {
        $taskAssemblyName=[IO.Path]::GetFileNameWithoutExtension($Target)
        $taskCompileRoot=Join-Path $taskWork ('compile-'+[Guid]::NewGuid().ToString('N'))
        $taskObjectRoot=(Join-Path $taskCompileRoot 'obj')+[IO.Path]::DirectorySeparatorChar
        $taskCompileArgs=@('build',$taskProject,'--configuration','Release','--output',(Join-Path $taskCompileRoot 'bin'),'--nologo',
            ('-p:InstallerAssemblyInfo='+$taskAssembly),('-p:ApplicationManifest='+$taskManifest),
            ('-p:AssemblyName='+$taskAssemblyName),('-p:BaseIntermediateOutputPath='+$taskObjectRoot),
            ('-p:MSBuildProjectExtensionsPath='+$taskObjectRoot),('-p:InstallerUninstall='+$Uninstall.ToString().ToLowerInvariant()),
            ('-p:InstallerReplay='+$taskReplay.ToString().ToLowerInvariant()),'-p:UseSharedCompilation=false')
        & dotnet @taskCompileArgs
        if($LASTEXITCODE -ne 0){throw 'The .NET 4.8 installer compilation failed.'}
        [IO.File]::Copy((Join-Path (Join-Path $taskCompileRoot 'bin') ($taskAssemblyName+'.exe')),$Target)
    }
    Build-InstallerExecutable $taskUninstaller $true
    Build-InstallerExecutable $taskStub $false
    $taskInner=Join-Path $taskWork 'payload.zip'
    [IO.File]::Copy($taskInput,$taskInner)
    $taskArchive=[IO.Compression.ZipFile]::Open($taskInner,[IO.Compression.ZipArchiveMode]::Update)
    try {
        if(-not $taskArchive.GetEntry($taskApplicationName) -or -not $taskArchive.GetEntry('resources/app.asar')){throw 'Internal archive must have a flat protected client root.'}
        $taskReservedNames=@($taskUninstallerName,'.fluent-install-files.json','.fluent-install-history.json')
        if($taskReplay){
            if($taskArchive.Entries | Where-Object { $_.FullName.TrimEnd('/') -in ($taskReservedNames+@('Fluent Studio.exe','Uninstall Fluent Studio.exe')) }){
                throw 'Replay input archive contains installer-owned or main app files.'
            }
        }else{
            foreach($taskReserved in $taskReservedNames){if($taskArchive.GetEntry($taskReserved)){throw 'Internal input archive already contains installer-owned files.'}}
        }
        $taskEntry=[IO.Compression.ZipFileExtensions]::CreateEntryFromFile($taskArchive,$taskUninstaller,$taskUninstallerName,[IO.Compression.CompressionLevel]::Optimal)
        $taskEntry.LastWriteTime=[DateTimeOffset]::new(2000,1,1,0,0,0,[TimeSpan]::Zero)
        $taskFiles=@($taskArchive.Entries|Where-Object{-not $_.FullName.EndsWith('/')}|ForEach-Object{$_.FullName})+@('.fluent-install-files.json','.fluent-install-history.json')
        $taskHistory=$taskArchive.CreateEntry('.fluent-install-history.json',[IO.Compression.CompressionLevel]::Optimal)
        $taskHistory.LastWriteTime=[DateTimeOffset]::new(2000,1,1,0,0,0,[TimeSpan]::Zero)
        $taskHistoryWriter=[IO.StreamWriter]::new($taskHistory.Open(),[Text.UTF8Encoding]::new($false))
        try{$taskHistoryWriter.Write((@{previousVersion=$null;currentVersion=$Version}|ConvertTo-Json -Compress))}finally{$taskHistoryWriter.Dispose()}
        $taskInstallManifest=@{product=$taskProduct;version=$Version;files=$taskFiles}|ConvertTo-Json -Depth 4 -Compress
        $taskEntry=$taskArchive.CreateEntry('.fluent-install-files.json',[IO.Compression.CompressionLevel]::Optimal)
        $taskEntry.LastWriteTime=[DateTimeOffset]::new(2000,1,1,0,0,0,[TimeSpan]::Zero)
        $taskWriter=[IO.StreamWriter]::new($taskEntry.Open(),[Text.UTF8Encoding]::new($false))
        try{$taskWriter.Write($taskInstallManifest)}finally{$taskWriter.Dispose()}
    } finally{$taskArchive.Dispose()}
    $taskPayloadSize=(Get-Item -LiteralPath $taskInner).Length
    $taskStubSize=(Get-Item -LiteralPath $taskStub).Length
    if($taskPayloadSize -gt 1GB -or $taskPayloadSize -lt 100 -or ($taskStubSize+$taskPayloadSize+80) -gt 1GB){throw 'Installer exceeds the one-GiB release limit.'}
    $taskPayloadHash=Get-InstallerSha256 $taskInner
    $taskFooter=New-Object byte[] 80
    [Array]::Copy([Text.Encoding]::ASCII.GetBytes('FLUENT_STUDIO_SETUP_V1'),$taskFooter,22)
    [Array]::Copy([BitConverter]::GetBytes([UInt64]$taskStubSize),0,$taskFooter,32,8)
    [Array]::Copy([BitConverter]::GetBytes([UInt64]$taskPayloadSize),0,$taskFooter,40,8)
    [Array]::Copy($taskPayloadHash,0,$taskFooter,48,32)
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($taskOutput))|Out-Null
    $taskWrite=[IO.File]::Open($taskOutput,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    try {
        foreach($taskPart in @($taskStub,$taskInner)){$taskRead=[IO.File]::OpenRead($taskPart);try{$taskRead.CopyTo($taskWrite)}finally{$taskRead.Dispose()}}
        $taskWrite.Write($taskFooter,0,$taskFooter.Length)
    } finally{$taskWrite.Dispose()}
    $taskInstallerHash=Get-InstallerSha256 $taskOutput
    $taskMetadata=@{version=$Version;channel=$Channel.ToLowerInvariant();platform='win32';arch='x64';packageFormat='installer';file=[IO.Path]::GetFileName($taskOutput);size=(Get-Item -LiteralPath $taskOutput).Length;sha256=([BitConverter]::ToString($taskInstallerHash)).Replace('-','').ToLowerInvariant();payloadOffset=$taskStubSize;payloadSize=$taskPayloadSize;payloadSha256=([BitConverter]::ToString($taskPayloadHash)).Replace('-','').ToLowerInvariant()}
    [IO.File]::WriteAllText($taskOutput+'.json',($taskMetadata|ConvertTo-Json -Depth 4)+[Environment]::NewLine,[Text.UTF8Encoding]::new($false))
    Write-Output ($taskMetadata|ConvertTo-Json -Compress)
} finally {
    $taskResolved=[IO.Path]::GetFullPath($taskWork)
    if([IO.Path]::GetDirectoryName($taskResolved).TrimEnd('\') -ne ([IO.Path]::GetTempPath()).TrimEnd('\') -or -not [IO.Path]::GetFileName($taskResolved).StartsWith('fluent-installer-build-')){throw 'Unsafe installer build cleanup path.'}
    Remove-Item -LiteralPath $taskResolved -Recurse -Force
}
