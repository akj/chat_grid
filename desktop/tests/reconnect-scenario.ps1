# Dot-sourced after the normal real-grid title edit, with the same native window.
$restartDir=$env:CHGRID_UI_RESTART_DIR
function Restart-History {
    return (Find-NamedElement $window 'History' -ControlType ([Windows.Automation.ControlType]::Document)).GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1)
}
function Restart-Wait([scriptblock]$Condition,[string]$Description,[int]$Seconds=35) {
    $deadline=[DateTime]::UtcNow.AddSeconds($Seconds)
    while (-not (& $Condition)) {
        if (Test-Path (Join-Path $restartDir 'error')) {throw (Get-Content (Join-Path $restartDir 'error') -Raw)}
        if ([DateTime]::UtcNow -ge $deadline) {throw "Reconnect test did not reach $Description. $(Restart-History)"}
        Start-Sleep -Milliseconds 50
    }
}
function Restart-Key([IntPtr]$Handle,[int]$Code) {
    [void][ChatGridTestDesktop]::PostMessage($Handle,0x0100,[IntPtr]$Code,[IntPtr]0x01000001)
    Start-Sleep -Milliseconds 60
    [void][ChatGridTestDesktop]::PostMessage($Handle,0x0101,[IntPtr]$Code,[IntPtr]0xC1000001)
}
function Restart-Grid {
    $deadline=[DateTime]::UtcNow.AddSeconds(5)
    while ($grid.Current.IsOffscreen) {
        $list=Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
        Restart-Key ([IntPtr]$list.Current.NativeWindowHandle) 27
        if ([DateTime]::UtcNow -ge $deadline) {throw 'Could not return to the grid.'}
    }
    $grid.SetFocus()
}
Restart-Grid
$originalWindow=$window.Current.NativeWindowHandle
$originalProcess=$window.Current.ProcessId
New-Item -Path (Join-Path $restartDir 'request') -ItemType File | Out-Null
Restart-Wait { (Restart-History).Contains('Reconnect attempt 2 of 8.') } 'a failed retry against the stopped server'
New-Item -Path (Join-Path $restartDir 'retry') -ItemType File | Out-Null
Restart-Wait { (Restart-History).Contains('Reconnected.') } 'automatic session resumption' 45
Wait-MainReady $window
Restart-Grid
if ($window.Current.NativeWindowHandle -ne $originalWindow -or $window.Current.ProcessId -ne $originalProcess) {throw 'Reconnect replaced the original native window.'}
New-Item -Path (Join-Path $restartDir 'resumed') -ItemType File | Out-Null
Restart-Wait { (Restart-History).Contains('Restart fixture chat') } 'incoming chat on the resumed session'
Restart-Key $gridHandle 79
$restartList=Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
$ownedTitle=Find-NamedElement $restartList 'Title: Renamed Beacon'
Invoke-Element $ownedTitle
$ownerEdit=Find-NamedElement $root 'Title' -ControlType ([Windows.Automation.ControlType]::Window)
if ((Editable-Value (Find-NamedElement $ownerEdit 'Title' -ControlType ([Windows.Automation.ControlType]::Edit))).Current.Value -ne 'Renamed Beacon') {throw 'Persisted owner edit did not retain the item title.'}
Invoke-Element (Find-NamedElement $ownerEdit 'Cancel' -ControlType ([Windows.Automation.ControlType]::Button))
Wait-DialogClosed 'Title'
Wait-MainReady $window
Restart-Grid
$chosen=0
foreach ($direction in @(39,38,37,40)) {
    Restart-Key $gridHandle $direction
    $deadline=[DateTime]::UtcNow.AddMilliseconds(700)
    while ([DateTime]::UtcNow -lt $deadline -and -not (Test-Path (Join-Path $restartDir 'moved'))) {Start-Sleep -Milliseconds 25}
    if (Test-Path (Join-Path $restartDir 'moved')) {$chosen=$direction; break}
}
if ($chosen -eq 0) {throw 'No authoritative move was observed after reconnect.'}
Start-Sleep -Milliseconds 250
$opposite=@{39=37;37=39;38=40;40=38}[$chosen]
Restart-Key $gridHandle $opposite
Restart-Wait { Test-Path (Join-Path $restartDir 'returned') } 'a confirmed return step'
Write-Output 'PASS: same native window survived a real server stop, failed retry, automatic resume, persisted account/world, incoming chat and authoritative movement.'
