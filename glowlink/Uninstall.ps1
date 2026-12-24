# Removes the Glow Link relay and Spicetify extensions. Your wallpaper is left alone.
$dest = Join-Path $env:LOCALAPPDATA 'GlowLink'
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -like '*GlowLinkRelay.ps1*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path ([Environment]::GetFolderPath('Startup')) 'Glow Link relay.lnk')
Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $dest
if (Get-Command spicetify -ErrorAction SilentlyContinue) {
  & spicetify config extensions glowlink.js-
  & spicetify config extensions glowlink-addons.js-
  & spicetify apply
}
Write-Host 'Glow Link removed.'
