param(
    [Parameter(Mandatory = $true)][string]$Executable,
    [switch]$OnTestDesktop,
    [string]$Report,
    [string]$ServerUrl,
    [switch]$PianoScenario,
    [switch]$WritingScenario,
    [switch]$TestBuilder,
    [switch]$TestRegions,
    [switch]$TestTravelators,
    [switch]$TestDoors,
    [switch]$TestWorldBuilders,
    [switch]$TestMap
)

$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion.Major -lt 7) { throw 'Native UI checks require PowerShell 7. Run this script with pwsh.' }
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$executablePath = (Resolve-Path -LiteralPath $Executable).Path
$profilePath = Join-Path ([IO.Path]::GetTempPath()) ('chgrid-uia-' + [Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($profilePath) | Out-Null
# Keep the application's windows on a private desktop throughout the test.
Add-Type -TypeDefinition @"
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public sealed class ChatGridTestDesktop : IDisposable {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct StartupInfo {
        public int cb; public string reserved; public string desktop; public string title;
        public int x, y, width, height, charsX, charsY, fill, flags;
        public short show, reservedSize; public IntPtr reservedData, input, output, error;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInfo { public IntPtr process, thread; public int processId, threadId; }
    [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr mode, int flags, uint access, IntPtr attributes);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll")] public static extern IntPtr GetMenu(IntPtr window);
    [DllImport("user32.dll")] public static extern IntPtr GetSubMenu(IntPtr menu, int position);
    [DllImport("user32.dll")] public static extern int GetMenuItemCount(IntPtr menu);
    [DllImport("user32.dll")] public static extern uint GetMenuItemID(IntPtr menu, int position);
    [DllImport("user32.dll")] static extern uint GetMenuState(IntPtr menu, uint item, uint flags);
    public static bool MenuEnabled(IntPtr window, IntPtr menu, uint item) {
        IntPtr result;
        if (SendMessageTimeout(window,0x117,menu,IntPtr.Zero,2,3000,out result)==IntPtr.Zero) throw new Win32Exception();
        uint state=GetMenuState(menu,item,0);
        if (state==0xffffffff) throw new InvalidOperationException("Menu command not found");
        return (state & 3)==0;
    }
    public static bool MenuChecked(IntPtr window, IntPtr menu, uint item) {
        IntPtr result;
        if (SendMessageTimeout(window,0x117,menu,IntPtr.Zero,2,3000,out result)==IntPtr.Zero) throw new Win32Exception();
        uint state=GetMenuState(menu,item,0);
        if (state==0xffffffff) throw new InvalidOperationException("Menu command not found");
        return (state & 8)!=0;
    }
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetMenuString(IntPtr menu, uint item, StringBuilder text, int maximum, uint flags);
    [DllImport("user32.dll", SetLastError=true)] public static extern bool PostMessage(IntPtr window, uint message, IntPtr wparam, IntPtr lparam);
    [StructLayout(LayoutKind.Sequential)] struct ClientRect { public int left,top,right,bottom; }
    [DllImport("user32.dll", SetLastError=true)] static extern bool GetClientRect(IntPtr window,out ClientRect rect);
    public static int[] ClientSize(IntPtr window) {
        ClientRect rect;
        if (!GetClientRect(window,out rect)) throw new Win32Exception();
        return new [] {rect.right-rect.left,rect.bottom-rect.top};
    }

    [DllImport("user32.dll", SetLastError=true)]
    static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wparam, IntPtr lparam, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll", EntryPoint="SendMessageTimeoutW", SetLastError=true)]
    static extern IntPtr ReadEditSelection(IntPtr window, uint message, out uint start, out uint end, uint flags, uint timeout, out IntPtr result);
    public static uint[] EditSelection(IntPtr window) {
        IntPtr result;
        uint start, end;
        if (ReadEditSelection(window, 0x00B0, out start, out end, 2, 1000, out result) == IntPtr.Zero)
            throw new Win32Exception();
        return new uint[] { start, end };
    }
    public static bool IsResponsive(IntPtr window) {
        IntPtr result;
        return SendMessageTimeout(window, 0, IntPtr.Zero, IntPtr.Zero, 2, 10000, out result) != IntPtr.Zero;
    }
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, IntPtr ignored);
    [StructLayout(LayoutKind.Sequential)] struct GuiThreadInfo {
        public uint size,flags;
        public IntPtr active,focus,capture,menu,move,caret;
        public int left,top,right,bottom;
    }
    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread,ref GuiThreadInfo info);
    public static bool HasThreadFocus(IntPtr window) {
        var info=new GuiThreadInfo {size=(uint)Marshal.SizeOf<GuiThreadInfo>()};
        return GetGUIThreadInfo(GetWindowThreadProcessId(window,IntPtr.Zero),ref info) && info.focus==window;
    }
    [DllImport("user32.dll", SetLastError=true)] static extern bool AttachThreadInput(uint source, uint target, bool attach);
    [DllImport("user32.dll")] static extern bool GetKeyboardState(byte[] keys);
    [DllImport("user32.dll")] static extern bool SetKeyboardState(byte[] keys);
    [DllImport("user32.dll")] static extern uint MapVirtualKey(uint key, uint mode);
    // Run in the fixture's child process on its private desktop. Set only this
    // input queue's Shift modifier and restore it before detaching.
    public static void ShiftKey(IntPtr window, int key) {
        Key(window, key, true);
    }
    public static void Key(IntPtr window, int key, bool shift = false, bool control = false) {
        uint current = GetCurrentThreadId(), target = GetWindowThreadProcessId(window, IntPtr.Zero);
        if (!AttachThreadInput(current,target,true)) throw new Win32Exception();
        byte[] original = new byte[256];
        try {
            if (!GetKeyboardState(original)) throw new Win32Exception();
            byte[] shifted = (byte[])original.Clone();
            foreach (int modifier in new [] { 0x10, 0x11, 0x12, 0x5B, 0x5C, 0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5 }) shifted[modifier] = 0;
            if (shift) shifted[0x10] = shifted[0xA0] = 128;
            if (control) shifted[0x11] = shifted[0xA2] = 128;
            if (!SetKeyboardState(shifted)) throw new Win32Exception();
            IntPtr result;
            int keyInfo=1 | ((int)MapVirtualKey((uint)key,0) << 16);
            if (control) {
                // Accelerators run in the application's message loop.
                if (!PostMessage(window,0x100,(IntPtr)key,(IntPtr)keyInfo)) throw new Win32Exception();
                System.Threading.Thread.Sleep(250);
                PostMessage(window,0x101,(IntPtr)key,(IntPtr)(keyInfo | unchecked((int)0xC0000000)));
                return;
            }
            if (SendMessageTimeout(window,0x100,(IntPtr)key,(IntPtr)keyInfo,2,3000,out result)==IntPtr.Zero)
                throw new Win32Exception();
            SendMessageTimeout(window,0x101,(IntPtr)key,(IntPtr)(keyInfo | unchecked((int)0xC0000000)),2,3000,out result);
        } finally {
            SetKeyboardState(original);
            AttachThreadInput(current,target,false);
        }
    }
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool CreateProcess(string application, StringBuilder command, IntPtr processAttributes,
        IntPtr threadAttributes, bool inherit, uint flags, IntPtr environment, string directory,
        ref StartupInfo startup, out ProcessInfo result);
    readonly IntPtr desktop;
    readonly string name;
    public ChatGridTestDesktop() {
        name = "ChatGridTest-" + Guid.NewGuid().ToString("N");
        desktop = CreateDesktop(name, IntPtr.Zero, IntPtr.Zero, 0, 0x01FF, IntPtr.Zero);
        if (desktop == IntPtr.Zero) throw new Win32Exception();
    }
    public Process Start(string executable, string arguments, string profile) {
        var startup = new StartupInfo { cb = Marshal.SizeOf<StartupInfo>(), desktop = name, flags = 1, show = 1 };
        ProcessInfo info;
        var old = Environment.GetEnvironmentVariable("APPDATA");
        try {
            Environment.SetEnvironmentVariable("APPDATA", profile);
            if (!CreateProcess(executable, new StringBuilder("\"" + executable + "\" " + arguments), IntPtr.Zero, IntPtr.Zero,
                false, 0, IntPtr.Zero, System.IO.Path.GetDirectoryName(executable), ref startup, out info))
                throw new Win32Exception();
        } finally { Environment.SetEnvironmentVariable("APPDATA", old); }
        var process = Process.GetProcessById(info.processId);
        var handle = process.Handle;
        CloseHandle(info.thread); CloseHandle(info.process);
        return process;
    }
    public void Dispose() { CloseDesktop(desktop); }
}
"@
if (-not $OnTestDesktop) {
    $testDesktop = New-Object ChatGridTestDesktop
    $reportPath = Join-Path $profilePath 'ui-smoke.log'
    $hostExecutable = (Get-Process -Id $PID).Path
    $arguments = '-NoLogo -NoProfile -ExecutionPolicy Bypass -File "' + $PSCommandPath + '" -Executable "' + $executablePath + '" -OnTestDesktop -Report "' + $reportPath + '"'
    if ($TestRegions) { $arguments += ' -TestRegions' }
    if ($TestTravelators) { $arguments += ' -TestTravelators' }
    if ($TestBuilder) { $arguments += ' -TestBuilder' }
    if ($TestDoors) { $arguments += ' -TestDoors' }
    if ($TestWorldBuilders) { $arguments += ' -TestWorldBuilders' }
    if ($TestMap) { $arguments += ' -TestMap' }
    if ($ServerUrl) { $arguments += ' -ServerUrl "' + $ServerUrl + '"' }
    if ($PianoScenario) { $arguments += ' -PianoScenario' }
    if ($WritingScenario) { $arguments += ' -WritingScenario' }
    $harness = $testDesktop.Start($hostExecutable, $arguments, $profilePath)
    try {
        if (-not $harness.WaitForExit(180000)) { throw 'Isolated UI harness did not finish within three minutes.' }
        if ($harness.ExitCode -ne 0 -and (Test-Path -LiteralPath $reportPath)) { Get-Content -LiteralPath $reportPath | Where-Object { $_ -match 'Error|Exception|failed' } | Select-Object -Last 8 }
        if ($harness.ExitCode -ne 0) { throw "The isolated native UI checks failed (exit $($harness.ExitCode))." }
        exit 0
    }
    finally { $harness.Dispose(); $testDesktop.Dispose() }
}
if ($Report) { Start-Transcript -LiteralPath $Report | Out-Null }
$start = New-Object Diagnostics.ProcessStartInfo
$start.FileName = $executablePath
$start.WorkingDirectory = Split-Path -Parent $executablePath
$start.UseShellExecute = $false
$start.EnvironmentVariables['APPDATA'] = $profilePath
$start.EnvironmentVariables['CHGRID_SILENT_UI_TEST'] = '1'
$process = [Diagnostics.Process]::Start($start)

function Find-TopMenu([IntPtr]$Window,[string]$Label) {
    $bar=[ChatGridTestDesktop]::GetMenu($Window)
    for($index=0;$index -lt [ChatGridTestDesktop]::GetMenuItemCount($bar);$index++) {
        $text=New-Object Text.StringBuilder 256
        [void][ChatGridTestDesktop]::GetMenuString($bar,$index,$text,$text.Capacity,0x0400)
        if ($text.ToString().Replace('&','') -eq $Label) {
            return [ChatGridTestDesktop]::GetSubMenu($bar,$index)
        }
    }
    throw "Top-level menu '$Label' was not found."
}

function Find-MenuCommand([IntPtr]$Menu,[string]$Label) {
    for($index=0;$index -lt [ChatGridTestDesktop]::GetMenuItemCount($Menu);$index++) {
        $text=New-Object Text.StringBuilder 256
        [void][ChatGridTestDesktop]::GetMenuString($Menu,$index,$text,$text.Capacity,0x0400)
        if ($text.ToString().Replace('&','').Split("`t")[0] -eq $Label) {
            return [ChatGridTestDesktop]::GetMenuItemID($Menu,$index)
        }
    }
    throw "Menu command '$Label' was not found."
}

function Find-NamedElement($Parent, [string]$Name, [int]$TimeoutSeconds = 10, $ControlType = $null) {
    $conditions = @(
        (New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty, $Name)),
        (New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ProcessIdProperty, $process.Id))
    )
    if ($null -ne $ControlType) {
        $conditions += New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ControlTypeProperty, $ControlType)
    }
    $condition = New-Object Windows.Automation.AndCondition([Windows.Automation.Condition[]]$conditions)
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    do {
        $element = $Parent.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
        if ($null -ne $element) { return $element }
        if ($process.HasExited) { throw "ChatGrid exited with code $($process.ExitCode)." }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    $visibleNames = @($root.FindAll([Windows.Automation.TreeScope]::Descendants, $processCondition) | ForEach-Object { "$($_.Current.Name) [$($_.Current.ControlType.ProgrammaticName); class=$($_.Current.ClassName); framework=$($_.Current.FrameworkId)]" }) -join ', '
    throw "Accessible element '$Name' was not found. Process elements: $visibleNames"
}

