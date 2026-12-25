<#
.SYNOPSIS
    Removes the context-guard Antigravity plugin from ~/.gemini/config/plugins/context-guard.
    User config, calibrated TTLs, and telemetry logs in plugin_data are preserved by default
    unless -PurgeData is explicitly specified.
#>
[CmdletBinding()]
param(
    [string]$TargetRoot = (Join-Path $HOME '.gemini\config\plugins\context-guard'),
    [string]$DataRoot = (Join-Path $HOME '.gemini\antigravity\plugin_data\context-guard'),
    [switch]$PurgeData
)

$ErrorActionPreference = 'Stop'

# Stop active HUD sidecar daemon if running
$pidFile = Join-Path $DataRoot 'hud-daemon.pid'
if (Test-Path $pidFile) {
    try {
        $daemonPid = [int](Get-Content $pidFile -Raw).Trim()
        Stop-Process -Id $daemonPid -Force -ErrorAction SilentlyContinue
        Write-Host "Stopped hud-daemon process (PID=$daemonPid)."
    } catch {}
}

if (Test-Path $TargetRoot) {
    Remove-Item -Recurse -Force $TargetRoot
    Write-Host "Removed plugin directory: $TargetRoot"
} else {
    Write-Host "Plugin directory not found (already uninstalled): $TargetRoot"
}

if ($PurgeData) {
    if (Test-Path $DataRoot) {
        Remove-Item -Recurse -Force $DataRoot
        Write-Host "Purged persistent plugin data: $DataRoot"
    }
} else {
    Write-Host "Preserved config & telemetry at: $DataRoot (pass -PurgeData to remove)"
}
