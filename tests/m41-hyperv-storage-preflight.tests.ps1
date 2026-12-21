$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/../scripts/project-env.ps1"
$probe = "$PSScriptRoot/../scripts/m41-hyperv-storage-preflight.ps1"
$vmId = [guid]'43aab09d-d412-454e-be91-ad593a4afb55'
$testRoot = Join-Path $env:TEMP ("hyperv-preflight-test-" + [guid]::NewGuid().ToString('N'))
$testRoot = [IO.Path]::GetFullPath($testRoot)
if ([IO.Path]::GetPathRoot($testRoot) -ine 'D:\' -or (Split-Path $testRoot -Parent) -ine (Resolve-Path -LiteralPath $env:TEMP).Path) {
    throw 'Unexpected test root'
}
New-Item -ItemType Directory -Path $testRoot | Out-Null
try {
    $childPath = Join-Path $testRoot 'test-child.vhdx'
    $parentPath = Join-Path $testRoot 'test-parent.vhdx'
    New-Item -ItemType File -Path $childPath,$parentPath | Out-Null
    function Get-VM {
        [CmdletBinding()]param([guid]$Id)
        if ($Id -ne $vmId) { throw 'Wrong VM selected' }
        if ($scenario -eq 'access') { throw 'Synthetic access denial' }
        [pscustomobject]@{
            Id = $Id
            State = $(if ($scenario -eq 'running') { 'Running' } else { 'Off' })
            ConfigurationLocation = $testRoot
            SnapshotFileLocation = $testRoot
            SmartPagingFilePath = $testRoot
        }
    }
    function Get-Partition {
        [CmdletBinding()]param([string]$DriveLetter)
        if ($DriveLetter -ne 'D') { throw 'Unexpected drive queried' }
        [pscustomobject]@{ DiskNumber = 17 }
    }
    function Get-Disk {
        [CmdletBinding()]param([int]$Number)
        if ($Number -ne 17) { throw 'Unexpected physical disk queried' }
        [pscustomobject]@{ BusType = 'NVMe' }
    }
    function Get-VMHardDiskDrive {
        [CmdletBinding()]param($VM)
        [pscustomobject]@{ Path = $childPath; DiskNumber = $(if ($scenario -eq 'passthrough') { 19 } else { $null }); ControllerType = 'SCSI'; ControllerNumber = 0; ControllerLocation = 0 }
    }
    function Get-VMSnapshot {
        [CmdletBinding()]param($VM)
        if ($scenario -eq 'checkpoint') { [pscustomobject]@{ Id = $vmId } }
    }
    function Get-VMNetworkAdapter {
        [CmdletBinding()]param($VM)
        if ($scenario -eq 'network') { [pscustomobject]@{ SwitchName = 'synthetic'; SwitchId = $vmId; Connected = $true } }
    }
    function Get-VHD {
        [CmdletBinding()]param([string]$Path)
        if ($Path -eq $parentPath) { return [pscustomobject]@{ Path = $Path; VhdType = 'Dynamic'; ParentPath = $null } }
        if ($Path -ne $childPath) { throw 'Unexpected mocked VHD lookup' }
        $parent = switch ($scenario) {
            'outside' { 'C:\unexpected-base.vhdx' }
            'cycle' { $childPath }
            default { $parentPath }
        }
        [pscustomobject]@{ Path = $Path; VhdType = 'Differencing'; ParentPath = $parent }
    }
    function Get-VMDvdDrive {
        [CmdletBinding()]param($VM)
        if ($scenario -eq 'mounted') { [pscustomobject]@{ Path = 'C:\mounted.iso'; DvdMediaType = 'ISO' } }
    }
    foreach ($scenario in 'ok','outside','cycle','checkpoint','running','network','access','passthrough','mounted') {
        $output = & $probe -VmId $vmId
        $receipt = $output | ConvertFrom-Json
        if ($null -eq $receipt -or $receipt.launch_authorized -ne $false -or $receipt.vm_id -ne $vmId.ToString()) {
            throw "$scenario did not produce a non-authorizing receipt for the requested VM"
        }
        if ($scenario -eq 'ok') {
            if ($receipt.status -ne 'observed' -or $receipt.storage.disks[0].chain.Count -ne 2 -or $receipt.storage.disks[0].chain[1].path -ne $parentPath) {
                throw 'The full two-disk chain was not recorded'
            }
        } elseif ($receipt.status -ne 'rejected' -or -not $receipt.reason) {
            throw "$scenario did not report a rejection reason"
        }
        if (($LASTEXITCODE -eq 0) -ne ($scenario -eq 'ok')) {
            throw "Unexpected status for $scenario`: $LASTEXITCODE / $output"
        }
    }
    'Hyper-V storage preflight fixtures passed (9; no real Hyper-V queries)'
} finally {
    # This test creates exactly two files; never recurse when cleaning the fixture.
    foreach ($file in @($childPath,$parentPath)) {
        if ($file -and (Test-Path -LiteralPath $file -PathType Leaf)) { Remove-Item -LiteralPath $file -Force }
    }
    Remove-Item -LiteralPath $testRoot
}
