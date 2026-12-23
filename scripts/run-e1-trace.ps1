#requires -Version 7.4
[CmdletBinding(DefaultParameterSetName='Canary')]
param(
 [Parameter(Mandatory,ParameterSetName='Canary')][switch]$Canary,
 [Parameter(Mandatory,ParameterSetName='Host')][hashtable]$ScopedParameters
)
$ErrorActionPreference='Stop'
if(!$IsWindows -or [IntPtr]::Size -ne 8 -or $PSScriptRoot -notlike 'D:\*'){
 throw 'Requires 64-bit Windows and a D: checkout'
}
$synthetic=$PSCmdlet.ParameterSetName -eq 'Canary'
if($synthetic -and !$Canary){throw 'Explicit canary selection required'}
if(!$synthetic){
 if(!$ScopedParameters.RunName -or !$ScopedParameters.CaptureEnet -or !$ScopedParameters.ArchiveOnly -or
    !$ScopedParameters.CapturePageSource -or !$ScopedParameters.ExpectedCaptureProjectUuid -or $ScopedParameters.PreflightOnly){
  throw 'Requires pinned scoped archive capture'
 }
 $preflight=$ScopedParameters.Clone()
 $preflight.PreflightOnly=$true
 $check=& "$PSScriptRoot/run-scoped-host-export.ps1" @preflight | ConvertFrom-Json
 if($check.status -cne 'offline-page-preflight-only' -or $check.concurrent_host_count -ne 0 -or
    $check.expected_project_uuid -cne $ScopedParameters.ExpectedCaptureProjectUuid){
  throw 'Scoped preflight failed or EDA already active'
 }
}
. "$PSScriptRoot/project-env.ps1"
# EVENT_TRACE_PROPERTIES with trailing UTF-16 buffers. StartTraceW and STOP
# share one unique handle. Never stop a named session on start failure.
if(!('E1TraceNative' -as [type])){
 Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
[StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
public sealed class E1TraceNative {
 public uint Size, ProviderId;
 public ulong Context, Timestamp;
 public Guid Id = Guid.NewGuid();
 public uint Clock = 1, Flags = 0x20000;
 public uint BufferKB = 128, Min = 32, Max = 128, MaxMB = 1024;
 public uint Mode = 0x02000001, Flush = 1;
 // Process/thread, disk I/O with file names, file I/O and initiation.
 public uint Enable = 0x06000303, Age, Buffers, Free, Lost, Written, FileLost, LiveLost;
 public IntPtr Thread;
 public uint FileOffset, NameOffset;
 [MarshalAs(UnmanagedType.ByValTStr, SizeConst=1024)] public string Name = "";
 [MarshalAs(UnmanagedType.ByValTStr, SizeConst=1024)] public string File = "";
 public E1TraceNative(string path) {
  Size=(uint)Marshal.SizeOf(typeof(E1TraceNative));
  NameOffset=(uint)Marshal.OffsetOf(typeof(E1TraceNative),"Name").ToInt32();
  FileOffset=(uint)Marshal.OffsetOf(typeof(E1TraceNative),"File").ToInt32();
  if(NameOffset!=120 || FileOffset!=2168 || path.Length>=1024) throw new InvalidOperationException();
  File=path;
 }
 [DllImport("advapi32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
 public static extern uint StartTraceW(out ulong handle, string name, [In,Out] E1TraceNative p);
 [DllImport("advapi32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
 static extern uint ControlTraceW(ulong handle, string name, [In,Out] E1TraceNative p, uint op);
 // PowerShell binds $null as an empty string for string parameters.
 public uint Stop(ulong handle) => ControlTraceW(handle, null, this, 1);
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
 static extern uint QueryDosDeviceW(string drive, StringBuilder target, int count);
 public static string Volume() {
  var text=new StringBuilder(4096);
  if(QueryDosDeviceW("D:",text,text.Capacity)==0) throw new System.ComponentModel.Win32Exception();
  return text.ToString();
 }
}
'@
}
$name='EDA-E1-'+[guid]::NewGuid().ToString('N')
$dir=Join-Path 'D:\' $name
$null=New-Item -ItemType Directory -Path $dir
$etl=Join-Path $dir source.etl
$p=[E1TraceNative]::new($etl)
[uint64]$handle=0
$rec=[ordered]@{run=$name;synthetic=$synthetic;controllerPid=$PID;engineering_verified=$false;workloadReturned=$false}
Write-Verbose "E1 output $dir"
try {
 $rec.start=[E1TraceNative]::StartTraceW([ref]$handle,$name,$p)
 if($rec.start -ne 0){throw "StartTraceW failed $($rec.start)"}
 try {
  $rec.mappingBefore=[E1TraceNative]::Volume()
  $rec.mappingBeforeUtc=[datetime]::UtcNow.ToString('o')
  if($synthetic){
   $data=& node "$PSScriptRoot/e1-observer-canary.mjs" $dir
   $rec.canaryExit=$LASTEXITCODE
   if($LASTEXITCODE -ne 0){throw 'Canary failed'}
   [IO.File]::WriteAllText((Join-Path $dir canary.json),$data)
  }else{
   $rec.runName=$ScopedParameters.RunName
   $rec.expectedProject=$ScopedParameters.ExpectedCaptureProjectUuid
   & "$PSScriptRoot/run-scoped-host-export.ps1" @ScopedParameters
  }
  $rec.workloadReturned=$true
 }finally{
  try{
   $rec.mappingAfter=[E1TraceNative]::Volume()
   $rec.mappingAfterUtc=[datetime]::UtcNow.ToString('o')
  }finally{
   $rec.stop=$p.Stop($handle)
   $rec.mode=$p.Mode
   $rec.eventsLost=$p.Lost
   $rec.logBuffersLost=$p.FileLost
   $rec.buffersWritten=$p.Written
  }
 }
 if($rec.stop -ne 0 -or $rec.eventsLost -or $rec.logBuffersLost -or !$rec.buffersWritten -or
    $rec.mappingBefore -cne $rec.mappingAfter -or $rec.mappingBefore -notmatch '^\\Device\\HarddiskVolume\d+$'){
  throw "Trace stop, loss or volume check failed. Check $dir/receipt.json and session $name"
 }
}finally{
 try{
  if($rec.stop -eq 0 -and (Test-Path -LiteralPath $etl)){
   $rec.bytes=(Get-Item -LiteralPath $etl).Length
   $rec.sha256=(Get-FileHash -LiteralPath $etl).Hash
  }
 }finally{
  [IO.File]::WriteAllText((Join-Path $dir receipt.json),($rec|ConvertTo-Json))
 }
}
$rec | ConvertTo-Json -Compress
