<#
.SYNOPSIS
    Deploys the context-guard Antigravity plugin into ~/.gemini/config/plugins/context-guard
    and non-destructively initializes ~/.gemini/antigravity/plugin_data/context-guard/config.json.
#>
[CmdletBinding()]
param(
    [string]$TargetRoot = (Join-Path $HOME '.gemini\config\plugins\context-guard'),
    [string]$DataRoot = (Join-Path $HOME '.gemini\antigravity\plugin_data\context-guard')
)

$ErrorActionPreference = 'Stop'
$SourceRoot = $PSScriptRoot

Push-Location $SourceRoot
try {
    Write-Host 'Running unit tests before deployment...'
    node --test tests/*.test.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Unit tests failed; aborting install.' }
} finally {
    Pop-Location
}

$dirs = @(
    $TargetRoot,
    (Join-Path $TargetRoot 'lib'),
    (Join-Path $TargetRoot 'rules'),
    (Join-Path $TargetRoot 'scripts'),
    (Join-Path $TargetRoot 'sidecars\hud-daemon'),
    (Join-Path $TargetRoot 'sidecars\hud-daemon\client'),
    $DataRoot
)
foreach ($d in $dirs) {
    New-Item -ItemType Directory -Force -Path $d | Out-Null
}

Copy-Item -Force (Join-Path $SourceRoot 'plugin.json') (Join-Path $TargetRoot 'plugin.json')
Copy-Item -Force (Join-Path $SourceRoot 'package.json') (Join-Path $TargetRoot 'package.json')
Copy-Item -Force (Join-Path $SourceRoot 'hooks.json') (Join-Path $TargetRoot 'hooks.json')
Copy-Item -Force (Join-Path $SourceRoot 'README.md') (Join-Path $TargetRoot 'README.md')
Copy-Item -Force (Join-Path $SourceRoot 'rules\AGENTS.md') (Join-Path $TargetRoot 'rules\AGENTS.md')
Copy-Item -Force (Join-Path $SourceRoot 'lib\*.mjs') (Join-Path $TargetRoot 'lib')
Copy-Item -Force (Join-Path $SourceRoot 'scripts\*.mjs') (Join-Path $TargetRoot 'scripts')
Copy-Item -Force (Join-Path $SourceRoot 'sidecars\hud-daemon\sidecar.json') (Join-Path $TargetRoot 'sidecars\hud-daemon\sidecar.json')
Copy-Item -Force (Join-Path $SourceRoot 'sidecars\hud-daemon\main.mjs') (Join-Path $TargetRoot 'sidecars\hud-daemon\main.mjs')
Copy-Item -Force (Join-Path $SourceRoot 'sidecars\hud-daemon\client\*') (Join-Path $TargetRoot 'sidecars\hud-daemon\client')
$legacyHud = Join-Path $TargetRoot 'sidecars\hud-daemon\hud-client.js'
if (Test-Path $legacyHud) { Remove-Item -Force $legacyHud }

# Seed persistent config non-destructively (independent of caller CWD)
$env:CONTEXT_GUARD_DATA_DIR = $DataRoot
$cfgModUrl = ([System.Uri](Join-Path $TargetRoot 'lib\config.mjs')).AbsoluteUri
node --input-type=module -e "import { ensureConfigSeeded } from '$cfgModUrl'; console.log('Config ready:', ensureConfigSeeded());"
if ($LASTEXITCODE -ne 0) { throw 'Config seeding/migration failed.' }

Write-Host "`nDeployed context-guard plugin to: $TargetRoot"
Write-Host "Persistent config & logs: $DataRoot"
Get-ChildItem -Recurse -File $TargetRoot | Select-Object FullName, Length | Format-Table -AutoSize
