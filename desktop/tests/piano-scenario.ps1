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
$deadline = [DateTime]::UtcNow.AddSeconds(5)
while ($grid.Current.IsOffscreen -or -not $grid.Current.IsKeyboardFocusable -or -not $grid.Current.IsEnabled) {
    if ([DateTime]::UtcNow -ge $deadline) { throw "Grid not ready for piano: offscreen=$($grid.Current.IsOffscreen), focusable=$($grid.Current.IsKeyboardFocusable), enabled=$($grid.Current.IsEnabled)" }
    $activeMenu = Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
    $menuHandle = [IntPtr]$activeMenu.Current.NativeWindowHandle
    Write-Output "Piano setup: grid offscreen=$($grid.Current.IsOffscreen), focusable=$($grid.Current.IsKeyboardFocusable), menu handle=$menuHandle."
    Piano-Key $menuHandle 27
    Start-Sleep -Milliseconds 100
}
$grid.SetFocus()
Piano-Key $gridHandle 39
Start-Sleep -Milliseconds 250
Piano-Key $gridHandle 39
Piano-WaitHistory 'Piano fixture'
Piano-Key $gridHandle 13
Piano-WaitHistory 'begin playing Piano fixture'
[void][ChatGridTestDesktop]::PostMessage($gridHandle, 0x007B, $gridHandle, [IntPtr](-1))
$pianoCommands = Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
Find-NamedElement $pianoCommands 'Play demo: Enter' | Out-Null
Invoke-Element (Find-NamedElement $pianoCommands 'Open piano help: ?')
$pianoHelp = Find-NamedElement $root 'Piano commands' -ControlType ([Windows.Automation.ControlType]::Window)
$helpDocument = $pianoHelp.FindFirst([Windows.Automation.TreeScope]::Descendants, $documentCondition)
if (-not $helpDocument.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1).Contains('Start, pause, or resume recording')) { throw 'Piano help did not use the shared command document.' }
Invoke-Element (Find-NamedElement $pianoHelp 'Close' -ControlType ([Windows.Automation.ControlType]::Button))
Wait-DialogClosed 'Piano commands'
Wait-MainReady $window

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
$deadline = [DateTime]::UtcNow.AddSeconds(10)
while (-not (Test-Path -LiteralPath $env:CHGRID_UI_PIANO_PLAYBACK_MARKER)) {
    if ([DateTime]::UtcNow -ge $deadline) { throw 'The second real client did not receive the recorded piano note.' }
    Start-Sleep -Milliseconds 25
}
Piano-Key $gridHandle 13
Piano-WaitHistory 'Demo playback started.'
Start-Sleep -Milliseconds 100
Piano-Key $gridHandle 27
Piano-WaitHistory 'Stopped piano.'
Piano-Key $gridHandle 67
Piano-WaitHistory '2, 0, 40'
[void][ChatGridTestDesktop]::PostMessage($gridHandle, 0x007B, $gridHandle, [IntPtr](-1))
$actions = Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
# The global palette is virtualized; find the command through its normal type-to-find control.
foreach ($character in 'Manage items'.ToCharArray()) {
    [void][ChatGridTestDesktop]::PostMessage([IntPtr]$actions.Current.NativeWindowHandle,0x0102,[IntPtr][int]$character,[IntPtr]::Zero)
}
Invoke-Element (Find-NamedElement $actions 'Manage items: Z')
$actions = Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
Find-NamedElement $actions 'Edit' | Out-Null
Find-NamedElement $actions 'Pick up' | Out-Null

Write-Output 'PASS: native piano entry, preset routing, live keys, repeat-safe recording/pause/resume, recording policy, playback, demo and exit.'
