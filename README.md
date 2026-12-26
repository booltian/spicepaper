# Spicepaper

🌟 Like it? Starring the project helps more people find it!

[![Github Stars badge](https://img.shields.io/github/stars/booltian/spicepaper?logo=github&style=social)](https://github.com/booltian/spicepaper/) [![Github Issues badge](https://img.shields.io/github/issues/booltian/spicepaper?logo=github)](https://github.com/booltian/spicepaper/issues)

A [Wallpaper Engine](https://store.steampowered.com/app/431960/Wallpaper_Engine/) wallpaper that shows the song you're playing, with synced lyrics and a glow that takes its colours from the album art. Made for [Spicetify](https://spicetify.app), and it works without it too.

### [⬇️ Download Glow Link](https://github.com/booltian/spicepaper/raw/main/GlowLink.zip)

Glow Link is the free helper that connects the wallpaper to Spotify. [What it adds](#-what-glow-link-adds) · [How to install it](#%EF%B8%8F-install)

![Lyrics on the left, a large cover on the right and a wave along the bottom](https://raw.githubusercontent.com/booltian/spicepaper/main/images/demo.gif)

_This animation and the "Without Glow Link" picture use invented songs. The others are real screenshots._

## ✨ Features

- **Edge glow:** follows the album colours and pulses with the music
- **Synced lyrics:** left, right, centre or karaoke style at the bottom
- **Lyrics + big cover:** a layout with large cover art and flowing album colours
- **Bars and waves:** seven styles, along any edge, in the corners or looping around the whole screen
- **Lots of settings:** colours, sizes, positions, blur and brightness, all in Wallpaper Engine's side panel

## 📸 Screenshots

![Lyrics and big cover layout](https://raw.githubusercontent.com/booltian/spicepaper/main/images/lyrics-cover.jpg)

| Lyrics, controls and Up Next | Wave around the screen |
|:---:|:---:|
| ![Lyrics, controls and Up Next](https://raw.githubusercontent.com/booltian/spicepaper/main/images/custom.jpg) | ![Wave around the screen and the cover](https://raw.githubusercontent.com/booltian/spicepaper/main/images/loop.jpg) |
| **Bars, top and bottom** | **Without Glow Link** |
| ![Bars at the top and bottom](https://raw.githubusercontent.com/booltian/spicepaper/main/images/bars.jpg) | ![The wallpaper without Glow Link](https://raw.githubusercontent.com/booltian/spicepaper/main/images/no-glowlink.jpg) |

### Fullscreen add-ons on your desktop

| Spicy Lyrics | Full Screen |
|:---:|:---:|
| ![Spicy Lyrics running in the wallpaper](https://raw.githubusercontent.com/booltian/spicepaper/main/images/addon-spicy-lyrics.jpg) | ![Full Screen running in the wallpaper](https://raw.githubusercontent.com/booltian/spicepaper/main/images/addon-full-screen.jpg) |

_These looks come from [Spicy Lyrics](https://github.com/Spikerko/spicy-lyrics) by Spikerko and [Full Screen](https://github.com/daksh2k/Spicetify-stuff) by daksh2k. They need Glow Link, and the add-on installed in Spotify._

## 🔗 What Glow Link adds

| | Wallpaper only | With Glow Link |
|---|:---:|:---:|
| Glow, bars and waves | ✅ | ✅ |
| Song info and cover | ✅ | ✅ sharper cover |
| Lyrics | ✅ from [LRCLIB](https://lrclib.net) | ✅ from Spotify, then LRCLIB |
| Liked heart | ❌ | ✅ |
| Up Next | ❌ | ✅ |
| Playback controls | ❌ | ✅ |
| Your Spicetify theme's colours and fonts | ❌ | ✅ |
| Fullscreen add-ons on your desktop | ❌ | ✅ |

The fullscreen add-ons it can run are [Spicy Lyrics](https://github.com/Spikerko/spicy-lyrics), [Full Screen](https://github.com/daksh2k/Spicetify-stuff) (Default and TV mode), [Full App Display Modified](https://github.com/huhridge/huh-spicetify-extensions) and Spicetify's own Full App Display. Install the ones you want in Spotify first.

## ⚙️ Install

**Coming from the Spicetify Marketplace?** The Spicepaper card adds the Spotify half. Do both steps below to finish: Marketplace can't install the wallpaper or the helper.

### 1. The wallpaper

Subscribe to [**Spicepaper** on the Steam Workshop](https://steamcommunity.com/sharedfiles/filedetails/?id=3862030131).

To install it by hand instead, download this repository (**Code > Download ZIP**) and copy `wallpaper/Spicepaper` into `wallpaper_engine\projects\myprojects`. Then restart Wallpaper Engine.

In Wallpaper Engine's settings, open **General** and make sure **Media integration support** is on. The song info comes from there.

### 2. Glow Link (optional)

You need Windows and [Spicetify](https://spicetify.app). The installer sets up everything, so you don't need the Marketplace card too. If you have both, only one runs.

1. Download [GlowLink.zip](https://github.com/booltian/spicepaper/raw/main/GlowLink.zip) and unzip it.
2. Double-click **Install.cmd**. If Windows warns you about it, choose **More info > Run anyway**.
3. Spotify restarts, and the wallpaper connects within a few seconds.

<details>
<summary>What the installer does</summary>

- Copies a small background helper to `%LOCALAPPDATA%\GlowLink`, starts it, and adds it to your Startup folder. It is PowerShell and .NET, which come with Windows, and only accepts connections from your own PC.
- Adds two Spicetify extensions, `glowlink.js` and `glowlink-addons.js`, and runs `spicetify apply`.

It doesn't need admin rights, and your Spotify login stays inside Spotify. All the code is in [`glowlink`](glowlink).

</details>

To remove it, double-click **Uninstall.cmd** from the same zip. If you added the Marketplace card, remove that in Marketplace too.

## 🎛️ Usage

Pick Spicepaper in Wallpaper Engine. The settings are in the panel on the right.

- **Up Next** is off at first. Turn on **Show Up Next** under Lyrics & Spotify.
- **Bars and waves** are off at first too. Turn on **Spectrum bars / wave**.
- **Playback controls** appear when you move the mouse over the song info.
- **Fullscreen add-ons:** set **Layout** to **Spicetify fullscreen add-on**, then pick one. For Spicy Lyrics, open it once in Spotify and accept its terms first.

## 💡 Troubleshooting

- **No song info:** turn on **Media integration support** in Wallpaper Engine's settings, under General.
- **No liked heart or Up Next:** open <http://127.0.0.1:47615/> in a browser. If it doesn't load, run **Install.cmd** again. If it says `"spotifyConnected": false`, open Spotify and run `spicetify apply`.
- **Spotify says it needs Glow Link, or can't reach it:** the background helper isn't running. Install Glow Link (step 2), or if you already have it, restart your PC or run **Install.cmd** again.
- **It stopped after a Spotify update:** run `spicetify apply`. If that isn't enough, run `spicetify backup apply`.
- **"This needs Glow Link" on the screen:** the wallpaper can't find Glow Link. Install it, or run **Install.cmd** again if you already have it.
- **Lyrics are early or late:** move **Lyrics timing**.
- **Spicy Lyrics has different lyrics than in Spotify, or none:** its community lyrics need a check that only works inside Spotify, so the wallpaper shows the other lyrics it has.
- **No lyrics:** some songs have none on Spotify or LRCLIB.

> [!NOTE]
> To find lyrics on LRCLIB, the wallpaper sends the song's title, artist, album and length to lrclib.net. To stop that, set **Lyrics source** to **Spotify only**.

## More

If you find a bug or have an idea, please [create a new issue](https://github.com/booltian/spicepaper/issues/new) with your Wallpaper Engine, Spotify and Spicetify versions. For a glow inside Spotify itself, see [Pepperglow](https://github.com/booltian/pepperglow).

[AGPL-3.0](LICENSE) licensed. Third-party code is listed in [NOTICE.txt](NOTICE.txt). Not affiliated with Spotify, Spicetify, Wallpaper Engine or any add-on author.
