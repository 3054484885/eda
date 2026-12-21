# Dot-source only. This driver receives launch identity and live host events from
# its owning supervisor. Only exclusive-create control markers are written here.
function Test-M41EnetDropdownValue([string]$Name,[string]$Type,$Rect,$Label,[switch]$RequireEnet) {
    if($Type -cne 'ControlType.Text' -or $Rect.IsEmpty -or $Label.IsEmpty){return $false}
    if([Math]::Abs($Rect.Y-$Label.Y) -ge 8 -or $Rect.X -lt $Label.Right -or $Rect.X -gt ($Label.Right+160)){return $false}
    if($RequireEnet){return $Name -ceq '嘉立创EDA(专业版)(.enet)'}
    return $Name -cmatch '^\S.{0,79}\(\.[a-zA-Z0-9]{1,12}\)$'
}

function Invoke-M41VisibleMenuDriver {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][System.Collections.IDictionary]$Launch,
        [Parameter(Mandatory)][Diagnostics.Process]$HostProcess,
        [Parameter(Mandatory)][scriptblock]$WaitHostEvent,
        [Parameter(Mandatory)][scriptblock]$RecordUiEvent
    )
    $ErrorActionPreference='Stop'
    $root=[string]$Launch.run_root
    $run=[string]$Launch.run_id
    $operation=[string]$Launch.operation
    if($root -cnotmatch '^D:\\.+\\m41-visible-[a-z0-9-]+$' -or [IO.Path]::GetFullPath($root) -cne $root -or
        $run -cnotmatch '^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$' -or
        $operation -cnotin 'native-import-save','readback','cbb-native-dual-enet','ra6e2-second-pair-enet','ra6e2-single-pcb3-enet','ra6e2-single-pcb2-enet','ra6e2-single-schematic1-p1-enet' -or $HostProcess.Id -ne $Launch.pid -or $HostProcess.HasExited -or
        $HostProcess.SafeHandle.IsInvalid -or $HostProcess.SafeHandle.IsClosed){throw 'Invalid live menu-driver launch'}

    function Assert-MenuPath([string]$Target) {
        if($Target -cnotmatch '^D:\\' -or [IO.Path]::GetFullPath($Target) -cne $Target){throw 'Expected canonical D: path'}
        $cursor=$Target
        while($cursor){
            if([IO.File]::GetAttributes($cursor) -band [IO.FileAttributes]::ReparsePoint){throw 'Reparse point in menu-driver path'}
            $cursor=[IO.Path]::GetDirectoryName($cursor)
        }
    }
    Assert-MenuPath $root
    Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Windows.Forms
    if(!('M41VisibleMenuDriverNative' -as [type])){
        Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class M41VisibleMenuDriverNative {
    [StructLayout(LayoutKind.Sequential)] public struct Point {public int X; public int Y;}
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint f,uint x,uint y,uint d,UIntPtr i);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h,uint msg,UIntPtr w,string l,uint flags,uint timeout,out UIntPtr result);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h,uint msg,UIntPtr w,StringBuilder l,uint flags,uint timeout,out UIntPtr result);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h,uint msg,IntPtr w,IntPtr l);
    public static bool Owned(IntPtr h, int pid) {uint actual; return h!=IntPtr.Zero && GetWindowThreadProcessId(h,out actual)!=0 && actual==(uint)pid;}
    public static bool PickerControl(IntPtr control, IntPtr host, int hostPid) {
        if (control==IntPtr.Zero || !Owned(host,hostPid)) return false;
        IntPtr dialog=GetAncestor(control,2);
        return dialog!=IntPtr.Zero && dialog!=host && GetAncestor(dialog,3)==host;
    }
    public static bool SameDialog(IntPtr left, IntPtr right) {return GetAncestor(left,2)==GetAncestor(right,2);}
    public static bool OwnedPoint(int x,int y,int pid) {return Owned(WindowFromPoint(new Point {X=x,Y=y}),pid);}
    [StructLayout(LayoutKind.Sequential)] struct Keyboard {public ushort Vk, Scan; public uint Flags, Time; public UIntPtr Extra;}
    [StructLayout(LayoutKind.Sequential)] struct Mouse {public int X,Y; public uint Data, Flags, Time; public UIntPtr Extra;}
    [StructLayout(LayoutKind.Explicit)] struct InputUnion {[FieldOffset(0)] public Keyboard Key; [FieldOffset(0)] public Mouse MouseData;}
    [StructLayout(LayoutKind.Sequential)] struct Input {public uint Kind; public InputUnion Data;}
    [DllImport("user32.dll", SetLastError=true)] static extern uint SendInput(uint count, Input[] inputs, int size);
    public static bool TypeUnicode(string value,int pid) {
        var inputs=new Input[value.Length*2];
        for(int i=0;i<value.Length;i++) {
            inputs[i*2]=new Input {Kind=1, Data=new InputUnion {Key=new Keyboard {Scan=value[i], Flags=4}}};
            inputs[i*2+1]=new Input {Kind=1, Data=new InputUnion {Key=new Keyboard {Scan=value[i], Flags=6}}};
        }
        return Owned(GetForegroundWindow(),pid) && SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(Input)))==inputs.Length;
    }
    public static bool ConfirmFilePath(IntPtr edit,string expected) {
        UIntPtr result;
        if(SendMessageTimeout(edit,12,UIntPtr.Zero,expected,2,1500,out result)==IntPtr.Zero) return false;
        var text=new StringBuilder(1024);
        return SendMessageTimeout(edit,13,(UIntPtr)1024,text,2,1500,out result)!=IntPtr.Zero &&
            String.Equals(text.ToString(),expected,StringComparison.Ordinal);
    }
}
"@
    }
    $native=[M41VisibleMenuDriverNative]
    $hostId=$HostProcess.Id
    $hostStarted=$HostProcess.StartTime.ToUniversalTime().ToString('o')
    $any=[System.Windows.Automation.Condition]::TrueCondition
    $children=[System.Windows.Automation.TreeScope]::Children
    $descendants=[System.Windows.Automation.TreeScope]::Descendants
    $budget=[Diagnostics.Stopwatch]::StartNew()
    $driverDeadline=if($operation -cin 'native-import-save','cbb-native-dual-enet'){120000}else{95000}

    function Get-MenuWindow {
        if($HostProcess.HasExited -or $HostProcess.SafeHandle.IsClosed -or $budget.ElapsedMilliseconds -ge $driverDeadline){throw 'Owned menu-driver window no longer available'}
        $matches=@([System.Windows.Automation.AutomationElement]::RootElement.FindAll($children,$any) | Where-Object {
            try {
                $_.Current.ProcessId -eq $hostId -and $_.Current.Name -match '嘉立创EDA.*4\.1\.128' -and
                    $native::Owned([IntPtr]$_.Current.NativeWindowHandle,$hostId)
            } catch { $false }
        })
        if($matches.Count -gt 1){throw 'More than one eligible owned EDA window'}
        if($matches.Count -eq 1){$matches[0]}
    }
    function Test-MenuVisible($Node,$Window,[switch]$Picker) {
        $rect=$Node.Current.BoundingRectangle
        if ($rect.IsEmpty -or $rect.Width -le 1 -or $rect.Height -le 1) {return $false}
        if ($Picker) {return $native::PickerControl([IntPtr][long]$Node.Current.NativeWindowHandle,[IntPtr][long]$Window.Current.NativeWindowHandle,$hostId)}
        return $Node.Current.ProcessId -eq $hostId
    }
    function Find-MenuNode([string]$Description,[scriptblock]$Match,[switch]$Picker,[switch]$IfPresent,[scriptblock]$Prefer,[ValidateRange(100,45000)][int]$WaitMs=12000) {
        $wait=[Diagnostics.Stopwatch]::StartNew()
        do {
            $window=Get-MenuWindow
            if($window){
                $hits=@(foreach($node in $window.FindAll($descendants,$any)){
                    try {if((& $Match $node) -and (Test-MenuVisible $node $window -Picker:$Picker)){ $node }}
                    catch [System.Windows.Automation.ElementNotAvailableException] { }
                })
                if($Prefer -and $hits.Count -gt 1){
                    $preferred=@($hits | Where-Object { & $Prefer $_ })
                    if($preferred.Count -gt 0){$hits=$preferred}
                }
                if($hits.Count -eq 1){return $hits[0]}
                if($IfPresent -and $hits.Count -gt 1){throw "Ambiguous owned UI control: $Description"}
            }
            if($IfPresent){return}
            Start-Sleep -Milliseconds 175
        } while($wait.ElapsedMilliseconds -lt $WaitMs)
        throw "Missing or ambiguous owned UI control: $Description"
    }
    function Find-MenuName([string]$Name,[string]$Type) {
        Find-MenuNode "$Name ($Type)" {param($node) $node.Current.Name -ceq $Name -and $node.Current.ControlType.ProgrammaticName -ceq "ControlType.$Type"}
    }
    function Select-MenuNode($Node,[switch]$Hover,[switch]$Double) {
        $window=Get-MenuWindow
        if(!$window -or !(Test-MenuVisible $Node $window)){throw "Menu control is no longer visible in the owned window: $($Node.Current.Name)"}
        $null=$native::SetForegroundWindow([IntPtr]$window.Current.NativeWindowHandle)
        $window=Get-MenuWindow
        if(!$window -or !(Test-MenuVisible $Node $window)){throw 'Owned menu control disappeared after foreground activation'}
        $rect=$Node.Current.BoundingRectangle
        $x=[int]($rect.X+$rect.Width/2); $y=[int]($rect.Y+$rect.Height/2)
        if(!$native::Owned($native::GetForegroundWindow(),$hostId) -or !$native::SetCursorPos($x,$y) -or !$native::OwnedPoint($x,$y,$hostId)){
            throw 'Menu control is not at an owned foreground point'
        }
        if($Hover){return}
        for($index=0;$index -lt (1+[int]$Double.IsPresent);$index++){
            if(!$native::Owned($native::GetForegroundWindow(),$hostId) -or !$native::OwnedPoint($x,$y,$hostId)){throw 'Owned menu control lost foreground'}
            if($Double -and !$Node.Current.BoundingRectangle.Equals($rect)){throw 'Owned menu control moved before double-click completed'}
            $native::mouse_event(2,0,0,0,[UIntPtr]::Zero)
            $native::mouse_event(4,0,0,0,[UIntPtr]::Zero)
            if($Double -and $index -eq 0){Start-Sleep -Milliseconds 85}
        }
    }
    function Read-MenuValue($Node) {
        $Node.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value
    }
    function Test-MenuSelected($Node) {
        $state=$Node.GetCurrentPropertyValue([System.Windows.Automation.SelectionItemPattern]::IsSelectedProperty,$true)
        if($state -is [bool]){return $state}
        return $null
    }
    function Emit-MenuEvent([string]$Step,[System.Collections.IDictionary]$Fields) {
        $window=Get-MenuWindow
        if(!$window){throw 'Cannot record event without an owned window'}
        $event=[ordered]@{step=$Step;observation_id=[guid]::NewGuid().ToString('D');run_id=$run;pid=$hostId;
            process_created_utc=$hostStarted;window_handle=$window.Current.NativeWindowHandle;utc=[DateTime]::UtcNow.ToString('o')}
        foreach($key in $Fields.Keys){$event.Add($key,$Fields[$key])}
        $null=& $RecordUiEvent $event
    }
    function Send-MenuSignal([ValidateSet('import','schematic-save','pcb-save','schematic','pcb')][string]$Signal) {
        if($HostProcess.HasExited -or $HostProcess.SafeHandle.IsClosed -or $budget.ElapsedMilliseconds -ge $driverDeadline){throw 'Owned host unavailable before sending marker'}
        if($Signal -ceq 'import' -and !(Get-MenuWindow)){throw 'Owned import window absent before sending marker'}
        Assert-MenuPath $root
        [IO.File]::Open((Join-Path $root "capture-$Signal.ready"),[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None).Dispose()
    }
    function Receive-MenuHostEvent([string]$Step,[string]$Side) {
        $event=& $WaitHostEvent $Step $Side
        if(!$event -or $event.step -cne $Step -or $event.side -cne $Side -or $event.run_id -cne $run){throw "Unexpected live host event: $Step/$Side"}
        $event
    }

    if($operation -ceq 'cbb-native-dual-enet'){
        foreach($side in 'schematic','pcb'){
            try {
                if($side -ceq 'schematic'){
                    $schematicTabMatcher={param($node)
                        $c=$node.Current
                        $c.Name -ceq 'P1.RA6E2-M41-PCB2-Reuse' -and $c.ControlType.ProgrammaticName -ceq 'ControlType.Text'
                    }
                    $tab=Find-MenuNode 'CBB schematic tab' $schematicTabMatcher -IfPresent
                    if(!$tab){
                        $sheetMatcher={param($node)
                            $c=$node.Current
                            ($c.Name -ceq 'P1' -or $c.Name -ceq '1. P1') -and $c.ControlType.ProgrammaticName -ceq 'ControlType.ListItem'
                        }
                        $expand=Find-MenuNode 'CBB schematic container or P1 tree row' {param($node)
                            $node.Current.ClassName -ceq 'tree-extend-icon-wrap_VNrcH' -or (& $sheetMatcher $node)
                        } -Prefer $sheetMatcher -WaitMs 42000
                        if(& $sheetMatcher $expand){$sheet=$expand}else{
                            $treeBox=$expand.Current.BoundingRectangle
                            Select-MenuNode $expand
                            Start-Sleep -Milliseconds 425
                            try {$sheet=Find-MenuNode 'CBB schematic P1 tree row' $sheetMatcher}
                            catch {
                                $window=Get-MenuWindow
                                if($window){
                                    $treeControls=@($window.FindAll($descendants,$any) | Where-Object {
                                        $rect=$_.Current.BoundingRectangle
                                        $rect.X -ge ($treeBox.X-45) -and $rect.X -lt ($treeBox.X+65) -and
                                            $rect.Y -ge ($treeBox.Y-55) -and $rect.Y -lt ($treeBox.Y+85) -and (Test-MenuVisible $_ $window)
                                    } | Select-Object -First 40 | ForEach-Object {
                                        $c=$_.Current; $parent=[System.Windows.Automation.TreeWalker]::RawViewWalker.GetParent($_)
                                        @{name=$c.Name;type=$c.ControlType.ProgrammaticName;class=$c.ClassName;rect=$c.BoundingRectangle.ToString();parent_class=$parent.Current.ClassName}
                                    })
                                    Emit-MenuEvent 'cbb-tree-after-expand' @{target_rect=$treeBox.ToString();controls=$treeControls}
                                }
                                throw
                            }
                        }
                        Select-MenuNode $sheet -Double
                        $tab=Find-MenuName 'P1.RA6E2-M41-PCB2-Reuse' 'Text'
                    }
                }else{
                    $schematicTabRect=(Find-MenuNode 'CBB schematic tab as PCB strip anchor' $schematicTabMatcher).Current.BoundingRectangle
                    $pcbTabMatcher={param($node)
                        $c=$node.Current; $rect=$c.BoundingRectangle
                        $c.Name -ceq 'RA6E2-M41-PCB2-Reuse' -and $c.ControlType.ProgrammaticName -ceq 'ControlType.Text' -and
                            $rect.X -ge $schematicTabRect.Right -and [Math]::Abs($rect.Y-$schematicTabRect.Y) -lt 3
                    }
                    $tab=Find-MenuNode 'CBB PCB tab in the schematic tab strip' $pcbTabMatcher -IfPresent
                    if(!$tab){
                        $pcbRow=Find-MenuNode 'CBB named PCB leaf' {param($node)
                            if($node.Current.Name -cne 'RA6E2-M41-PCB2-Reuse' -or
                                $node.Current.ControlType.ProgrammaticName -cne 'ControlType.ListItem'){return $false}
                            !@($node.FindAll($descendants,$any) | Where-Object {$_.Current.ClassName -like 'tree-extend-icon-wrap_VNrcH*'}).Count
                        }
                        Select-MenuNode $pcbRow -Double
                        $tab=Find-MenuNode 'CBB PCB tab in the schematic tab strip' $pcbTabMatcher
                    }
                }
                Select-MenuNode $tab
                Assert-MenuPath $root
                [IO.File]::Open((Join-Path $root "capture-cbb-$side-selected.ready"),[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None).Dispose()
                $before=Receive-MenuHostEvent 'cbb-active-before' $side
                Emit-MenuEvent 'cbb-document-selected' @{side=$side;document_uuid=$before.document_uuid;tab_id=$before.tab_id}
                Select-MenuNode (Find-MenuName '文件' 'Text')
                Select-MenuNode (Find-MenuName '导出(E)' 'Text')
                Select-MenuNode (Find-MenuName '网表文件...' 'Text')
                $label=(Find-MenuName '文件名称:' 'Text').Current.BoundingRectangle
                $field=Find-MenuNode 'CBB export filename field' {param($node)
                    $c=$node.Current; $rect=$c.BoundingRectangle
                    $c.ControlType.ProgrammaticName -ceq 'ControlType.Edit' -and
                        [Math]::Abs($rect.Y-$label.Y) -lt 10 -and $rect.X -gt $label.X -and $rect.X -lt ($label.X+190)
                }
                $name="cbb-$side"
                $field.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($name)
                $null=Find-MenuNode 'CBB export filename readback' {param($node)
                    $c=$node.Current; $rect=$c.BoundingRectangle
                    $c.ControlType.ProgrammaticName -ceq 'ControlType.Edit' -and
                        [Math]::Abs($rect.Y-$label.Y) -lt 10 -and $rect.X -gt $label.X -and $rect.X -lt ($label.X+190) -and
                        (Read-MenuValue $node) -ceq $name
                } -WaitMs 3500
                $formatLabel=(Find-MenuName '网表类型:' 'Text').Current.BoundingRectangle
                $value=Find-MenuNode 'CBB netlist format displayed value' {param($node)
                    $c=$node.Current
                    Test-M41EnetDropdownValue $c.Name $c.ControlType.ProgrammaticName $c.BoundingRectangle $formatLabel
                }
                if($value.Current.Name -cne '嘉立创EDA(专业版)(.enet)'){
                    $optionMatch={param($node)
                        $c=$node.Current
                        $c.Name -ceq '嘉立创EDA(专业版)(.enet)' -and $c.ControlType.ProgrammaticName -ceq 'ControlType.Text'
                    }
                    if(Find-MenuNode 'unexpected pre-open ENET option' $optionMatch -IfPresent){throw 'ENET option already visible outside the format dropdown'}
                    Select-MenuNode $value
                    $option=Find-MenuNode 'CBB ENET dropdown option' $optionMatch
                    if($option.Current.BoundingRectangle.Y -le ($formatLabel.Y+8)){throw 'ENET option is not below the format row'}
                    Select-MenuNode $option
                }
                $null=Find-MenuNode 'selected ENET format shown beside its label' {param($node)
                    $c=$node.Current
                    Test-M41EnetDropdownValue $c.Name $c.ControlType.ProgrammaticName $c.BoundingRectangle $formatLabel -RequireEnet
                } -WaitMs 3500
                Select-MenuNode (Find-MenuName '导出' 'Button')
                $saved=Invoke-M41CbbNativeEnetSave -Launch $Launch -HostProcess $HostProcess -ProcessCreatedUtc $HostProcess.StartTime.ToUniversalTime() -Side $side
                Emit-MenuEvent 'cbb-native-save-observed' @{side=$side;bytes=$saved.bytes;sha256=$saved.sha256}
                Assert-MenuPath $root
                [IO.File]::Open((Join-Path $root "capture-cbb-$side-saved.ready"),[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None).Dispose()
                $after=Receive-MenuHostEvent 'cbb-active-after' $side
                if($after.byte_length -ne $saved.bytes -or $after.sha256 -cne $saved.sha256){throw 'CBB native save no longer matches host file observation'}
            } catch {
                $window=Get-MenuWindow
                if($window){
                    $controls=@($window.FindAll($descendants,$any) | Where-Object {
                        $_.Current.Name -match '网表|ENET|导出|文件名称|格式|P1|RA6E2|确定' -and (Test-MenuVisible $_ $window)
                    } | Select-Object -First 32 | ForEach-Object {
                        @{name=$_.Current.Name;type=$_.Current.ControlType.ProgrammaticName}
                    })
                    Emit-MenuEvent 'cbb-menu-incomplete' @{side=$side;controls=$controls}
                }
                throw
            }
        }
        return
    }

    if($operation -ceq 'native-import-save'){
        $project=[string]$Launch.import_project_name
        if($project -cnotmatch '^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$' -or $Launch.import_archive_sha256 -cnotmatch '^[a-f0-9]{64}$'){
            throw 'Native import has no pinned project/archive'
        }
        $archive=Join-Path $root 'input\native-source.epro2'
        Assert-MenuPath $archive
        $archiveHash=(Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
        $targetParent=Join-Path $root 'documents\LCEDA-Pro\projects'
        $target=Join-Path $targetParent $project
        $manifest=Join-Path $target "$project.eprj3"
        if($archiveHash -cne $Launch.import_archive_sha256 -or (Get-Item -LiteralPath $archive).Length -ne $Launch.import_archive_bytes -or
            (Test-Path -LiteralPath $target)){throw 'Staged archive or new project path does not match launch'}
        Select-MenuNode (Find-MenuName '文件' 'Text')
        Select-MenuNode (Find-MenuName '导入(I)' 'Text') -Hover
        Select-MenuNode (Find-MenuName '嘉立创EDA(专业版)...' 'Text')
        $pathField=Find-MenuNode 'native file chooser path' {param($node) $node.Current.AutomationId -eq '1148' -and $node.Current.ClassName -eq 'Edit'} -Picker
        $openButton=Find-MenuNode 'native file chooser open' {param($node) $node.Current.AutomationId -eq '1' -and $node.Current.ClassName -eq 'Button' -and $node.Current.Name -match '打开'} -Picker
        $editHandle=[IntPtr]$pathField.Current.NativeWindowHandle
        $buttonHandle=[IntPtr]$openButton.Current.NativeWindowHandle
        $hostWindow=[IntPtr](Get-MenuWindow).Current.NativeWindowHandle
        if(!$native::PickerControl($editHandle,$hostWindow,$hostId) -or !$native::PickerControl($buttonHandle,$hostWindow,$hostId) -or
           !$native::SameDialog($editHandle,$buttonHandle) -or !$native::ConfirmFilePath($editHandle,$archive) -or
           !$native::PostMessage($buttonHandle,245,[IntPtr]::Zero,[IntPtr]::Zero)){throw 'Could not confirm and submit the owned file chooser'}
        $null=Find-MenuName 'native-source.epro2' 'Edit'
        if(Test-Path -LiteralPath $target){throw 'Destination appeared before the import form'}
        Emit-MenuEvent 'chooser-confirmed' @{path=$archive;sha256=$archiveHash;target_absent=$true}
        Select-MenuNode (Find-MenuName '导入' 'Button')
        $create=Find-MenuName '新建工程' 'RadioButton'
        if((Test-MenuSelected $create) -ceq $false){Select-MenuNode $create}
        $eprj=Find-MenuName 'eprj3（git友好） ?' 'RadioButton'
        if((Test-MenuSelected $eprj) -ceq $false){Select-MenuNode $eprj}
        $formatRect=$eprj.Current.BoundingRectangle
        $label=(Find-MenuNode 'project selector label inside import form' {param($node) $c=$node.Current; $r=$c.BoundingRectangle;
            $c.Name -ceq '工程' -and $c.ControlType.ProgrammaticName -ceq 'ControlType.Text' -and
            $r.X -lt $formatRect.X -and $r.Y -lt $formatRect.Y -and ($formatRect.Y-$r.Y) -lt 65 -and $r.Width -gt $r.Height}).Current.BoundingRectangle
        $nameField=Find-MenuNode 'project name field' {param($node) $c=$node.Current; $c.ControlType.ProgrammaticName -ceq 'ControlType.Edit' -and
            $c.BoundingRectangle.Right -gt $label.Right -and [Math]::Abs($c.BoundingRectangle.Y-$label.Y) -lt 10}
        Select-MenuNode $nameField
        $nameField.SetFocus()
        $focusWait=[Diagnostics.Stopwatch]::StartNew()
        while(!$nameField.Current.HasKeyboardFocus -and $focusWait.ElapsedMilliseconds -lt 2500){Start-Sleep -Milliseconds 80}
        if(!$native::Owned($native::GetForegroundWindow(),$hostId) -or !$nameField.Current.HasKeyboardFocus){throw 'New project name field could not receive focus'}
        # Use literal Unicode input so application keyboard shortcuts do not consume digits.
        [System.Windows.Forms.SendKeys]::SendWait('^a')
        if(!$nameField.Current.HasKeyboardFocus -or !$native::TypeUnicode($project,$hostId)){
            throw 'Could not enter the exact project name in the owned form'
        }
        $folder=(Find-MenuName '工程路径' 'Text').Current.BoundingRectangle
        $folderInput=Find-MenuNode 'project directory field' {param($node) $c=$node.Current; $c.ControlType.ProgrammaticName -ceq 'ControlType.Edit' -and
            [Math]::Abs($c.BoundingRectangle.Y-$folder.Y) -lt 10 -and $c.BoundingRectangle.X -ge $folder.Right -and $c.BoundingRectangle.Width -gt 200}
        $formWait=[Diagnostics.Stopwatch]::StartNew()
        do {
            $nameValue=Read-MenuValue $nameField
            $formChecks=[ordered]@{
                name_matches=$nameValue -ceq $project
                name_length=$nameValue.Length
                directory_matches=(Read-MenuValue $folderInput) -ieq $targetParent
                create_selected=Test-MenuSelected (Find-MenuName '新建工程' 'RadioButton')
                eprj3_selected=Test-MenuSelected (Find-MenuName 'eprj3（git友好） ?' 'RadioButton')
                target_absent=!(Test-Path -LiteralPath $target)
            }
            if($formChecks.name_matches -and $formChecks.directory_matches -and $formChecks.create_selected -and
                $formChecks.eprj3_selected -and $formChecks.target_absent){break}
            if(!$formChecks.target_absent -or $formWait.ElapsedMilliseconds -ge 1500){
                throw ('Native creation form did not match: '+($formChecks|ConvertTo-Json -Compress))
            }
            Start-Sleep -Milliseconds 100
        } while($true)
        Assert-MenuPath $targetParent
        Assert-MenuPath $archive
        if((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant() -cne $archiveHash){throw 'Staged archive changed before native import'}
        Emit-MenuEvent 'create-form-confirmed' @{project=$project;directory=$targetParent;format='eprj3';target_absent=$true}
        Select-MenuNode (Find-MenuName '导入' 'Button')
        $success=Find-MenuNode 'native project-created prompt' {param($node) $node.Current.ControlType.ProgrammaticName -ceq 'ControlType.Text' -and $node.Current.Name -match '^创建成功.*打开新工程'}
        Assert-MenuPath $manifest
        if(!(Test-Path -LiteralPath $manifest -PathType Leaf)){throw 'Native success prompt lacks the new manifest'}
        Emit-MenuEvent 'native-success-observed' @{text=$success.Current.Name;manifest_exists=$true;manifest_path=$manifest}
        Send-MenuSignal 'import'
        Select-MenuNode (Find-MenuName '是' 'Button')
        $null=Find-MenuName $project 'ListItem'
    }

    if($operation -cin 'ra6e2-second-pair-enet','ra6e2-single-pcb3-enet','ra6e2-single-pcb2-enet','ra6e2-single-schematic1-p1-enet'){
        $windowLimit=if($operation -ceq 'ra6e2-second-pair-enet'){12000}else{50000}
        $windowWait=[Diagnostics.Stopwatch]::StartNew()
        while(!(Get-MenuWindow)){
            if($windowWait.ElapsedMilliseconds -ge $windowLimit){throw 'Owned RA6E2 window missing'}
            Start-Sleep -Milliseconds 175
        }
        $sides=if($operation -cin 'ra6e2-single-pcb3-enet','ra6e2-single-pcb2-enet'){'pcb'}elseif($operation -ceq 'ra6e2-single-schematic1-p1-enet'){'schematic'}else{'schematic','pcb'}
        foreach($side in $sides){
            Send-MenuSignal $side
            $null=Receive-MenuHostEvent 'export-sealed' $side
        }
        return
    }

    # Cold start the project through the schematic tree entry; the host owns PCB navigation.
    $sheet=Find-MenuName 'Schematics 1.9.3' 'ListItem'
    $sheetKey=$sheet.GetRuntimeId() -join ':'
    $sheetRect=$sheet.Current.BoundingRectangle
    Select-MenuNode $sheet -Double
    $tab=Find-MenuNode 'opened schematic tab' {param($node)
        $c=$node.Current
        $c.Name -ceq 'Schematic.Schematics 1.9.3' -and ($node.GetRuntimeId() -join ':') -cne $sheetKey -and
            $c.BoundingRectangle.X -gt $sheetRect.Right -and $c.BoundingRectangle.Y -lt $sheetRect.Y
    }
    Select-MenuNode $tab
    # A control marker requests one action; only the live typed receipt completes it.
    foreach($side in 'schematic','pcb'){
        if($operation -ceq 'native-import-save'){
            Send-MenuSignal "$side-save"
            $saved=Receive-MenuHostEvent 'native-save-result' $side
            if($saved.response.saved -isnot [bool] -or !$saved.response.saved){throw "Owned $side save did not return saved:true"}
        }else{
            Send-MenuSignal $side
            $null=Receive-MenuHostEvent 'export-sealed' $side
        }
    }
}
