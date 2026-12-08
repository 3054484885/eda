param([string]$BuildDirectory = '')
$ErrorActionPreference = 'Stop'
$changeRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
. (Join-Path $changeRepo 'scripts/project-env.ps1')
if (!$BuildDirectory) { $BuildDirectory = Join-Path $changeRepo '.runtime/change-k1-kernel/build' }
$changeBuildDir = [IO.Path]::GetFullPath($BuildDirectory)
if ([IO.Path]::GetPathRoot($changeBuildDir) -ine 'D:\') { throw 'Build output must stay on D:.' }
foreach ($changePath in @($changeRepo, $changeBuildDir)) {
    if ($changePath -match '["%\r\n]') { throw 'Build path contains unsupported command-file characters.' }
}
New-Item -ItemType Directory -Force -Path $changeBuildDir | Out-Null
$changeCMake = Get-Command cmake.exe -ErrorAction SilentlyContinue
if ($changeCMake) { $changeCMake = $changeCMake.Source }
elseif (Test-Path 'D:\Program Files\CMake\bin\cmake.exe') { $changeCMake = 'D:\Program Files\CMake\bin\cmake.exe' }
else { throw 'Preinstalled CMake required; this script does not install tools.' }
$changeVcvars = $null
if (!$env:VSCMD_VER -or !(Get-Command cl.exe -ErrorAction SilentlyContinue)) {
    $changeVcvarsCandidates = @('D:\VS\BuildTools\VC\Auxiliary\Build\vcvars64.bat')
    $changeVswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    if (Test-Path $changeVswhere) {
        $changeInstall = & $changeVswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
        if ($changeInstall) { $changeVcvarsCandidates += Join-Path $changeInstall 'VC\Auxiliary\Build\vcvars64.bat' }
    }
    $changeVcvars = $changeVcvarsCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if (!$changeVcvars) { throw 'Preinstalled MSVC x64 toolchain required.' }
}
$changeCTest = Join-Path (Split-Path -Parent $changeCMake) 'ctest.exe'
$changeCommands = @('@echo off')
if ($changeVcvars) {
    $changeCommands += 'call "' + $changeVcvars + '"'
    $changeCommands += 'if errorlevel 1 exit /b %errorlevel%'
}
$changeCommands += '"' + $changeCMake + '" -S "' + (Join-Path $changeRepo 'core/change') + '" -B "' + $changeBuildDir + '" -G "NMake Makefiles" -DCMAKE_BUILD_TYPE=Release'
$changeCommands += 'if errorlevel 1 exit /b %errorlevel%'
$changeCommands += '"' + $changeCMake + '" --build "' + $changeBuildDir + '"'
$changeCommands += 'if errorlevel 1 exit /b %errorlevel%'
$changeCommands += '"' + $changeCTest + '" --test-dir "' + $changeBuildDir + '" --output-on-failure'
$changeCmd = Join-Path $changeBuildDir 'build-change.cmd'
$changeCommands | Set-Content -LiteralPath $changeCmd -Encoding ascii
& cmd.exe /d /c $changeCmd 2>&1 | Tee-Object -FilePath (Join-Path $changeBuildDir 'build.log')
if ($LASTEXITCODE -ne 0) { throw "Change build/test failed: $LASTEXITCODE" }
Write-Output (Join-Path $changeBuildDir 'eda_change_cli.exe')
