[CmdletBinding(DefaultParameterSetName='Launch')]
param(
    [Parameter(Mandatory)][ValidatePattern('\A[a-z0-9][a-z0-9-]{0,63}\z')][string]$RunName,
    [Parameter(Mandatory,ParameterSetName='Launch')][string]$ModulePath,
    [Parameter(ParameterSetName='Launch')][switch]$PreflightOnly,
    [Parameter(ParameterSetName='Launch')][switch]$WaitForExit,
    [Parameter(ParameterSetName='Launch')][switch]$SuperviseVisibleMenu,
    [Parameter(ParameterSetName='Launch')][ValidateNotNull()][scriptblock]$OnLiveCapture,
    [Parameter(ParameterSetName='Launch')][switch]$ProbeSchematicSave,
    [Parameter(ParameterSetName='Launch')][switch]$ObserveDocumentSource,
    [Parameter(ParameterSetName='Launch')][switch]$CbbNativeDualEnet,
    [Parameter(ParameterSetName='Launch')][switch]$Ra6e2SecondPairEnet,
    [Parameter(ParameterSetName='Launch')][ValidateSet('Pcb3','Pcb2','Schematic1P1')][string]$Ra6e2SingleEnetControl,
    [Parameter(ParameterSetName='Launch')][switch]$ObserveProjectArchive,
    [Parameter(ParameterSetName='Launch')][string]$NativeImportArchive,
    [Parameter(ParameterSetName='Launch')][ValidateRange(1,600)][int]$ExitDeadlineSeconds=240,
    [Parameter(Mandatory,ParameterSetName='Postflight')][switch]$Postflight,
    [string]$SourceRoot,
    [string]$SourceInventoryPath,
    [ValidatePattern('\A[0-9a-f]{64}\z')][string]$SourceInventorySha256,
    [string]$RuntimeRoot='D:\eda agent\.runtime\github-publish-review\.runtime\lceda-4128-runtime\app'
)
$ErrorActionPreference='Stop'
if($OnLiveCapture -and ($PreflightOnly -or !$SuperviseVisibleMenu -or !$WaitForExit -or $ProbeSchematicSave)){
    throw 'Live capture callback requires a supervised run with a retained process handle'
}

