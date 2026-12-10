param([string]$BuildDirectory = '')
$ErrorActionPreference = 'Stop'
$netpartitionRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
. (Join-Path $netpartitionRepo 'scripts/project-env.ps1')
if (!$BuildDirectory) { $BuildDirectory = Join-Path $netpartitionRepo '.runtime/netpartition-k1-kernel/build' }
$netpartitionBuildDir = [IO.Path]::GetFullPath($BuildDirectory)
if ([IO.Path]::GetPathRoot($netpartitionBuildDir) -ine 'D:\') { throw 'Build output must stay on D:.' }
foreach ($netpartitionPath in @($netpartitionRepo, $netpartitionBuildDir)) {
    if ($netpartitionPath -match '["%\r\n]') { throw 'Build path contains unsupported command-file characters.' }
}
New-Item -ItemType Directory -Force -Path $netpartitionBuildDir | Out-Null
$netpartitionCMake = Get-Command cmake.exe -ErrorAction SilentlyContinue
if ($netpartitionCMake) { $netpartitionCMake = $netpartitionCMake.Source }
elseif (Test-Path 'D:\Program Files\CMake\bin\cmake.exe') { $netpartitionCMake = 'D:\Program Files\CMake\bin\cmake.exe' }
else { throw 'Preinstalled CMake required; this script does not install tools.' }
$netpartitionVcvars = $null
if (!$env:VSCMD_VER -or !(Get-Command cl.exe -ErrorAction SilentlyContinue)) {
    $netpartitionVcvarsCandidates = @('D:\VS\BuildTools\VC\Auxiliary\Build\vcvars64.bat')
    $netpartitionVswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    if (Test-Path $netpartitionVswhere) {
        $netpartitionInstall = & $netpartitionVswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
        if ($netpartitionInstall) { $netpartitionVcvarsCandidates += Join-Path $netpartitionInstall 'VC\Auxiliary\Build\vcvars64.bat' }
    }
    $netpartitionVcvars = $netpartitionVcvarsCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if (!$netpartitionVcvars) { throw 'Preinstalled MSVC x64 toolchain required.' }
}
$netpartitionCTest = Join-Path (Split-Path -Parent $netpartitionCMake) 'ctest.exe'
$netpartitionCommands = @('@echo off')
if ($netpartitionVcvars) {
    $netpartitionCommands += 'call "' + $netpartitionVcvars + '"'
    $netpartitionCommands += 'if errorlevel 1 exit /b %errorlevel%'
}
$netpartitionCommands += '"' + $netpartitionCMake + '" -S "' + (Join-Path $netpartitionRepo 'core/netpartition') + '" -B "' + $netpartitionBuildDir + '" -G "NMake Makefiles" -DCMAKE_BUILD_TYPE=Release'
$netpartitionCommands += 'if errorlevel 1 exit /b %errorlevel%'
$netpartitionCommands += '"' + $netpartitionCMake + '" --build "' + $netpartitionBuildDir + '"'
$netpartitionCommands += 'if errorlevel 1 exit /b %errorlevel%'
$netpartitionCommands += '"' + $netpartitionCTest + '" --test-dir "' + $netpartitionBuildDir + '" --output-on-failure --no-tests=error'
$netpartitionCmd = Join-Path $netpartitionBuildDir 'build-netpartition.cmd'
$netpartitionCommands | Set-Content -LiteralPath $netpartitionCmd -Encoding ascii
& cmd.exe /d /c $netpartitionCmd 2>&1 | Tee-Object -FilePath (Join-Path $netpartitionBuildDir 'build.log')
if ($LASTEXITCODE -ne 0) { throw "Netpartition build/test failed: $LASTEXITCODE" }
Write-Output (Join-Path $netpartitionBuildDir 'eda_netpartition_cli.exe')
