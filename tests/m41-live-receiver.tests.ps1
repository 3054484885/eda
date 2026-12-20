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
Write-Output '15 live receiver checks passed'
