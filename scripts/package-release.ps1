param(
    [switch]$SkipTests,
    [switch]$IncludeNodeModules,
    [string]$OutDir = "dist"
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$Pkg = Get-Content (Join-Path $Root "bridge\package.json") -Raw | ConvertFrom-Json
$Version = if ($Pkg.version) { $Pkg.version } else { "1.0.0" }
$PkgName = "ATEM-PROG-v$Version"
$OutBase = Join-Path $Root $OutDir
$StageDir = Join-Path $OutBase $PkgName
$ZipPath = Join-Path $OutBase "$PkgName.zip"

$Node = Get-Command node -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source
if (-not $Node -and (Test-Path "C:\Program Files\nodejs\node.exe")) {
    $Node = "C:\Program Files\nodejs\node.exe"
}

if (-not $SkipTests) {
    if (-not $Node) { throw "Node.js not found on PATH for pre-release verification." }
    Write-Host "Running pre-release verification suite..."
    & $Node tests/run-tests.js
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    & $Node tests/soak.js --duration=4
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    & $Node tests/run-browser-tests.js
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

if (Test-Path $StageDir) { Remove-Item $StageDir -Recurse -Force }
if (Test-Path $ZipPath) { Remove-Item $ZipPath -Force }
New-Item -ItemType Directory -Path $StageDir -Force | Out-Null

$RootFiles = @(
    "ATEM-PROG.html", "remote.html", "gfx-output.html", "launcher.html",
    "style.css", "LICENSE", "README.md",
    "Launch-ATEM-PROG.bat", "Launch-ATEM-PROG.command", "Create-Dock-Shortcut.bat",
    "ATEM-PROG.exe"
)
foreach ($f in $RootFiles) {
    $src = Join-Path $Root $f
    if (Test-Path $src) { Copy-Item $src (Join-Path $StageDir $f) -Force }
}

$AppBundle = Join-Path $Root "ATEM-PROG.app"
if (Test-Path $AppBundle) {
    Copy-Item $AppBundle (Join-Path $StageDir "ATEM-PROG.app") -Recurse -Force
}

$Dirs = @("assets", "css", "js", "docs", "launcher", "Thumbnails")
foreach ($d in $Dirs) {
    $srcDir = Join-Path $Root $d
    if (Test-Path $srcDir) {
        Copy-Item $srcDir (Join-Path $StageDir $d) -Recurse -Force
    }
}

$BridgeDest = Join-Path $StageDir "bridge"
New-Item -ItemType Directory -Path $BridgeDest -Force | Out-Null
Get-ChildItem (Join-Path $Root "bridge") | ForEach-Object {
    if ($_.Name -eq "node_modules" -and -not $IncludeNodeModules) { return }
    if ($_.Extension -eq ".log") { return }
    Copy-Item $_.FullName (Join-Path $BridgeDest $_.Name) -Recurse -Force
}

$MacApp = Join-Path $StageDir "ATEM-PROG.app"
if (Test-Path $MacApp) {
    $MacPayload = Join-Path $MacApp "Contents\Resources\ATEM-PROG"
    New-Item -ItemType Directory -Path $MacPayload -Force | Out-Null

    $MacPayloadFiles = @("ATEM-PROG.html", "remote.html", "gfx-output.html", "launcher.html", "style.css")
    foreach ($f in $MacPayloadFiles) {
        $src = Join-Path $StageDir $f
        if (Test-Path $src) { Copy-Item $src (Join-Path $MacPayload $f) -Force }
    }

    foreach ($d in @("assets", "css", "js", "Thumbnails")) {
        $srcDir = Join-Path $StageDir $d
        if (Test-Path $srcDir) { Copy-Item $srcDir (Join-Path $MacPayload $d) -Recurse -Force }
    }

    $MacBridge = Join-Path $MacPayload "bridge"
    New-Item -ItemType Directory -Path $MacBridge -Force | Out-Null
    Get-ChildItem (Join-Path $StageDir "bridge") | ForEach-Object {
        if ($_.Name -eq "node_modules" -or $_.Extension -eq ".log") { return }
        Copy-Item $_.FullName (Join-Path $MacBridge $_.Name) -Recurse -Force
    }

    $PayloadHashes = foreach ($File in Get-ChildItem -LiteralPath $MacPayload -File -Recurse | Sort-Object FullName) {
        $RelativePath = $File.FullName.Substring($MacPayload.Length)
        $FileHash = Get-FileHash -LiteralPath $File.FullName -Algorithm SHA256
        "$RelativePath`:$($FileHash.Hash)"
    }
    $PayloadHashInput = [Text.Encoding]::UTF8.GetBytes(($PayloadHashes -join "`n"))
    $Sha256 = [Security.Cryptography.SHA256]::Create()
    try {
        $PayloadFingerprint = [BitConverter]::ToString($Sha256.ComputeHash($PayloadHashInput)).Replace("-", "").ToLowerInvariant()
    }
    finally {
        $Sha256.Dispose()
    }
    [System.IO.File]::WriteAllText((Join-Path $MacPayload "app-version.txt"), "$Version-$PayloadFingerprint")
}

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$ZipStream = [System.IO.File]::Open($ZipPath, [System.IO.FileMode]::Create, [System.IO.FileAccess]::ReadWrite)
$ZipArchive = New-Object -TypeName System.IO.Compression.ZipArchive -ArgumentList @($ZipStream, [System.IO.Compression.ZipArchiveMode]::Create, $false)
try {
    $MacExecutableMode = [int]::Parse("81ED0000", [Globalization.NumberStyles]::HexNumber)
    $MacExecutables = @(
        "ATEM-PROG.app/Contents/MacOS/ATEM-PROG",
        "Launch-ATEM-PROG.command"
    )
    foreach ($File in Get-ChildItem -LiteralPath $StageDir -File -Recurse -Force) {
        $RelativePath = $File.FullName.Substring($StageDir.Length).TrimStart([char[]]@('\', '/'))
        $EntryName = $RelativePath.Replace('\', '/')
        $Entry = [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
            $ZipArchive,
            $File.FullName,
            $EntryName,
            [System.IO.Compression.CompressionLevel]::Optimal
        )
        if ($MacExecutables -contains $EntryName) {
            $Entry.ExternalAttributes = $MacExecutableMode
        }
    }
}
finally {
    $ZipArchive.Dispose()
}

$ZipStream.Dispose()
$ZipInfo = Get-Item $ZipPath
$FileCount = (Get-ChildItem $StageDir -Recurse -File).Count
$SizeMb = [Math]::Round($ZipInfo.Length / 1MB, 2)
Write-Host "Packaged $FileCount files -> $ZipPath ($SizeMb MB)"
