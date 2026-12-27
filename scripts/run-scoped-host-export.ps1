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
 [Parameter(ParameterSetName='Page')][switch]$E5TabBaseline,
 [Parameter(ParameterSetName='Page')][switch]$E5SaveClose,
 [Parameter(ParameterSetName='Page')][ValidatePattern('\A[0-9a-f]{16,64}\z')][string]$ScopeControlBoardUuid,
 [Parameter(ParameterSetName='Page')][ValidatePattern('\A[0-9a-f]{16,64}\z')][string]$ScopeControlPageUuid,
 [Parameter(ParameterSetName='Page')][switch]$DiagnosticLargePcb,
 [Parameter(ParameterSetName='Page')][switch]$ObserveProjectTree,
 [Parameter(ParameterSetName='Page')][switch]$ArchiveOnly,
 [Parameter(ParameterSetName='Page')][switch]$CapturePageSource,
 [Parameter(ParameterSetName='Page')][switch]$CaptureEnet,
 [Parameter(ParameterSetName='Page')][ValidatePattern('\A[0-9a-f]{64}\z')][string]$ExpectedCaptureProjectUuid,
 [Parameter()][switch]$PreflightOnly,
 [Parameter(Mandatory,ParameterSetName='Pin')][ValidatePattern('\A(?:[0-9a-f]{16}|[0-9a-f]{32}|[0-9a-f]{64})\z')][string]$PcbUuid,
 [Parameter(Mandatory,ParameterSetName='Pin')][string]$PinCasesFile
)
$ErrorActionPreference='Stop'
if(!(Get-Command Start-Process).Parameters.ContainsKey('Environment')){throw 'PowerShell 7.4 or later is required for isolated child paths'}

$pinMode=$PSCmdlet.ParameterSetName -ceq 'Pin'
$scopeControl=$PSBoundParameters.ContainsKey('ScopeControlPageUuid')
if($scopeControl -ne $PSBoundParameters.ContainsKey('ScopeControlBoardUuid') -or
 ($scopeControl -and ($pinMode -or $Multiunit -or $ScopeControlPageUuid -ceq $PageUuid -or
  $ScopeControlPageUuid -cnotmatch '\A[0-9a-f]{16,64}\z' -or $ScopeControlBoardUuid -cnotmatch '\A[0-9a-f]{16,64}\z'))){
 throw 'ENET scope control requires two distinct pages and both secondary scope IDs, without Multiunit or Pin mode'
}

if($E5SaveClose -and !$E5TabBaseline){throw 'E5 save-close requires the dedicated tab baseline'}
if($E5TabBaseline -and ($ArchiveOnly -or $scopeControl -or $Multiunit)){throw 'E5 tab baseline requires a dedicated scoped page run'}
if($ArchiveOnly -and ($scopeControl -or $Multiunit)){throw 'Archive-only mode cannot combine with ENET context or Multiunit'}

if(($CapturePageSource -or $CaptureEnet) -and !$ArchiveOnly){throw 'Page source and ENET capture require ArchiveOnly'}
if($ExpectedCaptureProjectUuid -and !$CaptureEnet){throw 'Expected capture identity requires CaptureEnet'}
if($CaptureEnet -and !$PreflightOnly -and !$ExpectedCaptureProjectUuid){throw 'CaptureEnet execution requires the preflight project identity pin'}

if($ObserveProjectTree -and !$scopeControl){throw 'Project tree observation requires two pinned scope-control pages'}