function Assert-DPath([string]$Path,[switch]$MissingOK) {
    if ($Path -notmatch '^D:\\' -or [IO.Path]::GetFullPath($Path) -cne $Path) { throw 'Expected canonical absolute D: path' }
    $parts=$Path.Substring(3).Split('\',[StringSplitOptions]::RemoveEmptyEntries)
    $cursor='D:\'
    foreach($part in $parts) {
        if ($part -in '.','..' -or $part -match '[<>:"/\\|?*\x00-\x1f]|[. ]$|^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)') { throw 'Invalid path segment' }
        $cursor=Join-Path $cursor $part
        try { $attr=[IO.File]::GetAttributes($cursor) }
        catch [IO.FileNotFoundException] { if($MissingOK){continue}; throw }
        catch [IO.DirectoryNotFoundException] { if($MissingOK){continue}; throw }
        if($attr -band [IO.FileAttributes]::ReparsePoint){ throw 'Reparse point rejected' }
    }
    $Path
}
function Child([string]$Root,[string]$Relative,[switch]$MissingOK){
    if(!$Relative -or $Relative -match '\\' -or [IO.Path]::IsPathRooted($Relative)){throw 'Expected relative inventory path'}
    $parts=$Relative.Split('/')
    if($parts -contains '' -or $parts -contains '.' -or $parts -contains '..'){throw 'Invalid relative path segment'}
    $result=Assert-DPath (Join-Path $Root ($parts -join '\')) -MissingOK:$MissingOK
    if(!$result.StartsWith($Root+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Path outside selected directory'}
    $result
}
function Hash([string]$Path){ (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash.ToLowerInvariant() }
function Inventory([string]$Root){
    $queue=[Collections.Generic.Queue[string]]::new()
    $queue.Enqueue((Assert-DPath $Root))
    while($queue.Count){
        foreach($item in Get-ChildItem -Force -LiteralPath ($queue.Dequeue())){
            $path=Assert-DPath $item.FullName
            if($item.PSIsContainer){$queue.Enqueue($path);continue}
            [ordered]@{path=[IO.Path]::GetRelativePath($Root,$path).Replace('\','/');bytes=$item.Length;sha256=(Hash $path)}
        }
    }
}
function Differences([object[]]$Actual,[object[]]$Expected){
    $rows=[Collections.Generic.Dictionary[string,object]]::new([StringComparer]::Ordinal)
    foreach($row in $Actual){$rows.Add($row.path,$row)}
    foreach($row in $Expected){
        if(!$rows.ContainsKey($row.path)){[ordered]@{path=$row.path;change='missing'};continue}
        $found=$rows[$row.path]
        if($found.bytes -ne $row.bytes -or $found.sha256 -cne $row.sha256){[ordered]@{path=$row.path;change='different';before=$row;after=$found}}
        $null=$rows.Remove($row.path)
    }
    foreach($row in $rows.Values){[ordered]@{path=$row.path;change='added';after=$row}}
}
function Save-NewJson([string]$Path,$Data){
    $path=Assert-DPath $Path -MissingOK
    $encoded=[Text.UTF8Encoding]::new($false).GetBytes(($Data|ConvertTo-Json -Depth 12)+"`n")
    $file=[IO.File]::Open($path,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    try{$file.Write($encoded,0,$encoded.Length)}finally{$file.Dispose()}
}
function HostProcesses([string]$RunRoot){
    Get-CimInstance Win32_Process | Where-Object {
        $_.Name -ieq 'lceda-pro.exe' -or ($_.CommandLine -and $_.Name -ne 'pwsh.exe' -and $_.CommandLine.Contains($RunRoot,[StringComparison]::OrdinalIgnoreCase))
    }
}

$work=Assert-DPath (Split-Path -Parent $PSScriptRoot)
$rt=Child $work '.runtime'
$root=Child $rt "m41-visible-$RunName" -MissingOK
$customSource=$PSBoundParameters.ContainsKey('SourceRoot') -or $PSBoundParameters.ContainsKey('SourceInventoryPath') -or $PSBoundParameters.ContainsKey('SourceInventorySha256')
if($ProbeSchematicSave -and (!$customSource -or (!$WaitForExit -and !$PreflightOnly))){throw 'Save probe requires explicit frozen source, and a retained process handle for execution'}
if($ObserveDocumentSource -and (!$customSource -or !$SuperviseVisibleMenu -or (!$WaitForExit -and !$PreflightOnly) -or $ProbeSchematicSave -or $NativeImportArchive)){throw 'Document source observation requires a supervised readback of an explicit frozen source'}
if($ObserveProjectArchive -and (!$customSource -or !$SuperviseVisibleMenu -or (!$WaitForExit -and !$PreflightOnly) -or $ProbeSchematicSave -or $NativeImportArchive)){throw 'Project archive observation requires a supervised readback of an explicit frozen source'}
if($Ra6e2SecondPairEnet -and $Ra6e2SingleEnetControl){throw 'RA6E2 pair and single ENET controls cannot share a run'}
$fixedRa6e2Enet=$Ra6e2SecondPairEnet -or $Ra6e2SingleEnetControl
if($fixedRa6e2Enet -and (!$customSource -or !$SuperviseVisibleMenu -or (!$WaitForExit -and !$PreflightOnly) -or $ProbeSchematicSave -or $NativeImportArchive -or $ObserveDocumentSource -or $ObserveProjectArchive -or $OnLiveCapture)){throw 'RA6E2 ENET requires a supervised, unmodified frozen source read'}
if($CbbNativeDualEnet -and (!$customSource -or !$SuperviseVisibleMenu -or (!$WaitForExit -and !$PreflightOnly) -or $ProbeSchematicSave -or $NativeImportArchive -or $ObserveDocumentSource -or $ObserveProjectArchive -or $OnLiveCapture -or $fixedRa6e2Enet)){throw 'CBB ENET requires a supervised, unmodified frozen source read'}
$archive=$null
$archiveSha='d3dc836fdb585a963efe07d1c1a6900b576c991f1b80ee1d70c4eb7685c7771e'
$archiveBytes=531586
$importName='OpenBattery-M41-Lineage-Typed'
if($NativeImportArchive){
    if($ProbeSchematicSave -or (!$WaitForExit -and !$PreflightOnly)){throw 'Native import requires a retained process handle and its own operation'}
    $archive=Assert-DPath $NativeImportArchive
    $observedArchiveBytes=(Get-Item -LiteralPath $archive).Length
    if([IO.Path]::GetExtension($archive) -cne '.epro2' -or $observedArchiveBytes -notin 531586,238916){throw 'Unexpected native import archive bytes'}
    $observedArchiveSha=Hash $archive
    if($observedArchiveSha -ceq '51b6a2fc4533d9d604df56c1581156d91c8409fb376893eb79b4f5b26f202631'){
        if(!$SuperviseVisibleMenu){throw 'Active archive reopen requires supervised import'}
        $archiveSha='51b6a2fc4533d9d604df56c1581156d91c8409fb376893eb79b4f5b26f202631'
        $archiveBytes=238916
        $importName='OpenBattery-M41-Archive-Reopen'
    }
    if($observedArchiveBytes -ne $archiveBytes -or $observedArchiveSha -cne $archiveSha){throw 'Unexpected native import archive bytes'}
}
if($customSource){
    if(!$SourceRoot -or !$SourceInventoryPath -or !$SourceInventorySha256){throw 'An explicit source requires SourceRoot, SourceInventoryPath, and SourceInventorySha256'}
    $source=Assert-DPath $SourceRoot
    $receipt=Assert-DPath $SourceInventoryPath
    if(!(Test-Path -LiteralPath $source -PathType Container) -or !(Test-Path -LiteralPath $receipt -PathType Leaf)){throw 'Expected a source directory and an inventory receipt file'}
    if($source.TrimEnd('\') -ieq 'D:' -or $source.EndsWith('\') -or $root.Equals($source,[StringComparison]::OrdinalIgnoreCase) -or
       $root.StartsWith($source+'\',[StringComparison]::OrdinalIgnoreCase) -or $source.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase) -or
       $receipt.StartsWith($source+'\',[StringComparison]::OrdinalIgnoreCase) -or $receipt.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Source, inventory receipt and run directory must be separate'}
}else{
    $source=Child $rt 'scoped-host-m41-openbattery-hub-schematic-20261220/input/project'
    $receipt=Child $rt 'm41-openbattery-visible-export-20261220-123119/source-inventory.json'
    $SourceInventorySha256='6a585e52363594d66b5568f4c8203d42a3101fb9f9164081027705b9dc68f4d3'
}
# Parse the exact bytes whose digest was checked, so a replaced receipt cannot change the copy inputs.
$receiptBytes=[IO.File]::ReadAllBytes($receipt)
$receiptSha=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($receiptBytes)).ToLowerInvariant()
if($receiptSha -cne $SourceInventorySha256){throw 'Frozen inventory receipt changed'}
$pin=[Text.UTF8Encoding]::new($false,$true).GetString($receiptBytes).TrimStart([char]0xfeff) | ConvertFrom-Json -AsHashtable
if($fixedRa6e2Enet){
    $expectedReceiptSha=if($Ra6e2SingleEnetControl -ceq 'Pcb2'){'dfbdd2a054876f73c38665b4a334b95dbb23a98572823a18002b268f7f31e97a'}else{'c700431060ee41967a680f24c7bcde6912cf1292e12ea127261e97f1151a2bbb'}
    $expectedRevision=if($Ra6e2SingleEnetControl -ceq 'Pcb2'){'d3e28d2767293e7309f7768d3ac3e7eaf61640752782f1fb8b6f73d2eee3f39a'}else{'6afb7258e8e46bd636240e8113a48a883f9488f8'}
    $expectedFileCount=if($Ra6e2SingleEnetControl -ceq 'Pcb2'){15}else{21}
    if($receiptSha -cne $expectedReceiptSha -or $pin.revision -cne $expectedRevision -or $pin.files -isnot [array] -or $pin.files.Count -ne $expectedFileCount){throw 'Incorrect fixed RA6E2 acquisition receipt'}
    $pin.files=@($pin.files | ForEach-Object {[ordered]@{path=$_.path;bytes=$_.bytes;sha256=$_.sha256}})
    $pin.revision_kind='pinned-local-acquisition-receipt'
}
$expected=@($pin.files)
if(!$customSource -and ($expected.Count -ne 5 -or $pin.revision_kind -cne 'local-acquisition-checkpoint-not-upstream')){throw 'Unexpected acquisition inventory'}
if($customSource -and ($pin.files -isnot [array] -or $pin.revision -isnot [string] -or !$pin.revision.Trim() -or $pin.revision_kind -isnot [string] -or !$pin.revision_kind.Trim())){throw 'Invalid explicit acquisition inventory'}
$seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
foreach($entry in $expected){
    if($entry -isnot [Collections.IDictionary] -or $entry.Count -ne 3 -or $entry.path -isnot [string] -or
       ($entry.bytes -isnot [int] -and $entry.bytes -isnot [long]) -or $entry.bytes -lt 0 -or
       $entry.sha256 -isnot [string] -or $entry.sha256 -cnotmatch '\A[0-9a-f]{64}\z' -or !$seen.Add($entry.path)){throw 'Invalid or duplicate inventory entry'}
    if(!(Test-Path -LiteralPath (Child $source $entry.path) -PathType Leaf)){throw 'Inventory entry is not a source file'}
}
$manifests=@($expected | Where-Object {$_.path -notmatch '/' -and $_.path -cmatch '\.eprj3$'})
if($manifests.Count -ne 1 -or $manifests[0].bytes -le 0){throw 'Expected one nonempty root EPRJ3 manifest'}
$manifestRelative=$manifests[0].path
if($CbbNativeDualEnet){
    $cbbRevision='5f2d59205d1f87af962ac1653987cd71c6e6d3fbd528b66d00649334f269e8e3'
    if($receiptSha -cne 'e2b81d1e884a16425d776c448691f08d55b58c657a50d7cb6b0828dcdf1fdf52' -or
        $pin.revision -cne $cbbRevision -or $expected.Count -ne 5 -or $manifests[0].sha256 -cne $cbbRevision -or
        $manifestRelative -cne 'RA6E2-M41-PCB2-Reuse.eprj3'){throw 'Incorrect frozen CBB source receipt or manifest'}
}
$expectedManifestName=if($Ra6e2SingleEnetControl -ceq 'Pcb2'){'RA6E2-UI-Reopen.eprj3'}else{'RA6E2.eprj3'}
if($fixedRa6e2Enet -and $manifestRelative -cne $expectedManifestName){throw 'Incorrect fixed RA6E2 manifest name'}
if($customSource -and (!(($expected | Where-Object {$_.bytes -gt 0 -and $_.path -cmatch '\Asch/.+\.esch2$'})) -or
    !(($expected | Where-Object {$_.bytes -gt 0 -and $_.path -cmatch '\Apcb/.+\.epcb2$'})))){throw 'Expected nonempty sibling schematic and PCB source files'}
function Save-Postflight($launch,$ExitCode,[string]$Origin){
    $after=@(Inventory $source)
    $copied=@(Inventory (Child $root 'input/project'))
    $originalDelta=@(Differences $after $expected)
    $copyDelta=@(Differences $copied $expected)
    $result=[ordered]@{run_id=$launch.run_id;pid=$launch.pid;observed_utc=[DateTime]::UtcNow.ToString('o');process_absent=$true;exit_code=$ExitCode;exit_evidence_origin=$Origin;original_unchanged=($originalDelta.Count -eq 0);copy_unchanged=($copyDelta.Count -eq 0);original_difference=$originalDelta;copy_difference=$copyDelta;original_inventory=$after;copy_inventory=$copied}
    Save-NewJson (Join-Path $root 'postflight-inventory.json') $result
    return $result
}
if($Postflight){
    $launch=Get-Content -Raw -LiteralPath (Child $root 'launch.json') | ConvertFrom-Json -AsHashtable
    if($launch.inventory_receipt_sha256 -cne $receiptSha -or $launch.run_root -cne $root -or $launch.pid -isnot [long] -and $launch.pid -isnot [int] -or $launch.pid -le 0){throw 'Invalid launch record'}
    if(($customSource -or $launch.source_root) -and ($launch.source_root -cne $source -or $launch.source_manifest_relative -cne $manifestRelative -or $launch.source_inventory_path -cne $receipt)){throw 'Postflight source binding differs from the launch record'}
    if((Get-Process -Id $launch.pid -ErrorAction SilentlyContinue) -or @(HostProcesses $root).Count){throw 'Host exit is not confirmed; retain the run without replay'}
    return Save-Postflight $launch $null 'process-census-only'
}
if(Test-Path -LiteralPath $root){throw 'Run directory already exists; use a new run name'}
$before=@(Inventory $source)
if(@(Differences $before $expected).Count){throw 'Frozen source does not match the acquisition inventory'}
$runtime=Assert-DPath $RuntimeRoot
$exe=Child $runtime 'lceda-pro.exe'
$engine=Child $runtime 'resources/jlceda-host-engine/app.js'
$bootstrap=Child $runtime 'resources/app/probe-built.cjs'
$manifest=Child $runtime 'resources/app/package.json'
$guard=Child $work 'adapters/jlceda/build/owned-host-probe.cjs'
$module=Assert-DPath $ModulePath
if([IO.Path]::GetExtension($module) -cne '.cjs' -or !(Test-Path -LiteralPath $module -PathType Leaf)){throw 'Expected an existing reviewed .cjs module'}
$exeSha=Hash $exe
$engineSha=Hash $engine
$bootstrapSha=Hash $bootstrap
$packageSha=Hash $manifest
if($exeSha -cne '2093e35d77eab5b10e05f507fc5822de8893c30f8457a22c81793afbf068a3e5' -or
   $engineSha -cne '65b073139c6deddaf531a0d755f756dc3fe205df4abde7a069fa15ec99aaaa57' -or
   $bootstrapSha -cne '3eba6bcaa088c665133ec159d9225f5f974b411c3fed4d40c6974079cafdb034' -or
   $packageSha -cne '4f9cbf9773d1918ecf5e4fe4f53dbaafe015bcbde37ba97352bc6e195758f7a0' -or
   (Test-Path -LiteralPath (Child $runtime 'resources/app.asar' -MissingOK))){throw 'Runtime package identity mismatch'}
$moduleSha=Hash $module
$guardSha=Hash $guard
if(@(HostProcesses $root).Count){throw 'Potential concurrent LCEDA process; no launch attempted'}
if(!(Get-Command Start-Process).Parameters.ContainsKey('Environment')){throw 'PowerShell 7.4 or newer is required'}
$operation=if($archive){'native-import-save'}elseif($ProbeSchematicSave){'schematic-save-probe'}elseif($CbbNativeDualEnet){'cbb-native-dual-enet'}elseif($Ra6e2SecondPairEnet){'ra6e2-second-pair-enet'}elseif($Ra6e2SingleEnetControl -eq 'Pcb3'){'ra6e2-single-pcb3-enet'}elseif($Ra6e2SingleEnetControl -eq 'Pcb2'){'ra6e2-single-pcb2-enet'}elseif($Ra6e2SingleEnetControl -eq 'Schematic1P1'){'ra6e2-single-schematic1-p1-enet'}else{'readback'}
if($SuperviseVisibleMenu){
    if($ProbeSchematicSave -or (!$customSource -and !$archive) -or (!$WaitForExit -and !$PreflightOnly)){throw 'Supervised menu requires a pinned import or reopen and a retained host process'}
    if($module -cne (Child $work 'adapters/jlceda/build/owned-visible-m41.cjs')){throw 'Supervised menu requires the worktree visible adapter build'}
    if(!($env:TEMP -and $env:TMP) -or (Assert-DPath $env:TEMP) -cne (Child $rt 'tmp') -or (Assert-DPath $env:TMP) -cne (Child $rt 'tmp')){throw 'Load this worktree project environment in the calling PowerShell'}
    . (Child $work 'scripts/m41-live-host-events.ps1')
    . (Child $work 'scripts/m41-visible-menu-driver.ps1')
    if($CbbNativeDualEnet){ . (Child $work 'scripts/m41-cbb-native-enet-save.ps1') }
}
if($PreflightOnly){return [ordered]@{state='preflight-only';operation=$operation;run_root=$root;frozen_files=$expected.Count;source_manifest_relative=$manifestRelative;inventory_receipt_sha256=$receiptSha;engine_sha256=$engineSha;executable_sha256=$exeSha;module_sha256=$moduleSha}}

# CreateNew semantics: a racing or previous run must never share this root.
$null=New-Item -Path $root -ItemType Directory
foreach($name in 'home','home/Desktop','documents','appData','localAppData','userData','sessionData','temp','desktop','downloads','music','pictures','videos','recent','logs','crashDumps','input','input/project'){
    $null=New-Item -Path (Child $root $name -MissingOK) -ItemType Directory
}
$inputRoot=Child $root 'input/project'
foreach($entry in $expected){
    $from=Child $source $entry.path
    $to=Child $inputRoot $entry.path -MissingOK
    $null=New-Item -Path ([IO.Path]::GetDirectoryName($to)) -ItemType Directory -Force
    [IO.File]::Copy($from,(Assert-DPath $to -MissingOK),$false)
}
if($archive){
    $stagedArchive=Child $root 'input/native-source.epro2' -MissingOK
    [IO.File]::Copy($archive,$stagedArchive,$false)
    if((Hash $stagedArchive) -cne $archiveSha){throw 'Staged import archive differs from the pinned input'}
}
$copy=@(Inventory $inputRoot)
if(@(Differences $copy $expected).Count){throw 'Copied input does not match frozen inventory'}
if(@(Differences @(Inventory $source) $expected).Count){throw 'Source changed during copy'}
Save-NewJson (Join-Path $root 'preflight-inventory.json') ([ordered]@{revision=$pin.revision;revision_kind=$pin.revision_kind;inventory_receipt_sha256=$receiptSha;original=$before;copy=$copy})
$runId=[guid]::NewGuid().ToString('D')
$projectUuid=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($inputRoot))).ToLowerInvariant()
$childEnv=@{
    HOME=(Child $root 'home');USERPROFILE=(Child $root 'home');HOMEDRIVE='D:';HOMEPATH=(Child $root 'home').Substring(2)
    APPDATA=(Child $root 'appData');LOCALAPPDATA=(Child $root 'localAppData')
    TEMP=(Child $root 'temp');TMP=(Child $root 'temp');TMPDIR=(Child $root 'temp');PSModuleAnalysisCachePath=(Child $root 'temp/ps-module-analysis' -MissingOK)
    EDA_OWNED_PROBE_MODULE=$module;EDA_VIEW_ROOT=$root;EDA_VIEW_ENGINE=$engine;EDA_VIEW_GUARD=$guard
    EDA_VIEW_OPERATION=$operation;EDA_VIEW_RUN_ID=$runId;EDA_VIEW_PROJECT_UUID=$projectUuid;EDA_VIEW_MANIFEST_NAME=$manifestRelative;EDA_VIEW_MANIFEST_SHA256=$manifests[0].sha256;NODE_OPTIONS=$null;ELECTRON_RUN_AS_NODE=$null
}
if($archive){$childEnv.EDA_VIEW_IMPORT_NAME=$importName}
$childEnv.EDA_VIEW_DOCUMENT_SOURCE=if($ObserveDocumentSource){'1'}else{$null}
$childEnv.EDA_VIEW_PROJECT_ARCHIVE=if($ObserveProjectArchive){'1'}else{$null}
$argv=@('--user-data-dir="'+(Child $root 'userData')+'"','--crash-dumps-dir="'+(Child $root 'crashDumps')+'"',
    '--log-file="'+(Child $root 'logs/chromium.log' -MissingOK)+'"','--no-first-run','--disable-breakpad')
if(@(HostProcesses $root).Count){throw 'Potential concurrent LCEDA process; no launch attempted'}
if((Hash $module) -cne $moduleSha -or (Hash $guard) -cne $guardSha){throw 'Reviewed adapter changed during setup'}
$pipe=$null;$live=$null;$p=$null
try {
if($SuperviseVisibleMenu){
    $pipe=New-M41LivePipe $runId
    $connection=$pipe.WaitForConnectionAsync()
    $childEnv.EDA_VIEW_LIVE_EVENTS='1'
}else{$childEnv.EDA_VIEW_LIVE_EVENTS=$null}
$p=Start-Process -Environment $childEnv -FilePath $exe -ArgumentList $argv -WorkingDirectory $runtime -WindowStyle Normal -PassThru `
    -RedirectStandardOutput (Child $root 'stdout.log' -MissingOK) -RedirectStandardError (Child $root 'stderr.log' -MissingOK)
if($WaitForExit){ $null=$p.SafeHandle; $processCreatedUtc=$p.StartTime.ToUniversalTime().ToString('o') }
$record=[ordered]@{run_id=$runId;run_root=$root;pid=$p.Id;operation=$operation;started_utc=[DateTime]::UtcNow.ToString('o');project_uuid=$projectUuid;inventory_receipt_sha256=$receiptSha;
    executable_sha256=$exeSha;engine_sha256=$engineSha;bootstrap_sha256=$bootstrapSha;runtime_manifest_sha256=$packageSha;guard_sha256=$guardSha;module_sha256=$moduleSha}
if($customSource){$record.source_root=$source;$record.source_inventory_path=$receipt;$record.source_manifest_relative=$manifestRelative}
if($archive){$record.import_archive_sha256=$archiveSha;$record.import_archive_bytes=$archiveBytes;$record.import_project_name=$importName}
Save-NewJson (Join-Path $root 'launch.json') $record
$record
if($WaitForExit){
    try {
        $deadline=[datetime]::UtcNow.AddSeconds($ExitDeadlineSeconds)
        $liveFailure=$null;$liveHash=$null
        $uiEvents=[Collections.Generic.List[object]]::new()
        if($SuperviseVisibleMenu){
            try {
                $live=Connect-M41LivePipe $pipe $connection $p $record $deadline
                $startStep=if($archive){'native-import-intent'}else{'command-context-ready'}
                $null=Wait-M41LiveStep $live $startStep
                $waitEvent={param($step,$side) Wait-M41LiveStep $live $step $side}
                $recordUi={param($event) $uiEvents.Add($event)}.GetNewClosure()
                $null=Invoke-M41VisibleMenuDriver -Launch $record -HostProcess $p -WaitHostEvent $waitEvent -RecordUiEvent $recordUi
                $liveHash=Confirm-M41LiveStream $live (Child $root 'visible-readback.jsonl')
            }catch{$liveFailure=$_.Exception.Message; Write-Warning "Supervised live observation incomplete: $liveFailure`n$($_.ScriptStackTrace)"}
        }
        if($CbbNativeDualEnet -and $liveFailure){
            if(!$p.HasExited){
                [IO.File]::Open((Child $root 'capture-cbb-abort.ready' -MissingOK),[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None).Dispose()
            }
            Save-NewJson (Child $root 'cbb-supervisor-failure.json' -MissingOK) ([ordered]@{run_id=$runId;state='incomplete';message=$liveFailure;ui_events=@($uiEvents.ToArray())})
        }
        $remaining=[int][Math]::Max(0,($deadline-[datetime]::UtcNow).TotalMilliseconds)
        $exited=$p.WaitForExit($remaining)
        $exitCode=if($exited){$p.ExitCode}else{$null}
        $residual=$null
        $censusError=$null
        try {$residual=@(HostProcesses $root | ForEach-Object {$_.ProcessId})}
        catch {$censusError=$_.Exception.GetType().Name}
        $observation=[ordered]@{
            run_id=$runId;pid=$p.Id;process_created_utc=$processCreatedUtc;exited=$exited;exit_code=$exitCode;residual_pids=$residual;census_error=$censusError
            evidence_origin='retained-process-handle';observed_utc=[DateTime]::UtcNow.ToString('o')
        }
        Save-NewJson (Child $root 'process-observation.json' -MissingOK) $observation
        if(!$exited -or $censusError -or $residual.Count){throw 'Host termination with no residual processes not established; retain this run without replay'}
        if($CbbNativeDualEnet -and $liveFailure){
            $post=Save-Postflight $record $exitCode 'retained-process-handle'
            $post
            throw "Supervised CBB observation incomplete (host exit $exitCode): $liveFailure"
        }
        if($exitCode -ne 0){throw 'Clean host exit not established; retain this run without replay'}
        $post=Save-Postflight $record $exitCode 'retained-process-handle'
        $post
        if($liveFailure){throw "Supervised live observation incomplete: $liveFailure"}
        if($SuperviseVisibleMenu -and (!$post.original_unchanged -or !$post.copy_unchanged)){throw 'Supervised live source or copy changed'}
        if($archive){
            if((Hash $stagedArchive) -cne $archiveSha -or (Hash $archive) -cne $archiveSha){throw 'Import archive changed during the run'}
            $importRoot=Child $root "documents/LCEDA-Pro/projects/$importName"
            $files=@(Inventory $importRoot)
            $null=Child $importRoot "$importName.eprj3"
            if(!($files | Where-Object {$_.path -cmatch '\Asch/.+\.esch2$' -and $_.bytes -gt 0}) -or !($files | Where-Object {$_.path -cmatch '\Apcb/.+\.epcb2$' -and $_.bytes -gt 0})){throw 'Imported sibling design files missing'}
            Save-NewJson (Child $root 'native-import-inventory.json' -MissingOK) ([ordered]@{revision=$importName;revision_kind='native-ui-import-after-observed-exit';run_id=$runId;archive_sha256=$archiveSha;files=$files})
        }
        if($SuperviseVisibleMenu){
            $inventoryPath=if($archive){Child $root 'native-import-inventory.json'}else{Child $root 'preflight-inventory.json'}
            $supervisor=[ordered]@{
                schema_version=1;kind='retained-process-ui-observation';operation=$operation;run_id=$runId;pid=$p.Id
                process_created_utc=$processCreatedUtc;host_session_id=$live.Session;module_sha256=$moduleSha
                live_log_sha256=$liveHash;host_event_count=$live.Events.Count;ui_events=@($uiEvents.ToArray())
                inventory_sha256=(Hash $inventoryPath);process_observation_sha256=(Hash (Child $root 'process-observation.json'))
                source_revision_verified=$false;engineering_verified=$false;migration_authorized=$false
            }
            Save-NewJson (Child $root 'live-supervisor-observation.json' -MissingOK) $supervisor
            if($OnLiveCapture){
                $payload=[ordered]@{
                    launch=$record; supervisor=$supervisor; process=$observation
                    before=@($before); copy_before=@($copy); after=$post
                    imported_files=if($archive){@($files)}else{@()}
                    host_log_base64=[Convert]::ToBase64String($live.Bytes.ToArray())
                }
                $detached=ConvertFrom-Json -InputObject (ConvertTo-Json -InputObject $payload -Depth 40 -Compress) -AsHashtable
                $null=& $OnLiveCapture $detached
            }
        }
    } finally { if ($p) { $p.Dispose(); $p=$null } }
}
} finally {
    if($live){$live.Bytes.Dispose()}
    if($pipe){$pipe.Dispose()}
    if($p){$p.Dispose()}
}
