# Live event stream for the process owned by start-m41-visible-readback.ps1.
function New-M41LivePipe([string]$RunId) {
    if ($RunId -cnotmatch '\A[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\z') { throw 'Invalid pipe run ID' }
    if (-not ('M41PipePeer' -as [type])) {
        Add-Type -TypeDefinition @"
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class M41PipePeer {
    [DllImport("kernel32.dll", SetLastError=true)]
    public static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe, out uint pid);
}
"@
    }
    [IO.Pipes.NamedPipeServerStream]::new("eda-m41-$RunId", [IO.Pipes.PipeDirection]::In, 1,
        [IO.Pipes.PipeTransmissionMode]::Byte, ([IO.Pipes.PipeOptions]::Asynchronous -bor [IO.Pipes.PipeOptions]::CurrentUserOnly))
}

function Connect-M41LivePipe($Pipe, $Connection, [Diagnostics.Process]$HostProcess, $Launch, [datetime]$Deadline) {
    $remaining = [int][Math]::Max(0, ($Deadline - [datetime]::UtcNow).TotalMilliseconds)
    if (!$Connection.Wait([Math]::Min(30000, $remaining))) { throw 'Live host event channel did not connect' }
    $peer = [uint32]0
    if ($HostProcess.HasExited -or ![M41PipePeer]::GetNamedPipeClientProcessId($Pipe.SafePipeHandle, [ref]$peer) -or $peer -ne $HostProcess.Id) {
        throw 'Live event channel peer is not the retained host process'
    }
    $middle = if ($Launch.operation -ceq 'native-import-save') {
        'native-import-intent','native-import-manifest-observed','native-save-selection','native-save-result','native-save-selection','native-save-result'
    } elseif ($Launch.operation -ceq 'cbb-native-dual-enet') {
        'cbb-active-before','cbb-active-after','cbb-active-before','cbb-active-after','cbb-native-observations-returned'
    } elseif ($Launch.operation -ceq 'ra6e2-second-pair-enet') {
        'active-tab','export-sealed','active-tab','export-sealed','same-session-captures-returned'
    } elseif ($Launch.operation -cin 'ra6e2-single-pcb3-enet','ra6e2-single-pcb2-enet','ra6e2-single-schematic1-p1-enet') {
        'active-tab','export-sealed','single-capture-returned'
    } else { 'active-tab','export-sealed','active-tab','export-sealed','pads-observed','same-session-captures-returned' }
    $steps = @('mode-query-started','mode-query-returned','doctor-started','doctor-returned','editor-started','window-visible','command-context-ready') +
        $middle + @('editor-returned','dispose-started','dispose-returned','host-disposed')
    @{Pipe=$Pipe; Buffer=[byte[]]::new(8192); Offset=0; Length=0; Bytes=[IO.MemoryStream]::new(); UTF8=[Text.UTF8Encoding]::new($false,$true);
      Launch=$Launch; Deadline=$Deadline; Peer=$peer; Steps=$steps; Session=$null;
      Events=[Collections.Generic.List[object]]::new()}
}

function Read-M41LiveLine($State, [int]$MaxMs=25000) {
    $remaining = [int][Math]::Max(0, ($State.Deadline - [datetime]::UtcNow).TotalMilliseconds)
    $cancel = [Threading.CancellationTokenSource]::new([Math]::Min($MaxMs,$remaining))
    $frame=[IO.MemoryStream]::new()
    try {
        while ($true) {
            if ($State.Offset -eq $State.Length) {
                $State.Length=$State.Pipe.ReadAsync($State.Buffer,0,$State.Buffer.Length,$cancel.Token).GetAwaiter().GetResult()
                $State.Offset=0
                if (!$State.Length) {
                    if ($frame.Length) { throw 'Live host event missing LF terminator' }
                    return $null
                }
            }
            $lf=[Array]::IndexOf($State.Buffer,[byte]10,$State.Offset,$State.Length-$State.Offset)
            $end=if ($lf -lt 0) {$State.Length} else {$lf+1}
            $count=$end-$State.Offset
            if ($frame.Length+$count -gt 300001) { throw 'Live host event over byte budget' }
            $frame.Write($State.Buffer,$State.Offset,$count)
            $State.Offset=$end
            if ($lf -ge 0) {
                $raw=$frame.ToArray()
                if ($raw.Length -gt 1 -and $raw[$raw.Length-2] -eq 13) { throw 'Live host event must use LF framing' }
                $State.Bytes.Write($raw,0,$raw.Length)
                return $State.UTF8.GetString($raw,0,$raw.Length-1)
            }
        }
    } finally { $frame.Dispose(); $cancel.Dispose() }
}

