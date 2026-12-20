$ErrorActionPreference='Stop'
. "$PSScriptRoot/../scripts/m41-pair-capture.ps1"
function Reject([scriptblock]$Action,[string]$Reason) {
    try {$null=& $Action} catch {if($_.Exception.Message -like "*$Reason*"){return};throw}
    throw "Expected rejection: $Reason"
}
function Capture {
    @{
        launch=@{run_root='pair'; operation='readback'; run_id='run'; pid=54}
        supervisor=[ordered]@{operation='readback'; run_id='run'; pid=54; host_session_id='host'; process_created_utc='time'; live_log_sha256='2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881'}
        process=@{run_id='run'; pid=54; process_created_utc='time'; exited=$true; exit_code=0; residual_pids=@()}
        after=@{run_id='run'; original_unchanged=$true; copy_unchanged=$true}
        host_log_base64='eA=='
    }
}
$slot=New-M41PairCaptureSlot 'pair' 'readback'
Reject {Get-M41PairCapture $slot} 'in-memory'
$sample=Capture
& $slot.Callback $sample
$captured=Get-M41PairCapture $slot
Assert-M41PairReceipt $captured $sample.supervisor
$other=Capture
$other.supervisor.host_session_id='different'
Reject {Assert-M41PairReceipt $captured $other.supervisor} 'differs'
Reject {& $slot.Callback $sample} 'Duplicate'
Reject {Get-M41PairCapture $slot} 'in-memory'
foreach($case in 'wrong-run','failed-exit','changed-copy','wrong-log'){
    $slot=New-M41PairCaptureSlot 'pair' 'readback';$sample=Capture
    switch($case){
        'wrong-run' {$sample.launch.run_root='old-pair'}
        'failed-exit' {$sample.process.exit_code=1}
        'changed-copy' {$sample.after.copy_unchanged=$false}
        'wrong-log' {$sample.host_log_base64='eQ=='}
    }
    Reject {& $slot.Callback $sample} 'Live pair capture'
    Reject {Get-M41PairCapture $slot} 'in-memory'
}
$launcher="$PSScriptRoot/../scripts/start-m41-visible-readback.ps1"
Reject {& $launcher -RunName 'callback-preflight-negative' -ModulePath 'missing' -PreflightOnly -OnLiveCapture {throw 'unexpected'}} 'requires a supervised run'
