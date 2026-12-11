param([string]$BuildDirectory = '')
$ErrorActionPreference = 'Stop'
$annotationPlacementRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
. (Join-Path $annotationPlacementRepo 'scripts/project-env.ps1')
if (!$BuildDirectory) { $BuildDirectory = Join-Path $annotationPlacementRepo '.runtime/r132-kernel/build' }
$annotationPlacementBuildDir = [IO.Path]::GetFullPath($BuildDirectory)
if ([IO.Path]::GetPathRoot($annotationPlacementBuildDir) -ine 'D:\') { throw 'Build output must stay on D:.' }
foreach ($annotationPlacementPath in @($annotationPlacementRepo, $annotationPlacementBuildDir)) {
    if ($annotationPlacementPath -match '["%\r\n]') { throw 'Build path contains unsupported command-file characters.' }
}
New-Item -ItemType Directory -Force -Path $annotationPlacementBuildDir | Out-Null
$annotationPlacementCMake = Get-Command cmake.exe -ErrorAction SilentlyContinue
if ($annotationPlacementCMake) { $annotationPlacementCMake = $annotationPlacementCMake.Source }
elseif (Test-Path 'D:\Program Files\CMake\bin\cmake.exe') { $annotationPlacementCMake = 'D:\Program Files\CMake\bin\cmake.exe' }
else { throw 'Preinstalled CMake required; this script does not install tools.' }
$annotationPlacementVcvars = $null
if (!$env:VSCMD_VER -or !(Get-Command cl.exe -ErrorAction SilentlyContinue)) {
    $annotationPlacementVcvarsCandidates = @('D:\VS\BuildTools\VC\Auxiliary\Build\vcvars64.bat')
    $annotationPlacementVswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    if (Test-Path $annotationPlacementVswhere) {
        $annotationPlacementInstall = & $annotationPlacementVswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
        if ($annotationPlacementInstall) { $annotationPlacementVcvarsCandidates += Join-Path $annotationPlacementInstall 'VC\Auxiliary\Build\vcvars64.bat' }
    }
    $annotationPlacementVcvars = $annotationPlacementVcvarsCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if (!$annotationPlacementVcvars) { throw 'Preinstalled MSVC x64 toolchain required.' }
}
$annotationPlacementCTest = Join-Path (Split-Path -Parent $annotationPlacementCMake) 'ctest.exe'
$annotationPlacementCommands = @('@echo off')
if ($annotationPlacementVcvars) {
    $annotationPlacementCommands += 'call "' + $annotationPlacementVcvars + '"'
    $annotationPlacementCommands += 'if errorlevel 1 exit /b %errorlevel%'
}
$annotationPlacementCommands += '"' + $annotationPlacementCMake + '" -S "' + (Join-Path $annotationPlacementRepo 'core/annotation-placement') + '" -B "' + $annotationPlacementBuildDir + '" -G "NMake Makefiles" -DCMAKE_BUILD_TYPE=Release'
$annotationPlacementCommands += 'if errorlevel 1 exit /b %errorlevel%'
$annotationPlacementCommands += '"' + $annotationPlacementCMake + '" --build "' + $annotationPlacementBuildDir + '"'
$annotationPlacementCommands += 'if errorlevel 1 exit /b %errorlevel%'
$annotationPlacementCommands += '"' + $annotationPlacementCTest + '" --test-dir "' + $annotationPlacementBuildDir + '" --output-on-failure --no-tests=error'
$annotationPlacementCmd = Join-Path $annotationPlacementBuildDir 'build-annotationPlacement.cmd'
$annotationPlacementCommands | Set-Content -LiteralPath $annotationPlacementCmd -Encoding ascii
& cmd.exe /d /c $annotationPlacementCmd 2>&1 | Tee-Object -FilePath (Join-Path $annotationPlacementBuildDir 'build.log')
if ($LASTEXITCODE -ne 0) { throw "Annotation placement build/test failed: $LASTEXITCODE" }
Write-Output (Join-Path $annotationPlacementBuildDir 'eda_annotation_placement_cli.exe')

