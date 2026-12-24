Spicetify fullscreen add-ons on the Spicepaper wallpaper
==========================================================
Pick it in Wallpaper Engine: Layout = "Spicetify fullscreen add-on", then "Fullscreen add-on".

Supported: Spicy Lyrics, Full Screen (daksh2k, Default or TV mode),
Full App Display Modified (huhridge), Full App Display (built into Spicetify).
"Auto" uses the first of these that you have installed in Spotify.

How it works: the Glow Link Add-ons Bridge in Spotify tells the wallpaper which add-ons you have
installed and hands it their code from your own Spotify. Add-ons that load themselves from their
author's site (Full Screen) are loaded from that same site. Requests that need
your Spotify login are made inside Spotify; your token never reaches the wallpaper.

Files here are ours (host.html, spicetify-shim.js, adapters.js, wefix.js, diag.js) plus
react-globals.bundle.js (React, MIT) and third-party/ (see the NOTICE in each folder).
No add-on code is included except Spicetify's own Full App Display (LGPL-2.1).

host-files.js is generated: it is host.html and the scripts above packed as text, because Wallpaper
Engine no longer lets a frame load local files. After changing any of them, run:
  node tools/build-host-files.js wallpaper/Spicepaper     (from the main folder of the repository)
