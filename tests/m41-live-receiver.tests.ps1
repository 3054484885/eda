# Platform-independent parsing checks for the Windows live receiver.
$ErrorActionPreference='Stop'
. "$PSScriptRoot/../scripts/m41-live-host-events.ps1"
function State([byte[]]$Raw) {
    @{Pipe=[IO.MemoryStream]::new($Raw); Buffer=[byte[]]::new(31); Offset=0; Length=0; Bytes=[IO.MemoryStream]::new();
      UTF8=[Text.UTF8Encoding]::new($false,$true); Deadline=[DateTime]::UtcNow.AddSeconds(5);
      Launch=@{run_id='run'}; Steps=@('start'); Events=[Collections.Generic.List[object]]::new(); Session=$null}
}
function Reject([scriptblock]$Action,[string]$Reason) {
    try { $null=& $Action } catch { if ($_.Exception.Message -like "*$Reason*") {return}; throw }
    throw "Expected rejection: $Reason"
}
$utf8=[Text.UTF8Encoding]::new($false,$true)
$valid='{"step":"start","run_id":"run","host_session_id":"aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee","value":"电源"}'
$raw=$utf8.GetBytes($valid+"`n")
$state=State $raw
$event=Read-M41LiveEvent $state
if($event.value -cne '电源' -or $null -ne (Read-M41LiveLine $state) -or
   [Convert]::ToHexString($state.Bytes.ToArray()) -cne [Convert]::ToHexString($raw)){throw 'Valid event or exact byte replay did not match'}
Reject { Read-M41LiveEvent (State ($utf8.GetBytes($valid.Replace('"value":"电源"','"value":{"pin":1,"\u0070in":2}')+"`n"))) } 'Duplicate live JSON property'
Reject { Read-M41LiveEvent (State ($utf8.GetBytes($valid.Replace('"start"','"finish"')+"`n"))) } 'Unexpected live host event sequence'
Reject { Read-M41LiveLine (State ($utf8.GetBytes($valid))) } 'missing LF terminator'
Reject { Read-M41LiveLine (State ($utf8.GetBytes($valid+"`r`n"))) } 'must use LF framing'
Reject { Read-M41LiveLine (State ([byte[]](255,10))) } 'Unable to translate bytes'
Reject { Read-M41LiveLine (State ([byte[]]::new(300002))) } 'over byte budget'
function DocumentState([string]$Operation,[int]$Index,[string]$Step,[string]$Side) {
    $frame=$valid.Replace('"start"','"'+$Step+'"').Replace('"value":"电源"','"side":"'+$Side+'"')
    $state=State ($utf8.GetBytes($frame+"`n"))
    $state.Launch.operation=$Operation
    $state.Session='aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
    $state.Steps=(@('earlier')*$Index)+@($Step)
    for($i=0;$i -lt $Index;$i++){$state.Events.Add(@{step='earlier'})}
    return $state
}
foreach($lane in @(
    @{operation='native-import-save';step='native-save-selection';schematic=9;pcb=11},
    @{operation='readback';step='active-tab';schematic=7;pcb=9}
)){
    foreach($side in 'schematic','pcb'){
        $event=Read-M41LiveEvent (DocumentState $lane.operation $lane[$side] $lane.step $side)
        if($event.side -cne $side){throw 'Valid document order was not accepted'}
        $wrong=if($side -ceq 'schematic'){'pcb'}else{'schematic'}
        Reject { Read-M41LiveEvent (DocumentState $lane.operation $lane[$side] $lane.step $wrong) } 'Unexpected live document order'
    }
}
function VisibleState([string]$ManifestName,[string]$ManifestSha,[string]$Document,[string]$Board) {
    $hostSession='aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
    $run='bbbbbbbb-cccc-dddd-eeee-ffffffffffff'
    $frame=[ordered]@{step='window-visible';run_id=$run;host_session_id=$hostSession;pid=1234;project_uuid='project-pcb2';
        manifest_name=$ManifestName;manifest_sha256=$ManifestSha;side='pcb';document_uuid=$Document;board_uuid=$Board}
    $state=State ($utf8.GetBytes((ConvertTo-Json -InputObject $frame -Compress)+"`n"))
    $state.Peer=1234
    $state.Launch=@{run_id=$run;project_uuid='project-pcb2';operation='ra6e2-single-pcb2-enet'}
    $state.Session=$hostSession
    $state.Steps=@('mode-query-started','mode-query-returned','doctor-started','doctor-returned','editor-started','window-visible')
    for($i=0;$i -lt 5;$i++){$state.Events.Add(@{step=$state.Steps[$i]})}
    return $state
}
$pcb2Manifest='d3e28d2767293e7309f7768d3ac3e7eaf61640752782f1fb8b6f73d2eee3f39a'
$pcb2Doc='ea7c232c881335e0'
$pcb2Board='0d6fdceced7bb345'
$visible=Read-M41LiveEvent (VisibleState 'RA6E2-UI-Reopen.eprj3' $pcb2Manifest $pcb2Doc $pcb2Board)
if($visible.side -cne 'pcb' -or $visible.document_uuid -cne $pcb2Doc -or $visible.board_uuid -cne $pcb2Board){throw 'Valid PCB2 visible identity was not accepted'}
Reject { Read-M41LiveEvent (VisibleState 'RA6E2-UI-Reopen.eprj3' $pcb2Manifest '0826ab7fe62d4b7d' $pcb2Board) } 'RA6E2 single control did not bind the expected document'
Reject { Read-M41LiveEvent (VisibleState 'RA6E2-UI-Reopen.eprj3' $pcb2Manifest $pcb2Doc 'bba5797d971f7fd8') } 'RA6E2 single control did not bind the expected document'
Reject { Read-M41LiveEvent (VisibleState 'RA6E2.eprj3' $pcb2Manifest $pcb2Doc $pcb2Board) } 'Unexpected RA6E2 visible manifest'
Write-Output '19 live receiver checks passed'

