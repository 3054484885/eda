param([string]$BuildDirectory = '')
$ErrorActionPreference = 'Stop'
$endpointRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
. (Join-Path $endpointRepo 'scripts/project-env.ps1')
if (!$BuildDirectory) { $BuildDirectory = Join-Path $endpointRepo '.runtime/endpoint-k1-kernel/build' }
$endpointBuildDir = [IO.Path]::GetFullPath($BuildDirectory)
if ([IO.Path]::GetPathRoot($endpointBuildDir) -ine 'D:\') { throw 'Build output must stay on D:.' }
foreach ($endpointPath in @($endpointRepo, $endpointBuildDir)) {
    if ($endpointPath -match '["%\r\n]') { throw 'Build path contains unsupported command-file characters.' }
}
New-Item -ItemType Directory -Force -Path $endpointBuildDir | Out-Null
$endpointCMake = Get-Command cmake.exe -ErrorAction SilentlyContinue
if ($endpointCMake) { $endpointCMake = $endpointCMake.Source }
elseif (Test-Path 'D:\Program Files\CMake\bin\cmake.exe') { $endpointCMake = 'D:\Program Files\CMake\bin\cmake.exe' }
else { throw 'Preinstalled CMake required; this script does not install tools.' }
$endpointVcvars = $null
if (!$env:VSCMD_VER -or !(Get-Command cl.exe -ErrorAction SilentlyContinue)) {
    $endpointVcvarsCandidates = @('D:\VS\BuildTools\VC\Auxiliary\Build\vcvars64.bat')
    $endpointVswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    if (Test-Path $endpointVswhere) {
        $endpointInstall = & $endpointVswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
        if ($endpointInstall) { $endpointVcvarsCandidates += Join-Path $endpointInstall 'VC\Auxiliary\Build\vcvars64.bat' }
    }
    $endpointVcvars = $endpointVcvarsCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if (!$endpointVcvars) { throw 'Preinstalled MSVC x64 toolchain required.' }
}
$endpointCTest = Join-Path (Split-Path -Parent $endpointCMake) 'ctest.exe'
$endpointCommands = @('@echo off')
if ($endpointVcvars) {
    $endpointCommands += 'call "' + $endpointVcvars + '"'
    $endpointCommands += 'if errorlevel 1 exit /b %errorlevel%'
}
$endpointCommands += '"' + $endpointCMake + '" -S "' + (Join-Path $endpointRepo 'core/endpoint') + '" -B "' + $endpointBuildDir + '" -G "NMake Makefiles" -DCMAKE_BUILD_TYPE=Release'
$endpointCommands += 'if errorlevel 1 exit /b %errorlevel%'
$endpointCommands += '"' + $endpointCMake + '" --build "' + $endpointBuildDir + '"'
$endpointCommands += 'if errorlevel 1 exit /b %errorlevel%'
$endpointCommands += '"' + $endpointCTest + '" --test-dir "' + $endpointBuildDir + '" --output-on-failure --no-tests=error'
$endpointCmd = Join-Path $endpointBuildDir 'build-endpoint.cmd'
$endpointCommands | Set-Content -LiteralPath $endpointCmd -Encoding ascii
& cmd.exe /d /c $endpointCmd 2>&1 | Tee-Object -FilePath (Join-Path $endpointBuildDir 'build.log')
if ($LASTEXITCODE -ne 0) { throw "Endpoint build/test failed: $LASTEXITCODE" }
Write-Output (Join-Path $endpointBuildDir 'eda_endpoint_cli.exe')
