# Run in a no-profile PowerShell. This test never launches or writes to EDA.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../scripts/project-env.ps1')
. (Join-Path $PSScriptRoot '../scripts/m41-cbb-native-enet-save.ps1')
$tokens=$null; $parseErrors=$null
$srcPath = Join-Path $PSScriptRoot '../scripts/m41-cbb-native-enet-save.ps1'
$ast=[System.Management.Automation.Language.Parser]::ParseFile($srcPath,[ref]$tokens,[ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
$nativeSource=$ast.Find({param($node) $node -is [System.Management.Automation.Language.StringConstantExpressionAst] -and $node.Value.StartsWith('using System;')},$true)
if (!$nativeSource) { throw 'Missing native save window code' }
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
if (!('M41CbbSaveNative' -as [type])) { Add-Type -TypeDefinition $nativeSource.Value }
if ([M41CbbSaveNative]::Owned([IntPtr]::Zero,$PID)) { throw 'Null native handle accepted' }
function Assert-Rejected([scriptblock]$Action, [string]$Message) {
    try { $null = & $Action }
    catch {
        if (!$_.Exception.Message.Contains($Message)) { throw }
        return
    }
    throw "Accepted a case expected to fail: $Message"
}
$root = Join-Path $env:TEMP ('m41-visible-test-' + [Guid]::NewGuid().ToString('N'))
$downloads = Join-Path $root 'downloads'
$null = New-Item -ItemType Directory -Path $downloads
try {
    $schematic = Get-M41CbbSaveOutput $root 'schematic'
    $pcb = Get-M41CbbSaveOutput $root 'pcb'
    if ($schematic.Name -cne 'cbb-schematic.enet' -or $pcb.Target -cne (Join-Path $downloads 'cbb-pcb.enet')) { throw 'Side selection changed' }
    Assert-Rejected { Get-M41CbbSaveOutput $root 'PCB' } 'Unexpected CBB export side'
    Assert-Rejected { Get-M41CbbSaveOutput 'C:\not-project\m41-visible-test' 'pcb' } 'canonical D:'
    [IO.File]::WriteAllText($pcb.Target,'prior export')
    Assert-Rejected { Get-M41CbbSaveOutput $root 'pcb' } 'already exists'
    if ([IO.File]::ReadAllText($pcb.Target) -cne 'prior export') { throw 'Existing export modified' }

    $fields = @(
        [pscustomobject]@{ProcessId=74; ClassName='Edit'; Name=$schematic.Name}
        [pscustomobject]@{ProcessId=74; ClassName='Address Band Root'; Name="地址: $downloads"}
        [pscustomobject]@{ProcessId=74; ClassName='Button'; Name='保存'; AutomationId='1'; IsEnabled=$true; NativeWindowHandle=25}
    )
    if ((Select-M41CbbSaveButton $fields 74 $schematic.Name $downloads).ToInt64() -ne 25) { throw 'Incorrect button selected' }
    Assert-Rejected { Select-M41CbbSaveButton $fields 74 $pcb.Name $downloads } 'exact name'
    Assert-Rejected { Select-M41CbbSaveButton $fields 74 $schematic.Name (Split-Path $downloads) } 'exact name'
    Assert-Rejected { Select-M41CbbSaveButton $fields 75 $schematic.Name $downloads } 'exact name'
    Assert-Rejected { Select-M41CbbSaveButton ($fields + $fields[2]) 74 $schematic.Name $downloads } 'enabled save button'
    $fields[2].IsEnabled = $false
    Assert-Rejected { Select-M41CbbSaveButton $fields 74 $schematic.Name $downloads } 'enabled save button'
    $current = [Diagnostics.Process]::GetCurrentProcess()
    try {
        $launch = @{pid=$current.Id;run_root=$root;run_id=[Guid]::NewGuid().ToString('D')}
        $created = $current.StartTime.ToUniversalTime()
        Assert-Rejected { Invoke-M41CbbNativeEnetSave $launch $current $created.AddSeconds(-1) 'schematic' } 'retained host process'
        $launch.pid = -1
        Assert-Rejected { Invoke-M41CbbNativeEnetSave $launch $current $created 'schematic' } 'retained host process'
    } finally { $current.Dispose() }
    'CBB save selection: 2 accepted cases, 10 rejected cases'
} finally {
    # Only this run's named fixture paths; avoid recursive removal.
    if ($pcb -and (Test-Path -LiteralPath $pcb.Target)) { Remove-Item -LiteralPath $pcb.Target }
    Remove-Item -LiteralPath $downloads
    Remove-Item -LiteralPath $root
}
