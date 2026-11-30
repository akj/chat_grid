# Run on the disposable Windows CI runner, after the per-user installation test.
param([Parameter(Mandatory)][string]$Setup, [Parameter(Mandatory)][string]$Executable)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'This test exercises the installed application on a disposable GitHub-hosted runner.'
}
$originalProfile = $env:APPDATA
$Executable = (Get-Item -LiteralPath $Executable).FullName
$env:APPDATA = (New-Item -ItemType Directory -Path (Join-Path $env:RUNNER_TEMP ('chgrid-update-' + [guid]::NewGuid()))).FullName
$previous = $null
$reopened = $null
try {
    $previous = Start-Process $Executable -WindowStyle Hidden -PassThru
    if (!$previous.WaitForInputIdle(15000)) {throw 'The initial client did not start.'}
    $setupProcess = Start-Process $Setup -WindowStyle Hidden -PassThru -ArgumentList @(
        "/UPDATEPID=$($previous.Id)", "/UPDATESTART=$($previous.StartTime.ToFileTimeUtc())"
    )
    if ($setupProcess.WaitForExit(1500)) {throw 'Update setup exited while the original client was running.'}
    if (!$previous.CloseMainWindow()) { $previous.Kill() }
    if (!$previous.WaitForExit(10000)) {throw 'The original test client did not exit.'}
    if (!$setupProcess.WaitForExit(60000) -or $setupProcess.ExitCode -ne 0) {throw 'Update installation failed.'}
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    do {
        $reopened = Get-Process -Name chatgrid -ErrorAction SilentlyContinue |
            Where-Object { $_.Path -eq $Executable -and $_.Id -ne $previous.Id } | Select-Object -First 1
        if ($reopened) {break}
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    if (!$reopened) {
        $paths = (Get-Process -Name chatgrid -ErrorAction SilentlyContinue).Path -join ', '
        throw "Expected the updated client at $Executable. Running ChatGrid paths: $paths"
    }
    if (!$reopened.WaitForInputIdle(15000)) {throw 'The reopened client did not become ready.'}
} finally {
    foreach ($instance in @($reopened, $previous)) {
        if ($instance -and !$instance.HasExited) {
            if (!$instance.CloseMainWindow() -or !$instance.WaitForExit(5000)) { $instance.Kill(); $instance.WaitForExit() }
        }
    }
    $env:APPDATA = $originalProfile
}
