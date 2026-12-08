# Dot-source in a no-profile PowerShell before project commands:
# . .\scripts\project-env.ps1
# Process-local settings only; does not change global app configuration.
$edaProjectRoot = [IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
if ([IO.Path]::GetPathRoot($edaProjectRoot) -ine 'D:\') {
    throw 'Project workspace must be on D:.'
}
$edaRuntimeRoot = Join-Path $edaProjectRoot '.runtime'
$edaCachePaths = @{
    TEMP = (Join-Path $edaRuntimeRoot 'tmp')
    TMP = (Join-Path $edaRuntimeRoot 'tmp')
    TMPDIR = (Join-Path $edaRuntimeRoot 'tmp')
    PYTHONPYCACHEPREFIX = (Join-Path $edaRuntimeRoot 'pycache')
    PIP_CACHE_DIR = (Join-Path $edaRuntimeRoot 'cache\pip')
    UV_CACHE_DIR = (Join-Path $edaRuntimeRoot 'cache\uv')
    HF_HOME = (Join-Path $edaRuntimeRoot 'cache\huggingface')
    HF_HUB_CACHE = (Join-Path $edaRuntimeRoot 'cache\huggingface\hub')
    HF_DATASETS_CACHE = (Join-Path $edaRuntimeRoot 'cache\huggingface\datasets')
    TORCH_HOME = (Join-Path $edaRuntimeRoot 'cache\torch')
    XDG_CACHE_HOME = (Join-Path $edaRuntimeRoot 'cache\xdg')
    npm_config_cache = (Join-Path $edaRuntimeRoot 'cache\npm')
    MPLCONFIGDIR = (Join-Path $edaRuntimeRoot 'cache\matplotlib')
}
foreach ($edaCacheName in $edaCachePaths.Keys) {
    $edaCachePath = $edaCachePaths[$edaCacheName]
    New-Item -ItemType Directory -Path $edaCachePath -Force | Out-Null
    [Environment]::SetEnvironmentVariable($edaCacheName, $edaCachePath, 'Process')
}
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:PIP_REQUIRE_VIRTUALENV = 'true'
