[CmdletBinding(DefaultParameterSetName='Page')]
param(
 [Parameter(Mandatory)][ValidatePattern('\A[a-z0-9][a-z0-9-]{0,63}\z')][string]$RunName,
 [Parameter(Mandatory)][string]$SourceRoot,
 [Parameter(Mandatory)][string]$InventoryReceipt,
 [Parameter(Mandatory)][string]$ReferenceReport,
 [Parameter(Mandatory)][string]$RuntimeRoot,
 [Parameter(Mandatory)][ValidatePattern('\A[0-9a-f]{64}\z')][string]$ExecutableSha256,
 [Parameter(Mandatory)][ValidatePattern('\A[0-9a-f]{64}\z')][string]$EngineSha256,
 [Parameter(Mandatory)][ValidatePattern('\A[0-9a-f]{40}\z')][string]$AcquisitionRevision,
 [Parameter(Mandatory)][ValidatePattern('\A[^/\\]+\.eprj3\z')][string]$ManifestName,
 [Parameter(Mandatory)][ValidatePattern('\A[0-9a-f]{16,64}\z')][string]$BoardUuid,
 [Parameter(Mandatory,ParameterSetName='Page')][ValidatePattern('\A[0-9a-f]{16,64}\z')][string]$PageUuid,
 [Parameter(ParameterSetName='Page')][switch]$Multiunit,
 [Parameter()][switch]$PreflightOnly,
 [Parameter(Mandatory,ParameterSetName='Pin')][ValidatePattern('\A(?:[0-9a-f]{16}|[0-9a-f]{32}|[0-9a-f]{64})\z')][string]$PcbUuid,
 [Parameter(Mandatory,ParameterSetName='Pin')][string]$PinCasesFile,
 [Parameter(ParameterSetName='Pin')][switch]$InventoryOnly
)
$ErrorActionPreference='Stop'

$pinMode=$PSCmdlet.ParameterSetName -ceq 'Pin'

