param(
  [string]$ProjectRoot = (Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)))
)
$ErrorActionPreference = 'Stop'
$ProjectRoot = [IO.Path]::GetFullPath($ProjectRoot)
if ([IO.Path]::GetPathRoot($ProjectRoot) -ine 'D:\') { throw 'Project root must be on D:' }
$adapterRoot = Join-Path $ProjectRoot 'adapters\jlceda'
$runner = Join-Path $adapterRoot 'build\e5_job_runner.exe'
if (-not (Test-Path -LiteralPath $runner -PathType Leaf)) { throw 'Build E5 runner before testing' }
$pwsh = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path -LiteralPath $pwsh -PathType Leaf)) { throw 'Windows PowerShell executable is unavailable' }

function Invoke-RunnerCase([string]$Name, [string[]]$Arguments, [int]$ExpectedExit, [long]$MinimumMs = 0) {
  $watch = [Diagnostics.Stopwatch]::StartNew()
  $lines = @('ACK' | & $runner @Arguments)
  $wrapperExit = $LASTEXITCODE
  $watch.Stop()
  if ($wrapperExit -ne 0) { throw "$Name wrapper exit $wrapperExit, output $($lines -join ' ')" }
  if ($lines.Count -ne 1) { throw "$Name expected one JSON line, got $($lines.Count)" }
  $receipt = $lines[0] | ConvertFrom-Json
  if ($receipt.kind -ne 'e5-job-runner' -or $receipt.state -ne 'candidate' -or $receipt.active_process_count -ne 0 -or
      $receipt.assignment_complete -ne $true -or $receipt.query_complete -ne $true -or
      $receipt.breakaway_ok_flag_set -ne $false -or $receipt.silent_breakaway_ok_flag_set -ne $false -or
      $receipt.job_limit_flags -ne 0x2000 -or
      $receipt.engineering_verified -ne $false -or $receipt.exit_code -ne $ExpectedExit -or $watch.ElapsedMilliseconds -lt $MinimumMs) {
    throw "$Name failed candidate contract, expected child exit $ExpectedExit and >= ${MinimumMs}ms, got $($lines -join ' ') after $($watch.ElapsedMilliseconds)ms"
  }
  Write-Output "PASS $Name exit=$ExpectedExit elapsed_ms=$($watch.ElapsedMilliseconds) pid=$($receipt.root_pid)"
}

Invoke-RunnerCase 'short-child-zero-exit' @($pwsh,'-NoLogo','-NoProfile','-Command','exit 0') 0
Invoke-RunnerCase 'short-child-nonzero-exit' @($pwsh,'-NoLogo','-NoProfile','-Command','exit 7') 7
$descendantCommand = 'Start-Process -FilePath $PSHOME\powershell.exe -ArgumentList @(''-NoProfile'',''-Command'',''Start-Sleep -Milliseconds 900'') -WindowStyle Hidden; exit 0'
Invoke-RunnerCase 'parent-exits-before-descendant' @($pwsh,'-NoLogo','-NoProfile','-Command',$descendantCommand) 0 700
$missing = Join-Path $ProjectRoot 'missing-e5-child.exe'
$failureLines = @(& $runner $missing)
if ($LASTEXITCODE -ne 5 -or $failureLines.Count -ne 1) { throw "Missing executable did not fail closed, exit $LASTEXITCODE" }
$failure = $failureLines[0] | ConvertFrom-Json
if ($failure.state -ne 'blocked' -or $failure.stage -ne 'create-process-suspended' -or $failure.engineering_verified -ne $false) {
  throw "Missing executable returned an invalid failure receipt $($failureLines -join ' ')"
}
Write-Output 'PASS missing-executable-fails-closed'
