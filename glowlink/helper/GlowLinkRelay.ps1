# Glow Link relay - passes now-playing data from Spotify (Spicetify) to the Spicepaper wallpaper.
# Runs hidden in the background. Uses only what ships with Windows (PowerShell + .NET Framework).
param(
  [int]$Port = 47615,
  [switch]$AnyOrigin   # allow any web page to connect (only for troubleshooting)
)
$ErrorActionPreference = 'Stop'

# Only one copy at a time.
$created = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\GlowLinkRelay', [ref]$created)
if (-not $created) { Write-Host 'Glow Link relay is already running.'; exit 0 }

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$logDir = Join-Path $env:LOCALAPPDATA 'GlowLink'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir 'relay.log'

if (-not ('GlowLinkRelay' -as [type])) {
  Add-Type -TypeDefinition (Get-Content -Raw -Path (Join-Path $here 'GlowLinkRelay.cs')) -Language CSharp
}

try {
  [GlowLinkRelay]::Run($Port, [bool]$AnyOrigin, $log)
} catch {
  Add-Content -Path $log -Value ("{0}  Relay stopped: {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $_.Exception.Message)
  throw
} finally {
  $mutex.ReleaseMutex()
}