function Get-SafeSegment([string]$Segment){
 if(!$Segment -or $Segment -in '.', '..' -or $Segment -match '[<>:"/\\|?*\x00-\x1f]|[. ]$|^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)'){
  throw 'Unsafe relative path segment'
 }
 $Segment
}
function Assert-CanonicalD([string]$Value,[switch]$MayBeMissing){
 if($Value -notmatch '^D:\\' -or [IO.Path]::GetFullPath($Value) -cne $Value){throw 'Canonical absolute D: path required'}
 $cursor='D:\'; $parts=$Value.Substring(3).Split('\',[StringSplitOptions]::RemoveEmptyEntries)
 foreach($part in $parts){
  $cursor=Join-Path $cursor (Get-SafeSegment $part)
  try{$attributes=[IO.File]::GetAttributes($cursor)}catch [System.IO.FileNotFoundException]{if($MayBeMissing){continue};throw}catch [System.IO.DirectoryNotFoundException]{if($MayBeMissing){continue};throw}
  if($attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Reparse point rejected'}
 }
 $Value
}
function Join-EvidencePath([string]$Base,[string]$Relative,[switch]$MayBeMissing){
 if(!$Relative -or $Relative -match '\\' -or [IO.Path]::IsPathRooted($Relative)){throw 'Relative inventory path required'}
 $target=$Base
 foreach($part in $Relative.Split('/')){$target=Join-Path $target (Get-SafeSegment $part)}
 if(!$target.StartsWith($Base.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Path escapes project root'}
 Assert-CanonicalD $target -MayBeMissing:$MayBeMissing
}
function Inventory([string]$Directory){
 $null=Assert-CanonicalD $Directory
 $paths=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
 $todo=[Collections.Generic.Stack[string]]::new(); $todo.Push($Directory)
 while($todo.Count){
  foreach($item in Get-ChildItem -LiteralPath ($todo.Pop()) -Force){
   if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Reparse point outside inventory contract'}
   $rel=[IO.Path]::GetRelativePath($Directory,$item.FullName).Replace('\','/')
   if(!$paths.Add($rel)){throw 'Case-ambiguous inventory path'}
   $null=Join-EvidencePath $Directory $rel
   if($item.PSIsContainer){$todo.Push($item.FullName);continue}
   [ordered]@{path=$rel;bytes=$item.Length;sha256=(Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash.ToLowerInvariant()}
  }
 }
}
function Compare-Pinned([object[]]$Items,[object[]]$Pinned){
 if(!$Items.Count -or $Items.Count -ne $Pinned.Count){throw 'File count mismatch'}
 $seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
 foreach($entry in $Pinned){
  if($entry.path -isnot [string] -or !$seen.Add($entry.path) -or $entry.bytes -isnot [long] -and $entry.bytes -isnot [int] -or $entry.bytes -lt 0 -or $entry.sha256 -cnotmatch '\A[0-9a-f]{64}\z'){throw 'Malformed or duplicate pinned file'}
  $row=@($Items | Where-Object {$_.path -ceq $entry.path})
  if($row.Count -ne 1 -or $row[0].bytes -ne $entry.bytes -or $row[0].sha256 -cne $entry.sha256){throw 'Pinned source digest mismatch'}
 }
}
function Read-Json([string]$File){
 $null=Assert-CanonicalD $File
 if(!(Test-Path -LiteralPath $File -PathType Leaf)){throw 'Expected evidence file'}
 Get-Content -LiteralPath $File -Raw | ConvertFrom-Json -AsHashtable
}
function Write-Json([string]$File,$Value){
 $null=Assert-CanonicalD $File -MayBeMissing
 $json=$Value | ConvertTo-Json -Depth 12
 $f=[IO.File]::Open($File,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
 try{$f.Write([Text.UTF8Encoding]::new($false).GetBytes($json+"`n"))}finally{$f.Dispose()}
}
function Find-RunProcesses([string]$Executable,[string]$RunRoot,[switch]$BeforeLaunch){
 $exeName=[IO.Path]::GetFileName($Executable)
 Get-CimInstance Win32_Process | Where-Object {
  $_.ProcessId -ne $PID -and (
   ($_.CommandLine -and $_.CommandLine.Contains($RunRoot,[StringComparison]::OrdinalIgnoreCase)) -or
   ($_.Name -ieq $exeName -and ($BeforeLaunch -or !$_.ExecutablePath -or $_.ExecutablePath -ieq $Executable)))
 } | ForEach-Object { [int]$_.ProcessId }
}

$work=Assert-CanonicalD ([IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..')))
$launcherRoot=Join-EvidencePath $work '.runtime'
$run=Join-EvidencePath $launcherRoot ('scoped-host-'+$RunName) -MayBeMissing
$source=Assert-CanonicalD $SourceRoot
$reference=Assert-CanonicalD $ReferenceReport
$audit=Read-Json (Assert-CanonicalD $InventoryReceipt)
$static=Read-Json $reference
if($audit.revision -cne $AcquisitionRevision -or $static.kind -cne 'jlceda-source-project-scoped-observation'){throw 'Unexpected source evidence'}
$sourceBefore=@(Inventory $source)
Compare-Pinned $sourceBefore @($audit.files)
Compare-Pinned @($static.inventory) @($audit.files)
if(!$pinMode){
 $selected=@($static.bindings | Where-Object {$_.doc_type -ceq 'SCH_PAGE' -and $_.uuid -ceq $PageUuid -and $_.board -ceq $BoardUuid})
 if($selected.Count -ne 1){throw 'Pinned scoped report has no unique board/page binding'}
 $listedPage=@($sourceBefore | Where-Object {$_.path -ceq $selected[0].path})
 if($listedPage.Count -ne 1 -or $listedPage[0].sha256 -cne $selected[0].observation.source.sha256){throw 'Pinned board/page file digest mismatch'}
}
$runtime=Assert-CanonicalD $RuntimeRoot
$exe=Join-EvidencePath $runtime 'lceda-pro.exe'
$engine=Join-EvidencePath $runtime 'resources/jlceda-host-engine/app.js'
$bootstrap=Join-EvidencePath $runtime 'resources/app/probe-built.cjs'
$runtimePackage=Read-Json (Join-EvidencePath $runtime 'resources/app/package.json')
$expectedBootstrap="'use strict';`nrequire(process.env.EDA_OWNED_PROBE_MODULE).runOwnedHostProbe().catch(error=>{console.error(error);require('electron').app.exit(96);});`n"
$exeSha=(Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant()
$engineSha=(Get-FileHash -LiteralPath $engine -Algorithm SHA256).Hash.ToLowerInvariant()
if($exeSha -cne $ExecutableSha256 -or
 $engineSha -cne $EngineSha256 -or
 $runtimePackage.main -cne 'probe-built.cjs' -or [IO.File]::ReadAllText($bootstrap).Replace("`r`n","`n") -cne $expectedBootstrap -or
 (Test-Path -LiteralPath (Join-EvidencePath $runtime 'resources/app.asar' -MayBeMissing))){throw 'Unexpected private runtime identity'}
$buildRoot=Join-EvidencePath $work 'adapters/jlceda/build'
$build=@('owned-host-probe.cjs','owned-editor-probe.cjs','owned-page-read.cjs','scoped-page-preflight.js','source-project.js','source-revision-witness.js','scoped-host-export-observation.js','scoped-export-supervisor.js','scoped-export-supervisor-cli.js') + $(if($pinMode){@('scoped-pin-selection.cjs')}else{@()}) + $(if($Multiunit){@('scoped-multiunit-source.js','scoped-multiunit-match.cjs','historical-page-capture.js','scoped-multiunit-replay-cli.js')}else{@()}) | ForEach-Object {
 Get-FileHash -LiteralPath (Join-EvidencePath $buildRoot $_) -Algorithm SHA256 | Select-Object Path,Hash
}
if($pinMode){
 $casePath=Assert-CanonicalD $PinCasesFile
 $caseFile=Get-Item -LiteralPath $casePath
 if($caseFile.PSIsContainer -or $caseFile.Length -gt 24576){throw 'Expected bounded pin cases file'}
 $pinInput=Read-Json $casePath
 if($pinInput -isnot [Collections.IDictionary] -or ($pinInput.Keys -join ',') -cne 'cases' -or $pinInput.cases -isnot [array] -or $pinInput.cases.Count -notin (1..96)){throw 'Expected bounded cases JSON object'}
 $pinProjectUuid=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes((Join-EvidencePath $run 'input/project' -MayBeMissing)))).ToLowerInvariant()
 $pinRequest=[ordered]@{project_uuid=$pinProjectUuid;board_uuid=$PcbUuid;cases=$pinInput.cases}
 if($InventoryOnly){$pinRequest.inventory_only=$true}
 $pinValidator=Join-EvidencePath $buildRoot 'owned-editor-probe.cjs'
 $pinJson=$pinRequest | ConvertTo-Json -Depth 12 -Compress -EscapeHandling EscapeNonAscii
 $pinJson | & node --input-type=commonjs -e 'const fs=require("node:fs");try{require(process.argv[1]).validateOwnedPinSelectionRequest(JSON.parse(fs.readFileSync(0,"utf8")));}catch{process.exitCode=1;}' $pinValidator
 if($LASTEXITCODE -ne 0){throw 'Invalid or duplicate owned PCB pin case'}
 $pcbBinding=@($static.bindings | Where-Object {$_.doc_type -ceq 'PCB' -and $_.uuid -ceq $PcbUuid -and $_.board -ceq $BoardUuid})
 if($pcbBinding.Count -ne 1){throw 'Pinned scoped report has no unique PCB binding'}
 $listedPcb=@($sourceBefore | Where-Object {$_.path -ceq $pcbBinding[0].path})
 if($listedPcb.Count -ne 1 -or $listedPcb[0].bytes -ne $pcbBinding[0].observation.source.bytes -or $listedPcb[0].sha256 -cne $pcbBinding[0].observation.source.sha256){throw 'Pinned board/PCB file digest mismatch'}
}
if(Test-Path -LiteralPath $run){throw 'Run root exists'}
if($PreflightOnly){
 $existing=@(Find-RunProcesses $exe $run -BeforeLaunch)
 if($pinMode){
  [ordered]@{schema_version=1;status='offline-pin-preflight-only';acquisition_revision=$AcquisitionRevision;board_uuid=$BoardUuid;pcb_uuid=$PcbUuid;source_path=$listedPcb[0].path;source_sha256=$listedPcb[0].sha256;source_file_count=$sourceBefore.Count;case_count=$pinInput.cases.Count;case_file_sha256=(Get-FileHash -LiteralPath $casePath -Algorithm SHA256).Hash.ToLowerInvariant();concurrent_host_count=$existing.Count;host_started=$false;pin_pad_authority='unknown';engineering_verified=$false} | ConvertTo-Json -Compress
  return
 }
 [ordered]@{schema_version=1;status='offline-page-preflight-only';acquisition_revision=$AcquisitionRevision;board_uuid=$BoardUuid;page_uuid=$PageUuid;source_path=$listedPage[0].path;source_sha256=$listedPage[0].sha256;source_file_count=$sourceBefore.Count;concurrent_host_count=$existing.Count;host_started=$false;engineering_verified=$false} | ConvertTo-Json -Compress
 return
}
if(@(Find-RunProcesses $exe $run -BeforeLaunch).Count){throw 'Potential concurrent LCEDA process; no launch attempted'}
$null=New-Item -ItemType Directory -Path $run
try {
 foreach($name in @('home','documents','appData','localAppData','userData','sessionData','temp','desktop','downloads','music','pictures','videos','recent','logs','crashDumps','input')){
  $null=New-Item -ItemType Directory -Path (Join-EvidencePath $run $name -MayBeMissing)
 }
 $env:PSModuleAnalysisCachePath=Join-EvidencePath $run 'temp/ps-module-analysis' -MayBeMissing
 # Check paths the shared environment helper creates before invoking it.
 foreach($entry in 'tmp','pycache','cache/pip','cache/uv','cache/huggingface/hub','cache/huggingface/datasets','cache/torch','cache/xdg','cache/npm','cache/matplotlib'){
  $null=Join-EvidencePath $launcherRoot $entry -MayBeMissing
 }
 . (Join-EvidencePath $work 'scripts/project-env.ps1')
 $env:TEMP=Join-EvidencePath $run 'temp'; $env:TMP=$env:TEMP; $env:TMPDIR=$env:TEMP
 if(@(Find-RunProcesses $exe $run -BeforeLaunch).Count){throw 'Potential concurrent LCEDA process; no launch attempted'}
 $inputRoot=Join-EvidencePath $run 'input/project' -MayBeMissing
 $null=New-Item -ItemType Directory -Path $inputRoot
 foreach($entry in $audit.files){
  $from=Join-EvidencePath $source $entry.path
  $to=Join-EvidencePath $inputRoot $entry.path -MayBeMissing
  $null=New-Item -Path ([IO.Path]::GetDirectoryName($to)) -ItemType Directory -Force
  [IO.File]::Copy($from,(Assert-CanonicalD $to -MayBeMissing),$false)
 }
 $copyBefore=@(Inventory $inputRoot)
 Compare-Pinned $copyBefore @($audit.files)
 Write-Json (Join-Path $run 'pre-launch-source-inventory.json') ([ordered]@{original=$sourceBefore;copy=$copyBefore})
 $manifest=Join-EvidencePath $inputRoot $ManifestName
 $board=$BoardUuid; $page=$PageUuid
 $env:EDA_OWNED_PROBE_ROOT=$run
 $env:EDA_OWNED_PROBE_MODE=if($pinMode){'pcb-pin-selection'}else{'page-readonly'}
 $env:EDA_OWNED_SCOPED_READ_CONTRACT=if($Multiunit){'scoped-multiunit-page-read-v1'}else{$null}
 $env:EDA_OWNED_PROJECT_MANIFEST=$manifest
 $env:EDA_OWNED_PROJECT_UUID=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($inputRoot))).ToLowerInvariant()
 $env:EDA_OWNED_BOARD_UUID=$board
 $env:EDA_OWNED_PAGE_UUID=if($pinMode){$null}else{$page}
 $env:EDA_OWNED_PIN_SELECTION_REQUEST=$null
 if($pinMode){
  $pinPath=Join-EvidencePath $run 'pin-request.json' -MayBeMissing
  if($env:EDA_OWNED_PROJECT_UUID -cne $pinProjectUuid){throw 'Pin request project identity drift'}
  Write-Json $pinPath $pinRequest
  $env:EDA_OWNED_PIN_SELECTION_REQUEST=$pinPath
 }
 $env:EDA_OWNED_REFERENCE_REPORT=$reference
 $env:EDA_OWNED_SOURCE_INVENTORY_SHA256=(& node --input-type=module -e 'import fs from "node:fs";import {createHash} from "node:crypto";const v=JSON.parse(fs.readFileSync(process.env.EDA_OWNED_REFERENCE_REPORT,"utf8"));console.log(createHash("sha256").update(JSON.stringify(v.inventory)).digest("hex"));')
 if($LASTEXITCODE -ne 0 -or $env:EDA_OWNED_SOURCE_INVENTORY_SHA256 -cnotmatch '\A[0-9a-f]{64}\z'){throw 'Could not reproduce pinned inventory digest'}
 $env:EDA_OWNED_PROBE_MODULE=Join-EvidencePath $buildRoot 'owned-host-probe.cjs'
 $runId=[guid]::NewGuid().ToString('D')
 $env:EDA_OWNED_SUPERVISOR_RUN_ID=if($pinMode){$null}else{$runId}
 $env:EDA_OWNED_PIN_SUPERVISOR_RUN_ID=if($pinMode){$runId}else{$null}
 $env:EDA_OWNED_ENGINE=$engine
 Write-Json (Join-Path $run 'build-identity.json') ([ordered]@{adapter=$build;executable_sha256=$exeSha;engine_sha256=$engineSha;bootstrap_sha256=(Get-FileHash -LiteralPath $bootstrap).Hash.ToLowerInvariant()})
 $argv=@('--user-data-dir="'+(Join-EvidencePath $run 'userData')+'"','--crash-dumps-dir="'+(Join-EvidencePath $run 'crashDumps')+'"','--log-file="'+(Join-EvidencePath $run 'logs/chromium.log' -MayBeMissing)+'"','--no-first-run','--disable-breakpad')
 if(@(Find-RunProcesses $exe $run -BeforeLaunch).Count){throw 'Potential concurrent LCEDA process; no launch attempted'}
 if(!(Get-Command Start-Process).Parameters.ContainsKey('Environment')){throw 'PowerShell 7.4 or later is required for isolated child paths'}
 $childEnv=@{
  HOME=(Join-EvidencePath $run 'home'); USERPROFILE=(Join-EvidencePath $run 'home')
  APPDATA=(Join-EvidencePath $run 'appData'); LOCALAPPDATA=(Join-EvidencePath $run 'localAppData')
 }
 $p=Start-Process -Environment $childEnv -FilePath $exe -ArgumentList $argv -WorkingDirectory $runtime -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $run 'stdout.log') -RedirectStandardError (Join-Path $run 'stderr.log')
 try {
  $launch=[ordered]@{supervisor_run_id=$runId;pid=$p.Id;exe=$exe;args=$argv;started_utc=[DateTime]::UtcNow.ToString('o');project_uuid=$env:EDA_OWNED_PROJECT_UUID;board_uuid=$board;page_uuid=$(if(!$pinMode){$page});inventory_sha256=$env:EDA_OWNED_SOURCE_INVENTORY_SHA256}
  if($pinMode){$launch.pcb_uuid=$PcbUuid}
  Write-Json (Join-Path $run 'launch.json') $launch
 } finally {
  $exited=$p.WaitForExit(73000)
  $remaining=$null; $censusError=$null
  try{$remaining=@(Find-RunProcesses $exe $run)}catch{$censusError=$_.Exception.Message}
  Write-Json (Join-Path $run 'lifecycle-observation.json') ([ordered]@{supervisor_run_id=$runId;pid=$p.Id;exited=$exited;exit_code=$(if($exited){$p.ExitCode}else{$null});possible_residual_pids=$remaining;census_error=$censusError;observed_utc=[DateTime]::UtcNow.ToString('o')})
 }
 if(!$exited -or $censusError -or $remaining.Count){throw 'Run not confirmed stopped; retain evidence and do not replay'}
 $originalState='equal'; $copyState='equal'; $originalIssue=$null; $copyIssue=$null
 $originalInventory=$null; $copyInventory=$null
 try{$originalInventory=@(Inventory $source);Compare-Pinned $originalInventory @($audit.files)}catch{$originalState='different-or-unverifiable';$originalIssue=$_.Exception.Message}
 try{$copyInventory=@(Inventory $inputRoot);Compare-Pinned $copyInventory @($audit.files)}catch{$copyState='different-or-unverifiable';$copyIssue=$_.Exception.Message}
 Write-Json (Join-Path $run 'external-source-comparison.json') ([ordered]@{original=$originalState;copy=$copyState;original_error=$originalIssue;copy_error=$copyIssue;original_inventory=$originalInventory;copy_inventory=$copyInventory})
 if($p.ExitCode -ne 0){throw ('Owned process exited nonzero: '+$p.ExitCode)}
 if($originalState -cne 'equal' -or $copyState -cne 'equal'){throw 'Post-exit complete project inventory is not unchanged'}
 $probe=Read-Json (Join-Path $run 'probe-result.json')
 if($pinMode){
  $preflight=$probe.scoped_pcb_pin_preflight; $hostReport=$probe.host_observation; $editor=$hostReport.editor
  $handshake=$editor.handshake; $payload=$handshake.payload
  $expectedKind=if($InventoryOnly){'scoped-pcb-pad-inventory-observation'}else{'scoped-pcb-pin-selection-observation'}
  $expectedCases=if($InventoryOnly){0}else{$pinInput.cases.Count}
  if($probe.pid -ne $p.Id -or $probe.pin_supervisor_run_id -cne $runId -or $probe.mode -cne 'pcb-pin-selection' -or $probe.engine_sha256 -cne $engineSha -or
     $probe.status -cne 'probe-operations-returned' -or $probe.host_started -ne $true -or $probe.design_write -cne 'not-run' -or $probe.project_bytes_unchanged -ne $true -or
     $hostReport.active_before -ne $true -or $hostReport.reused -ne $false -or $hostReport.active_after_dispose -ne $false -or $editor.window_destroyed -ne $true -or
     $preflight.inventory_sha256 -cne $env:EDA_OWNED_SOURCE_INVENTORY_SHA256 -or $preflight.selected.manifest_board_uuid -cne $board -or
     $preflight.selected.pcb_uuid -cne $PcbUuid -or $preflight.selected.path -cne $pcbBinding[0].path -or $preflight.selected.sha256 -cne $pcbBinding[0].observation.source.sha256 -or
     $handshake.ack.ok -ne $true -or $handshake.frame.reply.ok -ne $true -or $handshake.frame.sessionId -cne $editor.session_id -or
     $payload.schema_version -ne 2 -or $payload.kind -cne $expectedKind -or $payload.project_uuid -cne $env:EDA_OWNED_PROJECT_UUID -or $payload.board_uuid -cne $PcbUuid -or
     $payload.engineering_verified -ne $false -or @($payload.observations).Count -ne $expectedCases){
   throw 'Host did not establish scoped PCB pin-selection observation'
  }
  Compare-Pinned @($preflight.inventory) @($audit.files)
  Compare-Pinned @($probe.project_files.before) @($audit.files)
  Compare-Pinned @($probe.project_files.after) @($audit.files)
  Write-Json (Join-Path $run 'supervisor-result.json') ([ordered]@{status=$(if($InventoryOnly){'scoped-pcb-pad-inventory-observed'}else{'scoped-pcb-pin-selection-observed'});pid=$p.Id;process_exit_code=$p.ExitCode;supervisor_run_id=$runId;project_bytes_unchanged=$true;engineering_verified=$false;pin_pad_authority='unknown'})
  return
 }
 $preflight=$probe.scoped_page_preflight; $hostReport=$probe.host_observation; $editor=$hostReport.editor
 $handshake=$editor.handshake; $payload=$handshake.payload
 if($probe.pid -ne $p.Id -or $probe.mode -cne 'page-readonly' -or $probe.engine_sha256 -cne $engineSha -or
  $probe.status -cne 'probe-operations-returned' -or $probe.host_started -ne $true -or $probe.design_write -cne 'not-run' -or $probe.project_bytes_unchanged -ne $true -or
  $hostReport.active_before -ne $true -or $hostReport.reused -ne $false -or $hostReport.active_after_dispose -ne $false -or $editor.window_destroyed -ne $true -or
  $preflight.inventory_sha256 -cne $env:EDA_OWNED_SOURCE_INVENTORY_SHA256 -or $preflight.selected.board_uuid -cne $board -or
  $preflight.selected.page_uuid -cne $page -or $preflight.selected.path -cne $selected[0].path -or $preflight.selected.sha256 -cne $selected[0].observation.source.sha256 -or
  $handshake.ack.ok -ne $true -or $handshake.frame.reply.ok -ne $true -or $handshake.frame.sessionId -cne $editor.session_id -or
  $payload.project.uuid -cne $env:EDA_OWNED_PROJECT_UUID -or $payload.board_uuid -cne $board -or $payload.after.uuid -cne $page -or
  $payload.scope -cne 'one-existing-page-read' -or $payload.stability -cne 'two-consecutive-samples-equal' -or $payload.atomic_snapshot -ne $false -or
  @($payload.samples).Count -ne 2 -or $payload.netlist -isnot [string] -or !$payload.netlist.Trim()){
  throw 'Host receipt does not establish scoped page readback'
 }
 Compare-Pinned @($preflight.inventory) @($audit.files)
 Compare-Pinned @($probe.project_files.before) @($audit.files)
 Compare-Pinned @($probe.project_files.after) @($audit.files)
 if($Multiunit){
  $replay=Join-EvidencePath $buildRoot 'scoped-multiunit-replay-cli.js'
  $receipt=& node $replay (Join-EvidencePath $source $ManifestName) (Join-EvidencePath $run 'editor-observation.json') $board $page $env:EDA_OWNED_SOURCE_INVENTORY_SHA256 $env:EDA_OWNED_PROJECT_UUID $editor.session_id
  if($LASTEXITCODE -ne 0){throw 'Independent replay failed'}
  Write-Json (Join-Path $run 'independent-replay.json') (($receipt -join "`n") | ConvertFrom-Json -AsHashtable)
 }
 $postedCheck=& node (Join-EvidencePath $buildRoot 'scoped-export-supervisor-cli.js') $run $engineSha
 if($LASTEXITCODE -ne 0){throw 'Tracked scoped export verifier rejected the run'}
 Write-Json (Join-Path $run 'scoped-export-verification.json') (($postedCheck -join "`n") | ConvertFrom-Json -AsHashtable)
 $obs=$probe.host_export_observation
 $hostExport=[ordered]@{state='blocked';receipt=$null;observation=$obs}
 Write-Json (Join-Path $run 'host-export-result.json') $hostExport
 Write-Json (Join-Path $run 'supervisor-result.json') ([ordered]@{status='scoped-readback-observed';pid=$p.Id;process_exit_code=$p.ExitCode;supervisor_run_id=$probe.supervisor_run_id;project_bytes_unchanged=$true;engineering_verified=$false;host_export=$hostExport})
} catch {
 $failure=$_
 try {Write-Json (Join-Path $run 'supervisor-failure.json') ([ordered]@{status='not-accepted';error=$failure.Exception.Message;observed_utc=[DateTime]::UtcNow.ToString('o')})} catch {Write-Warning ('Could not write supervisor failure receipt: '+$_.Exception.Message)}
 throw $failure
}