function CbbState([string]$Tab,[string]$Doc,[string]$Side,[object]$Bytes,[string]$Invocation='second') {
    $id='aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
    $frame=@{step='cbb-active-after';run_id='run';host_session_id=$id;project_uuid='cbb-copy';side=$Side;
        document_uuid=$Doc;document_type=1;tab_id=$Tab;invocation_id=$Invocation;byte_length=$Bytes;sha256=('a'*64)}
    $state=State ($utf8.GetBytes((ConvertTo-Json -InputObject $frame -Compress)+"`n"))
    $state.Launch=@{operation='cbb-native-dual-enet';run_id='run';project_uuid='cbb-copy'}
    $state.Session=$id
    $state.Steps=(@('earlier')*8)+@('cbb-active-after')
    for($i=0;$i -lt 7;$i++){$state.Events.Add(@{step='earlier'})}
    $state.Events.Add(@{step='cbb-active-before';tab_id='tab';invocation_id='first'})
    $state
}
$cbbP1='e6a2528e624140759706b28dea1a71e6'
$event=Read-M41LiveEvent (CbbState 'tab' $cbbP1 'schematic' 128243)
if($event.byte_length -ne 128243){throw 'CBB native observation was not accepted'}
Reject { Read-M41LiveEvent (CbbState 'drift' $cbbP1 'schematic' 128243) } 'CBB native ENET receipt identity or bytes invalid'
Reject { Read-M41LiveEvent (CbbState 'tab' 'cb80613e63c347e58ccbc447b4a65b2a' 'schematic' 128243) } 'CBB active document identity mismatch'
Reject { Read-M41LiveEvent (CbbState 'tab' $cbbP1 'pcb' 128243) } 'CBB active document identity mismatch'
Reject { Read-M41LiveEvent (CbbState 'tab' $cbbP1 'schematic' '128243') } 'CBB native ENET receipt identity or bytes invalid'
Reject { Read-M41LiveEvent (CbbState 'tab' $cbbP1 'schematic' 128243 'first') } 'CBB native ENET receipt identity or bytes invalid'
Write-Output '6 CBB native ENET receiver checks passed'
