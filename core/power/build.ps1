param([string]$BuildDirectory = '')
$ErrorActionPreference = 'Stop'
$powerRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
. (Join-Path $powerRepo 'scripts/project-env.ps1')
if (!$BuildDirectory) { $BuildDirectory = Join-Path $powerRepo '.runtime/power-k1-kernel/build' }
$powerBuildDir = [IO.Path]::GetFullPath($BuildDirectory)
if ([IO.Path]::GetPathRoot($powerBuildDir) -ine 'D:\') { throw 'Build output must stay on D:.' }
foreach ($powerPath in @($powerRepo, $powerBuildDir)) {
    if ($powerPath -match '["%\r\n]') { throw 'Build path contains unsupported command-file characters.' }
}
New-Item -ItemType Directory -Force -Path $powerBuildDir | Out-Null
$powerCMake = Get-Command cmake.exe -ErrorAction SilentlyContinue
if ($powerCMake) { $powerCMake = $powerCMake.Source }
elseif (Test-Path 'D:\Program Files\CMake\bin\cmake.exe') { $powerCMake = 'D:\Program Files\CMake\bin\cmake.exe' }
else { throw 'Preinstalled CMake required; this script does not install tools.' }
$powerVcvars = $null
if (!$env:VSCMD_VER -or !(Get-Command cl.exe -ErrorAction SilentlyContinue)) {
    $powerVcvarsCandidates = @('D:\VS\BuildTools\VC\Auxiliary\Build\vcvars64.bat')
    $powerVswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    if (Test-Path $powerVswhere) {
        $powerInstall = & $powerVswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
        if ($powerInstall) { $powerVcvarsCandidates += Join-Path $powerInstall 'VC\Auxiliary\Build\vcvars64.bat' }
    }
    $powerVcvars = $powerVcvarsCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if (!$powerVcvars) { throw 'Preinstalled MSVC x64 toolchain required.' }
}
$powerCTest = Join-Path (Split-Path -Parent $powerCMake) 'ctest.exe'
$powerCommands = @('@echo off')
if ($powerVcvars) {
    $powerCommands += 'call "' + $powerVcvars + '"'
    $powerCommands += 'if errorlevel 1 exit /b %errorlevel%'
}
$powerCommands += '"' + $powerCMake + '" -S "' + (Join-Path $powerRepo 'core/power') + '" -B "' + $powerBuildDir + '" -G "NMake Makefiles" -DCMAKE_BUILD_TYPE=Release'
$powerCommands += 'if errorlevel 1 exit /b %errorlevel%'
$powerCommands += '"' + $powerCMake + '" --build "' + $powerBuildDir + '"'
$powerCommands += 'if errorlevel 1 exit /b %errorlevel%'
$powerCommands += '"' + $powerCTest + '" --test-dir "' + $powerBuildDir + '" --output-on-failure'
$powerCmd = Join-Path $powerBuildDir 'build-power.cmd'
$powerCommands | Set-Content -LiteralPath $powerCmd -Encoding ascii
& cmd.exe /d /c $powerCmd 2>&1 | Tee-Object -FilePath (Join-Path $powerBuildDir 'build.log')
if ($LASTEXITCODE -ne 0) { throw "Power build/test failed: $LASTEXITCODE" }
Write-Output (Join-Path $powerBuildDir 'eda_power_cli.exe')