function Editable-Value($Element) {
    $value = $null
    if ($Element.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern, [ref]$value)) { return $value }
    $condition = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Edit)
    $edit = $Element.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
    if ($null -eq $edit) { throw 'The control does not expose an accessible text entry.' }
    return $edit.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
}
function Numeric-Key($Field,[int]$Code) {
    [void][ChatGridTestDesktop]::PostMessage([IntPtr]$Field.Current.NativeWindowHandle,0x0100,[IntPtr]$Code,[IntPtr]0x01000001)
    [void][ChatGridTestDesktop]::PostMessage([IntPtr]$Field.Current.NativeWindowHandle,0x0101,[IntPtr]$Code,[IntPtr]0xC1000001)
}
function Wait-NumericValue($Field,[string]$Expected) {
    $value=Editable-Value $Field
    $deadline=[DateTime]::UtcNow.AddSeconds(5)
    while ($value.Current.Value -ne $Expected) {
        if ([DateTime]::UtcNow -ge $deadline) {throw "Expected numeric draft $Expected, got $($value.Current.Value)."}
        Start-Sleep -Milliseconds 50
    }
}
function Assert-NumericCaretEnd($Field) {
    $selection=[ChatGridTestDesktop]::EditSelection([IntPtr]$Field.Current.NativeWindowHandle)
    $start=$selection[0]
    $end=$selection[1]
    $length=(Editable-Value $Field).Current.Value.Length
    if ($start -ne $length -or $end -ne $length) {throw "Numeric stepping left selection $start..$end instead of caret at $length."}
}



function Find-AdminAccount($Parent, [string]$Prefix) {
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    do {
        foreach ($entry in $Parent.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition)) {
            if (([string]$entry.Current.Name).StartsWith($Prefix)) { return $entry }
        }
        Start-Sleep -Milliseconds 50
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Missing account row beginning '$Prefix'."
}

function Wait-DialogClosed([string]$Name) {
    $conditions = [Windows.Automation.Condition[]]@(
        $processCondition,
        (New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty, $Name)),
        (New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Window))
    )
    $condition = New-Object Windows.Automation.AndCondition($conditions)
    $deadline = [DateTime]::UtcNow.AddSeconds(5)
    while ($null -ne $root.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)) {
        if ([DateTime]::UtcNow -ge $deadline) { throw "Dialog '$Name' did not close." }
        Start-Sleep -Milliseconds 50
    }
}

function Wait-MainReady($Window) {
    $deadline = [DateTime]::UtcNow.AddSeconds(5)
    while (-not $Window.Current.IsEnabled) {
        if ([DateTime]::UtcNow -ge $deadline) { throw 'Main window stayed disabled after closing a dialog.' }
        Start-Sleep -Milliseconds 50
    }
}

function Invoke-Element($Element) {
    $pattern = $null
    if (-not $Element.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
        throw "Accessible element '$($Element.Current.Name)' does not expose Invoke."
    }
    $handle = [IntPtr]$Element.Current.NativeWindowHandle
    if ($handle -ne [IntPtr]::Zero -and $Element.Current.ControlType -eq [Windows.Automation.ControlType]::Button) {
        if (-not [ChatGridTestDesktop]::PostMessage($handle, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)) {
            throw "Could not dispatch a native click to '$($Element.Current.Name)'."
        }
    } else {
        try { $pattern.Invoke() }
        catch { throw "Could not invoke '$($Element.Current.Name)': $_" }
    }
}

