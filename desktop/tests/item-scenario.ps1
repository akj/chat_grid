# Shared by real-grid item scenarios after the normal item editor closes.
function Send-ItemKey([IntPtr]$Handle, [int]$Code, [int]$HoldMilliseconds = 30) {
    [void][ChatGridTestDesktop]::PostMessage($Handle, 0x0100, [IntPtr]$Code, [IntPtr]::Zero)
    Start-Sleep -Milliseconds $HoldMilliseconds
    [void][ChatGridTestDesktop]::PostMessage($Handle, 0x0101, [IntPtr]$Code, [IntPtr]::Zero)
}
function Get-ItemHistory {
    $history = Find-NamedElement $window 'History' -ControlType ([Windows.Automation.ControlType]::Document)
    return $history.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1)
}
function Wait-ItemHistory([string]$Text) {
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    do {
        if ((Get-ItemHistory).Contains($Text)) { return }
        if ([DateTime]::UtcNow -ge $deadline) { throw "Grid did not report '$Text'. History: $(Get-ItemHistory)" }
        Start-Sleep -Milliseconds 50
    } while ($true)
}
$deadline = [DateTime]::UtcNow.AddSeconds(5)
while ($grid.Current.IsOffscreen -or -not $grid.Current.IsKeyboardFocusable -or -not $grid.Current.IsEnabled) {
    if ([DateTime]::UtcNow -ge $deadline) { throw "Grid did not regain focus: offscreen=$($grid.Current.IsOffscreen), focusable=$($grid.Current.IsKeyboardFocusable), enabled=$($grid.Current.IsEnabled)" }
    $activeMenu = Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
    $menuHandle = [IntPtr]$activeMenu.Current.NativeWindowHandle
    Write-Output "Returning to grid: grid offscreen=$($grid.Current.IsOffscreen), focusable=$($grid.Current.IsKeyboardFocusable), menu handle=$menuHandle."
    Send-ItemKey $menuHandle 27
    Start-Sleep -Milliseconds 100
}
$grid.SetFocus()
