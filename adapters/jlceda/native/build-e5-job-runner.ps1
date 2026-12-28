param(
  [string]$ProjectRoot = (Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)))
)
$ErrorActionPreference = 'Stop'
$ProjectRoot = [IO.Path]::GetFullPath($ProjectRoot)
if ([IO.Path]::GetPathRoot($ProjectRoot) -ine 'D:\') { throw 'Project root must be on D:' }
$adapterRoot = Join-Path $ProjectRoot 'adapters\jlceda'
$source = Join-Path $adapterRoot 'native\e5_job_runner.cpp'
$outputDirectory = Join-Path $adapterRoot 'build'
$output = Join-Path $outputDirectory 'e5_job_runner.exe'
$object = Join-Path $outputDirectory 'e5_job_runner.obj'
$vswhere = 'C:\Program Files (x86)\Microsoft Visual Studio\Installer\vswhere.exe'
if (-not (Test-Path -LiteralPath $vswhere -PathType Leaf)) { throw 'Preinstalled Visual Studio locator is unavailable' }
$vsRoot = (& $vswhere -latest -products * -property installationPath | Select-Object -First 1)
if ($LASTEXITCODE -ne 0 -or -not $vsRoot) { throw 'Preinstalled Visual Studio Build Tools are unavailable' }
$devCmd = Join-Path $vsRoot 'Common7\Tools\VsDevCmd.bat'
if (-not (Test-Path -LiteralPath $devCmd -PathType Leaf)) { throw 'VsDevCmd is unavailable' }
New-Item -ItemType Directory -Path $outputDirectory -Force | Out-Null
$env:TEMP = Join-Path $ProjectRoot '.runtime\tmp'
$env:TMP = $env:TEMP
New-Item -ItemType Directory -Path $env:TEMP -Force | Out-Null
$env:VSCMD_SKIP_SENDTELEMETRY = '1'
$command = '"{0}" -no_logo -arch=x64 -host_arch=x64 && cl.exe /nologo /std:c++20 /EHsc /W4 /WX /Brepro /Fe:"{1}" /Fo:"{2}" "{3}"' -f $devCmd,$output,$object,$source
& $env:ComSpec /d /s /c $command
if ($LASTEXITCODE -ne 0) { throw "Native build failed with exit code $LASTEXITCODE" }
$item = Get-Item -LiteralPath $output
if (-not $item.FullName.StartsWith($adapterRoot, [StringComparison]::OrdinalIgnoreCase)) { throw 'Native output escaped adapter build directory' }
$stream = [IO.File]::OpenRead($output)
try {
  $algorithm = [Security.Cryptography.SHA256]::Create()
  try { $hash = [BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() }
  finally { $algorithm.Dispose() }
}
finally { $stream.Dispose() }
Write-Output "Built $($item.FullName)"
Write-Output "SHA256 $hash"
