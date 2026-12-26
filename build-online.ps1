param([switch]$Publish)
$ErrorActionPreference = 'Stop'
if ($Publish) { throw '构建不再自动发布。此命令只生成本地客户端。' }
Set-Location -LiteralPath $PSScriptRoot
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw '请先安装 Node.js 24 LTS。' }
if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'node_modules\electron'))) {
    & npm.cmd ci
    if ($LASTEXITCODE -ne 0) { throw 'npm ci 失败。' }
}
$buildArgs = @('scripts/package.mjs')
& node @buildArgs
if ($LASTEXITCODE -ne 0) { throw '客户端构建失败。' }
