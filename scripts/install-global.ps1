<#
.SYNOPSIS
  Links the watch_video plugin directory into ~/.gemini/config/plugins/watch-video
  so Antigravity automatically discovers and loads it globally.
#>
param(
    [switch]$Copy,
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

if (Test-Path $TargetPath) {
    Write-Host "Target already exists: $TargetPath" -ForegroundColor Yellow
    Write-Host "Run with -Uninstall first if you want to reinstall."
    exit 1
}

if ($Copy) {
    Copy-Item -Recurse -Force $PluginSource $TargetPath
    Write-Host "Copied plugin to: $TargetPath" -ForegroundColor Green
} else {
    New-Item -ItemType Junction -Path $TargetPath -Target $PluginSource | Out-Null
    Write-Host "Linked (Junction) $TargetPath -> $PluginSource" -ForegroundColor Green
}

Write-Host "Done! Antigravity will load 'watch-video' automatically on the next turn." -ForegroundColor Cyan
