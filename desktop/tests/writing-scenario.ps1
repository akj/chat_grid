function Set-BoardMessage([string]$Text) {
    $dialog = Find-NamedElement $root 'Whiteboard message' -ControlType ([Windows.Automation.ControlType]::Window)
    (Editable-Value (Find-NamedElement $dialog 'Message' -ControlType ([Windows.Automation.ControlType]::Edit))).SetValue($Text)
    Invoke-Element (Find-NamedElement $dialog 'Save' -ControlType ([Windows.Automation.ControlType]::Button))
    Wait-DialogClosed 'Whiteboard message'
}
function Board-Menu {
    return Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
}

Send-ItemKey $gridHandle 39
Start-Sleep -Milliseconds 250
Send-ItemKey $gridHandle 39
Wait-ItemHistory 'Studio sign'
if ((Get-ItemHistory).Contains('Recording in progress.')) { throw 'Sign automatically read its text.' }
Send-ItemKey $gridHandle 13
Wait-ItemHistory 'Recording in progress.'
# The sign response can arrive inside the server's walking interval.
Start-Sleep -Milliseconds 250
Send-ItemKey $gridHandle 39
Wait-ItemHistory 'Visitors board'
Send-ItemKey $gridHandle 13
Invoke-Element (Find-NamedElement (Board-Menu) 'Add message')
Set-BoardMessage 'First visitor'
Wait-ItemHistory 'Message added.'
Invoke-Element (Find-NamedElement (Board-Menu) 'First visitor')
Invoke-Element (Find-NamedElement (Board-Menu) 'Replace message')
Set-BoardMessage 'Updated visitor'
Invoke-Element (Find-NamedElement (Board-Menu) 'Updated visitor')
Invoke-Element (Find-NamedElement (Board-Menu) 'Erase message')
$confirm = Find-NamedElement $root 'Erase message?' -ControlType ([Windows.Automation.ControlType]::Window)
Invoke-Element (Find-NamedElement $confirm 'Yes')
Wait-DialogClosed 'Erase message?'
Wait-ItemHistory 'Message erased.'
Find-NamedElement (Board-Menu) 'Add message' | Out-Null
$deadline = [DateTime]::UtcNow.AddSeconds(8)
$name = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, 'Updated visitor')
while ((Board-Menu).FindFirst([Windows.Automation.TreeScope]::Descendants, $name)) {
    if ([DateTime]::UtcNow -ge $deadline) { throw 'Erased message remained in the whiteboard list.' }
    Start-Sleep -Milliseconds 50
}
Send-ItemKey ([IntPtr](Board-Menu).Current.NativeWindowHandle) 27
$grid.SetFocus()
[ChatGridTestDesktop]::ShiftKey($gridHandle, 13)
Set-BoardMessage 'Second visitor'
$deadline = [DateTime]::UtcNow.AddSeconds(8)
while ([regex]::Matches((Get-ItemHistory), 'Message added\.').Count -lt 2) {
    if ([DateTime]::UtcNow -ge $deadline) { throw 'The server did not confirm the second message.' }
    Start-Sleep -Milliseconds 50
}
Send-ItemKey $gridHandle 13
Find-NamedElement (Board-Menu) 'Second visitor' | Out-Null
Write-Output 'PASS: sign read-on-use, whiteboard list/write/replace/erase, and Shift+Enter to write directly.'
