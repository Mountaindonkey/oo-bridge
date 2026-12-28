param(
    [switch]$RegenerateToken,
    [string]$PluginsRoot = (Join-Path $env:LOCALAPPDATA 'ONLYOFFICE\DesktopEditors\data\sdkjs-plugins'),
    [string]$TokenDir = (Join-Path $env:LOCALAPPDATA 'oo-bridge')
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$sourceDir = $PSScriptRoot
$configPath = Join-Path $sourceDir 'config.json'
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
$tokenPath = Join-Path $TokenDir 'token'
$tokenJsPath = Join-Path $targetDir 'token.js'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

New-Item -ItemType Directory -Path $PluginsRoot -Force | Out-Null
New-Item -ItemType Directory -Path $TokenDir -Force | Out-Null

if (Test-Path -LiteralPath $targetDir) {
    Remove-Item -LiteralPath $targetDir -Recurse -Force
}
New-Item -ItemType Directory -Path $targetDir -Force | Out-Null

$copyItems = @('config.json', 'index.html', 'scripts', 'resources')
foreach ($item in $copyItems) {
    $src = Join-Path $sourceDir $item
    if (Test-Path -LiteralPath $src) {
        Copy-Item -LiteralPath $src -Destination (Join-Path $targetDir $item) -Recurse -Force
    }
}

$tokenAction = 'reused'
$token = $null
if (-not $RegenerateToken -and (Test-Path -LiteralPath $tokenPath)) {
    $existing = [System.IO.File]::ReadAllText($tokenPath, [System.Text.Encoding]::UTF8).Trim().TrimStart([char]0xFEFF).Trim()
    if ($existing.Length -gt 0) {
        $token = $existing
    }
}

if (-not $token) {
    $bytes = New-Object byte[] 32
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $rng.GetBytes($bytes)
    } finally {
        $rng.Dispose()
    }
    $token = ([System.BitConverter]::ToString($bytes)).Replace('-', '').ToLowerInvariant()
    [System.IO.File]::WriteAllText($tokenPath, $token, $utf8NoBom)
    $tokenAction = 'generated'
}

$tokenJsContent = "window.OO_BRIDGE_TOKEN = `"$token`";`n"
[System.IO.File]::WriteAllText($tokenJsPath, $tokenJsContent, $utf8NoBom)

$v1PluginsJs = Join-Path $PluginsRoot 'v1\plugins.js'
Write-Host "Plugin installed: $targetDir"
Write-Host "Token ($tokenAction): $tokenPath"
Write-Host "Plugin token script: $tokenJsPath"
if (-not (Test-Path -LiteralPath $v1PluginsJs)) {
    Write-Warning "Expected runtime file not found: $v1PluginsJs"
}
Write-Host "Note: Restart ONLYOFFICE Desktop Editors (or reopen tabs) if it was already running."
