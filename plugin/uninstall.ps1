param(
    [switch]$RemoveToken,
    [string]$PluginsRoot = (Join-Path $env:LOCALAPPDATA 'ONLYOFFICE\DesktopEditors\data\sdkjs-plugins'),
    [string]$TokenDir = (Join-Path $env:LOCALAPPDATA 'oo-bridge')
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$configPath = Join-Path $PSScriptRoot 'config.json'
if (-not (Test-Path -LiteralPath $configPath)) {
    throw "config.json not found at $configPath"
}

$config = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
$guid = [string]$config.guid
if (-not $guid.StartsWith('asc.{') -or -not $guid.EndsWith('}')) {
    throw "Unexpected plugin guid format in config.json: $guid"
}

$folderName = $guid.Substring(4)
$targetDir = Join-Path $PluginsRoot $folderName
if ([System.IO.Path]::GetFileName($targetDir) -ne $folderName) {
    throw "Safety check failed for target path: $targetDir"
}

if (Test-Path -LiteralPath $targetDir) {
    Remove-Item -LiteralPath $targetDir -Recurse -Force
    Write-Host "Removed plugin directory: $targetDir"
} else {
    Write-Host "Plugin directory not found (already uninstalled): $targetDir"
}

$tokenPath = Join-Path $TokenDir 'token'
if ($RemoveToken) {
    if (Test-Path -LiteralPath $tokenPath) {
        Remove-Item -LiteralPath $tokenPath -Force
        Write-Host "Removed token file: $tokenPath"
    }
    if ((Test-Path -LiteralPath $TokenDir) -and -not (Get-ChildItem -LiteralPath $TokenDir -Force | Select-Object -First 1)) {
        Remove-Item -LiteralPath $TokenDir -Force
        Write-Host "Removed empty token directory: $TokenDir"
    }
} else {
    Write-Host "Kept token file (pass -RemoveToken to delete): $tokenPath"
}

Write-Host "Note: Restart ONLYOFFICE Desktop Editors to unload the plugin from already-open tabs."
