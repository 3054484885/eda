# Same-invocation capture only. This is not an independent saved-revision authority.
function New-M41PairCaptureSlot([string]$Root,[string]$Operation) {
    $slot=@{Capture=$null;Calls=0;Root=$Root;Operation=$Operation}
    $slot.Callback={
        param($capture)
        $slot.Calls++
        if($slot.Calls -ne 1){throw 'Duplicate live pair capture'}
        if($capture.launch.run_root -cne $slot.Root -or $capture.launch.operation -cne $slot.Operation -or
           $capture.supervisor.operation -cne $slot.Operation -or !$capture.launch.run_id -or
           $capture.supervisor.run_id -cne $capture.launch.run_id -or
           $capture.process.run_id -cne $capture.launch.run_id -or $capture.after.run_id -cne $capture.launch.run_id -or
           $capture.supervisor.pid -ne $capture.launch.pid -or $capture.process.pid -ne $capture.launch.pid -or
           !$capture.supervisor.host_session_id -or !$capture.process.process_created_utc -or
           $capture.process.process_created_utc -cne $capture.supervisor.process_created_utc -or
           $capture.process.exited -isnot [bool] -or !$capture.process.exited -or $null -eq $capture.process.exit_code -or
           $capture.process.exit_code -ne 0 -or $capture.process.census_error -or $capture.process.residual_pids.Count -ne 0 -or
           $capture.after.original_unchanged -isnot [bool] -or !$capture.after.original_unchanged -or
           $capture.after.copy_unchanged -isnot [bool] -or !$capture.after.copy_unchanged){throw 'Live pair capture does not match the supervised run'}
        $bytes=[Convert]::FromBase64String($capture.host_log_base64)
        $hash=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant()
        if(!$bytes.Length -or $hash -cne $capture.supervisor.live_log_sha256){throw 'Live pair capture log digest mismatch'}
        $slot.Capture=$capture
    }.GetNewClosure()
    return $slot
}

function Get-M41PairCapture($Slot) {
    if($Slot.Calls -ne 1 -or $null -eq $Slot.Capture){throw 'Exactly one in-memory live pair capture is required'}
    return $Slot.Capture
}

function Assert-M41PairReceipt($Capture,$Receipt) {
    $live=ConvertTo-Json -InputObject $Capture.supervisor -Depth 40 -Compress
    $disk=ConvertTo-Json -InputObject $Receipt -Depth 40 -Compress
    if($live -cne $disk){throw 'Persisted supervisor receipt differs from the in-memory capture'}
}
