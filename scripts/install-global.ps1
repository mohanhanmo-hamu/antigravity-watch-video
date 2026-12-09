<#
.SYNOPSIS
  Installs the watch_video plugin into ~/.gemini/config/plugins/watch-video
  so Antigravity automatically discovers and loads it globally.

  Uses a clean real-directory copy by default (Antigravity's Windows plugin
  scanner skips directory junctions/symlinks). Re-run anytime to sync updates.
#>
param(
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$PluginSource = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$PluginsRoot = Join-Path $HOME '.gemini\config\plugins'
$TargetPath = Join-Path $PluginsRoot 'watch-video'

if ($Uninstall) {
    if (Test-Path $TargetPath) {
        $item = Get-Item $TargetPath -Force
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            cmd /c rmdir "$TargetPath"
        } else {
            Remove-Item -Recurse -Force $TargetPath
        }
        Write-Host "Removed plugin from: $TargetPath" -ForegroundColor Yellow
    } else {
        Write-Host "Plugin is not installed at: $TargetPath"
    }
    exit 0
}

New-Item -ItemType Directory -Force -Path $PluginsRoot | Out-Null

# Remove legacy junction if present
if (Test-Path $TargetPath) {
    $existing = Get-Item $TargetPath -Force
    if ($existing.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        cmd /c rmdir "$TargetPath"
    }
}

New-Item -ItemType Directory -Force -Path $TargetPath | Out-Null

# Mirror cleanly while excluding VCS and temporary recording artifacts
robocopy "$PluginSource" "$TargetPath" /MIR /XD ".git" "test\output" "recordings" ".watch-video-recordings" /NFL /NDL /NJH /NJS /NC /NS | Out-Null
if ($LASTEXITCODE -ge 8) {
    throw "robocopy failed with exit code $LASTEXITCODE"
}

Write-Host "Installed Watch Video QA plugin to: $TargetPath" -ForegroundColor Green
Write-Host "Antigravity discovers it automatically — available on the next turn!" -ForegroundColor Cyan
