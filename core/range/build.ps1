param([string]$BuildDirectory = '')
$ErrorActionPreference = 'Stop'
$rangeRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
. (Join-Path $rangeRepo 'scripts/project-env.ps1')
if (!$BuildDirectory) { $BuildDirectory = Join-Path $rangeRepo '.runtime/range-k1-kernel/build' }
$rangeBuildDir = [IO.Path]::GetFullPath($BuildDirectory)
if ([IO.Path]::GetPathRoot($rangeBuildDir) -ine 'D:\') { throw 'Build output must stay on D:.' }
foreach ($rangePath in @($rangeRepo, $rangeBuildDir)) {
    if ($rangePath -match '["%\r\n]') { throw 'Build path contains unsupported command-file characters.' }
}
New-Item -ItemType Directory -Force -Path $rangeBuildDir | Out-Null
$rangeCMake = Get-Command cmake.exe -ErrorAction SilentlyContinue
if ($rangeCMake) { $rangeCMake = $rangeCMake.Source }
elseif (Test-Path 'D:\Program Files\CMake\bin\cmake.exe') { $rangeCMake = 'D:\Program Files\CMake\bin\cmake.exe' }
else { throw 'Preinstalled CMake required; this script does not install tools.' }
$rangeVcvars = $null
if (!$env:VSCMD_VER -or !(Get-Command cl.exe -ErrorAction SilentlyContinue)) {
    $rangeVcvarsCandidates = @('D:\VS\BuildTools\VC\Auxiliary\Build\vcvars64.bat')
    $rangeVswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    if (Test-Path $rangeVswhere) {
        $rangeInstall = & $rangeVswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
        if ($rangeInstall) { $rangeVcvarsCandidates += Join-Path $rangeInstall 'VC\Auxiliary\Build\vcvars64.bat' }
    }
    $rangeVcvars = $rangeVcvarsCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if (!$rangeVcvars) { throw 'Preinstalled MSVC x64 toolchain required.' }
}
$rangeCTest = Join-Path (Split-Path -Parent $rangeCMake) 'ctest.exe'
$rangeCommands = @('@echo off')
if ($rangeVcvars) {
    $rangeCommands += 'call "' + $rangeVcvars + '"'
    $rangeCommands += 'if errorlevel 1 exit /b %errorlevel%'
}
$rangeCommands += '"' + $rangeCMake + '" -S "' + (Join-Path $rangeRepo 'core/range') + '" -B "' + $rangeBuildDir + '" -G "NMake Makefiles" -DCMAKE_BUILD_TYPE=Release'
$rangeCommands += 'if errorlevel 1 exit /b %errorlevel%'
$rangeCommands += '"' + $rangeCMake + '" --build "' + $rangeBuildDir + '"'
$rangeCommands += 'if errorlevel 1 exit /b %errorlevel%'
$rangeCommands += '"' + $rangeCTest + '" --test-dir "' + $rangeBuildDir + '" --output-on-failure'
$rangeCmd = Join-Path $rangeBuildDir 'build-range.cmd'
$rangeCommands | Set-Content -LiteralPath $rangeCmd -Encoding ascii
& cmd.exe /d /c $rangeCmd 2>&1 | Tee-Object -FilePath (Join-Path $rangeBuildDir 'build.log')
if ($LASTEXITCODE -ne 0) { throw "Range build/test failed: $LASTEXITCODE" }
Write-Output (Join-Path $rangeBuildDir 'eda_range_cli.exe')
