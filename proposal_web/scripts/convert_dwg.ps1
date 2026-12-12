param(
    [Parameter(Mandatory=$true)][string]$InputDwg,
    [Parameter(Mandatory=$true)][string]$OutputDxf
)

$acc = "C:\Program Files\Autodesk\AutoCAD 2020\accoreconsole.exe"
if (!(Test-Path $acc)) {
    Write-Error "AutoCAD 2020 accoreconsole.exe not found at $acc"
    exit 1
}

$inAbs = (Resolve-Path $InputDwg).Path
$outDir = Split-Path -Parent $OutputDxf
if ($outDir -and !(Test-Path $outDir)) {
    New-Item -ItemType Directory -Force -Path $outDir | Out-Null
}
if (Test-Path $OutputDxf) { Remove-Item $OutputDxf -Force }

$tmpScr = Join-Path $env:TEMP ("snapbuild_dxfout_" + [Guid]::NewGuid().ToString("N") + ".scr")
$scr = "_.DXFOUT`r`n$OutputDxf`r`n16`r`n"
[System.IO.File]::WriteAllText($tmpScr, $scr, [System.Text.Encoding]::ASCII)

try {
    & $acc /i "$inAbs" /s "$tmpScr" | Out-Null
} finally {
    if (Test-Path $tmpScr) { Remove-Item $tmpScr -Force }
}

if (Test-Path $OutputDxf) {
    $fi = Get-Item $OutputDxf
    Write-Output "OK: $($fi.FullName) ($($fi.Length) bytes)"
} else {
    Write-Error "Failed to produce DXF: $OutputDxf"
    exit 2
}
