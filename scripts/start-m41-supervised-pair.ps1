[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('\A[a-z0-9][a-z0-9-]{0,48}\z')][string]$RunName,
    [Parameter(Mandatory)][string]$NativeImportArchive,
    [Parameter(Mandatory)][ValidatePattern('\A[0-9a-f]{64}\z')][string]$ExpectedArchiveSha256
)
$ErrorActionPreference='Stop'
. "$PSScriptRoot/project-env.ps1"
$work=Split-Path -Parent $PSScriptRoot
$module=(Resolve-Path -LiteralPath (Join-Path $work 'adapters/jlceda/build/owned-visible-m41.cjs')).Path
$worker=(Resolve-Path -LiteralPath (Join-Path $work 'adapters/jlceda/build/owned-visible-pair-stdin.js')).ProviderPath
$node=(Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$launcher=Join-Path $PSScriptRoot 'start-m41-visible-readback.ps1'
. (Join-Path $PSScriptRoot 'm41-pair-capture.ps1')
$import=Join-Path $work ".runtime/m41-visible-$RunName-import"
$cold=Join-Path $work ".runtime/m41-visible-$RunName-cold"
if ((Test-Path -LiteralPath $import) -or (Test-Path -LiteralPath $cold)) {throw 'Both run directories must be new'}
function Get-PairHash([string]$Path) { (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() }
function Get-PairJson([string]$Path) { Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json -AsHashtable }
function Read-PairReceipt([string]$Root,[string]$Operation,[string]$Inventory) {
    $seen=Get-PairJson (Join-Path $Root 'live-supervisor-observation.json')
    $launch=Get-PairJson (Join-Path $Root 'launch.json')
    $processPath=Join-Path $Root 'process-observation.json'
    $exit=Get-PairJson $processPath
    if ($seen.kind -cne 'retained-process-ui-observation' -or $seen.operation -cne $Operation -or
        $seen.run_id -cne $launch.run_id -or $seen.run_id -cne $exit.run_id -or
        $seen.pid -ne $launch.pid -or $seen.pid -ne $exit.pid -or $seen.process_created_utc -cne $exit.process_created_utc -or
        $seen.module_sha256 -cne $launch.module_sha256 -or $seen.inventory_sha256 -cne (Get-PairHash $Inventory) -or
        $seen.process_observation_sha256 -cne (Get-PairHash $processPath) -or $exit.exited -cne $true -or $exit.exit_code -ne 0 -or
        $exit.residual_pids.Count -ne 0 -or $exit.census_error -or
        $seen.source_revision_verified -isnot [bool] -or $seen.source_revision_verified -or
        $seen.engineering_verified -isnot [bool] -or $seen.engineering_verified -or
        $seen.migration_authorized -isnot [bool] -or $seen.migration_authorized) {throw 'Run receipt does not match the retained observation'}
    $seen
}
if ($ExpectedArchiveSha256 -and (Get-PairHash $NativeImportArchive) -cne $ExpectedArchiveSha256) {throw 'Selected archive does not match the pinned archive SHA-256'}
$importSlot=New-M41PairCaptureSlot $import 'native-import-save'
$null=& $launcher -OnLiveCapture $importSlot.Callback -RunName "$RunName-import" -ModulePath $module -WaitForExit -SuperviseVisibleMenu -NativeImportArchive $NativeImportArchive
$inventory=Join-Path $import 'native-import-inventory.json'
$liveImport=Get-M41PairCapture $importSlot
$a=Read-PairReceipt $import 'native-import-save' $inventory
if ($ExpectedArchiveSha256 -and (Get-PairJson $inventory).archive_sha256 -cne $ExpectedArchiveSha256) {throw 'Imported archive does not match the pinned archive SHA-256'}
Assert-M41PairReceipt $liveImport $a
$projectName=$liveImport.launch.import_project_name
if($projectName -cnotin 'OpenBattery-M41-Lineage-Typed','OpenBattery-M41-Archive-Reopen' -or
   (Get-PairJson $inventory).revision -cne $projectName){throw 'Unexpected imported project identity'}
$source=Join-Path $import "documents/LCEDA-Pro/projects/$projectName"
$coldSlot=New-M41PairCaptureSlot $cold 'readback'
$null=& $launcher -OnLiveCapture $coldSlot.Callback -RunName "$RunName-cold" -ModulePath $module -WaitForExit -SuperviseVisibleMenu -SourceRoot $source `
    -SourceInventoryPath $inventory -SourceInventorySha256 (Get-PairHash $inventory)
$liveCold=Get-M41PairCapture $coldSlot
$b=Read-PairReceipt $cold 'readback' (Join-Path $cold 'preflight-inventory.json')
Assert-M41PairReceipt $liveCold $b
if ($liveImport.launch.run_id -ceq $liveCold.launch.run_id -or
    $liveImport.supervisor.host_session_id -ceq $liveCold.supervisor.host_session_id) {throw 'Pair must use distinct live runs and host sessions'}
$replayArgs=@((Join-Path $PSScriptRoot 'm41_observed_lineage.py'), $import, $cold, '--require-raw-pads', '--require-live-supervisor')
if ($ExpectedArchiveSha256) {$replayArgs+=@('--expected-archive-sha256', $ExpectedArchiveSha256)}
$raw=python @replayArgs
if ($LASTEXITCODE -ne 0) {throw 'Strict ENET and raw pad replay did not pass'}
$replay=ConvertFrom-Json -InputObject ($raw -join "`n") -AsHashtable
if ($replay.import_run -cne $a.run_id -or $replay.cold_run -cne $b.run_id -or
    $replay.import_log_sha256 -cne $a.live_log_sha256 -or $replay.cold_log_sha256 -cne $b.live_log_sha256 -or
    $replay.frozen_receipt_sha256 -cne $a.inventory_sha256) {throw 'Live and replayed bytes disagree'}
$native=Invoke-M41PairTypeScript $node $worker $liveImport $liveCold $ExpectedArchiveSha256
if($native.run.run_id -cne $replay.cold_run -or $native.run.host_session_id -cne $b.host_session_id -or
   $native.archive_sha256 -cne $replay.archive_sha256 -or $native.source_revision_verified -isnot [bool] -or $native.source_revision_verified -or
   $native.engineering_verified -isnot [bool] -or $native.engineering_verified -or
   $native.migration_authorized -isnot [bool] -or $native.migration_authorized -or @($native.captured).Count -ne 2){throw 'TypeScript and independent offline replay disagree'}
foreach($side in 'schematic','pcb'){
    $match=@($native.captured | Where-Object {$_.side -ceq $side})
    if($match.Count -ne 1 -or $match[0].sha256 -cne $replay.exports[$side].sha256 -or
       $match[0].bytes -ne $replay.exports[$side].bytes){throw 'TypeScript and offline ENET readers disagree'}
}
$replay.typescript_reconciliation=[ordered]@{state=$native.state;inventory_sha256=$native.inventory_sha256}
# Local observation only. Neither this output nor its input files authorize migration.
$replay | ConvertTo-Json -Depth 20
