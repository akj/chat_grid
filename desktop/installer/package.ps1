param([string]$MakeNsis = "makensis")
$ErrorActionPreference = "Stop"
Push-Location "$PSScriptRoot/.."
try {
    $metadata = cargo metadata --locked --no-deps --format-version 1 | ConvertFrom-Json
    if ($LASTEXITCODE) { throw "Cargo metadata failed" }
    $version = ($metadata.packages | Where-Object name -eq 'chatgrid').version
    if ($version -notmatch '^\d+\.\d+\.\d+$') { throw "Expected a release version" }
    cargo build --release --locked
    if ($LASTEXITCODE) { throw "Cargo build failed" }
    $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
    $vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
    if (!$vs) { throw "Install the x64 Visual C++ build tools" }
    $crt = Get-ChildItem "$vs/VC/Redist/MSVC/*/x64/Microsoft.VC*.CRT" -Directory |
        Sort-Object { [version]$_.Parent.Parent.Name } -Descending | Select-Object -First 1
    if (!$crt) { throw "Missing x64 Visual C++ redistributable" }
    $payload = New-Item -ItemType Directory -Force "dist/payload"
    $binary = Join-Path $metadata.target_directory 'x86_64-pc-windows-msvc/release/chatgrid.exe'
    $dlls = Get-ChildItem $crt.FullName -Filter '*.dll' -File
    $files = @((Get-Item $binary)) + @($dlls)
    $notices = Join-Path (Resolve-Path dist) 'Third-party notices.txt'
    $wx = if ($env:WXWIDGETS_DIR) { $env:WXWIDGETS_DIR } else { Join-Path (Split-Path $binary) 'wxWidgets' }
    & "$PSScriptRoot/notices.ps1" -Destination $notices -WxSource $wx
    $files += Get-Item -LiteralPath $notices
    $unknown = Get-ChildItem $payload.FullName | Where-Object Name -notin $files.Name
    if ($unknown) { throw "Unexpected files in installer staging directory: $($unknown.Name)" }
    foreach ($file in $files) { Copy-Item -LiteralPath $file.FullName -Destination $payload.FullName -Force }
    $files | ForEach-Object { 'Delete "$INSTDIR\' + $_.Name + '"' } | Set-Content -Encoding ascii dist/uninstall-files.nsh
    & $MakeNsis "/DVERSION=$version" installer/chatgrid.nsi
    if ($LASTEXITCODE) { throw "NSIS build failed" }
} finally { Pop-Location }
