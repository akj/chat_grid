function Assert-PianoPlaybackBlocked([int]$Key) {
    $baseline=(Get-ItemHistory).Length
    Send-ItemKey $gridHandle $Key
    $deadline=[DateTime]::UtcNow.AddSeconds(10)
    do {
        $history=Get-ItemHistory
        $fresh=$history.Substring([Math]::Min($baseline,$history.Length))
        if ($fresh.Contains('Stop recording before playback.')) { return }
        if ([DateTime]::UtcNow -ge $deadline) { throw "Piano key $Key did not report fresh recording denial. History: $history" }
        Start-Sleep -Milliseconds 50
    } while ($true)
}

Send-ItemKey $gridHandle 39
Start-Sleep -Milliseconds 250
Send-ItemKey $gridHandle 39
Wait-ItemHistory 'Piano fixture'
Send-ItemKey $gridHandle 13
Wait-ItemHistory 'begin playing Piano fixture'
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

Send-ItemKey $gridHandle 50
Wait-ItemHistory 'electric_piano'
$preferences = Get-Content -LiteralPath $preferencesFile -Raw | ConvertFrom-Json
if ($preferences.item_enabled) { throw 'Piano preset key changed the global item layer.' }
Send-ItemKey $gridHandle 65
[void][ChatGridTestDesktop]::PostMessage($gridHandle, 0x0100, [IntPtr]90, [IntPtr]::Zero)
[void][ChatGridTestDesktop]::PostMessage($gridHandle, 0x0100, [IntPtr]90, [IntPtr]::Zero)
Wait-ItemHistory 'Recording started.'
Start-Sleep -Milliseconds 100
if ((Get-ItemHistory).Contains('Recording paused.')) { throw 'Holding record toggled it twice.' }
[void][ChatGridTestDesktop]::PostMessage($gridHandle, 0x0101, [IntPtr]90, [IntPtr]::Zero)
Assert-PianoPlaybackBlocked 13
Assert-PianoPlaybackBlocked 88
Send-ItemKey $gridHandle 90
Wait-ItemHistory 'Recording paused.'
Assert-PianoPlaybackBlocked 13
Assert-PianoPlaybackBlocked 88
Send-ItemKey $gridHandle 90
Wait-ItemHistory 'Recording resumed.'
Send-ItemKey $gridHandle 65 80
Send-ItemKey $gridHandle 67
Wait-ItemHistory 'Recording stopped.'
Send-ItemKey $gridHandle 88
Wait-ItemHistory 'Playback started.'
$deadline = [DateTime]::UtcNow.AddSeconds(10)
while (-not (Test-Path -LiteralPath $env:CHGRID_UI_PIANO_PLAYBACK_MARKER)) {
    if ([DateTime]::UtcNow -ge $deadline) { throw 'The second real client did not receive the recorded piano note.' }
    Start-Sleep -Milliseconds 25
}
Send-ItemKey $gridHandle 13
Wait-ItemHistory 'Demo playback started.'
Start-Sleep -Milliseconds 100
Send-ItemKey $gridHandle 27
Wait-ItemHistory 'Stopped piano.'
Send-ItemKey $gridHandle 67
Wait-ItemHistory '2, 0, 40'
[void][ChatGridTestDesktop]::PostMessage($gridHandle, 0x007B, $gridHandle, [IntPtr](-1))
$actions = Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
# The pending list exists before its authoritative rows arrive. Wait for a real
# rendered choice before sending typeahead, which an empty QuietList discards.
Find-NamedElement $actions 'Edit nickname: N' | Out-Null
# The global palette is virtualized; find the command through its normal type-to-find control.
foreach ($character in 'Manage items'.ToCharArray()) {
    [void][ChatGridTestDesktop]::PostMessage([IntPtr]$actions.Current.NativeWindowHandle,0x0102,[IntPtr][int]$character,[IntPtr]::Zero)
}
Invoke-Element (Find-NamedElement $actions 'Manage items: Z')
$actions = Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
Find-NamedElement $actions 'Edit item' | Out-Null
Find-NamedElement $actions 'Pick up item' | Out-Null

Write-Output 'PASS: native piano entry, preset routing, live keys, repeat-safe recording/pause/resume, recording policy, playback, demo and exit.'
