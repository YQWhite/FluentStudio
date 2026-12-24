param([switch]$Publish)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw '请先安装 Node.js 24 LTS。' }
if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'node_modules\bytenode'))) {
    & npm.cmd ci
    if ($LASTEXITCODE -ne 0) { throw 'npm ci 失败。' }
}
$buildArgs = @('scripts/protect.mjs')
if ($Publish) { $buildArgs += '--publish' }
& node @buildArgs
if ($LASTEXITCODE -ne 0) { throw '受保护客户端构建失败。' }
# protect.mjs validates service exports and all client artifacts before replacing
# local deliveries, then performs remote publication as its final phase.
