param([string]$BuildDirectory = '')
$ErrorActionPreference = 'Stop'
$pcbTransformRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
. (Join-Path $pcbTransformRepo 'scripts/project-env.ps1')
if (!$BuildDirectory) { $BuildDirectory = Join-Path $pcbTransformRepo '.runtime/pcb-transform-kernel/build' }
$pcbTransformBuildDir = [IO.Path]::GetFullPath($BuildDirectory)
if ([IO.Path]::GetPathRoot($pcbTransformBuildDir) -ine 'D:\') { throw 'Build output must stay on D:.' }
foreach ($pcbTransformPath in @($pcbTransformRepo, $pcbTransformBuildDir)) {
    if ($pcbTransformPath -match '["%\r\n]') { throw 'Build path contains unsupported command-file characters.' }
}
New-Item -ItemType Directory -Force -Path $pcbTransformBuildDir | Out-Null
$pcbTransformCMake = Get-Command cmake.exe -ErrorAction SilentlyContinue
if ($pcbTransformCMake) { $pcbTransformCMake = $pcbTransformCMake.Source }
elseif (Test-Path 'D:\Program Files\CMake\bin\cmake.exe') { $pcbTransformCMake = 'D:\Program Files\CMake\bin\cmake.exe' }
else { throw 'Preinstalled CMake required; this script does not install tools.' }
$pcbTransformVcvars = $null
if (!$env:VSCMD_VER -or !(Get-Command cl.exe -ErrorAction SilentlyContinue)) {
    $pcbTransformVcvarsCandidates = @('D:\VS\BuildTools\VC\Auxiliary\Build\vcvars64.bat')
    $pcbTransformVswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    if (Test-Path $pcbTransformVswhere) {
        $pcbTransformInstall = & $pcbTransformVswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
        if ($pcbTransformInstall) { $pcbTransformVcvarsCandidates += Join-Path $pcbTransformInstall 'VC\Auxiliary\Build\vcvars64.bat' }
    }
    $pcbTransformVcvars = $pcbTransformVcvarsCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if (!$pcbTransformVcvars) { throw 'Preinstalled MSVC x64 toolchain required.' }
}
$pcbTransformCTest = Join-Path (Split-Path -Parent $pcbTransformCMake) 'ctest.exe'
$pcbTransformCommands = @('@echo off')
if ($pcbTransformVcvars) {
    $pcbTransformCommands += 'call "' + $pcbTransformVcvars + '"'
    $pcbTransformCommands += 'if errorlevel 1 exit /b %errorlevel%'
}
$pcbTransformCommands += '"' + $pcbTransformCMake + '" -S "' + (Join-Path $pcbTransformRepo 'core/pcb-transform') + '" -B "' + $pcbTransformBuildDir + '" -G "NMake Makefiles" -DCMAKE_BUILD_TYPE=Release'
$pcbTransformCommands += 'if errorlevel 1 exit /b %errorlevel%'
$pcbTransformCommands += '"' + $pcbTransformCMake + '" --build "' + $pcbTransformBuildDir + '"'
$pcbTransformCommands += 'if errorlevel 1 exit /b %errorlevel%'
$pcbTransformCommands += '"' + $pcbTransformCTest + '" --test-dir "' + $pcbTransformBuildDir + '" --output-on-failure --no-tests=error'
$pcbTransformCmd = Join-Path $pcbTransformBuildDir 'build-pcbTransform.cmd'
$pcbTransformCommands | Set-Content -LiteralPath $pcbTransformCmd -Encoding ascii
& cmd.exe /d /c $pcbTransformCmd 2>&1 | Tee-Object -FilePath (Join-Path $pcbTransformBuildDir 'build.log')
if ($LASTEXITCODE -ne 0) { throw "PcbTransform build/test failed: $LASTEXITCODE" }
Write-Output (Join-Path $pcbTransformBuildDir 'eda_pcb_transform_cli.exe')
