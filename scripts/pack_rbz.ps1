$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$SrcDir = Join-Path $Root 'src'
$DistDir = Join-Path $Root 'dist'
$Entry = Get-Content -LiteralPath (Join-Path $SrcDir 'snapbuild.rb') -Encoding UTF8 -Raw
if ($Entry -notmatch "(?m)^\s*VERSION\s*=\s*'(\d+\.\d+\.\d+)'" ) { throw 'Missing extension version' }
$Version = $Matches[1]
$RbzPath = Join-Path $DistDir "SnapBuild_v$Version.rbz"
New-Item -ItemType Directory -Force -Path $DistDir | Out-Null
if (Test-Path -LiteralPath $RbzPath) { throw "Package already exists: $RbzPath" }
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$Archive = [System.IO.Compression.ZipFile]::Open($RbzPath, [System.IO.Compression.ZipArchiveMode]::Create)
try {
    foreach ($File in Get-ChildItem -LiteralPath $SrcDir -File -Recurse) {
        $Name = $File.FullName.Substring($SrcDir.Length + 1).Replace('\', '/')
        [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($Archive, $File.FullName, $Name) | Out-Null
    }
} finally {
    $Archive.Dispose()
}
Write-Host "Built $RbzPath ($((Get-Item -LiteralPath $RbzPath).Length) bytes)"
