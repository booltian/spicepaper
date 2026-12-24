GLOW LINK - connects the Spicepaper wallpaper to Spotify
========================================================
Adds the liked heart, Up Next, playback controls, Spotify's own lyrics, your Spicetify theme
and fullscreen add-ons to the wallpaper. You need Windows and Spicetify (https://spicetify.app).

INSTALL
1. Unzip this folder first. Don't run it from inside the zip.
2. Double-click Install.cmd. If Windows warns you, choose "More info" > "Run anyway".
3. Spotify restarts. Pick Spicepaper in Wallpaper Engine and play a song.

REMOVE
Double-click Uninstall.cmd. The wallpaper stays.

WHAT IT DOES
- Copies a small background helper to %LOCALAPPDATA%\GlowLink, starts it and adds it to your
  Startup folder. It only accepts connections from this PC.
- Adds glowlink.js and glowlink-addons.js to Spicetify and runs "spicetify apply".
No admin rights needed. Your Spotify login stays inside Spotify.

NOT WORKING?
- Open http://127.0.0.1:47615/ in a browser. "spotifyConnected": true means Spotify is linked.
  If the page doesn't load, run Install.cmd again.
- After a Spotify update, run "spicetify apply".
- Log file: %LOCALAPPDATA%\GlowLink\relay.log

Help, updates and source code: https://github.com/booltian/spicepaper
License: AGPL-3.0 (LICENSE.txt). Not affiliated with Spotify, Spicetify or Wallpaper Engine.
