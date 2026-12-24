// NAME: Glow Link
// AUTHOR: built for Spicepaper
// DESCRIPTION: Sends what Spotify is playing (track, liked, play/pause, position, lyrics, Up Next) to the Glow Link relay
//              so the Spicepaper wallpaper can show it. Read-only: it changes nothing in Spotify's interface,
//              so it runs fine next to Spicy Lyrics and other add-ons.

(function GlowLink() {
  const S = window.Spicetify;
  if (!S || !S.Player || !S.Player.addEventListener || !S.CosmosAsync || !S.Platform) {
    setTimeout(GlowLink, 300);
    return;
  }

  const PORT = Number(localStorage.getItem("glowlink:port")) || 47615;
  const URL = "ws://127.0.0.1:" + PORT;
  const QUEUE_SIZE = 20;

  let ws = null, retry = 1000, lastQueueKey = "", lastStateKey = "";
  let lyricsCache = { uri: "", msg: null };

  // ---------------- connection ----------------
  function connect() {
    try { ws = new WebSocket(URL); } catch (e) { schedule(); return; }
    ws.onopen = () => {
      retry = 1000;
      send({ type: "hello", role: "spicetify", version: 1 });
      lastStateKey = ""; lastQueueKey = "";
      pushAll(true);
    };
    ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch (_) { return; } onCommand(m); };
    ws.onclose = () => { ws = null; schedule(); };
    ws.onerror = () => { try { ws && ws.close(); } catch (_) {} };
  }
  function schedule() {
    setTimeout(connect, retry);
    retry = Math.min(retry * 2, 15000);      // relay not running: retry quietly, at most every 15 s
  }
  function send(obj) {
    if (ws && ws.readyState === 1) { try { ws.send(JSON.stringify(obj)); } catch (_) {} }
  }

  // ---------------- helpers ----------------
  function imageUrl(u) {
    if (!u) return "";
    if (u.startsWith("spotify:image:")) return "https://i.scdn.co/image/" + u.slice(14);
    return u;
  }
  function trackId(uri) { const m = /^spotify:track:([A-Za-z0-9]+)/.exec(uri || ""); return m ? m[1] : null; }
  function playerItem() { const d = S.Player.data; return d && (d.item || d.track) || null; }

  function currentTrack() {
    const it = playerItem();
    if (!it) return null;
    const md = it.metadata || {};
    const artists = [];
    for (let i = 0; i < 20; i++) {
      const k = i === 0 ? "artist_name" : "artist_name:" + i;
      if (md[k]) artists.push(md[k]); else if (i > 0) break;
    }
    if (!artists.length && Array.isArray(it.artists)) it.artists.forEach(a => a && a.name && artists.push(a.name));
    return {
      uri: it.uri || "",
      id: trackId(it.uri),
      title: md.title || it.name || "",
      artists,
      artist: artists.join(", "),
      album: md.album_title || (it.album && it.album.name) || "",
      image: imageUrl(md.image_xlarge_url || md.image_large_url || md.image_url || (it.album && it.album.images && it.album.images[0] && it.album.images[0].url)),
      duration: Number(md.duration) || (S.Player.getDuration ? S.Player.getDuration() : 0) || 0,
      isLocal: (it.uri || "").startsWith("spotify:local:"),
      isPodcast: (it.uri || "").startsWith("spotify:episode:"),
    };
  }

  async function isLiked(track) {
    try {
      if (typeof S.Player.getHeart === "function") return !!S.Player.getHeart();
    } catch (_) {}
    try {
      const lib = S.Platform && S.Platform.LibraryAPI;
      if (lib && lib.contains && track && track.uri) { const r = await lib.contains(track.uri); return !!(Array.isArray(r) ? r[0] : r); }
    } catch (_) {}
    return null;   // unknown
  }

  function playState() {
    return {
      playing: !!(S.Player.isPlaying ? S.Player.isPlaying() : !(S.Player.data && S.Player.data.isPaused)),
      progress: Math.round(S.Player.getProgress ? S.Player.getProgress() : 0),
      at: Date.now(),
      shuffle: S.Player.getShuffle ? !!S.Player.getShuffle() : undefined,
      repeat: S.Player.getRepeat ? S.Player.getRepeat() : undefined,
    };
  }

  // ---------------- messages ----------------
  async function pushState(force) {
    const track = currentTrack();
    const liked = await isLiked(track);
    const p = playState();
    const key = JSON.stringify([track && track.uri, liked, p.playing, p.shuffle, p.repeat]);
    if (!force && key === lastStateKey) return;
    lastStateKey = key;
    send(Object.assign({ type: "state", source: "spicetify", track, liked }, p));
  }

  function pushProgress() {
    send(Object.assign({ type: "progress" }, playState()));
  }

  function queueItems() {
    let next = [];
    try {
      if (S.Queue && Array.isArray(S.Queue.nextTracks)) next = S.Queue.nextTracks;
      else if (S.Player.data && Array.isArray(S.Player.data.nextItems)) next = S.Player.data.nextItems;
    } catch (_) {}
    const out = [];
    for (const n of next) {
      const t = n.contextTrack || n;
      const md = t.metadata || {};
      const uri = t.uri || "";
      if (!uri || uri.startsWith("spotify:delimiter") || uri.startsWith("spotify:meta:")) continue;
      out.push({
        uri,
        title: md.title || t.name || "",
        artist: md.artist_name || (t.artists ? t.artists.map(a => a.name).join(", ") : ""),
        image: imageUrl(md.image_url || md.image_small_url || ""),
        duration: Number(md.duration) || 0,
        provider: n.provider || "",          // "queue" = added by you, "context" = from the playlist/album
      });
      if (out.length >= QUEUE_SIZE) break;
    }
    return out;
  }
  function pushQueue(force) {
    const items = queueItems();
    const key = items.map(i => i.uri).join("|");
    if (!force && key === lastQueueKey) return;
    lastQueueKey = key;
    let context = "";
    try { const c = S.Player.data && S.Player.data.context; context = (c && c.metadata && c.metadata.context_description) || ""; } catch (_) {}
    send({ type: "queue", context, items });
  }

  // Lyrics from Spotify itself (the same source the built-in lyrics view uses).
  async function pushLyrics(force) {
    const track = currentTrack();
    if (!track || !track.uri) return;
    if (!force && lyricsCache.uri === track.uri && lyricsCache.msg) { send(lyricsCache.msg); return; }
    const msg = { type: "lyrics", trackUri: track.uri, title: track.title, artist: track.artist, source: "spotify", synced: false, lines: null };
    lyricsCache = { uri: track.uri, msg: null };
    if (track.id) {
      try {
        const body = await S.CosmosAsync.get(
          "https://spclient.wg.spotify.com/color-lyrics/v2/track/" + track.id + "?format=json&vocalRemoval=false&market=from_token",
          null, { "App-platform": "WebPlayer" });
        const ly = body && body.lyrics;
        if (ly && Array.isArray(ly.lines) && ly.lines.length) {
          msg.synced = ly.syncType === "LINE_SYNCED" || ly.syncType === "SYLLABLE_SYNCED";
          msg.lines = ly.lines.map(l => ({ t: Number(l.startTimeMs) || 0, text: (l.words || "").trim() }));
          msg.language = ly.language || "";
          msg.provider = ly.providerDisplayName || ly.provider || "";
          if (body.colors) msg.colors = body.colors;
        }
      } catch (e) {
        // 404 = Spotify has no lyrics for this song; the wallpaper then tries LRCLIB.
      }
    }
    if (currentTrack() && currentTrack().uri !== track.uri) return;   // song changed meanwhile
    lyricsCache = { uri: track.uri, msg };
    send(msg);
  }

  function pushAll(force) {
    pushState(force);
    pushQueue(force);
    pushLyrics(false);
  }

  // ---------------- commands from the wallpaper (optional) ----------------
  function onCommand(m) {
    if (!m || m.type !== "command") return;
    try {
      switch (m.cmd) {
        case "toggleLike": S.Player.toggleHeart && S.Player.toggleHeart(); break;
        case "next": S.Player.next(); break;
        case "previous": S.Player.back(); break;
        case "playPause": S.Player.togglePlay(); break;
        case "refresh": lastStateKey = ""; lastQueueKey = ""; pushAll(true); break;
      }
    } catch (_) {}
    setTimeout(() => pushState(false), 400);
  }

  // ---------------- Spotify events ----------------
  S.Player.addEventListener("songchange", () => {
    setTimeout(() => {
      pushState(true);
      pushProgress();
      pushQueue(false);
      pushLyrics(false);
    }, 150);   // let Spotify finish filling in metadata
  });
  S.Player.addEventListener("onplaypause", () => { pushState(false); pushProgress(); });

  // Seeks show up as a jump in progress; send position every second while playing so the
  // wallpaper's clock never drifts, and right away when the user seeks.
  let lastProg = 0, lastProgAt = Date.now();
  setInterval(() => {
    const p = playState();
    const expected = lastProg + (p.playing ? Date.now() - lastProgAt : 0);
    const seeked = Math.abs(p.progress - expected) > 1500;
    if (p.playing || seeked) pushProgress();
    lastProg = p.progress; lastProgAt = Date.now();
  }, 1000);

  // Liked status, shuffle/repeat and the queue have no reliable event, so check them now and then.
  setInterval(() => { pushState(false); }, 2000);
  setInterval(() => { pushQueue(false); }, 3000);

  connect();
})();
