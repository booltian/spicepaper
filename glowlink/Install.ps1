# Glow Link installer: sets up the background relay and the Spicetify extension.
# Nothing here needs admin rights. Run it with Install.cmd (double-click).
$ErrorActionPreference = 'Stop'
$src = Split-Path -Parent $MyInvocation.MyCommand.Path
$dest = Join-Path $env:LOCALAPPDATA 'GlowLink'

Write-Host ''
Write-Host '=== Glow Link setup ===' -ForegroundColor Cyan

# 1. Relay files
Write-Host "1/4  Copying the relay to $dest"
# stop a running copy first so its files can be replaced
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -like '*GlowLinkRelay.ps1*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
New-Item -ItemType Directory -Force -Path $dest | Out-Null
Copy-Item -Force (Join-Path $src 'helper\GlowLinkRelay.ps1') $dest
Copy-Item -Force (Join-Path $src 'helper\GlowLinkRelay.cs') $dest
$relay = Join-Path $dest 'GlowLinkRelay.ps1'

# 2. Start with Windows (a shortcut in your Startup folder)
Write-Host '2/4  Making it start with Windows'
$startup = [Environment]::GetFolderPath('Startup')
$lnkPath = Join-Path $startup 'Glow Link relay.lnk'
$shell = New-Object -ComObject WScript.Shell
$lnk = $shell.CreateShortcut($lnkPath)
$lnk.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$lnk.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$relay`""
$lnk.WorkingDirectory = $dest
$lnk.WindowStyle = 7   # minimized, so nothing flashes up at login
$lnk.Description = 'Glow Link relay for the Spicepaper wallpaper'
$lnk.Save()

# 3. Start it now
Write-Host '3/4  Starting the relay'
Start-Process -FilePath $lnk.TargetPath -ArgumentList $lnk.Arguments -WindowStyle Hidden -WorkingDirectory $dest
$ok = $false
for ($i = 0; $i -lt 20 -and -not $ok; $i++) {
  Start-Sleep -Milliseconds 500
  try { $r = Invoke-RestMethod -Uri 'http://127.0.0.1:47615/' -TimeoutSec 2; if ($r.running) { $ok = $true } } catch {}
}
if ($ok) { Write-Host '     Relay is running on 127.0.0.1:47615' -ForegroundColor Green }
else { Write-Host "     Relay didn't answer yet. Check $dest\relay.log" -ForegroundColor Yellow }

# 4. Spicetify extension
Write-Host '4/4  Adding the Spicetify extensions'
$spice = Get-Command spicetify -ErrorAction SilentlyContinue
if (-not $spice) {
  Write-Host '     Spicetify was not found in PATH. Copy spicetify\glowlink.js and spicetify\glowlink-addons.js into your' -ForegroundColor Yellow
  Write-Host '     Spicetify Extensions folder, then run:  spicetify config extensions glowlink.js, spicetify config extensions glowlink-addons.js, spicetify apply' -ForegroundColor Yellow
} else {
  $cfgDir = $null
  try { $cfgDir = (& spicetify path userdata 2>$null | Select-Object -Last 1) } catch {}
  if (-not $cfgDir -or -not (Test-Path $cfgDir)) { try { $cfgDir = Split-Path -Parent (& spicetify -c 2>$null | Select-Object -Last 1) } catch {} }
  if (-not $cfgDir -or -not (Test-Path $cfgDir)) { $cfgDir = Join-Path $env:APPDATA 'spicetify' }
  $extDir = Join-Path $cfgDir.Trim() 'Extensions'
  New-Item -ItemType Directory -Force -Path $extDir | Out-Null
  Copy-Item -Force (Join-Path $src 'spicetify\glowlink.js') $extDir
  Copy-Item -Force (Join-Path $src 'spicetify\glowlink-addons.js') $extDir   # lets the wallpaper run Spicy Lyrics
  Write-Host "     Copied glowlink.js and glowlink-addons.js to $extDir"
  & spicetify config extensions glowlink.js
  & spicetify config extensions glowlink-addons.js
  & spicetify apply
}

Write-Host ''
Write-Host 'Done. Pick Spicepaper in Wallpaper Engine and play a song.' -ForegroundColor Cyan
Write-Host "Check the relay any time at http://127.0.0.1:47615/  (log: $dest\relay.log)"
Write-Host ''
