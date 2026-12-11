# 一键打包 秒筑 SnapBuild 为 SketchUp 标准 .rbz 安装包
$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$SrcDir = Join-Path $Root 'src'
$DistDir = Join-Path $Root 'dist'
$Version = '0.3.1'
$ZipPath = Join-Path $DistDir "SnapBuild_v$Version.zip"
$RbzPath = Join-Path $DistDir "SnapBuild_v$Version.rbz"

New-Item -ItemType Directory -Force -Path $DistDir | Out-Null
if (Test-Path $ZipPath) { Remove-Item -Force $ZipPath }
if (Test-Path $RbzPath) { Remove-Item -Force $RbzPath }

Compress-Archive -Path (Join-Path $SrcDir '*') -DestinationPath $ZipPath -CompressionLevel Optimal
Move-Item -Force $ZipPath $RbzPath

$sizeKB = [math]::Round((Get-Item $RbzPath).Length / 1024, 1)
Write-Host "打包完成: $RbzPath ($sizeKB KB)" -ForegroundColor Green
