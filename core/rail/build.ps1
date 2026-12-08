param([string]$BuildDirectory = '')
$ErrorActionPreference = 'Stop'
$railRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
. (Join-Path $railRepo 'scripts/project-env.ps1')
if (!$BuildDirectory) { $BuildDirectory = Join-Path $railRepo '.runtime/rail-k1-kernel/build' }
$railBuildDir = [IO.Path]::GetFullPath($BuildDirectory)
if ([IO.Path]::GetPathRoot($railBuildDir) -ine 'D:\') { throw 'Build output must stay on D:.' }
foreach ($railPath in @($railRepo, $railBuildDir)) {
    if ($railPath -match '["%\r\n]') { throw 'Build path contains unsupported command-file characters.' }
}
New-Item -ItemType Directory -Force -Path $railBuildDir | Out-Null
$railCMake = Get-Command cmake.exe -ErrorAction SilentlyContinue
if ($railCMake) { $railCMake = $railCMake.Source }
elseif (Test-Path 'D:\Program Files\CMake\bin\cmake.exe') { $railCMake = 'D:\Program Files\CMake\bin\cmake.exe' }
else { throw 'Preinstalled CMake required; this script does not install tools.' }
$railVcvars = $null
if (!$env:VSCMD_VER -or !(Get-Command cl.exe -ErrorAction SilentlyContinue)) {
    $railVcvarsCandidates = @('D:\VS\BuildTools\VC\Auxiliary\Build\vcvars64.bat')
    $railVswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    if (Test-Path $railVswhere) {
        $railInstall = & $railVswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
        if ($railInstall) { $railVcvarsCandidates += Join-Path $railInstall 'VC\Auxiliary\Build\vcvars64.bat' }
    }
    $railVcvars = $railVcvarsCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if (!$railVcvars) { throw 'Preinstalled MSVC x64 toolchain required.' }
}
$railCTest = Join-Path (Split-Path -Parent $railCMake) 'ctest.exe'
$railCommands = @('@echo off')
if ($railVcvars) {
    $railCommands += 'call "' + $railVcvars + '"'
    $railCommands += 'if errorlevel 1 exit /b %errorlevel%'
}
$railCommands += '"' + $railCMake + '" -S "' + (Join-Path $railRepo 'core/rail') + '" -B "' + $railBuildDir + '" -G "NMake Makefiles" -DCMAKE_BUILD_TYPE=Release'
$railCommands += 'if errorlevel 1 exit /b %errorlevel%'
$railCommands += '"' + $railCMake + '" --build "' + $railBuildDir + '"'
$railCommands += 'if errorlevel 1 exit /b %errorlevel%'
$railCommands += '"' + $railCTest + '" --test-dir "' + $railBuildDir + '" --output-on-failure'
$railCmd = Join-Path $railBuildDir 'build-rail.cmd'
$railCommands | Set-Content -LiteralPath $railCmd -Encoding ascii
& cmd.exe /d /c $railCmd 2>&1 | Tee-Object -FilePath (Join-Path $railBuildDir 'build.log')
if ($LASTEXITCODE -ne 0) { throw "Rail build/test failed: $LASTEXITCODE" }
Write-Output (Join-Path $railBuildDir 'eda_rail_cli.exe')