function Toggle-Element($Element) {
    $handle = [IntPtr]$Element.Current.NativeWindowHandle
    if ($handle -ne [IntPtr]::Zero -and [ChatGridTestDesktop]::PostMessage($handle, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)) {
        return
    }
    $pattern = $null
    if (-not $Element.TryGetCurrentPattern([Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) {
        throw "Accessible element '$($Element.Current.Name)' does not expose Toggle."
    }
    $pattern.Toggle()
}

try {
    # Discover the frame through Win32 first. A WM_NULL roundtrip waits for the
    # startup callback to finish before UIA can cache fallback HWND proxies.
    $startupDeadline=[DateTime]::UtcNow.AddSeconds(20)
    do {
        $process.Refresh()
        $nativeFrame=$process.MainWindowHandle
        if ($nativeFrame -ne [IntPtr]::Zero) { break }
        if ($process.HasExited) { throw "ChatGrid exited with code $($process.ExitCode)." }
        if ([DateTime]::UtcNow -ge $startupDeadline) { throw 'ChatGrid did not create its native frame.' }
        Start-Sleep -Milliseconds 50
    } while ($true)
    if (-not [ChatGridTestDesktop]::IsResponsive($nativeFrame)) { throw 'ChatGrid did not finish native startup within 10 seconds.' }
    $processCondition = New-Object Windows.Automation.PropertyCondition(
        [Windows.Automation.AutomationElement]::ProcessIdProperty, $process.Id
    )
    $titleCondition = New-Object Windows.Automation.PropertyCondition(
        [Windows.Automation.AutomationElement]::NameProperty, 'ChatGrid'
    )
    $windowCondition = New-Object Windows.Automation.AndCondition($processCondition, $titleCondition)
    $root = [Windows.Automation.AutomationElement]::RootElement
    # Standard Win32 controls require the managed client's default proxy table.
    # Its exported namespace uses "side", even when the assembly's name uses "Side".
    [Windows.Automation.ClientSettings]::RegisterClientSideProviderAssembly([Reflection.AssemblyName]::new('UIAutomationClientsideProviders'))
    Write-Output ("UIA host: PowerShell " + $PSVersionTable.PSVersion + "; " + [Windows.Automation.AutomationElement].Assembly.FullName + "; " + [Windows.Automation.AutomationElement].Assembly.Location)
    $proxyAssembly=[Reflection.Assembly]::Load('UIAutomationClientsideProviders')
    Write-Output ("UIA proxies: " + $proxyAssembly.FullName + "; " + $proxyAssembly.Location)
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    do {
        $window = $root.FindFirst([Windows.Automation.TreeScope]::Children, $windowCondition)
        if ($null -ne $window) { break }
        if ($process.HasExited) { throw "ChatGrid exited with code $($process.ExitCode)." }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    if ($null -eq $window) {
        $windows = $root.FindAll([Windows.Automation.TreeScope]::Children, $processCondition)
        $names = @($windows | ForEach-Object {
            $_.Current.Name
            $_.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name }
        }) -join ', '

        throw "ChatGrid did not expose its main window. Process windows: $names"
    }
    if ($window.Current.Name -ne 'ChatGrid') { throw 'Unexpected application title.' }
    Find-NamedElement $window 'ChatGrid' | Out-Null
    Find-NamedElement $window 'History' | Out-Null
    Invoke-Element (Find-NamedElement $window 'Connect' -ControlType ([Windows.Automation.ControlType]::Button))
    $dialog = Find-NamedElement $root 'Connect to ChatGrid'
    $address = Find-NamedElement $dialog 'Grid URL' -ControlType ([Windows.Automation.ControlType]::ComboBox)
    $value = Editable-Value $address
    if ($value.Current.Value -ne '') { throw 'First launch must have an empty server address.' }
    Invoke-Element (Find-NamedElement $dialog 'Connect')
    Find-NamedElement $dialog 'Enter a full grid URL, such as https://example.com/grid/.' | Out-Null
    Invoke-Element (Find-NamedElement $dialog 'Cancel')
    Wait-DialogClosed 'Connect to ChatGrid'
    Wait-MainReady $window
    $mainHandle = [IntPtr]$window.Current.NativeWindowHandle
    $helpMenu = Find-TopMenu $mainHandle 'Help'
    if ([ChatGridTestDesktop]::GetMenuItemCount($helpMenu) -ne 4) { throw 'Help must have exactly four commands.' }
    $expectedHelp = @('About', 'Commands', 'Check for updates', 'Changelog')
    $dialogTitles = @('About ChatGrid', 'Commands', '', 'Changelog')
    for ($index = 0; $index -lt $expectedHelp.Count; $index++) {
        $text = New-Object Text.StringBuilder 256
        [void][ChatGridTestDesktop]::GetMenuString($helpMenu, $index, $text, $text.Capacity, 0x0400)
        if ($text.ToString().Replace('&', '') -ne $expectedHelp[$index]) { throw "Unexpected Help command: $text" }
        if ($index -eq 2) { continue }
        $commandId = [ChatGridTestDesktop]::GetMenuItemID($helpMenu, $index)
        if (-not [ChatGridTestDesktop]::PostMessage($mainHandle, 0x0111, [IntPtr]$commandId, [IntPtr]::Zero)) { throw "WM_COMMAND failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())" }
        $document = Find-NamedElement $root $dialogTitles[$index]
        $documentCondition = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Document)
        $contents = $document.FindFirst([Windows.Automation.TreeScope]::Descendants, $documentCondition)
        if ($null -eq $contents) { throw 'Help does not expose an accessible document.' }
        $documentText = $contents.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1)
        if ([string]::IsNullOrWhiteSpace($documentText)) { throw 'Help document is empty.' }
        Invoke-Element (Find-NamedElement $document 'Close' -ControlType ([Windows.Automation.ControlType]::Button))
        Wait-DialogClosed $dialogTitles[$index]
        Wait-MainReady $window
    }
    $grid = Find-NamedElement $window 'ChatGrid' -ControlType ([Windows.Automation.ControlType]::Edit)
    $gridHandle = [IntPtr]$grid.Current.NativeWindowHandle
    [void][ChatGridTestDesktop]::PostMessage($gridHandle, 0x0100, [IntPtr]50, [IntPtr]::Zero)
    [void][ChatGridTestDesktop]::PostMessage($gridHandle, 0x0100, [IntPtr]50, [IntPtr]::Zero)
    [void][ChatGridTestDesktop]::PostMessage($gridHandle, 0x0101, [IntPtr]50, [IntPtr]::Zero)
    $preferencesFile = Join-Path $profilePath 'ChatGrid/preferences.json'
    $deadline = [DateTime]::UtcNow.AddSeconds(5)
    while (-not (Test-Path -LiteralPath $preferencesFile)) {
        if ([DateTime]::UtcNow -ge $deadline) {
            $history = Find-NamedElement $window 'History' -ControlType ([Windows.Automation.ControlType]::Document)
            $feedback = $history.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1)
            throw "Audio shortcut did not save its value to $preferencesFile. History: $feedback"
        }
        Start-Sleep -Milliseconds 50
    }
    $preferences = Get-Content -LiteralPath $preferencesFile -Raw | ConvertFrom-Json
    if ($preferences.item_enabled) { throw 'Holding an audio toggle key must toggle only once.' }
    [void][ChatGridTestDesktop]::PostMessage($gridHandle, 0x0100, [IntPtr]51, [IntPtr]::Zero)
    [void][ChatGridTestDesktop]::PostMessage($gridHandle, 0x0100, [IntPtr]51, [IntPtr]::Zero)
    [void][ChatGridTestDesktop]::PostMessage($gridHandle, 0x0101, [IntPtr]51, [IntPtr]::Zero)
    $deadline = [DateTime]::UtcNow.AddSeconds(5)
    do {
        Start-Sleep -Milliseconds 50
        $preferences = Get-Content -LiteralPath $preferencesFile -Raw | ConvertFrom-Json
    } while ($preferences.media_enabled -and [DateTime]::UtcNow -lt $deadline)
    if ($preferences.media_enabled) { throw 'Holding the media key must toggle only once.' }
    $gridMenu = Find-TopMenu $mainHandle 'Grid'
    $settingsId = Find-MenuCommand $gridMenu 'Settings...'
    $audioMenu = Find-TopMenu $mainHandle 'Audio'
    $hrtfCommand = Find-MenuCommand $audioMenu 'Toggle HRTF mode'
    if (-not [ChatGridTestDesktop]::MenuEnabled($mainHandle,$audioMenu,$hrtfCommand)) { throw 'Offline HRTF playback preference must remain available.' }
    if ([ChatGridTestDesktop]::MenuChecked($mainHandle,$audioMenu,$hrtfCommand)) { throw 'HRTF must begin unchecked.' }
    [void][ChatGridTestDesktop]::PostMessage($mainHandle,0x0111,[IntPtr]$hrtfCommand,[IntPtr]::Zero)
    $deadline=[DateTime]::UtcNow.AddSeconds(5)
    do {
        Start-Sleep -Milliseconds 50
        $preferences=Get-Content -LiteralPath $preferencesFile -Raw | ConvertFrom-Json
    } while (-not $preferences.hrtf -and [DateTime]::UtcNow -lt $deadline)
    if (-not $preferences.hrtf -or -not [ChatGridTestDesktop]::MenuChecked($mainHandle,$audioMenu,$hrtfCommand)) { throw 'Audio menu did not check the saved HRTF preference.' }
    [void][ChatGridTestDesktop]::PostMessage($mainHandle,0x0111,[IntPtr]$hrtfCommand,[IntPtr]::Zero)
    $deadline=[DateTime]::UtcNow.AddSeconds(5)
    do {
        Start-Sleep -Milliseconds 50
        $preferences=Get-Content -LiteralPath $preferencesFile -Raw | ConvertFrom-Json
    } while ($preferences.hrtf -and [DateTime]::UtcNow -lt $deadline)
    if ($preferences.hrtf -or [ChatGridTestDesktop]::MenuChecked($mainHandle,$audioMenu,$hrtfCommand)) { throw 'Audio menu did not uncheck HRTF.' }
    [ChatGridTestDesktop]::Key($gridHandle, 0xBC, $false, $true)
    $settings = Find-NamedElement $root 'Settings' -ControlType ([Windows.Automation.ControlType]::Window)
    foreach ($name in @('Speak world events with screen reader', 'Play interface sounds')) {
        Find-NamedElement $settings $name -ControlType ([Windows.Automation.ControlType]::CheckBox) | Out-Null
    }
    Find-NamedElement $settings 'Microphone' -ControlType ([Windows.Automation.ControlType]::ComboBox) | Out-Null
    Find-NamedElement $settings 'Playback device' -ControlType ([Windows.Automation.ControlType]::ComboBox) | Out-Null
    $beforeCancel = Get-Content -LiteralPath $preferencesFile -Raw
    $volume = Find-NamedElement $settings 'Master volume' -ControlType ([Windows.Automation.ControlType]::Slider)
    if ($volume.GetCurrentPattern([Windows.Automation.RangeValuePattern]::Pattern).Current.Value -ne 50) { throw 'Unexpected initial master volume.' }
    Invoke-Element (Find-NamedElement $settings 'Cancel' -ControlType ([Windows.Automation.ControlType]::Button))
    if ((Get-Content -LiteralPath $preferencesFile -Raw) -ne $beforeCancel) { throw 'Cancelling device settings changed saved preferences.' }
    Wait-DialogClosed 'Settings'
    Wait-MainReady $window
    if ($ServerUrl) {
        Invoke-Element (Find-NamedElement $window 'Connect' -ControlType ([Windows.Automation.ControlType]::Button))
        $connection = Find-NamedElement $root 'Connect to ChatGrid'
        $address = Find-NamedElement $connection 'Grid URL' -ControlType ([Windows.Automation.ControlType]::ComboBox)
        (Editable-Value $address).SetValue($ServerUrl)
        (Editable-Value (Find-NamedElement $connection 'Username' -ControlType ([Windows.Automation.ControlType]::Edit))).SetValue('RegistrationTest')
        $firstPassword=Find-NamedElement $connection 'Password' -ControlType ([Windows.Automation.ControlType]::Edit)
        Toggle-Element (Find-NamedElement $connection 'Register a new account' -ControlType ([Windows.Automation.ControlType]::CheckBox))
        $confirmation=Find-NamedElement $connection 'Confirm password' -ControlType ([Windows.Automation.ControlType]::Edit)
        (Editable-Value $firstPassword).SetValue('Native-Test-Password')
        (Editable-Value $confirmation).SetValue('Native-Test-Password')
        Invoke-Element (Find-NamedElement $connection 'Connect' -ControlType ([Windows.Automation.ControlType]::Button))
        Wait-DialogClosed 'Connect to ChatGrid'
        $deadline = [DateTime]::UtcNow.AddSeconds(8)
        $history = Find-NamedElement $window 'History' -ControlType ([Windows.Automation.ControlType]::Document)
        $transcript = $history.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern)
        while ($window.Current.Name -ne 'Studio grid | ChatGrid' -or !$transcript.DocumentRange.GetText(-1).Contains('Welcome to the studio.')) {
            if ([DateTime]::UtcNow -ge $deadline) { throw 'The grid name or welcome message did not reach the native window.' }
            Start-Sleep -Milliseconds 50
        }
        Find-NamedElement $window 'Studio grid, press question mark for help.' -ControlType ([Windows.Automation.ControlType]::Edit) | Out-Null
        Wait-DialogClosed 'Connect to ChatGrid'
        Find-NamedElement $window 'Logged in' -ControlType ([Windows.Automation.ControlType]::Text) | Out-Null
        $builderMenu=Find-TopMenu $mainHandle 'World Builder'
        $usersMenu=Find-TopMenu $mainHandle 'Users'
        $builderCommand=Find-MenuCommand $builderMenu 'Open World Builder'
        $adminCommand=Find-MenuCommand $usersMenu 'Open users'
        if ([ChatGridTestDesktop]::MenuEnabled($mainHandle,$builderMenu,$builderCommand)) {throw 'World Builder must be disabled for the ordinary registered account.'}
        if (-not [ChatGridTestDesktop]::MenuEnabled($mainHandle,$usersMenu,$adminCommand)) {throw 'The ordinary account should retain its permitted registered-user actions.'}
        Write-Output 'PASS: Grid menu actions follow the registered account permissions.'
        $disconnectId=Find-MenuCommand $gridMenu 'Disconnect'
        [void][ChatGridTestDesktop]::PostMessage($mainHandle,0x0111,[IntPtr]$disconnectId,[IntPtr]::Zero)
        Find-NamedElement $window 'Disconnected' -ControlType ([Windows.Automation.ControlType]::Text) | Out-Null
        if ($window.Current.Name -ne 'ChatGrid') { throw 'Disconnected window retained the previous grid name.' }
        Invoke-Element (Find-NamedElement $window 'Connect' -ControlType ([Windows.Automation.ControlType]::Button))
        $connection=Find-NamedElement $root 'Connect to ChatGrid'
        $savedAddress=Find-NamedElement $connection 'Grid URL' -ControlType ([Windows.Automation.ControlType]::ComboBox)
        if ((Editable-Value $savedAddress).Current.Value -ne $ServerUrl) {throw 'The registered grid URL was not remembered.'}
        $rememberedName=Find-NamedElement $connection 'Username' -ControlType ([Windows.Automation.ControlType]::Edit)
        if ((Editable-Value $rememberedName).Current.Value -ne 'registrationtest') { throw 'The registered username was not remembered.' }
        Invoke-Element (Find-NamedElement $connection 'Connect' -ControlType ([Windows.Automation.ControlType]::Button))
        Wait-DialogClosed 'Connect to ChatGrid'
        Find-NamedElement $window 'Logged in' -ControlType ([Windows.Automation.ControlType]::Text) | Out-Null
        Invoke-Element (Find-NamedElement $window 'Log out' -ControlType ([Windows.Automation.ControlType]::Button))
        Find-NamedElement $window 'Disconnected' -ControlType ([Windows.Automation.ControlType]::Text) | Out-Null
        Invoke-Element (Find-NamedElement $window 'Connect' -ControlType ([Windows.Automation.ControlType]::Button))
        $connection=Find-NamedElement $root 'Connect to ChatGrid'
        $rememberedName=Find-NamedElement $connection 'Username' -ControlType ([Windows.Automation.ControlType]::Edit)
        if ((Editable-Value $rememberedName).Current.Value -ne 'registrationtest') { throw 'Logout forgot the saved username.' }
        Invoke-Element (Find-NamedElement $connection 'Connect' -ControlType ([Windows.Automation.ControlType]::Button))
        Find-NamedElement $connection 'Enter a password.' | Out-Null
        (Editable-Value $rememberedName).SetValue('NativeUi')
        $password=Find-NamedElement $connection 'Password' -ControlType ([Windows.Automation.ControlType]::Edit)
        if (-not $password.Current.IsPassword) { throw 'Password entry must be protected.' }
        (Editable-Value $password).SetValue('Native-Test-Password')
        Invoke-Element (Find-NamedElement $connection 'Connect' -ControlType ([Windows.Automation.ControlType]::Button))
        Wait-DialogClosed 'Connect to ChatGrid'
        Find-NamedElement $window 'Logged in' -ControlType ([Windows.Automation.ControlType]::Text) | Out-Null
        Write-Output 'PASS: the combined registration/login form creates an account and remembers its grid and username.'
        [ChatGridTestDesktop]::ShiftKey($gridHandle, 69)
        $effectsMenu=Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
        Find-NamedElement $effectsMenu 'Off' | Out-Null
        Invoke-Element (Find-NamedElement $effectsMenu 'Echo')
        $effectHistory=(Find-NamedElement $window 'History' -ControlType ([Windows.Automation.ControlType]::Document)).GetCurrentPattern([Windows.Automation.TextPattern]::Pattern)
        $deadline=[DateTime]::UtcNow.AddSeconds(5)
        while ($effectHistory.DocumentRange.GetText(-1) -notmatch '(?m)^Echo\s*$'){
            if ([DateTime]::UtcNow -ge $deadline) {throw "Effect selection did not confirm Echo. $($effectHistory.DocumentRange.GetText(-1))"}
            Start-Sleep -Milliseconds 50
        }
        [ChatGridTestDesktop]::ShiftKey($gridHandle, 187)
        $deadline=[DateTime]::UtcNow.AddSeconds(5)
        do {
            $settings=Get-Content -LiteralPath $preferencesFile -Raw | ConvertFrom-Json
            if ($settings.effect_levels.echo -eq 55) {break}
            if ([DateTime]::UtcNow -ge $deadline) {throw "Shift+Plus did not raise Echo to 55. $($effectHistory.DocumentRange.GetText(-1))"}
            Start-Sleep -Milliseconds 50
        } while ($true)
        [ChatGridTestDesktop]::ShiftKey($gridHandle, 69)
        # Activate the current selection through the same Enter path used on the grid.
        [void][ChatGridTestDesktop]::PostMessage([IntPtr]$effectsMenu.Current.NativeWindowHandle,0x0100,[IntPtr]13,[IntPtr]::Zero)
        $deadline=[DateTime]::UtcNow.AddSeconds(5)
        while ([regex]::Matches($effectHistory.DocumentRange.GetText(-1),'(?m)^Echo\s*$').Count -lt 2) {
            if([DateTime]::UtcNow -ge $deadline){throw 'Reopening Effects did not select Echo.'}
            Start-Sleep -Milliseconds 50
        }
        [ChatGridTestDesktop]::ShiftKey($gridHandle,69)
        [void][ChatGridTestDesktop]::PostMessage([IntPtr]$effectsMenu.Current.NativeWindowHandle,0x0100,[IntPtr]27,[IntPtr]::Zero)
        $deadline=[DateTime]::UtcNow.AddSeconds(5)
        while(-not [ChatGridTestDesktop]::HasThreadFocus($gridHandle)) {
            if([DateTime]::UtcNow -ge $deadline) {throw 'Escape from effects did not return focus to the grid.'}
            Start-Sleep -Milliseconds 50
        }
        [ChatGridTestDesktop]::ShiftKey($gridHandle,189)
        $deadline=[DateTime]::UtcNow.AddSeconds(5)
        while ((Get-Content -LiteralPath $preferencesFile -Raw | ConvertFrom-Json).effect_levels.echo -ne 50) {
            if([DateTime]::UtcNow -ge $deadline) {throw 'Shift+Minus did not restore the default Echo level.'}
            Start-Sleep -Milliseconds 50
        }
        Write-Output 'PASS: Shift+E selects the current effect, Escape returns to the grid, and Shift+Plus/Minus change the saved Echo level.'
        # Native grid context uses the shared palette, not a square-only item menu.
        [void][ChatGridTestDesktop]::PostMessage($gridHandle,0x007B,$gridHandle,[IntPtr](-1))
        Find-NamedElement $window 'Grid commands' -ControlType ([Windows.Automation.ControlType]::Text) | Out-Null
        $commands=Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
        Find-NamedElement $commands 'Speak coordinates: C' | Out-Null
        Find-NamedElement $commands 'Raise master volume: equals' | Out-Null
        Find-NamedElement $commands 'Set microphone gain: V' | Out-Null
        [void][ChatGridTestDesktop]::PostMessage([IntPtr]$commands.Current.NativeWindowHandle,0x0102,[IntPtr]32,[IntPtr]::Zero)
        $helpHistory=Find-NamedElement $window 'History' -ControlType ([Windows.Automation.ControlType]::Document)
        $deadline=[DateTime]::UtcNow.AddSeconds(5)
        while (-not $helpHistory.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1).Contains('Edit your current nickname.')) {
            if ([DateTime]::UtcNow -ge $deadline) {throw 'Space did not read the selected shared command tooltip.'}
            Start-Sleep -Milliseconds 50
        }
        [void][ChatGridTestDesktop]::PostMessage([IntPtr]$commands.Current.NativeWindowHandle,0x0100,[IntPtr]27,[IntPtr]::Zero)
        foreach ($shortcut in @(75,121)) {
            $deadline=[DateTime]::UtcNow.AddSeconds(5)
            while (-not [ChatGridTestDesktop]::HasThreadFocus($gridHandle)) {
                if ([DateTime]::UtcNow -ge $deadline) {throw 'Escape from the command palette did not return focus to the grid.'}
                Start-Sleep -Milliseconds 50
            }
            [ChatGridTestDesktop]::ShiftKey($gridHandle,$shortcut)
            Find-NamedElement $window 'Grid commands' -ControlType ([Windows.Automation.ControlType]::Text) | Out-Null
            $commands=Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
            [void][ChatGridTestDesktop]::PostMessage([IntPtr]$commands.Current.NativeWindowHandle,0x0100,[IntPtr]27,[IntPtr]::Zero)
            Wait-MainReady $window
        }
        # Applications uses the same palette and the selected action's normal handler.
        [void][ChatGridTestDesktop]::PostMessage($gridHandle,0x0100,[IntPtr]93,[IntPtr]::Zero)
        $commands=Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
        Invoke-Element (Find-NamedElement $commands 'Set microphone gain: V')
        Write-Output 'PASS: grid context and Applications open the shared palette; selecting microphone gain uses the normal native form.'
        $gainDialog = Find-NamedElement $root 'Microphone gain' -ControlType ([Windows.Automation.ControlType]::Window)
        $gainField = Find-NamedElement $gainDialog 'Gain' -ControlType ([Windows.Automation.ControlType]::Edit)
        $gainValue = Editable-Value $gainField
        $gainValue.SetValue('5')
        $saveGain = Find-NamedElement $gainDialog 'Save' -ControlType ([Windows.Automation.ControlType]::Button)
        Invoke-Element $saveGain
        $deadline = [DateTime]::UtcNow.AddSeconds(5)
        $gainHistory = Find-NamedElement $window 'History' -ControlType ([Windows.Automation.ControlType]::Document)
        do {
            $gainFeedback = $gainHistory.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1)
            if ($gainFeedback.Contains('Volume must be between 0.5 and 4.')) { break }
            if ([DateTime]::UtcNow -ge $deadline) { throw 'Invalid microphone gain was not rejected.' }
            Start-Sleep -Milliseconds 50
        } while ($true)
        $gainValue.SetValue('1.25')
        [void][ChatGridTestDesktop]::PostMessage([IntPtr]$gainField.Current.NativeWindowHandle,0x0100,[IntPtr]38,[IntPtr]::Zero)
        $deadline = [DateTime]::UtcNow.AddSeconds(5)
        while ($gainValue.Current.Value -ne '1.3') {
            if ([DateTime]::UtcNow -ge $deadline) { throw 'Up did not preview the next microphone gain value.' }
            Start-Sleep -Milliseconds 50
        }
        foreach ($step in @(@(33,'1.8'),@(34,'1.3'),@(40,'1.25'),@(38,'1.3'))) {
            Numeric-Key $gainField $step[0]
            Wait-NumericValue $gainField $step[1]
        }
        Assert-NumericCaretEnd $gainField
        $gainValue.SetValue('1.32')
        Invoke-Element $saveGain
        Wait-DialogClosed 'Microphone gain'
        $preferences = Get-Content -LiteralPath $preferencesFile -Raw | ConvertFrom-Json
        if ([Math]::Abs($preferences.microphone_gain - 1.3) -gt 0.0001) { throw 'Microphone gain did not persist.' }
        Write-Output 'PASS: microphone gain keeps validation and live tuning with shared Up/Down/Page keys, caret at the end, and normalized save.'
        $grid.SetFocus()
        [ChatGridTestDesktop]::Key($gridHandle, 9)
        if (-not [ChatGridTestDesktop]::HasThreadFocus($gridHandle)) {
            throw 'Tab moved focus away from the connected grid.'
        }
        # History remains available for explicit review outside ordinary Tab traversal.
        $history = Find-NamedElement $window 'History' -ControlType ([Windows.Automation.ControlType]::Document)
        $historyHandle = [IntPtr]$history.Current.NativeWindowHandle
        $history.SetFocus()
        [ChatGridTestDesktop]::Key($historyHandle, 9)
        if (-not [ChatGridTestDesktop]::HasThreadFocus($gridHandle)) {
            throw 'Tab from History did not return focus to the grid.'
        }
        Write-Output 'PASS: Tab traversal returns from History to the primary grid control.'
        $transcript = $history.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern)
        foreach ($turn in @(@(69, 'northeast'), @(81, 'north'), @(70, 'Facing north.'))) {
            [void][ChatGridTestDesktop]::PostMessage($gridHandle, 0x0100, [IntPtr]$turn[0], [IntPtr]::Zero)
            $deadline = [DateTime]::UtcNow.AddSeconds(8)
            while (($transcript.DocumentRange.GetText(-1).TrimEnd() -split '[\r\n]')[-1] -cne $turn[1]) {
                if ([DateTime]::UtcNow -ge $deadline) {throw "Expected heading $($turn[1]) after grid key $($turn[0])."}
                Start-Sleep -Milliseconds 50
            }
        }
        Write-Output 'PASS: E and Q announce server-confirmed headings and F reads the current direction.'
        foreach ($unused in 1..2) { [ChatGridTestDesktop]::ShiftKey($gridHandle,27) }
        [ChatGridTestDesktop]::Key($gridHandle,85,$false)
        $expectedUsers=if ($PianoScenario) {'3 users: nativeui, pianoobserver, scout'} else {'2 users: nativeui, scout'}
        $deadline=[DateTime]::UtcNow.AddSeconds(8)
        while (($transcript.DocumentRange.GetText(-1).TrimEnd() -split '[\r\n]')[-1] -cne $expectedUsers) {
            if ([DateTime]::UtcNow -ge $deadline) {throw "U did not include your own nickname and the connected-user count after Shift+Escape: $($transcript.DocumentRange.GetText(-1))"}
            Start-Sleep -Milliseconds 50
        }
        Find-NamedElement $window 'Logged in' -ControlType ([Windows.Automation.ControlType]::Text) | Out-Null
        if ($TestBuilder -or $TestRegions -or $TestTravelators -or $TestWorldBuilders -or $env:CHATGRID_TEST_ADMIN -eq '1') {
            if (-not [ChatGridTestDesktop]::MenuEnabled($mainHandle,$builderMenu,$builderCommand)) {throw 'World Builder must be enabled after login with builder permissions.'}
        }
        Write-Output 'PASS: U includes yourself and the user count; Shift+Escape leaves the connection active.'
        foreach ($readout in @(@(67, $(if ($TestDoors) {'0, 0, 40, Second floor. Structures: Door, north, closed, locked.'} else {'0, 0, 40, Second floor.'})),@(72,'You are holding nothing.'))) {
            [void][ChatGridTestDesktop]::PostMessage($gridHandle,0x0100,[IntPtr]$readout[0],[IntPtr]::Zero)
            $deadline=[DateTime]::UtcNow.AddSeconds(8)
            while (($transcript.DocumentRange.GetText(-1).TrimEnd() -split '[\r\n]')[-1] -cne $readout[1]) {
                if ([DateTime]::UtcNow -ge $deadline) {throw "Missing command readout $($readout[1]): $($transcript.DocumentRange.GetText(-1))"}
                Start-Sleep -Milliseconds 50
            }
        }
        Write-Output 'PASS: C reads the current location and adjacent structure state; H uses the shared held-item wording.'

        [ChatGridTestDesktop]::Key($gridHandle, 0xBF)
        $chatDialog = Find-NamedElement $root 'Chat' -ControlType ([Windows.Automation.ControlType]::Window)
        $chatField = Find-NamedElement $chatDialog 'Message' -ControlType ([Windows.Automation.ControlType]::Edit)
        (Editable-Value $chatField).SetValue('First review line')
        Invoke-Element (Find-NamedElement $chatDialog 'Send' -ControlType ([Windows.Automation.ControlType]::Button))
        $deadline = [DateTime]::UtcNow.AddSeconds(10)
        while (-not $transcript.DocumentRange.GetText(-1).Contains('nativeui: First review line')) {
            if ([DateTime]::UtcNow -ge $deadline) { throw "Missing public chat echo. Transcript: $($transcript.DocumentRange.GetText(-1))" }
            Start-Sleep -Milliseconds 50
        }
        [ChatGridTestDesktop]::Key($gridHandle, 0xBF)
        $chatDialog = Find-NamedElement $root 'Chat' -ControlType ([Windows.Automation.ControlType]::Window)
        (Editable-Value (Find-NamedElement $chatDialog 'Message' -ControlType ([Windows.Automation.ControlType]::Edit))).SetValue('Second review line')
        Invoke-Element (Find-NamedElement $chatDialog 'Send' -ControlType ([Windows.Automation.ControlType]::Button))
        $deadline = [DateTime]::UtcNow.AddSeconds(10)
        while (-not $transcript.DocumentRange.GetText(-1).Contains('nativeui: Second review line')) {
            if ([DateTime]::UtcNow -ge $deadline) { throw 'Second modal public chat echo was not received.' }
            Start-Sleep -Milliseconds 50
        }
        [ChatGridTestDesktop]::Key($gridHandle, 0x4E)
        $nicknameDialog = Find-NamedElement $root 'Nickname' -ControlType ([Windows.Automation.ControlType]::Window)
        Invoke-Element (Find-NamedElement $nicknameDialog 'Cancel' -ControlType ([Windows.Automation.ControlType]::Button))
        Wait-DialogClosed 'Nickname'
        Wait-MainReady $window
        $nicknameCommand = Find-MenuCommand $usersMenu 'Edit nickname'
        [void][ChatGridTestDesktop]::PostMessage($mainHandle, 0x0111, [IntPtr]$nicknameCommand, [IntPtr]::Zero)
        $nicknameDialog = Find-NamedElement $root 'Nickname' -ControlType ([Windows.Automation.ControlType]::Window)
        $beforeName = $transcript.DocumentRange.GetText(-1).Length
        (Editable-Value (Find-NamedElement $nicknameDialog 'Nickname' -ControlType ([Windows.Automation.ControlType]::Edit))).SetValue('nativeui')
        Invoke-Element (Find-NamedElement $nicknameDialog 'Save' -ControlType ([Windows.Automation.ControlType]::Button))
        $deadline = [DateTime]::UtcNow.AddSeconds(10)
        while (-not $transcript.DocumentRange.GetText(-1).Substring($beforeName).Contains('nativeui')) {
            if ([DateTime]::UtcNow -ge $deadline) { throw 'Nickname modal submission was not acknowledged.' }
            Start-Sleep -Milliseconds 50
        }
        Write-Output 'PASS: slash opens/submits the modal chat prompt; N supports cancel and confirmed nickname editing.'
        foreach ($review in @(@(188, 'First review line'), @(190, 'Second review line'))) {
            [void][ChatGridTestDesktop]::PostMessage($gridHandle, 0x0100, [IntPtr]$review[0], [IntPtr]::Zero)
            Find-NamedElement $window "nativeui: $($review[1])" -ControlType ([Windows.Automation.ControlType]::Text) | Out-Null
        }
        [void][ChatGridTestDesktop]::PostMessage($gridHandle, 0x0100, [IntPtr]80, [IntPtr]::Zero)
        $deadline = [DateTime]::UtcNow.AddSeconds(10)
        while ($transcript.DocumentRange.GetText(-1) -notmatch '(?m)^Ping \d+ ms\s*$') {
            if ([DateTime]::UtcNow -ge $deadline) { throw 'The P shortcut did not report the signaling round-trip time.' }
            Start-Sleep -Milliseconds 50
        }
        Write-Output 'PASS: modal public chat, history review, and a server round-trip ping.'
        [ChatGridTestDesktop]::Key($gridHandle, 0xDE)
        $privateDialog = Find-NamedElement $root 'Private message' -ControlType ([Windows.Automation.ControlType]::Window)
        $recipientLabel = 'Enter the full nickname, then your message.'
        $draft = 'MissingRecipient private draft'
        (Editable-Value (Find-NamedElement $privateDialog $recipientLabel -ControlType ([Windows.Automation.ControlType]::Edit))).SetValue($draft)
        Invoke-Element (Find-NamedElement $privateDialog 'Send' -ControlType ([Windows.Automation.ControlType]::Button))
        $deadline = [DateTime]::UtcNow.AddSeconds(10)
        while (-not $transcript.DocumentRange.GetText(-1).Contains('That user is not online.')) {
            if ([DateTime]::UtcNow -ge $deadline) { throw 'Missing delivery denial for a private recipient.' }
            Start-Sleep -Milliseconds 50
        }
        $privateDialog = Find-NamedElement $root 'Private message' -ControlType ([Windows.Automation.ControlType]::Window)
        $privateField = Editable-Value (Find-NamedElement $privateDialog $recipientLabel -ControlType ([Windows.Automation.ControlType]::Edit))
        if ($privateField.Current.Value -cne $draft) { throw 'Private message denial lost the original draft.' }
        $privateField.SetValue('Scout private delivery')
        Invoke-Element (Find-NamedElement $privateDialog 'Send' -ControlType ([Windows.Automation.ControlType]::Button))
        $deadline = [DateTime]::UtcNow.AddSeconds(10)
        while ($transcript.DocumentRange.GetText(-1) -notmatch '(?im)^Private to scout: private delivery\s*$') {
            if ([DateTime]::UtcNow -ge $deadline) { throw "Edited private draft did not reach Scout. History: $($transcript.DocumentRange.GetText(-1))" }
            Start-Sleep -Milliseconds 50
        }
        Write-Output 'PASS: a private message denial preserves the draft for correction and private delivery.'
        foreach ($lookup in @(@(73, 'Beacon \(widget\), here, 0, 0, 40, Second floor'), @(76, 'Scout, 2 squares directly east, 2, 0, 40, Second floor, carrying Satchel'))) {
            [void][ChatGridTestDesktop]::PostMessage($gridHandle, 0x0100, [IntPtr]$lookup[0], [IntPtr]::Zero)
            $deadline = [DateTime]::UtcNow.AddSeconds(10)
            while ($transcript.DocumentRange.GetText(-1) -notmatch $lookup[1]) {
                if ([DateTime]::UtcNow -ge $deadline) { throw "Missing discovery result: $($transcript.DocumentRange.GetText(-1))" }
                Start-Sleep -Milliseconds 50
            }
        }
        Write-Output 'PASS: I locates a widget here and L locates a second logged-in user with direction, distance, position, and held item.'
        [void][ChatGridTestDesktop]::PostMessage($gridHandle, 0x0100, [IntPtr]79, [IntPtr]::Zero)
        $editor = Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
        $titleRow = Find-NamedElement $editor 'Title: Beacon'
        Invoke-Element $titleRow
        $titleDialog = Find-NamedElement $root 'Title' -ControlType ([Windows.Automation.ControlType]::Window)
        if ($env:CHGRID_UI_DIALOG_MARKER) {
            [IO.File]::WriteAllText($env:CHGRID_UI_DIALOG_MARKER, 'opened')
            $documentCondition = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Document)
            $deadline = [DateTime]::UtcNow.AddSeconds(10)
            do {
                $history = $window.FindFirst([Windows.Automation.TreeScope]::Descendants, $documentCondition)
                $text = $history.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1)
                if ($text.Contains('World packets continue while editing')) { break }
                if ([DateTime]::UtcNow -ge $deadline) { throw 'Inbound world packets stopped while the item editor was open.' }
                Start-Sleep -Milliseconds 50
            } while ($true)
            if (-not $titleDialog.Current.IsEnabled) { throw 'The edit form did not remain usable.' }
            Write-Output 'PASS: inbound real-grid chat is processed while the native edit form remains open.'
        }
        (Editable-Value (Find-NamedElement $titleDialog 'Title' -ControlType ([Windows.Automation.ControlType]::Edit))).SetValue('Renamed Beacon')
        Invoke-Element (Find-NamedElement $titleDialog 'Save' -ControlType ([Windows.Automation.ControlType]::Button))
        Wait-DialogClosed 'Title'
        $documentCondition = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Document)
        $deadline = [DateTime]::UtcNow.AddSeconds(10)
        do {
            $history = $window.FindFirst([Windows.Automation.TreeScope]::Descendants, $documentCondition)
            $historyText = $history.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1)
            if ($historyText.TrimEnd().EndsWith('Renamed Beacon')) { break }
            if ([DateTime]::UtcNow -ge $deadline) { throw 'Item editing did not announce the confirmed value alone.' }
            Start-Sleep -Milliseconds 50
        } while ($true)
        # Quiet-list preserves the focused row's accessible label while the app
        # announces only its new value. Returning to the row must read the new label.
        [void][ChatGridTestDesktop]::PostMessage([IntPtr]$editor.Current.NativeWindowHandle, 0x0100, [IntPtr]40, [IntPtr]::Zero)
        Start-Sleep -Milliseconds 100
        [void][ChatGridTestDesktop]::PostMessage([IntPtr]$editor.Current.NativeWindowHandle, 0x0100, [IntPtr]38, [IntPtr]::Zero)
        Find-NamedElement $editor 'Title: Renamed Beacon' | Out-Null
        Write-Output 'PASS: real-grid login, protected password, native item property list, title editing and value-only confirmation.'
        if (-not $WritingScenario) {
        Invoke-Element (Find-NamedElement $editor 'Emit effect: off')
        $selector=Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
        Invoke-Element (Find-NamedElement $selector 'off')
        $effect=Find-NamedElement $editor 'Emit effect: off'
        $deadline=[DateTime]::UtcNow.AddSeconds(10)
        while (-not $effect.Current.HasKeyboardFocus) {
            if ([DateTime]::UtcNow -ge $deadline) {throw 'The selector did not return focus to the edited property.'}
            Start-Sleep -Milliseconds 50
        }
        Write-Output 'PASS: property selector returns to the edited row without a duplicate item-name announcement.'
        }
        if ($TestWorldBuilders) { . (Join-Path $PSScriptRoot 'world-builders-scenario.ps1') }
        if ($env:CHATGRID_TEST_ADMIN -eq '1') {
            $adminId=Find-MenuCommand $usersMenu 'Open users'
            function Open-AdminAction([string]$label) {
                [void][ChatGridTestDesktop]::PostMessage($mainHandle, 0x0111, [IntPtr]$adminId, [IntPtr]::Zero)
                Invoke-Element (Find-NamedElement $editor $label)
            }
            Open-AdminAction 'Role management'
            Invoke-Element (Find-AdminAccount $editor 'admin, ')
            Invoke-Element (Find-NamedElement $editor 'Delete role admin')
            Find-NamedElement $editor 'Delete role admin' | Out-Null
            Open-AdminAction 'Role management'
            Invoke-Element (Find-NamedElement $editor 'Add role')
            $roleDialog = Find-NamedElement $root 'Add role' -ControlType ([Windows.Automation.ControlType]::Window)
            (Editable-Value (Find-NamedElement $roleDialog 'Role name' -ControlType ([Windows.Automation.ControlType]::Edit))).SetValue('soundtester')
            Invoke-Element (Find-NamedElement $roleDialog 'Save' -ControlType ([Windows.Automation.ControlType]::Button))
            Wait-DialogClosed 'Add role'
            Invoke-Element (Find-NamedElement $editor 'soundtester, 0')
            Find-NamedElement $editor 'Delete role soundtester' | Out-Null
            Open-AdminAction 'Change user role'
            Invoke-Element (Find-AdminAccount $editor 'testtarget, user, active,')
            Invoke-Element (Find-NamedElement $editor 'soundtester')
            Find-AdminAccount $editor 'testtarget, soundtester, active,' | Out-Null
            Open-AdminAction 'Ban user'
            Invoke-Element (Find-AdminAccount $editor 'testtarget, soundtester, active,')
            $deadline = [DateTime]::UtcNow.AddSeconds(10)
            do {
                $before = @($editor.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition) | Where-Object { $_.Current.Name -like 'testtarget,*' })
                if ($before.Count -eq 0) { break }
                if ([DateTime]::UtcNow -ge $deadline) { throw 'Banned user still appears in the active-account list.' }
                Start-Sleep -Milliseconds 50
            } while ($true)
            Open-AdminAction 'Unban user'
            Invoke-Element (Find-AdminAccount $editor 'testtarget, soundtester, disabled,')
            Find-NamedElement $editor 'Delete account' | Out-Null
            Open-AdminAction 'Delete account'
            Invoke-Element (Find-AdminAccount $editor 'testtarget, soundtester, active,')
            Invoke-Element (Find-NamedElement $editor 'No')
            Find-AdminAccount $editor 'testtarget, soundtester, active,' | Out-Null
            Write-Output 'PASS: create role, assign role, ban and unban a fixture account, and cancel account deletion.'
        }
        if ($env:CHGRID_UI_RESTART_DIR) { . (Join-Path $PSScriptRoot 'reconnect-scenario.ps1') }
        if ($TestMap) {
            . (Join-Path $PSScriptRoot 'map-scenario.ps1')
            # The map fixture leaves the player on a known walkable square.
            # C is the coordinate oracle; the grid edit value must remain a
            # stable accessible label while one isolated keydown is held.
            function Read-Location {
                $before = $transcript.DocumentRange.GetText(-1)
                [void][ChatGridTestDesktop]::PostMessage($gridHandle,0x0100,[IntPtr]67,[IntPtr]0x00000001)
                [void][ChatGridTestDesktop]::PostMessage($gridHandle,0x0101,[IntPtr]67,[IntPtr]0xC0000001)
                $deadline=[DateTime]::UtcNow.AddSeconds(8)
                do {
                    $text=$transcript.DocumentRange.GetText(-1)
                    $line=($text.TrimEnd() -split '[\r\n]')[-1]
                    if ($text -ne $before -and $line -match '(-?\d+), (-?\d+), (-?\d+)') {
                        return [int[]]@($Matches[1],$Matches[2],$Matches[3])
                    }
                    if ([DateTime]::UtcNow -ge $deadline) { throw "C did not produce a location readout: $text" }
                    Start-Sleep -Milliseconds 50
                } while ($true)
            }
            $grid.SetFocus()
            $focusDeadline=[DateTime]::UtcNow.AddSeconds(2)
            while (-not [ChatGridTestDesktop]::HasThreadFocus($gridHandle)) {
                if ([DateTime]::UtcNow -ge $focusDeadline) { throw 'Grid did not regain native focus before held-arrow regression.' }
                Start-Sleep -Milliseconds 25
            }
            $gridValue=Editable-Value $grid
            $heldValueBefore=$gridValue.Current.Value
            $locationBefore=Read-Location
            # One WM_KEYDOWN, no repeat messages: app polling must issue at
            # least two server-cadenced steps before this release.
            [void][ChatGridTestDesktop]::PostMessage($gridHandle,0x0100,[IntPtr]39,[IntPtr]::Zero)
            Start-Sleep -Milliseconds 1100
            $heldValueDuring=$gridValue.Current.Value
            [void][ChatGridTestDesktop]::PostMessage($gridHandle,0x0101,[IntPtr]39,[IntPtr]::Zero)
            Start-Sleep -Milliseconds 500
            $locationAfter=Read-Location
            $steps=[Math]::Abs($locationAfter[0]-$locationBefore[0])+[Math]::Abs($locationAfter[1]-$locationBefore[1])
            if ($steps -lt 2) { throw "Held ArrowRight moved only $steps step(s): before=$($locationBefore -join ', '), after=$($locationAfter -join ', ')." }
            if ($heldValueDuring -ne $heldValueBefore -or $gridValue.Current.Value -ne $heldValueBefore) {
                throw "Movement replaced the grid UIA value with coordinates: before='$heldValueBefore', during='$heldValueDuring', after='$($gridValue.Current.Value)'."
            }
            $locationStopped=Read-Location
            if (($locationStopped -join ',') -ne ($locationAfter -join ',')) {
                throw "Movement continued after ArrowRight release: after=$($locationAfter -join ', '), stopped=$($locationStopped -join ', ')."
            }
            # Restore the map fixture's canonical origin before later scenarios
            # (notably the elevator check) inspect their expected landing.
            foreach ($unused in 1..$steps) {
                [void][ChatGridTestDesktop]::PostMessage($gridHandle,0x0100,[IntPtr]37,[IntPtr]::Zero)
                [void][ChatGridTestDesktop]::PostMessage($gridHandle,0x0101,[IntPtr]37,[IntPtr]::Zero)
                Start-Sleep -Milliseconds 225
            }
            $restored=Read-Location
            if (($restored -join ',') -ne '0,0,40') {
                throw "Held-input regression did not restore the map fixture origin: $($restored -join ', ')."
            }
            Write-Output 'PASS: isolated held ArrowRight moves at least two cadence steps, stops on release, leaves grid UIA value stable, and C confirms location.'
        }
        if ($PianoScenario -or $WritingScenario) {
            . (Join-Path $PSScriptRoot 'item-scenario.ps1')
            if ($WritingScenario) { . (Join-Path $PSScriptRoot 'writing-scenario.ps1') }
            else { . (Join-Path $PSScriptRoot 'piano-scenario.ps1') }
        } else {
        if ($TestBuilder) {
            function Control-History {
                return $history.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1)
            }
            function Wait-ControlValue([string]$Value,[int]$After) {
                $deadline=[DateTime]::UtcNow.AddSeconds(10)
                do {
                    $text=Control-History
                    if ($text.Length -gt $After -and ($text.Substring($After).Split("`n").Trim() -contains $Value)) {return}
                    if ([DateTime]::UtcNow -ge $deadline) {throw "No accepted property value $Value after page key: $text"}
                    Start-Sleep -Milliseconds 50
                } while($true)
            }
            function Control-Key($List,[int]$Code) {
                [void][ChatGridTestDesktop]::PostMessage([IntPtr]$List.Current.NativeWindowHandle,0x0100,[IntPtr]$Code,[IntPtr]0x01000001)
                [void][ChatGridTestDesktop]::PostMessage([IntPtr]$List.Current.NativeWindowHandle,0x0101,[IntPtr]$Code,[IntPtr]0xC1000001)
            }
            $propertyList=Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
            $widthRow=Find-NamedElement $propertyList 'Width: 1'
            Invoke-Element $widthRow
            $numericDialog=Find-NamedElement $root 'Width' -ControlType ([Windows.Automation.ControlType]::Window)
            $numericField=Find-NamedElement $numericDialog 'Width' -ControlType ([Windows.Automation.ControlType]::Edit)
            foreach ($step in @(@(38,'2'),@(33,'12'),@(40,'11'),@(34,'1'))) {
                Numeric-Key $numericField $step[0]
                Wait-NumericValue $numericField $step[1]
            }
            Assert-NumericCaretEnd $numericField
            (Editable-Value $numericField).SetValue('invalid')
            Numeric-Key $numericField 38
            Wait-NumericValue $numericField '2'
            Invoke-Element (Find-NamedElement $numericDialog 'Cancel' -ControlType ([Windows.Automation.ControlType]::Button))
            Wait-DialogClosed 'Width'
            Wait-MainReady $window
            $widthRow=Find-NamedElement $propertyList 'Width: 1'
            Write-Output 'PASS: item numeric entry steps vertically, clears replacement selection, falls back from invalid draft and cancels without a world edit.'
            $widthRow.SetFocus()
            $deadline=[DateTime]::UtcNow.AddSeconds(5)
            while (-not $widthRow.Current.HasKeyboardFocus) {
                if ([DateTime]::UtcNow -ge $deadline) {throw 'Width row did not gain focus.'}
                Start-Sleep -Milliseconds 50
            }
            # Quiet-list intentionally keeps the focused accessibility label stable; accepted feedback is value-only.
            $before=(Control-History).Length
            Control-Key $propertyList 33
            Wait-ControlValue '11' $before
            $before=(Control-History).Length
            Control-Key $propertyList 34
            Wait-ControlValue '1' $before
            Write-Output 'PASS: real item Page Up increases ten steps and Page Down decreases ten.'
        }
        if ($TestBuilder -or $TestRegions -or $TestTravelators) {
            function Edit-BuilderField([string]$Label,[string]$Current,[string]$New,$ExpectedDraft=$null) {
                $list=Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
                Invoke-Element (Find-NamedElement $list "${Label}: $Current")
                $dialog=Find-NamedElement $root $Label -ControlType ([Windows.Automation.ControlType]::Window)
                $value=Editable-Value (Find-NamedElement $dialog $Label -ControlType ([Windows.Automation.ControlType]::Edit))
                if ($null -eq $ExpectedDraft) {$ExpectedDraft=$Current}
                if ($value.Current.Value -ne $ExpectedDraft) {throw "Expected retained $Label draft '$ExpectedDraft', got '$($value.Current.Value)'."}
                $value.SetValue($New)
                Invoke-Element (Find-NamedElement $dialog 'Save' -ControlType ([Windows.Automation.ControlType]::Button))
                Wait-DialogClosed $Label
            }
        }
        if ($TestBuilder) {
            $builderId=Find-MenuCommand $builderMenu 'Open World Builder'
            [void][ChatGridTestDesktop]::PostMessage($mainHandle,0x0111,[IntPtr]$builderId,[IntPtr]::Zero)
            $list=Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
            Invoke-Element (Find-NamedElement $list 'World checkpoints')
            Invoke-Element (Find-NamedElement $list 'Save checkpoint')
            $checkpointDialog=Find-NamedElement $root 'Save checkpoint' -ControlType ([Windows.Automation.ControlType]::Window)
            (Editable-Value (Find-NamedElement $checkpointDialog 'Checkpoint label' -ControlType ([Windows.Automation.ControlType]::Edit))).SetValue('Before island')
            Invoke-Element (Find-NamedElement $checkpointDialog 'Save' -ControlType ([Windows.Automation.ControlType]::Button))
            Wait-DialogClosed 'Save checkpoint'
            function Wait-HistoryContains([string]$expected) {
                $deadline=[DateTime]::UtcNow.AddSeconds(12)
                do {
                    if ($history.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1).Contains($expected)) {return}
                    Start-Sleep -Milliseconds 50
                } while ([DateTime]::UtcNow -lt $deadline)
                throw "Missing history text: $expected"
            }
            Wait-HistoryContains 'Checkpoint saved.'
            [void][ChatGridTestDesktop]::PostMessage($mainHandle,0x0111,[IntPtr]$builderId,[IntPtr]::Zero)
            Invoke-Element (Find-NamedElement $list 'Platforms')
            Invoke-Element (Find-NamedElement $list 'Add platform')
            Edit-BuilderField 'Name' 'Platform' 'Native test island'
            Edit-BuilderField 'Start X' '0' 'not a number'
            Edit-BuilderField 'Start X' '0' '100' 'not a number'
            Edit-BuilderField 'Start Y' '0' '100'
            Edit-BuilderField 'End X' '0' '100'
            Edit-BuilderField 'End Y' '0' '100'
            Invoke-Element (Find-NamedElement $list 'Create platform')
            $deadline=[DateTime]::UtcNow.AddSeconds(10)
            do {
                $text=$history.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1)
                if ($text.TrimEnd().EndsWith('Platform created.')) {break}
                if ([DateTime]::UtcNow -ge $deadline) {throw "Platform creation failed: $text"}
                Start-Sleep -Milliseconds 50
            } while($true)
            Find-NamedElement $list 'Name: Native test island' | Out-Null
            foreach ($move in 1..3) {
                [void][ChatGridTestDesktop]::PostMessage([IntPtr]$list.Current.NativeWindowHandle,0x0100,[IntPtr]40,[IntPtr]::Zero)
            }
            foreach ($adjust in 1..12) {
                [void][ChatGridTestDesktop]::PostMessage([IntPtr]$list.Current.NativeWindowHandle,0x0100,[IntPtr]39,[IntPtr]::Zero)
            }
            $deadline=[DateTime]::UtcNow.AddSeconds(10)
            do {
                $text=$history.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1)
                if ($text.TrimEnd().EndsWith('112')) {break}
                if ([DateTime]::UtcNow -ge $deadline) {throw "Queued arrow adjustments did not reach the server: $text"}
                Start-Sleep -Milliseconds 50
            } while($true)
            $before=(Control-History).Length
            Control-Key $list 33
            Wait-ControlValue '122' $before
            $before=(Control-History).Length
            Control-Key $list 34
            Wait-ControlValue '112' $before
            Write-Output 'PASS: real platform Page Up increases ten steps and Page Down decreases ten.'
            $endRow=@($list.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition) | Where-Object { $_.Current.ControlType -eq [Windows.Automation.ControlType]::ListItem -and $_.Current.Name.StartsWith('End X: ') })[0]
            Invoke-Element $endRow
            $numericDialog=Find-NamedElement $root 'End X' -ControlType ([Windows.Automation.ControlType]::Window)
            $numericField=Find-NamedElement $numericDialog 'End X' -ControlType ([Windows.Automation.ControlType]::Edit)
            foreach ($step in @(@(38,'113'),@(33,'123'),@(40,'122'),@(34,'112'))) {
                Numeric-Key $numericField $step[0]
                Wait-NumericValue $numericField $step[1]
            }
            Invoke-Element (Find-NamedElement $numericDialog 'Cancel' -ControlType ([Windows.Automation.ControlType]::Button))
            Wait-DialogClosed 'End X'
            Wait-MainReady $window
            Write-Output 'PASS: platform numeric forms use the same vertical and Page controls without committing a cancelled draft.'
            Edit-BuilderField 'Start Y' '100' '0'
            Edit-BuilderField 'Start X' '100' '0'
            $deadline=[DateTime]::UtcNow.AddSeconds(10)
            do {
                $text=$history.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1)
                if ($text.Contains('Platform overlaps')) {break}
                if ([DateTime]::UtcNow -ge $deadline) {throw 'Overlapping platform edit was not rejected by the server.'}
                Start-Sleep -Milliseconds 50
            } while($true)
            Write-Output 'PASS: server-authored platform controls, disconnected platform creation and authoritative overlap validation.'
            [void][ChatGridTestDesktop]::PostMessage($mainHandle,0x0111,[IntPtr]$builderId,[IntPtr]::Zero)
            Invoke-Element (Find-NamedElement $list 'World checkpoints')
            Invoke-Element (Find-NamedElement $list 'Browse checkpoints')
            $deadline=[DateTime]::UtcNow.AddSeconds(8)
            do {
                $entry=$list.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition) | Where-Object {([string]$_.Current.Name).StartsWith('Before island,')} | Select-Object -First 1
                if ($entry) {break}
                Start-Sleep -Milliseconds 50
            } while ([DateTime]::UtcNow -lt $deadline)
            if (!$entry) {throw 'Saved checkpoint missing from the native list'}
            Invoke-Element $entry
            Wait-HistoryContains 'platforms: 0 added, 1 removed'
            Invoke-Element (Find-NamedElement $list 'Restore this checkpoint')
            Invoke-Element (Find-NamedElement $list 'No')
            Find-NamedElement $list 'Restore this checkpoint' | Out-Null
            [void][ChatGridTestDesktop]::PostMessage([IntPtr]$list.Current.NativeWindowHandle,0x0100,[IntPtr]13,[IntPtr]::Zero)
            Invoke-Element (Find-NamedElement $list 'Yes, restore for everyone')
            Wait-HistoryContains 'Restored checkpoint Before island.'
            Write-Output 'PASS: saved a checkpoint, previewed removal of the new platform, cancelled once, and completed a revision-bound restore.'
        }
        if ($TestTravelators) {
            function Wait-TravelatorFeedback([string]$Expected) {
                $deadline=[DateTime]::UtcNow.AddSeconds(10)
                do {
                    $text=$history.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1)
                    if ($text.TrimEnd().EndsWith($Expected)) {return}
                    if ([DateTime]::UtcNow -ge $deadline) {throw "Expected travelator feedback '$Expected', got: $text"}
                    Start-Sleep -Milliseconds 50
                } while($true)
            }
            $builderId=Find-MenuCommand $builderMenu 'Open World Builder'
            [void][ChatGridTestDesktop]::PostMessage($mainHandle,0x0111,[IntPtr]$builderId,[IntPtr]::Zero)
            $list=Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
            Invoke-Element (Find-NamedElement $list 'Travelators')
            Invoke-Element (Find-NamedElement $list 'Add travelator')
            Edit-BuilderField 'Name' 'Travelator' 'Native belt'
            Wait-TravelatorFeedback 'Native belt'
            Edit-BuilderField 'Set end edge' '1, 0, 40' '4' '1'
            Wait-TravelatorFeedback '4, 0, 40'
            Invoke-Element (Find-NamedElement $list 'Direction: East')
            Invoke-Element (Find-NamedElement $list 'North')
            Wait-TravelatorFeedback 'North'
            # Changing direction refreshes both endpoint projections and the slide axis.
            Find-NamedElement $list 'Set end edge: 0, 4, 40' | Out-Null
            Edit-BuilderField 'Slide horizontally' '0' '2'
            Wait-TravelatorFeedback '2'
            Invoke-Element (Find-NamedElement $list 'Create travelator')
            Wait-TravelatorFeedback 'Travelator created.'
            Find-NamedElement $list 'Speed (seconds per square): 0.1' | Out-Null
            [void][ChatGridTestDesktop]::PostMessage([IntPtr]$list.Current.NativeWindowHandle,0x0100,[IntPtr]36,[IntPtr]::Zero)
            for($index=0;$index -lt 6;$index++) {
                [void][ChatGridTestDesktop]::PostMessage([IntPtr]$list.Current.NativeWindowHandle,0x0100,[IntPtr]40,[IntPtr]::Zero)
            }
            for($index=0;$index -lt 12;$index++) {
                [void][ChatGridTestDesktop]::PostMessage([IntPtr]$list.Current.NativeWindowHandle,0x0100,[IntPtr]39,[IntPtr]::Zero)
            }
            Wait-TravelatorFeedback '0.22'
            [void][ChatGridTestDesktop]::PostMessage([IntPtr]$list.Current.NativeWindowHandle,0x0100,[IntPtr]33,[IntPtr]::Zero)
            Wait-TravelatorFeedback '0.32'
            [void][ChatGridTestDesktop]::PostMessage([IntPtr]$list.Current.NativeWindowHandle,0x0100,[IntPtr]34,[IntPtr]::Zero)
            Wait-TravelatorFeedback '0.22'
            # Unsupported elevation is rejected by the server; preserve the typed draft.
            Edit-BuilderField 'Elevation' '40' '5'
            Start-Sleep -Milliseconds 300
            Edit-BuilderField 'Elevation' '40' '40' '5'
            Wait-TravelatorFeedback '40'
            Invoke-Element (Find-NamedElement $list 'Delete travelator')
            $confirmation=Find-NamedElement $root 'Delete travelator' -ControlType ([Windows.Automation.ControlType]::Window)
            Invoke-Element (Find-NamedElement $confirmation 'Yes' -ControlType ([Windows.Automation.ControlType]::Button))
            Wait-DialogClosed 'Delete travelator'
            Wait-TravelatorFeedback 'Travelator deleted.'
            Find-NamedElement $list 'Add travelator' | Out-Null
            Write-Output 'PASS: server-projected native travelator placement, direction/axis refresh, queued speed, retained rejected draft and confirmed deletion.'
        }
        if ($TestRegions) {
            function Wait-RegionFeedback([string]$Expected,[switch]$Contains) {
                $deadline=[DateTime]::UtcNow.AddSeconds(10)
                do {
                    $text=$history.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1)
                    $lastLine=($text.TrimEnd() -split '\r?\n')[-1]
                    if (($Contains -and $lastLine.Contains($Expected)) -or (!$Contains -and $text.TrimEnd().EndsWith($Expected))) {return}
                    if ([DateTime]::UtcNow -ge $deadline) {throw "Expected region feedback '$Expected', got: $text"}
                    Start-Sleep -Milliseconds 50
                } while($true)
            }
            $builderId=Find-MenuCommand $builderMenu 'Open World Builder'
            [void][ChatGridTestDesktop]::PostMessage($mainHandle,0x0111,[IntPtr]$builderId,[IntPtr]::Zero)
            $list=Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
            Invoke-Element (Find-NamedElement $list 'Regions')
            Invoke-Element (Find-NamedElement $list 'Add region')
            Wait-RegionFeedback 'Region created.'
            Edit-BuilderField 'Name' 'Region' 'Native room'
            Wait-RegionFeedback 'Native room'
            foreach ($move in 1..3) {[void][ChatGridTestDesktop]::PostMessage([IntPtr]$list.Current.NativeWindowHandle,0x0100,[IntPtr]40,[IntPtr]::Zero)}
            foreach ($adjust in 1..12) {[void][ChatGridTestDesktop]::PostMessage([IntPtr]$list.Current.NativeWindowHandle,0x0100,[IntPtr]39,[IntPtr]::Zero)}
            Wait-RegionFeedback '12'
            [void][ChatGridTestDesktop]::PostMessage([IntPtr]$list.Current.NativeWindowHandle,0x0100,[IntPtr]33,[IntPtr]::Zero)
            Wait-RegionFeedback '22'
            [void][ChatGridTestDesktop]::PostMessage([IntPtr]$list.Current.NativeWindowHandle,0x0100,[IntPtr]34,[IntPtr]::Zero)
            Wait-RegionFeedback '12'
            foreach ($escape in 1..3) {
                [void][ChatGridTestDesktop]::PostMessage([IntPtr]$list.Current.NativeWindowHandle,0x0100,[IntPtr]27,[IntPtr]::Zero)
                Start-Sleep -Milliseconds 100
            }
            [void][ChatGridTestDesktop]::PostMessage($gridHandle,0x0100,[IntPtr]67,[IntPtr]::Zero)
            Wait-RegionFeedback 'Native room' -Contains
            [void][ChatGridTestDesktop]::PostMessage($mainHandle,0x0111,[IntPtr]$builderId,[IntPtr]::Zero)
            $list=Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
            Invoke-Element (Find-NamedElement $list 'Regions')
            Invoke-Element (Find-NamedElement $list 'Native room, 0, 0 to 12, 0, elevation 40')
            Invoke-Element (Find-NamedElement $list 'Delete region')
            $confirmation=Find-NamedElement $root 'Delete region' -ControlType ([Windows.Automation.ControlType]::Window)
            Invoke-Element (Find-NamedElement $confirmation 'Yes' -ControlType ([Windows.Automation.ControlType]::Button))
            Wait-DialogClosed 'Delete region'
            Wait-RegionFeedback 'Region deleted.'
            Find-NamedElement $list 'Add region' | Out-Null
            Write-Output 'PASS: server-authored region controls, creation, queued edge editing, location feedback and confirmed deletion.'
        }


        if ($TestDoors) {
            function Wait-HistoryLine([string]$Expected) {
                $deadline = [DateTime]::UtcNow.AddSeconds(10)
                do {
                    $history = $window.FindFirst([Windows.Automation.TreeScope]::Descendants, $documentCondition)
                    $text = $history.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1)
                    if ($text.TrimEnd().EndsWith($Expected)) { return }
                    if ([DateTime]::UtcNow -ge $deadline) { throw "Expected final history line '$Expected', got: $text" }
                    Start-Sleep -Milliseconds 50
                } while ($true)
            }
            # Close properties, choose the adjacent door among the usable widget and door.
            foreach ($escape in 1..2) {
                [void][ChatGridTestDesktop]::PostMessage([IntPtr]$editor.Current.NativeWindowHandle, 0x0100, [IntPtr]27, [IntPtr]::Zero)
                Start-Sleep -Milliseconds 100
            }
            [void][ChatGridTestDesktop]::PostMessage($gridHandle, 0x0100, [IntPtr]13, [IntPtr]::Zero)
            $choices = Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
            Invoke-Element (Find-NamedElement $choices 'Door, north')
            Wait-HistoryLine 'Enter four-digit PIN.'
            $history = $window.FindFirst([Windows.Automation.TreeScope]::Descendants, $documentCondition)
            $beforeDigits = $history.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1)
            foreach ($digit in @(48,48,52,50)) {
                [void][ChatGridTestDesktop]::PostMessage($gridHandle, 0x0100, [IntPtr]$digit, [IntPtr]::Zero)
                Start-Sleep -Milliseconds 80
            }
            Start-Sleep -Milliseconds 600
            $afterDigits = $history.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1)
            if ($afterDigits -ne $beforeDigits) { throw 'Keypad digits or result were announced instead of beep-only feedback.' }
            [void][ChatGridTestDesktop]::PostMessage($gridHandle, 0x0100, [IntPtr]13, [IntPtr]::Zero)
            $choices = Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
            Invoke-Element (Find-NamedElement $choices 'Door, north')
            Wait-HistoryLine 'Door open.'
            [void][ChatGridTestDesktop]::PostMessage($gridHandle, 0x0100, [IntPtr]13, [IntPtr]::Zero)
            $choices = Find-NamedElement $window 'Menu' -ControlType ([Windows.Automation.ControlType]::List)
            Invoke-Element (Find-NamedElement $choices 'Door, north')
            Wait-HistoryLine 'Door closed.'
            Write-Output 'PASS: mixed door/item selection, inline PIN beep-only feedback, unlock then open and close.'
        }


        foreach ($escape in 1..2) {
            [void][ChatGridTestDesktop]::PostMessage([IntPtr]$editor.Current.NativeWindowHandle, 0x0100, [IntPtr]27, [IntPtr]::Zero)
            Start-Sleep -Milliseconds 100
        }
        [void][ChatGridTestDesktop]::PostMessage($gridHandle, 0x0100, [IntPtr]39, [IntPtr]::Zero)
        [void][ChatGridTestDesktop]::PostMessage($gridHandle, 0x0101, [IntPtr]39, [IntPtr]::Zero)
        $stopName = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty, 'open air, 20, down')
        $deadline = [DateTime]::UtcNow.AddSeconds(15)
        do {
            [void][ChatGridTestDesktop]::PostMessage($gridHandle, 0x0100, [IntPtr]13, [IntPtr]::Zero)
            Start-Sleep -Milliseconds 250
            $stop = $window.FindFirst([Windows.Automation.TreeScope]::Descendants, $stopName)
            if ($null -ne $stop) { break }
            if ([DateTime]::UtcNow -ge $deadline) { throw 'Boarding the three-stop elevator did not open its accessible floor list.' }
        } while ($true)
        if ($env:CHGRID_UI_ELEVATOR_MARKER) {
            function Review-PeerNotice([string]$Expected) {
                $deadline=[DateTime]::UtcNow.AddSeconds(10)
                while (-not $transcript.DocumentRange.GetText(-1).Contains($Expected)) {
                    if ([DateTime]::UtcNow -ge $deadline) {throw "Missing elevator peer notice: $Expected; got $($transcript.DocumentRange.GetText(-1))"}
                    Start-Sleep -Milliseconds 50
                }
                $before=$transcript.DocumentRange.GetText(-1)
                [void][ChatGridTestDesktop]::PostMessage($gridHandle,0x0100,[IntPtr]190,[IntPtr]::Zero)
                Find-NamedElement $window $Expected -ControlType ([Windows.Automation.ControlType]::Text) | Out-Null
                if ($transcript.DocumentRange.GetText(-1) -ne $before) {throw 'Reviewing an elevator peer notice appended history.'}
            }
            [IO.File]::WriteAllText($env:CHGRID_UI_ELEVATOR_MARKER,'enter')
            Review-PeerNotice 'observer entered Test lift.'
            [IO.File]::WriteAllText($env:CHGRID_UI_ELEVATOR_MARKER,'leave')
            Review-PeerNotice 'observer left Test lift.'
            Write-Output 'PASS: elevator peer entry/exit are reviewable without growing History.'
        }
        Invoke-Element $stop
        $deadline = [DateTime]::UtcNow.AddSeconds(5)
        do {
            $text = $history.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1)
            if ($text.Contains('Requested open air at z 20.')) { break }
            if ([DateTime]::UtcNow -ge $deadline) { throw 'The server did not acknowledge the native elevator floor selection.' }
            Start-Sleep -Milliseconds 50
        } while ($true)
        Write-Output 'PASS: call and board an elevator from its upper stop, select a lower destination, and receive server confirmation.'
        }
    }
    Write-Output 'PASS: native accessibility, Connect validation/cancellation, Help documents, audio settings and repeat-safe layer toggle.'
    Write-Output "Isolated test profile: $profilePath"
}
catch {
    Write-Output $_.ScriptStackTrace
    throw
}
finally {
    if (-not $process.HasExited) {
        [void]$process.CloseMainWindow()
        if (-not $process.WaitForExit(5000)) { $process.Kill() }
    }
    $process.Dispose()
    if ($Report) { Stop-Transcript | Out-Null }
}

exit 0
