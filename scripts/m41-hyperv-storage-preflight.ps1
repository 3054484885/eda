# Read-only host observation. Run in a no-profile PowerShell on the Hyper-V host.
[CmdletBinding()]
param([Parameter(Mandatory)][guid]$VmId)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'
$InformationPreference = 'SilentlyContinue'

function Get-RequiredProperty($Object, [string]$Name) {
    if ($null -eq $Object -or $null -eq $Object.PSObject.Properties[$Name]) {
        throw "missing_property:$Name"
    }
    return $Object.PSObject.Properties[$Name].Value
}

function Confirm-LocalDPath([string]$Path, [bool]$Directory) {
    # Reject aliases and ambiguous provider/Win32 forms before querying a path.
    if ($Path -notmatch '\AD:\\' -or $Path.Substring(2) -match '[/*?\[\]:\x00-\x1f]') {
        throw 'invalid_d_path'
    }
    $root = 'D:\'
    $components = $Path.Substring(3).TrimEnd('\')
    $current = $root
    $rootItem = Get-Item -LiteralPath $root -Force -ErrorAction Stop
    if ($rootItem.PSProvider.Name -ne 'FileSystem' -or ($rootItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -or !$rootItem.PSIsContainer) {
        throw 'unverified_d_root'
    }
    if ($Path.EndsWith('\\')) { throw 'invalid_d_path' }
    if ($components.Length -eq 0) {
        if (!$Directory -or $Path -ne $root) { throw 'invalid_d_path' }
        return $root
    }
    if (!$Directory -and $Path.EndsWith('\')) { throw 'invalid_d_path' }
    $segments = $components.Split('\')
    for ($i = 0; $i -lt $segments.Count; $i++) {
        $segment = $segments[$i]
        if ($segment -notmatch '\S' -or $segment -match '[ .]$|["<>|]|\A(?:CON|PRN|AUX|NUL|COM[0-9\u00b9\u00b2\u00b3]|LPT[0-9\u00b9\u00b2\u00b3])(?:\.|\z)') {
            throw 'ambiguous_path_component'
        }
        $current = [IO.Path]::Combine($current, $segment)
        $item = Get-Item -LiteralPath $current -Force -ErrorAction Stop
        if ($item.PSProvider.Name -ne 'FileSystem' -or $item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw 'non_plain_filesystem_path'
        }
        if ([bool]$item.PSIsContainer -ne ($Directory -or $i -lt $segments.Count - 1)) {
            throw 'incorrect_path_kind'
        }
        $current = $item.FullName
        if ($current -notmatch '\AD:\\') { throw 'path_outside_d' }
    }
    return $current
}

$result = [ordered]@{
    schema_version = 1
    vm_id = $VmId.ToString()
    status = 'rejected'
    launch_authorized = $false
    stage = 'vm_identity'
    reason = $null
    error_id = $null
    storage = $null
    limitations = @(
        'Named host settings only; unobserved storage attachments and runtime destinations may exist. Configuration may change during or after the observation.',
        'Does not verify guest writes, guest-to-host sharing, host service writes, actual runtime isolation, or EDA lifecycle.'
    )
}
try {
    if ($VmId -eq [guid]::Empty) { throw 'empty_vm_id' }
    $matches = @(Get-VM -Id $VmId -ErrorAction Stop)
    if ($matches.Count -ne 1) { throw 'vm_not_unique' }
    $vm = $matches[0]
    if ((Get-RequiredProperty $vm 'Id') -ne $VmId) { throw 'vm_id_mismatch' }
    if ((Get-RequiredProperty $vm 'State') -ne 'Off') { throw 'vm_not_off' }

    $result.stage = 'host_volume'
    if ([IO.DriveInfo]::new('D:\').DriveType -ne [IO.DriveType]::Fixed) { throw 'd_not_fixed' }
    $partitions = @(Get-Partition -DriveLetter D -ErrorAction Stop)
    if ($partitions.Count -ne 1) { throw 'd_partition_not_unique' }
    $diskNumber = Get-RequiredProperty $partitions[0] 'DiskNumber'
    if ($null -eq $diskNumber -or "$diskNumber" -notmatch '\A\d+\z') { throw 'd_disk_number_unavailable' }
    $physical = @(Get-Disk -Number $diskNumber -ErrorAction Stop)
    if ($physical.Count -ne 1) { throw 'd_disk_not_unique' }
    $bus = [string](Get-RequiredProperty $physical[0] 'BusType')
    if ($bus -notin @('ATA', 'SATA', 'SAS', 'NVMe', 'RAID', 'USB', 'SD', 'MMC')) { throw 'd_backing_not_verified_local' }

    $result.stage = 'configured_directories'
    $directories = [ordered]@{}
    foreach ($field in 'ConfigurationLocation', 'SnapshotFileLocation', 'SmartPagingFilePath') {
        $directories[$field] = Confirm-LocalDPath (Get-RequiredProperty $vm $field) $true
    }

    $result.stage = 'checkpoints'
    if (@(Get-VMSnapshot -VM $vm -ErrorAction Stop).Count -ne 0) { throw 'checkpoints_present' }

    $result.stage = 'network'
    foreach ($adapter in @(Get-VMNetworkAdapter -VM $vm -ErrorAction Stop)) {
        $switchName = Get-RequiredProperty $adapter 'SwitchName'
        $switchId = Get-RequiredProperty $adapter 'SwitchId'
        if (![string]::IsNullOrEmpty([string]$switchName) -or ($null -ne $switchId -and "$switchId" -ne '' -and $switchId -ne [guid]::Empty)) {
            throw 'network_adapter_connected'
        }
    }

    $result.stage = 'optical_media'
    $optical = @(
        foreach ($drive in @(Get-VMDvdDrive -VM $vm -ErrorAction Stop)) {
            $path = Get-RequiredProperty $drive 'Path'
            $kind = [string](Get-RequiredProperty $drive 'DvdMediaType')
            if ($kind -eq 'None' -and [string]::IsNullOrEmpty($path)) { continue }
            if ($kind -ne 'ISO' -or [IO.Path]::GetExtension($path) -ine '.iso') { throw 'unsupported_optical_media' }
            Confirm-LocalDPath $path $false
        }
    )

    $result.stage = 'virtual_disks'
    $attachments = @(Get-VMHardDiskDrive -VM $vm -ErrorAction Stop)
    if ($attachments.Count -lt 1 -or $attachments.Count -gt 64) { throw 'disk_attachment_count_out_of_scope' }
    $chains = @(
        foreach ($attachment in $attachments) {
            if ($null -ne (Get-RequiredProperty $attachment 'DiskNumber')) { throw 'pass_through_disk' }
            $path = Get-RequiredProperty $attachment 'Path'
            if ([string]::IsNullOrWhiteSpace($path)) { throw 'attachment_without_file_path' }
            $seen = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
            $chain = @(
                while ($true) {
                    $path = Confirm-LocalDPath $path $false
                    if (!$seen.Add($path) -or $seen.Count -gt 32) { throw 'vhd_chain_cycle_or_depth_limit' }
                    if ([IO.Path]::GetExtension($path) -notin @('.vhd', '.vhdx', '.avhd', '.avhdx')) { throw 'unsupported_disk_file' }
                    $info = @(Get-VHD -Path $path -ErrorAction Stop)
                    if ($info.Count -ne 1) { throw 'vhd_metadata_not_unique' }
                    $returned = Confirm-LocalDPath (Get-RequiredProperty $info[0] 'Path') $false
                    if ($returned -ne $path) { throw 'vhd_path_mismatch' }
                    $kind = [string](Get-RequiredProperty $info[0] 'VhdType')
                    $parent = Get-RequiredProperty $info[0] 'ParentPath'
                    if ($kind -notin @('Differencing', 'Fixed', 'Dynamic')) { throw 'unknown_vhd_type' }
                    if (($kind -eq 'Differencing') -ne (![string]::IsNullOrEmpty($parent))) { throw 'inconsistent_vhd_parent' }
                    [pscustomobject]@{ path = $path; type = $kind; parent_path = $parent }
                    if ($kind -ne 'Differencing') { break }
                    $path = $parent
                }
            )
            [pscustomobject]@{ chain = $chain }
        }
    )
    $result.storage = [ordered]@{ drive = 'D:'; bus_type = $bus; directories = $directories; disks = $chains; optical_media = $optical }
    $result.status = 'observed'
    $result.stage = 'complete'
}
catch {
    $result.reason = $_.Exception.Message
    $result.error_id = $_.FullyQualifiedErrorId
}
$result | ConvertTo-Json -Depth 10
if ($result.status -ne 'observed') { exit 1 }
exit 0