function Assert-M41UniqueJson([Text.Json.JsonElement]$Element) {
    switch ($Element.ValueKind) {
        Object {
            $keys=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
            foreach ($property in $Element.EnumerateObject()) {
                if (!$keys.Add($property.Name)) { throw 'Duplicate live JSON property' }
                Assert-M41UniqueJson $property.Value
            }
        }
        Array { foreach ($item in $Element.EnumerateArray()) { Assert-M41UniqueJson $item } }
    }
}
function Test-M41Integer($Value) { $Value -is [int] -or $Value -is [long] }

function Read-M41LiveEvent($State) {
    $line = Read-M41LiveLine $State
    if (!$line -or $line.Length -gt 300000) { throw 'Live host event missing or over budget' }
    $options=[Text.Json.JsonDocumentOptions]::new(); $options.MaxDepth=20
    $document=[Text.Json.JsonDocument]::Parse($line,$options)
    try {
        if ($document.RootElement.ValueKind -ne [Text.Json.JsonValueKind]::Object) { throw 'Expected live JSON event object' }
        Assert-M41UniqueJson $document.RootElement
    } finally { $document.Dispose() }
    $event = ConvertFrom-Json -InputObject $line -AsHashtable -Depth 20
    $i = $State.Events.Count
    if ($i -ge $State.Steps.Count -or $event.step -cne $State.Steps[$i] -or $event.run_id -cne $State.Launch.run_id -or
        $event.host_session_id -cnotmatch '\A[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\z') { throw 'Unexpected live host event sequence or run identity' }
    if ($i -eq 0) { $State.Session = $event.host_session_id }
    if ($event.host_session_id -cne $State.Session) { throw 'Live host event session changed' }
    if ($event.step -ceq 'window-visible' -and (!(Test-M41Integer $event.pid) -or $event.pid -ne $State.Peer -or $event.project_uuid -cne $State.Launch.project_uuid)) { throw 'Live window identity mismatch' }
    if ($State.Launch.operation -ceq 'cbb-native-dual-enet') {
        $sch='e6a2528e624140759706b28dea1a71e6'; $pcb='ea7c232c881335e0'
        if ($event.step -ceq 'window-visible' -and ($event.manifest_name -cne 'RA6E2-M41-PCB2-Reuse.eprj3' -or
            $event.manifest_sha256 -cne '5f2d59205d1f87af962ac1653987cd71c6e6d3fbd528b66d00649334f269e8e3' -or
            $event.schematic_document_uuid -cne $sch -or $event.pcb_document_uuid -cne $pcb)) {throw 'CBB window identity mismatch'}
        if ($event.step -cin 'cbb-active-before','cbb-active-after') {
            $side,$doc,$type=if($i -in 7,8){'schematic',$sch,1}else{'pcb',$pcb,3}
            if ($event.project_uuid -cne $State.Launch.project_uuid -or $event.side -cne $side -or $event.document_uuid -cne $doc -or
                !(Test-M41Integer $event.document_type) -or $event.document_type -ne $type -or $event.tab_id -isnot [string] -or
                !$event.tab_id.Trim() -or $event.invocation_id -isnot [string] -or !$event.invocation_id.Trim()){throw 'CBB active document identity mismatch'}
            if ($event.step -ceq 'cbb-active-after' -and ($event.tab_id -cne $State.Events[$i-1].tab_id -or
                $event.invocation_id -ceq $State.Events[$i-1].invocation_id -or !(Test-M41Integer $event.byte_length) -or
                $event.byte_length -le 0 -or $event.byte_length -gt 6MB -or $event.sha256 -isnot [string] -or
                $event.sha256 -cnotmatch '\A[0-9a-f]{64}\z')){throw 'CBB native ENET receipt identity or bytes invalid'}
        }
        if ($event.step -ceq 'cbb-native-observations-returned') {
            foreach($flag in 'source_revision_verified','engineering_verified','migration_authorized'){
                if($event[$flag] -isnot [bool] -or $event[$flag]){throw 'CBB native observations cannot raise authority flags'}
            }
        }
    }
    $singlePcb=$State.Launch.operation -cin 'ra6e2-single-pcb3-enet','ra6e2-single-pcb2-enet'
    $singleSch=$State.Launch.operation -ceq 'ra6e2-single-schematic1-p1-enet'
    if ($event.step -cin 'native-save-selection','native-save-result','active-tab','export-sealed') {
        $expectedSide = if ($singleSch -or ($State.Launch.operation -ceq 'native-import-save' -and $i -in (9,10)) -or
            ($State.Launch.operation -cin 'readback','ra6e2-second-pair-enet' -and $i -in (7,8))) { 'schematic' } else { 'pcb' }
        if ($event.side -cne $expectedSide) { throw 'Unexpected live document order' }
    }
    if ($singlePcb -or $singleSch -or $State.Launch.operation -ceq 'ra6e2-second-pair-enet') {
        $project=$State.Launch.project_uuid
        $singleSide,$singleDoc,$singleBoard=if($singleSch){'schematic','e6a2528e624140759706b28dea1a71e6','0d6fdceced7bb345'}elseif($State.Launch.operation -ceq 'ra6e2-single-pcb2-enet'){'pcb','ea7c232c881335e0','0d6fdceced7bb345'}else{'pcb','0826ab7fe62d4b7d','bba5797d971f7fd8'}
        if ($event.step -ceq 'window-visible') {
            $manifestName,$manifestSha=if($State.Launch.operation -ceq 'ra6e2-single-pcb2-enet'){'RA6E2-UI-Reopen.eprj3','d3e28d2767293e7309f7768d3ac3e7eaf61640752782f1fb8b6f73d2eee3f39a'}else{'RA6E2.eprj3','a4b1f839d15161699fb45189b556bd2dc7ce4ab0a65726cb2833e0cefaf7222a'}
            if ($event.manifest_name -cne $manifestName -or $event.manifest_sha256 -cne $manifestSha) { throw 'Unexpected RA6E2 visible manifest' }
            if ($singlePcb -or $singleSch) {
                if ($event.side -cne $singleSide -or $event.document_uuid -cne $singleDoc -or $event.board_uuid -cne $singleBoard) { throw 'RA6E2 single control did not bind the expected document' }
            } elseif ($event.schematic_document_uuid -cne '7981a0a73859af77' -or $event.pcb_document_uuid -cne '0826ab7fe62d4b7d') { throw 'RA6E2 visible pairs are not the expected documents' }
        }
        if ($event.step -ceq 'single-capture-returned' -and ($event.side -cne $singleSide -or $event.document_uuid -cne $singleDoc -or
            $event.engineering_verified -isnot [bool] -or $event.engineering_verified -or $event.source_revision_verified -isnot [bool] -or $event.source_revision_verified -or
            $event.migration_authorized -isnot [bool] -or $event.migration_authorized)) { throw 'Invalid RA6E2 single control completion' }
        if ($event.step -cin 'active-tab','export-sealed') {
            $doc,$type=if($singleSch){$singleDoc,1}elseif($singlePcb){$singleDoc,3}elseif($event.side -ceq 'schematic'){'7981a0a73859af77',1}else{'0826ab7fe62d4b7d',3}
            $first=if($event.step -ceq 'active-tab'){$event}else{$State.Events[$i-1]}
            $active=$first.active
            if ($active.project -cne $project -or $active.uuid -cne $doc -or !(Test-M41Integer $active.type) -or
                $active.type -ne $type -or $active.tab -isnot [string] -or !$active.tab.Trim()) { throw 'RA6E2 active document identity mismatch' }
            if ($event.step -ceq 'export-sealed') {
                foreach($tab in $event.active_before,$event.active_after){
                    if ($tab.project_uuid -cne $project -or $tab.document_uuid -cne $doc -or !(Test-M41Integer $tab.document_type) -or
                        $tab.document_type -ne $type -or $tab.tab_id -cne $active.tab){throw 'RA6E2 tab changed during ENET export'}
                }
                if ($event.before_invocation_id -cne $first.invocation_id -or $event.event.document_uuid -cne $doc -or
                    $event.event.run_id -cne $event.run_id -or $event.event.host_session_id -cne $event.host_session_id) {throw 'RA6E2 file receipt identity mismatch'}
            }
        }
    }

    if ($event.step -ceq 'native-save-result') {
        $selection=$State.Events[$i-1]
        $active=$selection.response
        $result=$event.response
        $window=$State.Events[5]
        $wantedDoc=if($event.side -ceq 'schematic'){$window.schematic_document_uuid}else{$window.pcb_document_uuid}
        $wantedType=if($event.side -ceq 'schematic'){1}else{3}
        $wantedProject=$State.Events[7].imported_project_uuid
        $wantedTab="$wantedDoc@$wantedProject"
        if ($active.uuid -cne $wantedDoc -or $active.project -cne $wantedProject -or !(Test-M41Integer $active.type) -or $active.type -ne $wantedType -or $active.tab -cne $wantedTab -or
            $event.project_uuid -cne $wantedProject -or $selection.project_uuid -cne $wantedProject -or
            $event.window_id -ne $window.window_id -or $event.renderer_id -ne $window.renderer_id -or
            $selection.window_id -ne $window.window_id -or $selection.renderer_id -ne $window.renderer_id -or
            !$event.invocation_id -or !$selection.invocation_id -or $event.invocation_id -ceq $selection.invocation_id -or
            !(Test-M41Integer $result.schema_version) -or $result.schema_version -ne 1 -or $result.kind -cne "active-$($event.side)-save" -or $result.project_uuid -cne $wantedProject -or
            $result["$($event.side)_uuid"] -cne $wantedDoc -or $result.saved -isnot [bool] -or !$result.saved -or $result.sdk_result -cne 'true' -or
            $result.before.state -cne 'matched' -or $result.after.state -cne 'matched' -or $result.before.tab_id -cne $wantedTab -or $result.after.tab_id -cne $wantedTab) {
            throw 'Live typed save did not succeed on the selected document'
        }
    }
    $State.Events.Add($event)

    return $event
}

function Wait-M41LiveStep($State, [string]$Step, [string]$Side='') {
    $seen = @($State.Events | Where-Object { $_.step -ceq $Step -and (!$Side -or $_.side -ceq $Side) })
    if ($seen.Count -eq 1) { return $seen[0] }
    while ($State.Events.Count -lt $State.Steps.Count) {
        $event=Read-M41LiveEvent $State
        if ($event.step -ceq $Step -and (!$Side -or $event.side -ceq $Side)) { return $event }
    }
    throw 'Requested live step not found'
}

function Confirm-M41LiveStream($State, [string]$HostLog) {
    while ($State.Events.Count -lt $State.Steps.Count) { $null=Read-M41LiveEvent $State }
    if ($null -ne (Read-M41LiveLine $State)) { throw 'Unexpected extra live host event' }
    $bytes=$State.Bytes.ToArray()
    $hash=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant()
    if ((Get-Item -LiteralPath $HostLog).Length -ne $bytes.Length -or (Hash $HostLog) -cne $hash) { throw 'Host disk log differs from live stream' }
    $hash
}
