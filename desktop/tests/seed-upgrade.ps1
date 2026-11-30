# Install an older fixture with the real NSIS recipe on a disposable Windows runner.
param([Parameter(Mandatory)][string]$MakeNsis)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'This fixture requires a disposable GitHub-hosted runner'
}
$stage = Join-Path $env:RUNNER_TEMP chgrid-upgrade
$profileDir = Join-Path $env:APPDATA ChatGrid
$appDir = Join-Path $env:LOCALAPPDATA Programs/ChatGrid
$registration = 'HKCU:/Software/Microsoft/Windows/CurrentVersion/Uninstall/ChatGrid'
foreach ($path in @($stage, $appDir, $profileDir, $registration)) {
    if (Test-Path -LiteralPath $path) { throw "Expected fresh fixture path: $path" }
}
New-Item -ItemType Directory -Path "$stage/dist/payload","$stage/installer",$profileDir | Out-Null
Copy-Item installer/chatgrid.nsi "$stage/installer"
Set-Content "$stage/dist/payload/chatgrid.exe" 'Older fixture payload'
Set-Content "$stage/dist/uninstall-files.nsh" 'Delete "$INSTDIR\chatgrid.exe"' -Encoding ascii
& $MakeNsis /V2 /DVERSION=0.0.0 "$stage/installer/chatgrid.nsi"
if ($LASTEXITCODE) { throw 'Could not build the old setup fixture' }
$install = Start-Process "$stage/dist/ChatGrid-0.0.0-windows-x64.exe" -ArgumentList /S -WindowStyle Hidden -Wait -PassThru
if ($install.ExitCode -or (Get-ItemProperty $registration).DisplayVersion -ne '0.0.0') { throw 'Fixture installation failed' }
Set-Content "$stage/servers.json" '{"entries":[{"url":"https://example.invalid/grid/"}]}'
Set-Content "$stage/preferences.json" '{"mono":true}'
Copy-Item "$stage/servers.json","$stage/preferences.json" $profileDir
