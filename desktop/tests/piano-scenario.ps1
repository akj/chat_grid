# Dot-sourced by ui-smoke.ps1 after normal real-grid authentication and editing.
function Piano-Key([IntPtr]$Handle, [int]$Code, [int]$HoldMilliseconds = 30) {
    [void][ChatGridTestDesktop]::PostMessage($Handle, 0x0100, [IntPtr]$Code, [IntPtr]::Zero)
    Start-Sleep -Milliseconds $HoldMilliseconds
    [void][ChatGridTestDesktop]::PostMessage($Handle, 0x0101, [IntPtr]$Code, [IntPtr]::Zero)
}
function Piano-History {
    $history = Find-NamedElement $window 'History' -ControlType ([Windows.Automation.ControlType]::Document)
    return $history.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1)
}
function Piano-WaitHistory([string]$Text) {
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    do {
        if ((Piano-History).Contains($Text)) { return }
        if ([DateTime]::UtcNow -ge $deadline) { throw "Piano did not report '$Text'. History: $(Piano-History)" }
        Start-Sleep -Milliseconds 50
    } while ($true)
}
$menuHandle = [IntPtr]$editor.Current.NativeWindowHandle
Piano-Key $menuHandle 27
Piano-Key $menuHandle 27
$grid.SetFocus()
Piano-Key $gridHandle 39
Start-Sleep -Milliseconds 250
Piano-Key $gridHandle 39
Piano-WaitHistory 'Piano fixture'
Piano-Key $gridHandle 13
Piano-WaitHistory 'begin playing Piano fixture'
Piano-Key $gridHandle 50
Piano-WaitHistory 'electric_piano'
$preferences = Get-Content -LiteralPath $preferencesFile -Raw | ConvertFrom-Json
if ($preferences.item_enabled) { throw 'Piano preset key changed the global item layer.' }
Piano-Key $gridHandle 65
[void][ChatGridTestDesktop]::PostMessage($gridHandle, 0x0100, [IntPtr]90, [IntPtr]::Zero)
[void][ChatGridTestDesktop]::PostMessage($gridHandle, 0x0100, [IntPtr]90, [IntPtr]::Zero)
Piano-WaitHistory 'Recording started.'
Start-Sleep -Milliseconds 100
if ((Piano-History).Contains('Recording paused.')) { throw 'Holding record toggled it twice.' }
[void][ChatGridTestDesktop]::PostMessage($gridHandle, 0x0101, [IntPtr]90, [IntPtr]::Zero)
Piano-Key $gridHandle 13
Piano-WaitHistory 'Stop recording before playback.'
Piano-Key $gridHandle 90
Piano-WaitHistory 'Recording paused.'
Piano-Key $gridHandle 90
Piano-WaitHistory 'Recording resumed.'
Piano-Key $gridHandle 65 80
Piano-Key $gridHandle 67
Piano-WaitHistory 'Recording stopped.'
Piano-Key $gridHandle 88
Piano-WaitHistory 'Playback started.'
Start-Sleep -Milliseconds 250
Piano-Key $gridHandle 13
Piano-WaitHistory 'Demo playback started.'
Start-Sleep -Milliseconds 100
Piano-Key $gridHandle 27
Piano-WaitHistory 'Stopped piano.'
Piano-Key $gridHandle 67
Piano-WaitHistory '2, 0, 40'
Write-Output 'PASS: native piano entry, preset routing, live keys, repeat-safe recording/pause/resume, recording policy, playback, demo and exit.'