if($DiagnosticLargePcb -and (!$scopeControl -or $ScopeControlBoardUuid -cne $BoardUuid)){
 throw 'Large PCB diagnostic requires two distinct pages on the same board'
}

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
function New-E5WriterRequest([string]$RunId,[string]$Project,[string]$Board,[string]$Page,[string]$InventorySha){
 if($RunId -cnotmatch '\A[a-z0-9](?:[a-z0-9-]{0,126}[a-z0-9])?\z' -or
    $Project -cnotmatch '\A[0-9a-f]{64}\z' -or $Board -cnotmatch '\A[0-9a-f]{16,64}\z' -or
    $Page -cnotmatch '\A[0-9a-f]{16,64}\z' -or $InventorySha -cnotmatch '\A[0-9a-f]{64}\z'){throw 'Invalid E5 writer launch identity'}
 [ordered]@{schema_version=1;kind='owned-e5-writer-request';operation='save-close-schematic';run_id=$RunId;
  project_uuid=$Project;board_uuid=$Board;page_uuid=$Page;inventory_sha256=$InventorySha}
}
function Assert-E5WriterRequestBinding($Expected,$Launch,$Probe,[string]$Sha,[long]$Bytes){
 if($Sha -cnotmatch '\A[0-9a-f]{64}\z' -or $Bytes -lt 1 -or $Bytes -gt 8192 -or
    $Launch.e5_writer_request.relative_path -cne 'e5-writer-request.json'){throw 'E5 writer request receipt missing'}
 foreach($record in @($Launch.e5_writer_request,$Probe.e5_writer_request)){
  if($record.sha256 -cne $Sha -or $record.bytes -isnot [long] -and $record.bytes -isnot [int] -or $record.bytes -ne $Bytes -or
     $record.request -isnot [Collections.IDictionary] -or $record.request.Count -ne $Expected.Count){throw 'E5 writer request receipt mismatch'}
  foreach($key in $Expected.Keys){
   if(!$record.request.Contains($key) -or $record.request[$key].GetType() -ne $Expected[$key].GetType() -and
      !($key -ceq 'schema_version' -and ($record.request[$key] -is [int] -or $record.request[$key] -is [long])) -or
      $record.request[$key] -cne $Expected[$key]){throw ('E5 writer request binding mismatch: '+$key)}
  }
 }
 $life=$Probe.e5_writer_lifecycle
 if($life.state -cne 'tab-closed-process-exit-pending' -or $life.engineering_verified -isnot [bool] -or $life.engineering_verified -or
    $life.fresh_process_verified -isnot [bool] -or $life.fresh_process_verified -or
    $life.process_tree_exit -cne 'external-observation-required' -or $life.snapshot_seal -cne 'not-run'){
  throw 'E5 writer lifecycle cannot claim process exit or snapshot sealing'
 }
}
function Assert-E5InventoryReadback([object[]]$OriginalBefore,[object[]]$OriginalAfter,[object[]]$CopyBefore,[object[]]$CopyAfter,$Probe,[bool]$Writer){
 Compare-Pinned $OriginalAfter $OriginalBefore
 Compare-Pinned $CopyBefore $OriginalBefore
 Compare-Pinned $CopyAfter $CopyAfter
 Compare-Pinned @($Probe.project_files.before) $CopyBefore
 Compare-Pinned @($Probe.project_files.after) $CopyAfter
 $added=@($CopyAfter | Where-Object {$entry=$_; @($CopyBefore | Where-Object {$_.path -ceq $entry.path}).Count -eq 0} | ForEach-Object {$_.path})
 $removed=@($CopyBefore | Where-Object {$entry=$_; @($CopyAfter | Where-Object {$_.path -ceq $entry.path}).Count -eq 0} | ForEach-Object {$_.path})
 $changed=@($CopyBefore | ForEach-Object {$entry=$_;$next=@($CopyAfter | Where-Object {$_.path -ceq $entry.path});
   if($next.Count -eq 1 -and ($entry.bytes -ne $next[0].bytes -or $entry.sha256 -cne $next[0].sha256)){$entry.path}})
 foreach($paths in @($added,$removed,$changed)){[Array]::Sort($paths,[StringComparer]::Ordinal)}
 $unchanged=$added.Count -eq 0 -and $removed.Count -eq 0 -and $changed.Count -eq 0
 if($Probe.project_bytes_unchanged -isnot [bool] -or $Probe.project_bytes_unchanged -ne $unchanged){throw 'E5 project change flag disagrees with external inventory'}
 if(!$Writer -and !$unchanged){throw 'Read-only copy changed'}
 if($Writer){
  $delta=$Probe.e5_writer_file_changes
  if($delta -isnot [Collections.IDictionary] -or $delta.unchanged -isnot [bool] -or $delta.unchanged -ne $unchanged){throw 'E5 writer change summary missing or mismatched'}
  foreach($pair in @(@('added',$added),@('removed',$removed),@('changed',$changed))){
   $key=$pair[0];$paths=$pair[1]
   if(!$delta.Contains($key) -or $delta[$key] -isnot [array] -or
      (ConvertTo-Json -InputObject @($delta[$key]) -Compress) -cne (ConvertTo-Json -InputObject @($paths) -Compress)){
    throw ('E5 writer change paths disagree with external inventory: '+$key)
   }
  }
 }
 [ordered]@{unchanged=$unchanged;added=$added;removed=$removed;changed=$changed;basis='external-complete-inventory-comparison'}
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
$inputRoot=Join-EvidencePath $run 'input/project' -MayBeMissing
$inputProjectUuid=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($inputRoot))).ToLowerInvariant()
if($ExpectedCaptureProjectUuid -and $ExpectedCaptureProjectUuid -cne $inputProjectUuid){throw 'Capture project identity differs from the preflight pin'}
$source=Assert-CanonicalD $SourceRoot
$reference=Assert-CanonicalD $ReferenceReport
$audit=Read-Json (Assert-CanonicalD $InventoryReceipt)
$static=Read-Json $reference
$staticKind=if($DiagnosticLargePcb){'jlceda-source-project-enet-context-diagnostic'}else{'jlceda-source-project-scoped-observation'}
$preflightKind=if($DiagnosticLargePcb){'isolated-scoped-enet-context-preflight'}else{'isolated-scoped-page-preflight'}
if($audit.revision -cne $AcquisitionRevision -or $static.kind -cne $staticKind){throw 'Unexpected source evidence'}
$sourceBefore=@(Inventory $source)
Compare-Pinned $sourceBefore @($audit.files)
Compare-Pinned @($static.inventory) @($audit.files)
if($DiagnosticLargePcb){
 $pcbDiagnostic=$static.diagnostic_pcb
 $listedDiagnostic=@($sourceBefore | Where-Object {$_.path -ceq $pcbDiagnostic.path})
 if($pcbDiagnostic.kind -cne 'jlceda-diagnostic-pcb-identity' -or $pcbDiagnostic.pcb_semantics -cne 'not-run' -or
    $pcbDiagnostic.board -cne $BoardUuid -or $pcbDiagnostic.path -cnotmatch '\Apcb/[^/\\]+\.epcb2\z' -or
    $pcbDiagnostic.uuid -cnotmatch '\A[0-9a-f]{16,64}\z' -or $listedDiagnostic.Count -ne 1 -or
    $listedDiagnostic[0].bytes -lt 1 -or $listedDiagnostic[0].bytes -gt 40MB -or
    $listedDiagnostic[0].bytes -ne $pcbDiagnostic.source.bytes -or
    $listedDiagnostic[0].sha256 -cne $pcbDiagnostic.source.sha256 -or $static.Contains('revision_witness')){
  throw 'Invalid pinned diagnostic PCB identity'
 }
}
if(!$pinMode){
 $selected=@($static.bindings | Where-Object {$_.doc_type -ceq 'SCH_PAGE' -and $_.uuid -ceq $PageUuid -and $_.board -ceq $BoardUuid})
 if($selected.Count -ne 1){throw 'Pinned scoped report has no unique board/page binding'}
 $listedPage=@($sourceBefore | Where-Object {$_.path -ceq $selected[0].path})
 if($listedPage.Count -ne 1 -or $listedPage[0].sha256 -cne $selected[0].observation.source.sha256){throw 'Pinned board/page file digest mismatch'}
 if($scopeControl){
  $second=@($static.bindings | Where-Object {$_.doc_type -ceq 'SCH_PAGE' -and $_.uuid -ceq $ScopeControlPageUuid})
  $firstMatches=@($static.bindings | Where-Object {$_.doc_type -ceq 'SCH_PAGE' -and $_.uuid -ceq $PageUuid})
  if($firstMatches.Count -ne 1 -or $selected[0].parent -cnotmatch '\A[0-9a-f]{16,64}\z' -or
     $second.Count -ne 1 -or $second[0].board -cne $ScopeControlBoardUuid -or
     $second[0].parent -cnotmatch '\A[0-9a-f]{16,64}\z' -or $second[0].path -ceq $selected[0].path){
   throw 'Pinned scope-control pages do not have unique board and schematic bindings'
  }
  $listedSecond=@($sourceBefore | Where-Object {$_.path -ceq $second[0].path})
  if($listedPage[0].bytes -ne $selected[0].observation.source.bytes -or $listedSecond.Count -ne 1 -or
     $listedSecond[0].bytes -ne $second[0].observation.source.bytes -or $listedSecond[0].sha256 -cne $second[0].observation.source.sha256){
   throw 'Pinned scope-control page digest or length mismatch'
  }
 }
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
# The editor imports pin, multiunit and library helpers even for archive-only runs.
$buildFiles=@(
 'owned-host-probe.cjs','owned-editor-probe.cjs','owned-page-read.cjs','owned-e5-save-close.cjs','e5-writer-final-inventory.js',
 'owned-project-import.cjs','owned-project-export.cjs','owned-library-export.cjs',
 'scoped-pin-selection.cjs','pcb-pad-nets.cjs','pair-modes.cjs','scoped-multiunit-match.cjs','scoped-multiunit-source.js',
 'probe.js','strict-json.js','source-preflight.js','scoped-page-preflight.js','project-inventory.js',
 'source-project.js','folder-manifest.js','source-snapshot.js','source-revision-witness.js',
 'scoped-host-export-observation.js','scoped-export-supervisor.js','scoped-export-supervisor-cli.js'
)
if($Multiunit){$buildFiles+=@('historical-page-capture.js','scoped-multiunit-replay-cli.js')}
$build=$buildFiles | ForEach-Object {
 Get-FileHash -LiteralPath (Join-EvidencePath $buildRoot $_) -Algorithm SHA256 | Select-Object Path,Hash
}
if($pinMode){
 $casePath=Assert-CanonicalD $PinCasesFile
 $caseFile=Get-Item -LiteralPath $casePath
 if($caseFile.PSIsContainer -or $caseFile.Length -gt 24576){throw 'Expected bounded pin cases file'}
 $pinInput=Read-Json $casePath
 if($pinInput -isnot [Collections.IDictionary] -or ($pinInput.Keys -join ',') -cne 'cases' -or $pinInput.cases -isnot [array] -or $pinInput.cases.Count -notin (1..96)){throw 'Expected bounded cases JSON object'}
 $pinProjectUuid=$inputProjectUuid
 $pinRequest=[ordered]@{project_uuid=$pinProjectUuid;board_uuid=$PcbUuid;cases=$pinInput.cases}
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
 if($scopeControl){
  [ordered]@{schema_version=1;status='offline-enet-context-preflight-only';project_tree_control=[bool]($ObserveProjectTree -or $DiagnosticLargePcb);acquisition_revision=$AcquisitionRevision;source_file_count=$sourceBefore.Count;concurrent_host_count=$existing.Count;host_started=$false;engineering_verified=$false;pages=@(
   [ordered]@{board_uuid=$BoardUuid;schematic_uuid=$selected[0].parent;page_uuid=$PageUuid;source_path=$listedPage[0].path;source_sha256=$listedPage[0].sha256},
   [ordered]@{board_uuid=$ScopeControlBoardUuid;schematic_uuid=$second[0].parent;page_uuid=$ScopeControlPageUuid;source_path=$listedSecond[0].path;source_sha256=$listedSecond[0].sha256}
  )} | ConvertTo-Json -Depth 4 -Compress
  return
 }
 $pagePreflight=[ordered]@{schema_version=1;status='offline-page-preflight-only';acquisition_revision=$AcquisitionRevision;board_uuid=$BoardUuid;page_uuid=$PageUuid;source_path=$listedPage[0].path;source_sha256=$listedPage[0].sha256;source_file_count=$sourceBefore.Count;concurrent_host_count=$existing.Count;host_started=$false;engineering_verified=$false}
 if($CaptureEnet){$pagePreflight.expected_project_uuid=$inputProjectUuid}
 $pagePreflight | ConvertTo-Json -Compress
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
 $null=Assert-CanonicalD $inputRoot -MayBeMissing
 $null=New-Item -ItemType Directory -Path $inputRoot
 foreach($entry in $audit.files){
  $from=Join-EvidencePath $source $entry.path
  $to=Join-EvidencePath $inputRoot $entry.path -MayBeMissing
  $null=New-Item -Path ([IO.Path]::GetDirectoryName($to)) -ItemType Directory -Force
  [IO.File]::Copy($from,(Assert-CanonicalD $to -MayBeMissing),$false)
 }
 $copyBefore=@(Inventory $inputRoot)
 Compare-Pinned $copyBefore @($audit.files)
 $runId=[guid]::NewGuid().ToString('D')
 $preLaunchInventory=[ordered]@{original=$sourceBefore;copy=$copyBefore}
 if($CaptureEnet -or $Multiunit -or $E5TabBaseline){$preLaunchInventory.supervisor_run_id=$runId}
 Write-Json (Join-Path $run 'pre-launch-source-inventory.json') $preLaunchInventory
 $manifest=Join-EvidencePath $inputRoot $ManifestName
 $board=$BoardUuid; $page=$PageUuid
 $env:EDA_OWNED_PROBE_ROOT=$run
 $env:EDA_OWNED_PROBE_MODE=if($pinMode){'pcb-pin-selection'}elseif($ArchiveOnly){'project-export'}elseif($E5SaveClose){'e5-writer'}elseif($E5TabBaseline){'e5-tab-readonly'}else{'page-readonly'}
 $env:EDA_OWNED_E5_SAVE_CLOSE=$null
 $env:EDA_OWNED_E5_WRITER_REQUEST=$null
 $env:EDA_OWNED_E5_WRITER_REQUEST_SHA256=$null
 $env:EDA_OWNED_ASSEMBLY_REQUEST=$null
 $env:EDA_OWNED_LIBRARY_REQUEST=$null
 $env:EDA_OWNED_IMPORT_SHA256=$null
 $env:EDA_OWNED_SCOPED_READ_CONTRACT=if($Multiunit){'scoped-multiunit-page-read-v1'}else{$null}
 $env:EDA_OWNED_PROJECT_MANIFEST=$manifest
 $env:EDA_OWNED_PROJECT_UUID=$inputProjectUuid
 $env:EDA_OWNED_BOARD_UUID=$board
 $env:EDA_OWNED_PAGE_UUID=if($pinMode){$null}else{$page}
 $archiveRequest=$null
 $env:EDA_OWNED_PROJECT_REQUEST=$null
 if($ArchiveOnly){
  $archiveRequest=[ordered]@{schema_version=1;kind='owned-project-export-request';archiveOnly=$true;maxBytes=786432;page=[ordered]@{project_uuid=$env:EDA_OWNED_PROJECT_UUID;page_uuid=$page}}
  $env:EDA_OWNED_PROJECT_REQUEST=Join-EvidencePath $run 'archive-request.json' -MayBeMissing
  if($CapturePageSource){$archiveRequest.capturePageSource=$true}
  if($CaptureEnet){$archiveRequest.captureEnet=$true}
  Write-Json $env:EDA_OWNED_PROJECT_REQUEST $archiveRequest
  if($CaptureEnet){$archiveRequestSha=(Get-FileHash -LiteralPath $env:EDA_OWNED_PROJECT_REQUEST).Hash.ToLowerInvariant()}
 }
 $env:EDA_OWNED_SCOPE_CONTROL_BOARD_UUID=if($scopeControl){$ScopeControlBoardUuid}else{$null}
 $env:EDA_OWNED_SCOPE_CONTROL_PAGE_UUID=if($scopeControl){$ScopeControlPageUuid}else{$null}
 $env:EDA_OWNED_PROJECT_TREE_CONTROL=if($ObserveProjectTree){'1'}else{$null}
 $env:EDA_OWNED_DIAGNOSTIC_PCB_PATH=if($DiagnosticLargePcb){$pcbDiagnostic.path}else{$null}
 $env:EDA_OWNED_DIAGNOSTIC_PCB_SHA256=if($DiagnosticLargePcb){$pcbDiagnostic.source.sha256}else{$null}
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
 $env:EDA_OWNED_SUPERVISOR_RUN_ID=if($pinMode){$null}else{$runId}
 $env:EDA_OWNED_PIN_SUPERVISOR_RUN_ID=if($pinMode){$runId}else{$null}
 $env:EDA_OWNED_ENGINE=$engine
 if($E5SaveClose){
  $writerRequest=New-E5WriterRequest $runId $inputProjectUuid $board $page $env:EDA_OWNED_SOURCE_INVENTORY_SHA256
  $env:EDA_OWNED_E5_WRITER_REQUEST=Join-EvidencePath $run 'e5-writer-request.json' -MayBeMissing
  Write-Json $env:EDA_OWNED_E5_WRITER_REQUEST $writerRequest
  $env:EDA_OWNED_E5_WRITER_REQUEST_SHA256=(Get-FileHash -LiteralPath $env:EDA_OWNED_E5_WRITER_REQUEST -Algorithm SHA256).Hash.ToLowerInvariant()
  $writerRequestBytes=(Get-Item -LiteralPath $env:EDA_OWNED_E5_WRITER_REQUEST).Length
 }
 Write-Json (Join-Path $run 'build-identity.json') ([ordered]@{adapter=$build;executable_sha256=$exeSha;engine_sha256=$engineSha;bootstrap_sha256=(Get-FileHash -LiteralPath $bootstrap).Hash.ToLowerInvariant()})
 $argv=@('--user-data-dir="'+(Join-EvidencePath $run 'userData')+'"','--crash-dumps-dir="'+(Join-EvidencePath $run 'crashDumps')+'"','--log-file="'+(Join-EvidencePath $run 'logs/chromium.log' -MayBeMissing)+'"','--no-first-run','--disable-breakpad')
 if(@(Find-RunProcesses $exe $run -BeforeLaunch).Count){throw 'Potential concurrent LCEDA process; no launch attempted'}
 $childEnv=@{
  HOME=(Join-EvidencePath $run 'home'); USERPROFILE=(Join-EvidencePath $run 'home')
  APPDATA=(Join-EvidencePath $run 'appData'); LOCALAPPDATA=(Join-EvidencePath $run 'localAppData')
 }
 $p=Start-Process -Environment $childEnv -FilePath $exe -ArgumentList $argv -WorkingDirectory $runtime -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $run 'stdout.log') -RedirectStandardError (Join-Path $run 'stderr.log')
 try {
  $launch=[ordered]@{supervisor_run_id=$runId;pid=$p.Id;exe=$exe;args=$argv;started_utc=[DateTime]::UtcNow.ToString('o');project_uuid=$env:EDA_OWNED_PROJECT_UUID;board_uuid=$board;page_uuid=$(if(!$pinMode){$page});inventory_sha256=$env:EDA_OWNED_SOURCE_INVENTORY_SHA256}
  if($pinMode){$launch.pcb_uuid=$PcbUuid}
  if($scopeControl){$launch.scope_control_board_uuid=$ScopeControlBoardUuid;$launch.scope_control_page_uuid=$ScopeControlPageUuid}
  if($CaptureEnet){$launch.archive_request_sha256=$archiveRequestSha}
  if($E5SaveClose){$launch.e5_writer_request=[ordered]@{relative_path='e5-writer-request.json';request=$writerRequest;sha256=$env:EDA_OWNED_E5_WRITER_REQUEST_SHA256;bytes=$writerRequestBytes}}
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
 try{$copyInventory=@(Inventory $inputRoot);if($E5SaveClose){Compare-Pinned $copyInventory $copyInventory;$copyState='writer-copy-enumerated'}else{Compare-Pinned $copyInventory @($audit.files)}}catch{$copyState='different-or-unverifiable';$copyIssue=$_.Exception.Message}
 $sourceComparison=[ordered]@{original=$originalState;copy=$copyState;original_error=$originalIssue;copy_error=$copyIssue;original_inventory=$originalInventory;copy_inventory=$copyInventory}
 $sourceComparison.supervisor_run_id=$runId; $sourceComparison.pid=$p.Id
 Write-Json (Join-Path $run 'external-source-comparison.json') $sourceComparison
 if($p.ExitCode -ne 0){throw ('Owned process exited nonzero: '+$p.ExitCode)}
 if($originalState -cne 'equal' -or $copyState -cne $(if($E5SaveClose){'writer-copy-enumerated'}else{'equal'})){throw 'Post-exit complete project inventory is not established'}
 $probe=Read-Json (Join-Path $run 'probe-result.json')
 if($E5TabBaseline){
  $externalChanges=Assert-E5InventoryReadback $sourceBefore $originalInventory $copyBefore $copyInventory $probe ([bool]$E5SaveClose)
  if($E5SaveClose){
   if((Get-FileHash -LiteralPath $env:EDA_OWNED_E5_WRITER_REQUEST -Algorithm SHA256).Hash.ToLowerInvariant() -cne $env:EDA_OWNED_E5_WRITER_REQUEST_SHA256){throw 'Writer launch request changed during run'}
   Assert-E5WriterRequestBinding $writerRequest (Read-Json (Join-Path $run 'launch.json')) $probe $env:EDA_OWNED_E5_WRITER_REQUEST_SHA256 $writerRequestBytes
   Write-Json (Join-Path $run 'e5-writer-external-file-comparison.json') $externalChanges
  }
 }
 if($pinMode){
  $preflight=$probe.scoped_pcb_pin_preflight; $hostReport=$probe.host_observation; $editor=$hostReport.editor
  $handshake=$editor.handshake; $payload=$handshake.payload
  if($probe.pid -ne $p.Id -or $probe.pin_supervisor_run_id -cne $runId -or $probe.mode -cne 'pcb-pin-selection' -or $probe.engine_sha256 -cne $engineSha -or
     $probe.status -cne 'probe-operations-returned' -or $probe.host_started -ne $true -or $probe.design_write -cne 'not-run' -or $probe.project_bytes_unchanged -ne $true -or
     $hostReport.active_before -ne $true -or $hostReport.reused -ne $false -or $hostReport.active_after_dispose -ne $false -or $editor.window_destroyed -ne $true -or
     $preflight.inventory_sha256 -cne $env:EDA_OWNED_SOURCE_INVENTORY_SHA256 -or $preflight.selected.manifest_board_uuid -cne $board -or
     $preflight.selected.pcb_uuid -cne $PcbUuid -or $preflight.selected.path -cne $pcbBinding[0].path -or $preflight.selected.sha256 -cne $pcbBinding[0].observation.source.sha256 -or
     $handshake.ack.ok -ne $true -or $handshake.frame.reply.ok -ne $true -or $handshake.frame.sessionId -cne $editor.session_id -or
     $payload.schema_version -ne 2 -or $payload.kind -cne 'scoped-pcb-pin-selection-observation' -or $payload.project_uuid -cne $env:EDA_OWNED_PROJECT_UUID -or $payload.board_uuid -cne $PcbUuid -or
     $payload.engineering_verified -ne $false -or @($payload.observations).Count -ne $pinInput.cases.Count){
   throw 'Host did not establish scoped PCB pin-selection observation'
  }
  Compare-Pinned @($preflight.inventory) @($audit.files)
  Compare-Pinned @($probe.project_files.before) @($audit.files)
  Compare-Pinned @($probe.project_files.after) @($audit.files)
  Write-Json (Join-Path $run 'supervisor-result.json') ([ordered]@{status='scoped-pcb-pin-selection-observed';pid=$p.Id;process_exit_code=$p.ExitCode;supervisor_run_id=$runId;project_bytes_unchanged=$true;engineering_verified=$false;pin_pad_authority='unknown'})
  return
 }
 $preflight=$probe.scoped_page_preflight; $hostReport=$probe.host_observation; $editor=$hostReport.editor
 $handshake=$editor.handshake; $payload=$handshake.payload
 if($probe.pid -ne $p.Id -or $probe.mode -cne $(if($ArchiveOnly){'project-export'}elseif($E5SaveClose){'e5-writer'}elseif($E5TabBaseline){'e5-tab-readonly'}else{'page-readonly'}) -or $probe.engine_sha256 -cne $engineSha -or
  $probe.status -cne 'probe-operations-returned' -or $probe.host_started -ne $true -or $probe.design_write -cne $(if($E5SaveClose){'save-close-host-candidate'}else{'not-run'}) -or (!$E5SaveClose -and $probe.project_bytes_unchanged -ne $true) -or
  $hostReport.active_before -ne $true -or $hostReport.reused -ne $false -or $hostReport.active_after_dispose -ne $false -or $editor.window_destroyed -ne $true -or
  $preflight.kind -cne $preflightKind -or $preflight.inventory_sha256 -cne $env:EDA_OWNED_SOURCE_INVENTORY_SHA256 -or $preflight.selected.board_uuid -cne $board -or
  $preflight.selected.page_uuid -cne $page -or $preflight.selected.path -cne $selected[0].path -or $preflight.selected.sha256 -cne $selected[0].observation.source.sha256 -or
  $handshake.ack.ok -ne $true -or $handshake.frame.reply.ok -ne $true -or $handshake.frame.sessionId -cne $editor.session_id) {throw 'Host receipt does not establish scoped page context'}
 Compare-Pinned @($preflight.inventory) @($audit.files)
 Compare-Pinned @($probe.project_files.before) @($audit.files)
 if(!$E5SaveClose){Compare-Pinned @($probe.project_files.after) @($audit.files)}
 if($E5TabBaseline){
  $baseline=$editor.e5_tab_baseline
  $invocation=$baseline.invocation
  $census=$baseline.census
  if($payload.scope -cne 'archive-context-only' -or $payload.after.uuid -cne $page -or $payload.after.parentProjectUuid -cne $inputProjectUuid -or $probe.mode -cne $(if($E5SaveClose){'e5-writer'}else{'e5-tab-readonly'}) -or $probe.supervisor_run_id -cne $runId -or
     $baseline.window_id -ne $editor.window_id -or $baseline.renderer_id -ne $editor.renderer_id -or
     $invocation.frame.sessionId -cne $editor.session_id -or $invocation.frame.invocationId -ceq $handshake.frame.invocationId -or
     !$invocation.frame.invocationId -or $invocation.ack.invocationId -cne $invocation.frame.invocationId -or
     $invocation.ack.accepted -ne $true -or $invocation.design_write -cne 'not-run' -or
     $census.tab_id -cne $payload.after.tabId -or $census.state -cne 'present' -or
     $census.evidence_trust -cne 'host-sample-candidate' -or $census.evidence_id -cnotmatch '\A[0-9a-f]{64}\z'){
   throw 'E5 tab baseline is missing or does not match the scoped page run'
  }
  if($E5SaveClose){
   $writer=$editor.e5_writer
   $after=$editor.e5_tab_after_close
   $observed=$after.invocation
   $ids=@($handshake.frame.invocationId,$invocation.frame.invocationId,$writer.frame.invocationId,$observed.frame.invocationId)
   if(@($ids | Where-Object {$_} | Sort-Object -Unique).Count -ne 4 -or
      $writer.scope -cne 'e5-writer-invocation' -or $writer.frame.sessionId -cne $editor.session_id -or
      $writer.ack.invocationId -cne $writer.frame.invocationId -or $writer.payload.writer.save -ne $true -or $writer.payload.writer.close -ne $true -or $writer.payload.writer.persist.ok -ne $true -or
      $after.renderer_id -ne $editor.renderer_id -or $after.window_id -ne $editor.window_id -or
      $observed.frame.sessionId -cne $editor.session_id -or $observed.ack.invocationId -cne $observed.frame.invocationId -or
      $after.census.tab_id -cne $census.tab_id -or $after.census.state -cne 'absent'){
    throw 'E5 save-close result lacks a separate matched tab query'
   }
   # Recompute the post-exit saved tree through the same producer used by the
   # native coordinator. Launch inventory A remains distinct from saved B.
   $finalProducer=Join-EvidencePath $buildRoot 'e5-writer-final-inventory.js'
   $finalResult=& node --input-type=module -e 'import {pathToFileURL} from "node:url";const m=await import(pathToFileURL(process.argv[1]).href);const r=await m.writeE5WriterFinalInventory(process.argv[2]);console.log(JSON.stringify({inventory_sha256:r.receipt.inventory_sha256,receipt_path:r.receipt_path}));' $finalProducer $run
   if($LASTEXITCODE -ne 0){throw 'Post-exit writer final inventory observation failed; do not replay'}
   $finalObserved=$finalResult | ConvertFrom-Json -AsHashtable
   Write-Json (Join-Path $run 'supervisor-result.json') ([ordered]@{
    status='e5-save-close-host-candidate';pid=$p.Id;supervisor_run_id=$runId;project_bytes_unchanged=$externalChanges.unchanged
    file_changes=$externalChanges;writer_request_sha256=$env:EDA_OWNED_E5_WRITER_REQUEST_SHA256
    writer_final_inventory='final-project-inventory.json';writer_final_inventory_root_sha256=$finalObserved.inventory_sha256
    process_tree_exit='external-observation-required';snapshot_seal='not-run';fresh_process_verified=$false
    before_evidence_id=$census.evidence_id;after_evidence_id=$after.census.evidence_id;engineering_verified=$false
   })
   return
  }
  Write-Json (Join-Path $run 'supervisor-result.json') ([ordered]@{
   status='e5-tab-baseline-candidate';pid=$p.Id;supervisor_run_id=$runId;project_bytes_unchanged=$true;
   evidence_id=$census.evidence_id;engineering_verified=$false
  })
  return
 }
 if($ArchiveOnly){
  $archive=$payload.project_export; $file=$archive.file
  if($probe.supervisor_run_id -cne $runId -or $probe.owned_host_session_id -isnot [string] -or !$probe.owned_host_session_id -or
     $handshake.scope -cne 'read-only-handshake' -or $handshake.design_write -cne 'not-run' -or
     $handshake.ack.accepted -ne $true -or !$handshake.frame.invocationId -or $handshake.ack.invocationId -cne $handshake.frame.invocationId -or
     $payload.scope -cne 'archive-context-only' -or $payload.netlist_scope -cne 'not-run' -or
     $payload.after.uuid -cne $page -or $payload.after.parentProjectUuid -cne $env:EDA_OWNED_PROJECT_UUID -or
     $archive.status -cne 'project-archive-exported-unverified' -or $archive.engineering_verified -ne $false -or
     $archive.design_write -cne 'not-run' -or $archive.before.tabId -cne $payload.after.tabId -or
     $file.size -lt 1 -or $file.size -gt $archiveRequest.maxBytes -or $file.sha256 -cnotmatch '\A[0-9a-f]{64}\z'){throw 'Scoped archive receipt is missing or mismatched'}
  $bytes=[Convert]::FromBase64String($file.base64)
  if($bytes.Length -ne $file.size -or [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant() -cne $file.sha256){throw 'Scoped archive digest mismatch'}
  $receipt=[ordered]@{status='scoped-project-archive-observed';pid=$p.Id;process_exit_code=$p.ExitCode;supervisor_run_id=$runId;session_id=$editor.session_id;invocation_id=$handshake.frame.invocationId;inventory_sha256=$preflight.inventory_sha256;archive_sha256=$file.sha256;archive_bytes=$file.size;project_bytes_unchanged=$true;revision_authority='unknown';engineering_verified=$false}
  if($CapturePageSource){
   $source=$archive.page_source
   if(!$source -or $source.size -lt 1 -or $source.size -gt 524288 -or $source.sha256 -cnotmatch '\A[0-9a-f]{64}\z' -or $source.base64 -isnot [string] -or $source.base64.Length -gt 699052){throw 'Scoped page source receipt is missing or mismatched'}
   $sourceBytes=[Convert]::FromBase64String($source.base64)
   if($sourceBytes.Length -ne $source.size -or [Convert]::ToBase64String($sourceBytes) -cne $source.base64 -or
      [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($sourceBytes)).ToLowerInvariant() -cne $source.sha256){throw 'Scoped page source digest mismatch'}
   $receipt.status='scoped-project-archive-and-page-source-observed'
   $receipt.page_source_sha256=$source.sha256
   $receipt.page_source_bytes=$source.size
   $receipt.page_uuid=$page
   $receipt.board_uuid=$board
   $receipt.source_page_file_sha256=$preflight.selected.sha256
  }elseif($archive.Contains('page_source')){throw 'Unexpected page source in archive receipt'}
  if($CaptureEnet){
   if(($editor.renderer_id -isnot [int] -and $editor.renderer_id -isnot [long]) -or $editor.renderer_id -lt 1 -or
      $editor.session_id -isnot [string] -or [string]::IsNullOrWhiteSpace($editor.session_id) -or
      $handshake.frame.invocationId -isnot [string] -or [string]::IsNullOrWhiteSpace($handshake.frame.invocationId) -or
      $payload.project.uuid -cne $env:EDA_OWNED_PROJECT_UUID -or $payload.board_uuid -cne $board){throw 'Scoped archive ENET host context is missing or mismatched'}
   $net=$archive.enet
   if(!$net -or ($net.size -isnot [int] -and $net.size -isnot [long]) -or $net.size -lt 1 -or $net.size -gt 1048576 -or
      $net.sha256 -cnotmatch '\A[0-9a-f]{64}\z' -or $net.base64 -isnot [string] -or $net.base64.Length -gt 1398104 -or
      $net.project_uuid -cne $env:EDA_OWNED_PROJECT_UUID -or $net.context_page_uuid -cne $page -or
      $net.context_tab_id -cne $archive.before.tabId -or $net.page_scope -cne 'unknown' -or $net.revision_authority -cne 'unknown' -or
      ($net.component_count -isnot [int] -and $net.component_count -isnot [long]) -or $net.component_count -lt 0){throw 'Scoped archive ENET receipt is missing or mismatched'}
   $enetBytes=[Convert]::FromBase64String($net.base64)
   if($enetBytes.Length -ne $net.size -or [Convert]::ToBase64String($enetBytes) -cne $net.base64 -or
      [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($enetBytes)).ToLowerInvariant() -cne $net.sha256){throw 'Scoped archive ENET digest mismatch'}
   $enetText=[Text.UTF8Encoding]::new($false,$true).GetString($enetBytes)
   try{$enetJson=$enetText | ConvertFrom-Json -AsHashtable}catch{throw 'Invalid scoped archive ENET JSON'}
   if($enetJson -isnot [Collections.IDictionary] -or $enetJson.projectId -cne $net.project_uuid -or
      $enetJson.components -isnot [Collections.IDictionary] -or $enetJson.components.Count -ne $net.component_count){throw 'Scoped archive ENET envelope or count mismatch'}
   $receipt.status='scoped-project-archive-and-enet-observed'
   $receipt.project_uuid=$net.project_uuid
   $receipt.page_uuid=$page
   $receipt.board_uuid=$board
   $receipt.schematic_uuid=$preflight.selected.schematic_uuid
   $receipt.source_page_file_sha256=$preflight.selected.sha256
   $receipt.enet_context_tab_id=$net.context_tab_id
   $receipt.enet_bytes=$net.size
   $receipt.enet_sha256=$net.sha256
   $receipt.enet_component_count=$net.component_count
   $receipt.enet_page_scope='unknown'
   $receipt.archive_scope='project-export'
   $receipt.renderer_id=$editor.renderer_id
   $receipt.owned_host_session_id=$probe.owned_host_session_id
   $receipt.engine_sha256=$engineSha
   $receipt.enet_byte_encoding='utf-8-of-host-returned-string'
   $receipt.atomic_snapshot=$false
  }elseif($archive.Contains('enet')){throw 'Unexpected ENET in archive receipt'}
  $out=[IO.File]::Open((Join-EvidencePath $run 'project-archive.epro2' -MayBeMissing),[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
  try{$out.Write($bytes)}finally{$out.Dispose()}
  if($CapturePageSource){
   $out=[IO.File]::Open((Join-EvidencePath $run 'active-page-source.txt' -MayBeMissing),[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
   try{$out.Write($sourceBytes)}finally{$out.Dispose()}
  }
  if($CaptureEnet){
   $enetPath=Join-EvidencePath $run 'project-netlist.enet' -MayBeMissing
   $out=[IO.File]::Open($enetPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
   try{$out.Write($enetBytes)}finally{$out.Dispose()}
   $artifacts=@(@{name='project-archive.epro2';size=$file.size;sha256=$file.sha256},@{name='project-netlist.enet';size=$net.size;sha256=$net.sha256})
   if($CapturePageSource){$artifacts+=@{name='active-page-source.txt';size=$receipt.page_source_bytes;sha256=$receipt.page_source_sha256}}
   foreach($artifact in $artifacts){
    $written=Get-Item -LiteralPath (Join-EvidencePath $run $artifact.name)
    if($written.Length -ne $artifact.size -or (Get-FileHash -LiteralPath $written.FullName -Algorithm SHA256).Hash.ToLowerInvariant() -cne $artifact.sha256){throw ('Persisted paired artifact digest mismatch: '+$artifact.name)}
   }
  }
  Write-Json (Join-Path $run 'supervisor-result.json') $receipt
  return
 }
 if($scopeControl){
  $secondPreflight=$probe.scoped_context_second_preflight
  if($probe.supervisor_run_id -cne $runId -or $probe.Contains('host_export_observation') -or
     $secondPreflight.kind -cne $preflightKind -or $secondPreflight.inventory_sha256 -cne $preflight.inventory_sha256 -or
     $secondPreflight.selected.board_uuid -cne $ScopeControlBoardUuid -or $secondPreflight.selected.page_uuid -cne $ScopeControlPageUuid -or
     $secondPreflight.selected.path -cne $listedSecond[0].path -or $secondPreflight.selected.sha256 -cne $listedSecond[0].sha256 -or
     $secondPreflight.selected.schematic_uuid -cne $second[0].parent -or $preflight.selected.schematic_uuid -cne $selected[0].parent -or
     $handshake.scope -cne 'read-only-handshake' -or $handshake.design_write -cne 'not-run' -or
     $handshake.ack.accepted -ne $true -or $editor.session_id -isnot [string] -or [string]::IsNullOrWhiteSpace($editor.session_id) -or
     $handshake.frame.invocationId -isnot [string] -or [string]::IsNullOrWhiteSpace($handshake.frame.invocationId) -or
     $handshake.ack.invocationId -cne $handshake.frame.invocationId -or
     $payload.schema_version -ne 1 -or $payload.scope -cne 'enet-context-sequence-only' -or
     $payload.project_uuid -cne $env:EDA_OWNED_PROJECT_UUID -or $payload.design_write -cne 'not-run' -or
     $payload.engineering_verified -isnot [bool] -or $payload.engineering_verified -or
     $payload.enet_page_scope -cne 'unknown' -or $payload.revision_authority -cne 'unknown' -or
     $payload.board_changed -isnot [bool] -or $payload.board_changed -ne ($BoardUuid -cne $ScopeControlBoardUuid) -or
     $payload.observations -isnot [array] -or $payload.observations.Count -ne 3){
   throw 'Host receipt does not establish same-session ENET context sequence'
  }
  Compare-Pinned @($secondPreflight.inventory) @($audit.files)
  if($DiagnosticLargePcb){
   foreach($diagnostic in @($preflight.diagnostic_pcb,$secondPreflight.diagnostic_pcb)){
    if($diagnostic.kind -cne $pcbDiagnostic.kind -or $diagnostic.pcb_semantics -cne 'not-run' -or
       $diagnostic.board -cne $pcbDiagnostic.board -or $diagnostic.path -cne $pcbDiagnostic.path -or
       $diagnostic.uuid -cne $pcbDiagnostic.uuid -or $diagnostic.title -cne $pcbDiagnostic.title -or
       $diagnostic.source.bytes -ne $pcbDiagnostic.source.bytes -or $diagnostic.source.sha256 -cne $pcbDiagnostic.source.sha256){
     throw 'Host diagnostic PCB identity differs from pinned source'
    }
   }
   if(Test-Path -LiteralPath (Join-EvidencePath $run 'host-readback.enet' -MayBeMissing)){
    throw 'Diagnostic unexpectedly produced a formal export observation'
   }
  }
  $expect=@($preflight.selected,$secondPreflight.selected,$preflight.selected)
  $samples=@(for($i=0;$i -lt 3;$i++){
   $sample=$payload.observations[$i]; $expected=$expect[$i]
   if($sample.scope -cne 'enet-context-control-only' -or $sample.design_write -cne 'not-run' -or
      $sample.engineering_verified -isnot [bool] -or $sample.engineering_verified -or
      $sample.canvas_consistency -cne 'settled' -or
      $sample.enet_page_scope -cne 'unknown' -or $sample.revision_authority -cne 'unknown' -or
      $sample.project_uuid -cne $payload.project_uuid -or $sample.board_uuid -cne $expected.board_uuid -or
      $sample.schematic_uuid -cne $expected.schematic_uuid -or $sample.page_uuid -cne $expected.page_uuid -or
      $sample.tab_id -isnot [string] -or [string]::IsNullOrWhiteSpace($sample.tab_id) -or
      $sample.board_identity -cnotin @('host-board-uuid','manifest-bound-host-board-uuid-unavailable') -or
      ($sample.page_component_count -isnot [int] -and $sample.page_component_count -isnot [long]) -or $sample.page_component_count -lt 0 -or
      ($sample.enet_component_count -isnot [int] -and $sample.enet_component_count -isnot [long]) -or $sample.enet_component_count -lt 0 -or
      $sample.raw_enet -isnot [string] -or !$sample.raw_enet.Trim() -or $sample.raw_enet.Length -gt 4MB){throw 'Invalid ENET context sample'}
   try{$enet=$sample.raw_enet | ConvertFrom-Json -AsHashtable}catch{throw 'Invalid ENET context JSON'}
   if($enet -isnot [Collections.IDictionary] -or $enet.projectId -cne $payload.project_uuid -or
      $enet.components -isnot [Collections.IDictionary] -or $enet.components.Count -ne $sample.enet_component_count){throw 'ENET context envelope or count mismatch'}
   $bytes=[Text.Encoding]::UTF8.GetBytes($sample.raw_enet)
   [ordered]@{board_uuid=$sample.board_uuid;schematic_uuid=$sample.schematic_uuid;page_uuid=$sample.page_uuid;board_identity=$sample.board_identity;
    canvas_consistency=$sample.canvas_consistency;
    page_component_count=$sample.page_component_count;enet_component_count=$sample.enet_component_count;enet_utf8_bytes=$bytes.Length;
    enet_utf8_sha256=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant()}
  })
  $obs=$payload.observations
  if($obs[0].tab_id -ceq $obs[1].tab_id -or $obs[1].tab_id -ceq $obs[2].tab_id -or
     $payload.first_page_exact_enet_repeat -isnot [bool] -or $payload.first_page_exact_enet_repeat -ne [string]::Equals($obs[0].raw_enet,$obs[2].raw_enet,[StringComparison]::Ordinal) -or
     $payload.first_page_count_repeat -isnot [bool] -or $payload.first_page_count_repeat -ne ($samples[0].page_component_count -eq $samples[2].page_component_count)){
   throw 'ENET context sequence tab or repeat flags mismatch'
  }
  $sequenceResult=[ordered]@{schema_version=1;status='scoped-enet-context-sequence-observed';
   pid=$p.Id;process_exit_code=$p.ExitCode;supervisor_run_id=$runId;session_id=$editor.session_id;invocation_id=$handshake.frame.invocationId;
   project_uuid=$payload.project_uuid;inventory_sha256=$preflight.inventory_sha256;project_bytes_unchanged=$true;
   engineering_verified=$false;design_write='not-run';enet_page_scope='unknown';revision_authority='unknown';
   project_tree_control=[bool]($ObserveProjectTree -or $DiagnosticLargePcb);
   board_changed=$payload.board_changed;first_page_exact_enet_repeat=$payload.first_page_exact_enet_repeat;
   first_page_count_repeat=$payload.first_page_count_repeat;observations=$samples}
  if($DiagnosticLargePcb){$sequenceResult.diagnostic_pcb=$preflight.diagnostic_pcb}
  Write-Json (Join-Path $run 'supervisor-result.json') $sequenceResult
  return
 }
 if($payload.project.uuid -cne $env:EDA_OWNED_PROJECT_UUID -or $payload.board_uuid -cne $board -or $payload.after.uuid -cne $page -or
  $payload.scope -cne 'one-existing-page-read' -or $payload.stability -cne 'two-consecutive-samples-equal' -or $payload.atomic_snapshot -ne $false -or
  @($payload.samples).Count -ne 2 -or $payload.netlist -isnot [string] -or !$payload.netlist.Trim()){
  throw 'Host receipt does not establish scoped page readback'
 }
 if($Multiunit){
  $replay=Join-EvidencePath $buildRoot 'scoped-multiunit-replay-cli.js'
  $receipt=& node $replay (Join-EvidencePath $source $ManifestName) (Join-EvidencePath $run 'editor-observation.json') $board $page $env:EDA_OWNED_SOURCE_INVENTORY_SHA256 $env:EDA_OWNED_PROJECT_UUID $editor.session_id
  if($LASTEXITCODE -ne 0){throw 'Independent replay failed'}
  Write-Json (Join-Path $run 'independent-replay.json') (($receipt -join "`n") | ConvertFrom-Json -AsHashtable)
 }
 $postedCheck=& node (Join-EvidencePath $buildRoot 'scoped-export-supervisor-cli.js') $run $engineSha
 if($LASTEXITCODE -ne 0){throw 'Tracked scoped export verifier rejected the run'}
 $verifiedExport=($postedCheck -join "`n") | ConvertFrom-Json -AsHashtable
 if($verifiedExport.run_id -cne $runId){throw 'Scoped export verifier run identity mismatch'}
 Write-Json (Join-Path $run 'scoped-export-verification.json') $verifiedExport
 $obs=$probe.host_export_observation
 $hostExport=[ordered]@{run_id=$runId;state='blocked';receipt=$null;observation=$obs}
 Write-Json (Join-Path $run 'host-export-result.json') $hostExport
 Write-Json (Join-Path $run 'supervisor-result.json') ([ordered]@{status='scoped-readback-observed';pid=$p.Id;process_exit_code=$p.ExitCode;supervisor_run_id=$probe.supervisor_run_id;project_bytes_unchanged=$true;engineering_verified=$false;host_export=$hostExport})
} catch {
 $failure=$_
 try {Write-Json (Join-Path $run 'supervisor-failure.json') ([ordered]@{status='not-accepted';error=$failure.Exception.Message;observed_utc=[DateTime]::UtcNow.ToString('o')})} catch {Write-Warning ('Could not write supervisor failure receipt: '+$_.Exception.Message)}
 throw $failure
}
