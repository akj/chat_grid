# Dot-sourced by the isolated real-grid smoke test after normal item editing.
function Map-Key([IntPtr]$Handle,[int]$Code) {
    [void][ChatGridTestDesktop]::PostMessage($Handle,0x0100,[IntPtr]$Code,[IntPtr]::Zero)
    Start-Sleep -Milliseconds 25
    [void][ChatGridTestDesktop]::PostMessage($Handle,0x0101,[IntPtr]$Code,[IntPtr]::Zero)
    # The fixture grid advertises a 200ms movement tick; leave 50ms between discrete steps.
    Start-Sleep -Milliseconds 225
}
function Map-Grid {
    $deadline=[DateTime]::UtcNow.AddSeconds(5)
    while ($grid.Current.IsOffscreen) {
        if ([DateTime]::UtcNow -ge $deadline) {throw 'Could not return from map item actions to the grid.'}
        $list=Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
        Map-Key ([IntPtr]$list.Current.NativeWindowHandle) 27
    }
    $grid.SetFocus()
}
function Map-Click([int]$X,[int]$Y) {
    Map-Grid
    $map=Find-NamedElement $window 'Floor map'
    if ($map.Current.IsOffscreen) {throw 'Authenticated floor map is not visible.'}
    $handle=[IntPtr]$map.Current.NativeWindowHandle
    $size=[ChatGridTestDesktop]::ClientSize($handle)
    $side=[Math]::Min($size[0],$size[1])
    if ($side -lt 41) {throw "Floor map is too small: $($size -join 'x')"}
    # This fixture has the original 0..40 platform on floor40; north is up.
    $px=[int][Math]::Floor(($size[0]-$side)/2 + ($X+0.5)*$side/41)
    $py=[int][Math]::Floor(($size[1]-$side)/2 + (40-$Y+0.5)*$side/41)
    $point=[IntPtr](($py -shl 16) -bor ($px -band 65535))
    [void][ChatGridTestDesktop]::PostMessage($handle,0x0205,[IntPtr]::Zero,$point)
    return Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
}
function Map-NoPickup($List) {
    Find-NamedElement $List 'Edit item' | Out-Null
    $condition=New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty,'Pick up item')
    if ($null -ne $List.FindFirst([Windows.Automation.TreeScope]::Descendants,$condition)) {throw 'Remote map selection incorrectly allows pickup away from the item.'}
}
function Map-WaitHistory([string]$Expected) {
    $document=Find-NamedElement $window 'History' -ControlType ([Windows.Automation.ControlType]::Document)
    $deadline=[DateTime]::UtcNow.AddSeconds(5)
    while (-not $document.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1).Contains($Expected)) {
        if ([DateTime]::UtcNow -ge $deadline) {throw "Map action did not report '$Expected'."}
        Start-Sleep -Milliseconds 50
    }
}
function Map-At([string]$Expected) {
    $document=Find-NamedElement $window 'History' -ControlType ([Windows.Automation.ControlType]::Document)
    $baseline=$document.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1).Length
    $deadline=[DateTime]::UtcNow.AddSeconds(5)
    do {
        Map-Key $gridHandle 67
        $text=$document.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1)
        if ($text.Length -gt $baseline -and $text.Substring($baseline).Contains($Expected)) {return}
        if ([DateTime]::UtcNow -ge $deadline) {throw "The canonical map position did not become $Expected. Grid enabled=$($grid.Current.IsEnabled), offscreen=$($grid.Current.IsOffscreen), focusable=$($grid.Current.IsKeyboardFocusable). Fresh history: $($text.Substring([Math]::Min($baseline,$text.Length)))"}
    } while ($true)
}
$actions=Map-Click 3 3
Find-NamedElement $window 'Item actions' -ControlType ([Windows.Automation.ControlType]::Text) | Out-Null
Map-NoPickup $actions
Invoke-Element (Find-NamedElement $actions 'Edit item')
$list=Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
Invoke-Element (Find-NamedElement $list 'Title: Map remote')
$dialog=Find-NamedElement $root 'Title' -ControlType ([Windows.Automation.ControlType]::Window)
(Editable-Value (Find-NamedElement $dialog 'Title' -ControlType ([Windows.Automation.ControlType]::Edit))).SetValue('Map remote edited')
Invoke-Element (Find-NamedElement $dialog 'Save' -ControlType ([Windows.Automation.ControlType]::Button))
Wait-DialogClosed 'Title'
Map-WaitHistory 'Map remote edited'
$choices=Map-Click 5 3
Find-NamedElement $choices 'Map overlap A, 5, 3, 40' | Out-Null
Find-NamedElement $choices 'Map overlap B, 5, 3, 40' | Out-Null
Invoke-Element (Find-NamedElement $choices 'Map overlap B, 5, 3, 40')
$actions=Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
Map-NoPickup $actions
Invoke-Element (Find-NamedElement $actions 'Edit item')
Find-NamedElement $actions 'Title: Map overlap B' | Out-Null
$actions=Map-Click 8 4
Invoke-Element (Find-NamedElement $actions 'Edit item')
Find-NamedElement $actions 'Title: Map footprint' | Out-Null
Map-Grid
Map-At '0, 0, 40'
foreach ($x in @(1,2,3)) {Map-Key $gridHandle 39; Map-At "$x, 0, 40"}
foreach ($y in @(1,2,3)) {Map-Key $gridHandle 38; Map-At "3, $y, 40"}
$actions=Map-Click 3 3
Find-NamedElement $actions 'Pick up item' | Out-Null
Map-Grid
foreach ($x in @(2,1,0)) {Map-Key $gridHandle 37; Map-At "$x, 3, 40"}
foreach ($y in @(2,1,0)) {Map-Key $gridHandle 40; Map-At "0, $y, 40"}
Write-Output 'PASS: floor-map right-click edits a remote item, chooses overlapping items, resolves footprint edges, and requires standing on an item for pickup.'
