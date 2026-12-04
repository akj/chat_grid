# Runs inside ui-smoke.ps1 against its authenticated temporary grid.
function World-WaitLine([string]$Line) {
    $deadline=[DateTime]::UtcNow.AddSeconds(10)
    while (-not $transcript.DocumentRange.GetText(-1).Contains($Line)) {
        if ([DateTime]::UtcNow -ge $deadline) {throw "Missing authoring feedback: $Line. History: $($transcript.DocumentRange.GetText(-1))"}
        Start-Sleep -Milliseconds 50
    }
}
function World-WaitValue([string]$Value) {
    $deadline=[DateTime]::UtcNow.AddSeconds(10)
    while (-not $transcript.DocumentRange.GetText(-1).TrimEnd().EndsWith($Value)) {
        if ([DateTime]::UtcNow -ge $deadline) {throw "Missing property value feedback: $Value"}
        Start-Sleep -Milliseconds 50
    }
}
function World-Menu { Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List) }
function World-Row([string]$Prefix) {
    $deadline=[DateTime]::UtcNow.AddSeconds(10)
    do {
        $list=World-Menu
        $items=$list.FindAll([Windows.Automation.TreeScope]::Children,[Windows.Automation.Condition]::TrueCondition)
        foreach ($item in $items) {
            $name = $item.Current.Name
            if ($name -and $name.StartsWith($Prefix, [StringComparison]::Ordinal)) { return $item }
        }
        Start-Sleep -Milliseconds 50
    } while([DateTime]::UtcNow -lt $deadline)
    $labels=@($items | ForEach-Object {$_.Current.Name}) -join "; "
    throw "World Builder row was not found: $Prefix. Current rows: $labels"
}
function World-Use([string]$Prefix) { Invoke-Element (World-Row $Prefix) }
function World-Key([int]$Code) {
    $list=World-Menu
    [void][ChatGridTestDesktop]::PostMessage([IntPtr]$list.Current.NativeWindowHandle,0x0100,[IntPtr]$Code,[IntPtr]::Zero)
    Start-Sleep -Milliseconds 75
}
function World-NumericKey($Field,[int]$Code,[string]$Expected) {
    [void][ChatGridTestDesktop]::PostMessage([IntPtr]$Field.Current.NativeWindowHandle,0x0100,[IntPtr]$Code,[IntPtr]::Zero)
    $deadline=[DateTime]::UtcNow.AddSeconds(5)
    while ((Editable-Value $Field).Current.Value -ne $Expected) {
        if ([DateTime]::UtcNow -ge $deadline) {throw "Numeric entry did not become $Expected."}
        Start-Sleep -Milliseconds 50
    }
}
function World-Edit([string]$Prefix,[string]$Title,[string]$Value,$ExpectedDraft=$null,[switch]$NumericProbe) {
    World-Use $Prefix
    $dialog=Find-NamedElement $root $Title -ControlType ([Windows.Automation.ControlType]::Window)
    $field=Find-NamedElement $dialog $Title -ControlType ([Windows.Automation.ControlType]::Edit)
    $pattern=Editable-Value $field
    if ($null -ne $ExpectedDraft -and $pattern.Current.Value -ne $ExpectedDraft) { throw "Expected retained $Title draft $ExpectedDraft, got $($pattern.Current.Value)." }
    if ($NumericProbe) { World-NumericKey $field 38 '1'; World-NumericKey $field 40 '0' }
    $pattern.SetValue($Value)
    Invoke-Element (Find-NamedElement $dialog 'Save')
    Wait-DialogClosed $Title
    World-Key 40
    World-Key 38
}
function World-Delete([string]$Label) {
    World-Use $Label
    $dialog=Find-NamedElement $root $Label -ControlType ([Windows.Automation.ControlType]::Window)
    Invoke-Element (Find-NamedElement $dialog 'Yes')
}
foreach($i in 1..2) { World-Key 27 }
$builderId=Find-MenuCommand $builderMenu 'Open World Builder'
[void][ChatGridTestDesktop]::PostMessage($mainHandle,0x0111,[IntPtr]$builderId,[IntPtr]::Zero)
World-Use 'Walls'
World-Use 'Add wall'
World-Use 'Add wall'
World-Row 'Set end edge:' | Out-Null
World-Edit 'Set end edge:' 'Set end edge' '2'
World-Row 'Set end edge: 2,' | Out-Null
World-Edit 'Set start edge:' 'Set start edge' '3'
World-WaitLine 'Keep the value within the current property limits.'
World-Edit 'Set start edge:' 'Set start edge' '0' '3'
World-Row 'Set start edge: 0,' | Out-Null
World-Use 'Edit properties'
World-Row 'Sound transmission:' | Out-Null
World-Key 27
World-Use 'Doors'
World-Use 'Add door'
$placement=Find-NamedElement $root 'Door position' -ControlType ([Windows.Automation.ControlType]::Window)
$position=Find-NamedElement $placement 'Position' -ControlType ([Windows.Automation.ControlType]::Edit)
World-NumericKey $position 38 '1'
World-NumericKey $position 40 '0'
(Editable-Value $position).SetValue('1')
Invoke-Element (Find-NamedElement $placement 'Save')
World-Row 'Name: Door' | Out-Null
World-Edit 'Name:' 'Name' 'Studio door'
World-Row 'Name: Studio door' | Out-Null
World-Use 'Set PIN: Unset'
World-WaitLine 'Enter a new four-digit PIN.'
foreach($pass in 1..2) {
    foreach($digit in '0042'.ToCharArray()) { [void][ChatGridTestDesktop]::PostMessage($gridHandle,0x0100,[IntPtr][int]$digit,[IntPtr]::Zero) }
    if($pass -eq 1) { World-WaitLine 'Confirm the new four-digit PIN.' }
}
World-Row 'Set PIN: Set' | Out-Null
World-Row 'Unlock mode: Keypad' | Out-Null
World-Row 'Unlock timeout: 10' | Out-Null
World-Use 'Keypad sides:'
World-Use 'South'
World-WaitLine 'South'
World-Key 40
World-Key 38
World-Row 'Keypad sides: South' | Out-Null
World-Key 34
World-WaitValue 'Both'
World-Key 40
World-Key 38
World-Row 'Keypad sides: Both' | Out-Null
World-Key 33
World-WaitValue 'South'
World-Key 40
World-Key 38
World-Row 'Keypad sides: South' | Out-Null
World-Key 40
World-Key 40
World-Key 33
World-WaitValue '20'
World-Key 40
World-Key 38
World-Row 'Unlock timeout: 20' | Out-Null
World-Key 34
World-WaitValue '10'
World-Key 40
World-Key 38
World-Row 'Unlock timeout: 10' | Out-Null
World-Use 'Clear PIN'
$confirm=Find-NamedElement $root 'Clear PIN?' -ControlType ([Windows.Automation.ControlType]::Window)
Invoke-Element (Find-NamedElement $confirm 'Yes')
World-Row 'Unlock mode: None' | Out-Null
World-Delete 'Delete door'
World-Row 'Add door' | Out-Null
World-Key 27
World-Delete 'Delete wall'
World-Row 'Add wall' | Out-Null
World-Key 27
World-Use 'Ambiances'
World-Use 'Add ambiance'
World-Row 'Name:' | Out-Null
World-Edit 'Name:' 'Name' 'Studio ambience'
World-Row 'Name: Studio ambience' | Out-Null
World-Edit 'End X:' 'End X' '3' -NumericProbe
World-Row 'End X: 3' | Out-Null
World-Edit 'Slide X:' 'Slide X' '2'
World-Row 'Slide X: 2 to 5' | Out-Null
World-Use 'Type:'
World-Key 36
World-Key 13
World-Row 'Type:' | Out-Null
World-Delete 'Delete ambiance'
World-Row 'Add ambiance' | Out-Null
foreach($i in 1..2) { World-Key 27 }
Write-Output 'PASS: shared wall geometry/properties, embedded door placement/private PIN, and ambiance creation/editing/deletion.'
