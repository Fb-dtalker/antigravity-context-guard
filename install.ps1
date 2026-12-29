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
$deploymentStarted = Get-Date

Push-Location $SourceRoot
try {
    Write-Host 'Running unit tests before deployment...'
    node --test tests/*.test.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Unit tests failed; aborting install.' }
} finally {
    Pop-Location
}

function Sync-CodeTree {
    param([string]$SrcDir, [string]$DstDir, [string[]]$IncludeExt = @('.mjs', '.js', '.css', '.json'))
    New-Item -ItemType Directory -Force -Path $DstDir | Out-Null
    $expected = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    Get-ChildItem -Path $SrcDir -Recurse -File | Where-Object { $IncludeExt -contains $_.Extension.ToLowerInvariant() } | ForEach-Object {
        $rel = $_.FullName.Substring($SrcDir.Length).TrimStart('\', '/')
        $dst = Join-Path $DstDir $rel
        [void]$expected.Add($dst)
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dst) | Out-Null
        Copy-Item -Force $_.FullName $dst
    }
    Get-ChildItem -Path $DstDir -Recurse -File | Where-Object { $IncludeExt -contains $_.Extension.ToLowerInvariant() } | ForEach-Object {
        if (-not $expected.Contains($_.FullName)) { Remove-Item -Force -ErrorAction SilentlyContinue $_.FullName }
    }
}

foreach ($d in @($TargetRoot, (Join-Path $TargetRoot 'rules'), $DataRoot)) {
    New-Item -ItemType Directory -Force -Path $d | Out-Null
}

foreach ($f in @('package.json', 'hooks.json', 'README.md')) {
    Copy-Item -Force (Join-Path $SourceRoot $f) (Join-Path $TargetRoot $f)
}
$srcRules = Join-Path $SourceRoot 'rules\AGENTS.md'
$dstRules = Join-Path $TargetRoot 'rules\AGENTS.md'
if (Test-Path $srcRules) { Copy-Item -Force $srcRules $dstRules } else { Remove-Item -Force -ErrorAction SilentlyContinue $dstRules }

Sync-CodeTree -SrcDir (Join-Path $SourceRoot 'lib') -DstDir (Join-Path $TargetRoot 'lib') -IncludeExt @('.mjs')
Sync-CodeTree -SrcDir (Join-Path $SourceRoot 'scripts') -DstDir (Join-Path $TargetRoot 'scripts') -IncludeExt @('.mjs')
Sync-CodeTree -SrcDir (Join-Path $SourceRoot 'sidecars\hud-daemon') -DstDir (Join-Path $TargetRoot 'sidecars\hud-daemon')

# Seed persistent config non-destructively (independent of caller CWD)
$env:CONTEXT_GUARD_DATA_DIR = $DataRoot
$cfgModUrl = ([System.Uri](Join-Path $TargetRoot 'lib\infra\config.mjs')).AbsoluteUri
node --input-type=module -e "import { ensureConfigSeeded } from '$cfgModUrl'; console.log('Config ready:', ensureConfigSeeded());"
if ($LASTEXITCODE -ne 0) { throw 'Config seeding/migration failed.' }

# Publish the version marker last. A running daemon polls it for hot upgrades.
Copy-Item -Force (Join-Path $SourceRoot 'plugin.json') (Join-Path $TargetRoot 'plugin.json')

# Gracefully signal an already-running old hud-daemon so the host sidecar supervisor reloads the new version
$pidFile = Join-Path $DataRoot 'hud-daemon.pid'
if (Test-Path $pidFile) {
    $oldPid = 0
    if ([int]::TryParse((Get-Content $pidFile -Raw -ErrorAction SilentlyContinue).Trim(), [ref]$oldPid) -and $oldPid -gt 0) {
        $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $oldPid" -ErrorAction SilentlyContinue
        if ($proc -and $proc.CommandLine -match 'context-guard.*hud-daemon' -and $proc.CreationDate -lt $deploymentStarted) {
            Stop-Process -Id $oldPid -ErrorAction SilentlyContinue
            Write-Host "Stopped previous HUD daemon (pid=$oldPid) for sidecar reload."
        }
    }
}

Write-Host "`nDeployed context-guard plugin to: $TargetRoot"
Write-Host "Persistent config & logs: $DataRoot"
Get-ChildItem -Recurse -File $TargetRoot | Select-Object FullName, Length | Format-Table -AutoSize
