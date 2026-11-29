# GrepLens Diagnostics — gather the logs and basic system info into one .zip on the Desktop.
# Works even when GrepLens will not open. The API key is removed before anything is written.
$ErrorActionPreference = 'SilentlyContinue'
$data  = Join-Path $env:LOCALAPPDATA 'GrepLens'
$logs  = Join-Path $data 'logs'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$work  = Join-Path $env:TEMP "greplens-diag-$stamp"
New-Item -ItemType Directory -Force -Path $work | Out-Null

$info = @(
  "GrepLens diagnostics $stamp",
  "OS: $([System.Environment]::OSVersion.VersionString)",
  "64-bit OS: $([System.Environment]::Is64BitOperatingSystem)",
  "Data folder: $data"
) -join "`r`n"
$info | Set-Content -Path (Join-Path $work 'system-info.txt') -Encoding UTF8

function Clean($text) { if ($null -eq $text) { '' } else { $text -replace 'sk-[A-Za-z0-9._-]{8,}', '[removed]' } }

if (Test-Path $logs) {
  Get-ChildItem $logs -Filter *.log | ForEach-Object {
    Clean (Get-Content $_.FullName -Raw) | Set-Content -Path (Join-Path $work $_.Name) -Encoding UTF8
  }
}
$settings = Join-Path $data 'settings.json'
if (Test-Path $settings) {
  Clean (Get-Content $settings -Raw) | Set-Content -Path (Join-Path $work 'settings.json') -Encoding UTF8
}

$desk = [Environment]::GetFolderPath('Desktop'); if (-not $desk) { $desk = $env:USERPROFILE }
$zip  = Join-Path $desk "greplens-diagnostics-$stamp.zip"
Compress-Archive -Path (Join-Path $work '*') -DestinationPath $zip -Force
Remove-Item -Recurse -Force $work
if ($args -notcontains '-Quiet') { Start-Process explorer.exe "/select,`"$zip`"" }
Write-Output $zip
