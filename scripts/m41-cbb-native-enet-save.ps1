# Dot-source only. Separate Windows Save window used by the CBB native ENET export.
function Get-M41CbbSaveOutput([string]$RunRoot, [string]$Side, [switch]$ObserveExisting) {
    if ($RunRoot -cnotmatch '^D:\\.+\\m41-visible-[a-z0-9-]+$' -or [IO.Path]::GetFullPath($RunRoot) -cne $RunRoot) {
        throw 'Expected a canonical D: visible run root'
    }
    $name = switch -CaseSensitive ($Side) {
        'schematic' { 'cbb-schematic.enet' }
        'pcb' { 'cbb-pcb.enet' }
        default { throw 'Unexpected CBB export side' }
    }
    $directory = Join-Path $RunRoot 'downloads'
    for ($path = $directory; $path; $path = [IO.Path]::GetDirectoryName($path)) {
        $attr = [IO.File]::GetAttributes($path)
        if (($attr -band [IO.FileAttributes]::ReparsePoint) -or !($attr -band [IO.FileAttributes]::Directory)) {
            throw 'Invalid directory in CBB export path'
        }
    }
    $target = Join-Path $directory $name
    if (!$ObserveExisting) {
        try {
            $null = [IO.File]::GetAttributes($target)
            throw 'CBB export target already exists'
        } catch [IO.FileNotFoundException] { }
    }
    [pscustomobject]@{ Name = $name; Directory = $directory; Target = $target }
}

function Select-M41CbbSaveButton($Controls, [int]$HostId, [string]$Name, [string]$Directory) {
    $owned = @($Controls | Where-Object ProcessId -EQ $HostId)
    $field = @($owned | Where-Object { $_.ClassName -ceq 'Edit' -and $_.Name -ceq $Name })
    $address = @($owned | Where-Object Name -CEQ "地址: $Directory")
    $button = @($owned | Where-Object { $_.ClassName -ceq 'Button' -and $_.Name -ceq '保存' -and $_.AutomationId -ceq '1' })
    if ($field.Count -ne 1 -or $address.Count -ne 1 -or $button.Count -ne 1 -or !$button[0].IsEnabled -or !$button[0].NativeWindowHandle) {
        throw 'CBB save window did not prove the exact name, directory and enabled save button'
    }
    return [IntPtr][long]$button[0].NativeWindowHandle
}

function Invoke-M41CbbNativeEnetSave {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][System.Collections.IDictionary]$Launch,
        [Parameter(Mandatory)][Diagnostics.Process]$HostProcess,
        [Parameter(Mandatory)][DateTime]$ProcessCreatedUtc,
        [Parameter(Mandatory)][string]$Side
    )
    $ErrorActionPreference = 'Stop'
    if ($Launch.run_id -cnotmatch '^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$') { throw 'Invalid CBB launch identity' }
    $hostId = $HostProcess.Id
    function Assert-RetainedCbbHost {
        if ($HostProcess.HasExited -or $HostProcess.SafeHandle.IsClosed -or $HostProcess.SafeHandle.IsInvalid -or
            $hostId -ne $Launch.pid -or $HostProcess.StartTime.ToUniversalTime() -ne $ProcessCreatedUtc) {
            throw 'CBB save no longer has its retained host process'
        }
    }
    Assert-RetainedCbbHost
    $output = Get-M41CbbSaveOutput $Launch.run_root $Side
    if ([IO.Path]::GetPathRoot([IO.Path]::GetTempPath()) -ine 'D:\') { throw 'CBB save requires the D: project environment' }
    Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
    if (!('M41CbbSaveNative' -as [type])) {
        Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class M41CbbSaveNative {
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
    public static bool Owned(IntPtr h, int pid) {
        uint actual;
        return h != IntPtr.Zero && GetWindowThreadProcessId(h, out actual) != 0 && actual == (uint)pid;
    }
    public static bool Click(IntPtr dialog, IntPtr button, int pid) {
        return GetForegroundWindow() == dialog && Owned(dialog, pid) && Owned(button, pid) &&
            GetAncestor(button, 2) == dialog && PostMessage(button, 245, IntPtr.Zero, IntPtr.Zero);
    }
}
"@
    }
    $native = 'M41CbbSaveNative' -as [type]
    $ui = [System.Windows.Automation.AutomationElement]
    $scope = [System.Windows.Automation.TreeScope]
    $any = [System.Windows.Automation.Condition]::TrueCondition
    $wait = [Diagnostics.Stopwatch]::StartNew()
    do {
        Assert-RetainedCbbHost
        $dialogs = @($ui::RootElement.FindAll($scope::Children,$any) | Where-Object {
            $_.Current.ProcessId -eq $hostId -and $_.Current.Name -ceq '导出' -and $_.Current.ClassName -ceq '#32770'
        })
        if ($dialogs.Count -eq 1) { break }
        if ($dialogs.Count -gt 1 -or $wait.ElapsedMilliseconds -ge 7000) { throw 'CBB native save window is missing or ambiguous' }
        Start-Sleep -Milliseconds 150
    } while ($true)
    $dialog = [IntPtr][long]$dialogs[0].Current.NativeWindowHandle
    if (!$native::Owned($dialog,$hostId) -or $native::GetForegroundWindow() -ne $dialog) { throw 'CBB native save window is not owned and foreground' }
    $controls = @($dialogs[0].FindAll($scope::Descendants,$any) | ForEach-Object { $_.Current })
    $button = Select-M41CbbSaveButton $controls $hostId $output.Name $output.Directory
    Assert-RetainedCbbHost
    $null = Get-M41CbbSaveOutput $Launch.run_root $Side
    if (!$native::Click($dialog,$button,$hostId)) { throw 'CBB native save click did not meet ownership checks' }
    # Do not retry the click. A bounded observation may fail even if a delayed write occurs.
    $wait.Restart()
    do {
        Assert-RetainedCbbHost
        if (!$native::Owned($dialog,$hostId)) {
            try {
                $null = Get-M41CbbSaveOutput $Launch.run_root $Side -ObserveExisting
                $item = Get-Item -LiteralPath $output.Target -ErrorAction Stop
                if ($item.Attributes -band ([IO.FileAttributes]::ReparsePoint -bor [IO.FileAttributes]::Directory)) { throw 'Invalid CBB output file' }
                $stream = [IO.File]::Open($item.FullName,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::None)
                try {
                    if ($stream.Length -gt 0) {
                        $sha = [Security.Cryptography.SHA256]::Create()
                        try { $digest = ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-','').ToLowerInvariant() }
                        finally { $sha.Dispose() }
                        return [ordered]@{side=$Side;path=$output.Target;bytes=$stream.Length;sha256=$digest;pid=$hostId;run_id=$Launch.run_id;observation='native-save-file-observed'}
                    }
                } finally { $stream.Dispose() }
            } catch [System.Management.Automation.ItemNotFoundException] { }
              catch [IO.IOException] { }
        }
        Start-Sleep -Milliseconds 150
    } while ($wait.ElapsedMilliseconds -lt 7000)
    throw 'CBB native save outcome unknown after one click; inspect before retrying'
}
