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

function Invoke-M41PairTypeScript([string]$Node,[string]$Entry,$ImportCapture,$ColdCapture,[string]$ArchiveSha256) {
    $request=[ordered]@{schema_version=1;expected_archive_sha256=$ArchiveSha256;import_capture=$ImportCapture;cold_capture=$ColdCapture}
    $utf8=[Text.UTF8Encoding]::new($false,$true)
    $bytes=$utf8.GetBytes((ConvertTo-Json -InputObject $request -Depth 40 -Compress -WarningAction Stop))
    if($bytes.Length -gt 16MB){throw 'Live pair input exceeds TypeScript byte budget'}
    $si=[Diagnostics.ProcessStartInfo]::new($Node)
    $si.ArgumentList.Add($Entry)
    $si.WorkingDirectory=Split-Path -Parent $Entry
    $si.UseShellExecute=$false
    $si.CreateNoWindow=$true
    $si.RedirectStandardInput=$true
    $si.RedirectStandardOutput=$true
    $si.RedirectStandardError=$true
    $si.StandardOutputEncoding=$utf8
    $si.StandardErrorEncoding=$utf8
    foreach($variable in 'NODE_OPTIONS','NODE_PATH','NODE_COMPILE_CACHE'){$null=$si.Environment.Remove($variable)}
    $child=[Diagnostics.Process]::Start($si)
    try {
        $output=$child.StandardOutput.ReadToEndAsync()
        $errors=$child.StandardError.ReadToEndAsync()
        $stream=$child.StandardInput.BaseStream
        $deadline=[Diagnostics.Stopwatch]::StartNew()
        $write=$stream.WriteAsync($bytes,0,$bytes.Length)
        if(!$write.Wait(30000)){throw 'TypeScript did not read the live pair within 30 seconds'}
        $child.StandardInput.Close()
        if(!$child.WaitForExit([Math]::Max(0,30000-[int]$deadline.ElapsedMilliseconds))){throw 'TypeScript pair replay timed out'}
        if(!$output.IsCompletedSuccessfully -or !$errors.IsCompletedSuccessfully){
            if(![Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($output,$errors),2000)){throw 'TypeScript output did not close'}
        }
        $raw=$output.Result
        if(!$raw -or $raw.Length -gt 128KB -or $errors.Result){throw 'Invalid TypeScript pair output'}
        $result=ConvertFrom-Json -InputObject $raw -AsHashtable
        if($child.ExitCode -ne 0 -or $result.state -cne 'reconciled-native-lineage'){
            throw "TypeScript pair reconciliation failed ($($result.stage)): $($result.reason)"
        }
        return $result
    } finally {
        try {if(!$child.HasExited){$child.Kill(); $null=$child.WaitForExit(2000)}} finally {$child.Dispose()}
    }
}
