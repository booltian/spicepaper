// NAME: Spicepaper (Glow Link)
// AUTHOR: booltian
// DESCRIPTION: Connects Spotify to the Spicepaper wallpaper for Wallpaper Engine.
// LICENSE: AGPL-3.0, https://github.com/booltian/spicepaper
//
// Made by tools/build-marketplace.js from glowlink.js, glowlink-addons.js and marketplace-notice.js. Edit those instead.

(function SpicepaperMarketplace() {
  if (window.__spicepaperMarketplace) return;
  window.__spicepaperMarketplace = true;

  // The Glow Link installer adds glowlink.js and glowlink-addons.js itself. Where it has, its copy does the
  // work and the same part here stays off, so nothing runs twice.
  const installed = (file) => Array.from(document.querySelectorAll("script[src]")).some((s) => {
    try {
      const u = new URL(s.getAttribute("src"), location.href);
      return u.origin === location.origin && u.pathname.toLowerCase().endsWith("/extensions/" + file);
    } catch (_) { return false; }
  });

  if (!installed("glowlink.js")) {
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
  }

  if (!installed("glowlink-addons.js")) {
// NAME: Glow Link Add-ons Bridge
// AUTHOR: built for Spicepaper
// DESCRIPTION: Lets the Spicepaper wallpaper run your Spicetify fullscreen add-ons (Spicy Lyrics, Full Screen,
//              Full App Display...) on the desktop. Sends the full player state, mirrors those add-ons' settings,
//              tells the wallpaper which add-ons you have installed and hands it their code from this Spotify
//              (nothing is downloaded from anywhere new), and makes the few requests
//              the add-on needs your Spotify login for, so the token never leaves Spotify.
//              Talks only to the Glow Link relay on 127.0.0.1. Changes nothing in Spotify's interface.

(function GlowLinkAddons() {
  const S = window.Spicetify;
  if (!S || !S.Player || !S.Player.addEventListener || !S.Platform || !S.GraphQL || !S.CosmosAsync) {
    setTimeout(GlowLinkAddons, 300);
    return;
  }

  const PORT = Number(localStorage.getItem("glowlink:port")) || 47615;
  const TOKEN_PLACEHOLDER = "glowlink-proxied-token";
  const MAX_BODY = 3 * 1024 * 1024;          // the relay accepts up to 4 MB per message

  // What the wallpaper may ask Spotify to do for it. Everything else is refused.
  const FETCH_RULES = [
    { host: /^spclient\.wg\.spotify\.com$/i, methods: ["GET"], token: true },
    { host: /^api\.spotify\.com$/i, methods: ["GET"], token: true },
    // Spotify's query address, only for the read-only queries in GRAPHQL_ALLOWED (Full Screen's TV mode asks it for the artist's banner).
    { host: /^api-partner\.spotify\.com$/i, methods: ["GET"], token: true,
      ok: (u) => /^\/pathfinder\/v\d+\/query$/.test(u.pathname) && GRAPHQL_ALLOWED.has(u.searchParams.get("operationName")) },
    { host: /^api\.spicylyrics\.org$/i, methods: ["GET", "POST"], token: true },
    { host: /(^|\.)spicylyrics\.org$/i, methods: ["GET", "POST"], token: false },
    { host: /(^|\.)(scdn\.co|spotifycdn\.com)$/i, methods: ["GET"], token: false },
  ];
  const GRAPHQL_ALLOWED = new Set(["canvas", "queryNpvArtist", "getDynamicColorsByUris", "getTrack", "getAlbum", "queryArtistOverview", "fetchExtractedColors"]);
  // Spotify's own player/library calls the add-on's Up Next panel uses (read the queue, play a song from it,
  // remove, move, clear, like). Arguments arrive as plain JSON.
  const API_ALLOWED = {
    PlayerAPI: new Set(["getQueue", "skipTo", "removeFromQueue", "reorderQueue", "clearQueue"]),
    LibraryAPI: new Set(["contains", "add", "remove"]),
  };
  const PLAYER_COMMANDS = new Set(["setShuffle", "setRepeat", "setVolume", "setMute", "seek", "play", "pause", "setLiked", "skipTo"]);
  // Spicy Lyrics' own settings, copied so the wallpaper looks like your Spotify setup.
  const MIRROR_KEY = /^(SL:(settings|legalAcceptance|songOffsets|lastAnnouncedVersion)|experiment:.+|full-app-display-config|full-screen-config|full-screen:inverted|whats-new_full-screen-version)$/;
  const MAX_CODE = 3.5 * 1024 * 1024;

  // ------------------------------------------------------------ which add-ons you have installed
  // Local extensions are <script> tags Spicetify put in Spotify's page; Marketplace keeps its list in localStorage.
  function catalog() {
    const items = [], seen = new Set();
    const add = (url, source, name) => {
      if (!url || seen.has(url) || /glowlink/i.test(url)) return;
      seen.add(url);
      items.push({ url, file: String(url).split(/[?#]/)[0].split("/").pop(), source, name: name || "" });
    };
    document.querySelectorAll("script[src]").forEach((sc) => {
      const u = new URL(sc.getAttribute("src"), location.href);
      if (/\/extensions\//i.test(u.pathname) || /jsdelivr|githubusercontent|github\.io/i.test(u.hostname)) add(u.href, "local");
    });
    try {
      const keys = JSON.parse(localStorage.getItem("marketplace:installed-extensions") || "[]");
      keys.forEach((k) => {
        try {
          const x = JSON.parse(localStorage.getItem(k) || "null");
          if (x && x.extensionURL) add(x.extensionURL, "marketplace", (x.manifest && x.manifest.name) || x.title);
        } catch (_) {}
      });
    } catch (_) {}
    return items;
  }
  function pushCatalog() { send({ type: "addonCatalog", items: catalog() }); }
  async function addonCode(req) {
    const entry = catalog().find((e) => e.url === req.url);
    if (!entry) throw new Error("not an installed add-on");
    const res = await fetch(entry.url);
    if (!res.ok) throw new Error("HTTP " + res.status);
    const text = await res.text();
    if (text.length > MAX_CODE) throw new Error("add-on too large");
    return { status: 200, body: text };
  }

  let ws = null, retry = 1000, lastKey = "";

  function connect() {
    try { ws = new WebSocket("ws://127.0.0.1:" + PORT); } catch (e) { return schedule(); }
    ws.onopen = () => { retry = 1000; send({ type: "hello", role: "spicetify", version: 1, part: "addons" }); pushAll(); };
    ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch (_) { return; } onCommand(m); };
    ws.onclose = () => { ws = null; schedule(); };
    ws.onerror = () => { try { ws && ws.close(); } catch (_) {} };
  }
  function schedule() { setTimeout(connect, retry); retry = Math.min(retry * 2, 15000); }
  function send(obj) { if (ws && ws.readyState === 1) { try { ws.send(JSON.stringify(obj)); } catch (_) {} } }

  // ------------------------------------------------------------ state
  function plain(v, depth, max) {
    // JSON-safe copy of Spotify's player objects (drops functions, cycles and huge arrays)
    if (depth > (max || 6) || v == null) return v == null ? v : undefined;
    if (typeof v === "function") return undefined;
    if (typeof v !== "object") return v;
    if (Array.isArray(v)) return v.slice(0, 50).map((x) => plain(x, depth + 1, max));
    const o = {};
    for (const k in v) { const x = plain(v[k], depth + 1, max); if (x !== undefined) o[k] = x; }
    return o;
  }
  function queue() {
    try {
      const q = (S.Queue && S.Queue.nextTracks) || (S.Player.data && S.Player.data.nextItems) || [];
      return plain(q.slice(0, 30), 0);
    } catch (_) { return []; }
  }
  function playerMessage() {
    const d = S.Player.data || {};
    let liked = false;
    try { liked = !!(S.Player.getHeart && S.Player.getHeart()); } catch (_) {}
    return {
      type: "player",
      data: plain({ item: d.item, context: d.context, isPaused: d.isPaused, isBuffering: d.isBuffering, playbackId: d.playbackId, duration: d.duration, repeat: d.repeat, shuffle: d.shuffle }, 0),
      progress: Math.round(S.Player.getProgress ? S.Player.getProgress() : 0),
      playing: !!(S.Player.isPlaying && S.Player.isPlaying()),
      liked,
      shuffle: S.Player.getShuffle ? !!S.Player.getShuffle() : false,
      repeat: S.Player.getRepeat ? S.Player.getRepeat() : 0,
      volume: S.Player.getVolume ? S.Player.getVolume() : 1,
      muted: S.Player.getMute ? !!S.Player.getMute() : false,
      nextTracks: queue(),
    };
  }
  function pushPlayer(force) {
    const m = playerMessage();
    const key = JSON.stringify([m.data && m.data.item && m.data.item.uri, m.playing, m.liked, m.shuffle, m.repeat, m.volume, m.muted, (m.nextTracks || []).length]);
    if (!force && key === lastKey) return;
    lastKey = key;
    send(m);
  }
  function pushSettings() {
    const items = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (MIRROR_KEY.test(k)) items[k] = localStorage.getItem(k);
    }
    send({ type: "addonSettings", addon: "all", items });
  }
  function pushAll() { pushSettings(); pushPlayer(true); pushTheme(true); }

  // ------------------------------------------------------------ requests made for the wallpaper
  async function token() {
    const auth = S.Platform.AuthorizationAPI;
    try {
      const st = auth && auth.getState && auth.getState();
      const t = st && st.token;
      if (t && t.accessToken && (!t.accessTokenExpirationTimestampMs || t.accessTokenExpirationTimestampMs > Date.now() + 30000)) return t.accessToken;
    } catch (_) {}
    try {
      const p = auth && auth._tokenProvider;
      if (p && p.getToken) { const t = await p.getToken(); if (t && t.accessToken) return t.accessToken; }
    } catch (_) {}
    try { const r = await S.CosmosAsync.get("sp://oauth/v2/token"); if (r && r.accessToken) return r.accessToken; } catch (_) {}
    return null;
  }
  function withToken(text, real) { return typeof text === "string" && real ? text.split(TOKEN_PLACEHOLDER).join(real) : text; }
  function toB64(buf) {
    const u = new Uint8Array(buf); let s = "";
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s);
  }

  async function doFetch(req) {
    const url = new URL(req.url);
    if (url.protocol !== "https:") throw new Error("only https");
    const method = (req.method || "GET").toUpperCase();
    const rule = FETCH_RULES.find((r) => r.host.test(url.hostname));
    if (!rule || !rule.methods.includes(method) || (rule.ok && !rule.ok(url))) throw new Error("not allowed: " + method + " " + url.hostname);
    const real = rule.token ? await token() : null;
    const headers = {};
    for (const k in req.headers || {}) {
      const v = String(req.headers[k]);
      if (v.includes(TOKEN_PLACEHOLDER) && !rule.token) continue;   // never send your login to other hosts
      headers[k] = withToken(v, real);
    }
    const init = { method, headers };
    if (req.body != null && method !== "GET") init.body = rule.token ? withToken(req.body, real) : req.body;
    const res = await fetch(url.href, init);
    const buf = await res.arrayBuffer();
    if (buf.byteLength > MAX_BODY) throw new Error("response too large");
    const h = {};
    res.headers.forEach((v, k) => { if (/^(content-type|retry-after|cache-control|etag|last-modified|date|x-[a-z-]+)$/i.test(k)) h[k] = v; });
    const ct = res.headers.get("content-type") || "";
    const out = { status: res.status, statusText: res.statusText, headers: h };
    if (/json|text|xml|javascript/i.test(ct)) out.body = new TextDecoder().decode(buf);
    else out.bodyB64 = toB64(buf);
    return out;
  }

  async function doProxy(req) {
    switch (req && req.kind) {
      case "fetch": return doFetch(req);
      case "graphql": {
        if (!GRAPHQL_ALLOWED.has(req.name)) throw new Error("GraphQL query not allowed: " + req.name);
        const def = S.GraphQL.Definitions[req.name];
        if (!def) throw new Error("Unknown GraphQL query " + req.name);
        return { json: plain(await S.GraphQL.Request(def, req.vars || {}), 0, 14) };   // query answers are nested deeply
      }
      case "addonCode": return addonCode(req);
      case "cosmos": {
        if ((req.method || "GET").toUpperCase() !== "GET") throw new Error("only GET");
        // Spotify's web APIs, plus read-only playlist info ("Playing from ...") that Full Screen shows.
        const local = /^sp:\/\/core-playlist\/v1\/(playlist\/spotify:[a-z:]+[A-Za-z0-9]+\/?$|rootlist$)/.test(req.url);
        if (!local) {
          const u = new URL(req.url);
          if (!/^(spclient\.wg\.spotify\.com|api\.spotify\.com)$/i.test(u.hostname)) throw new Error("not allowed");
        }
        return { json: plain(await S.CosmosAsync.get(req.url, req.body || undefined, req.headers || undefined), 0) };
      }
      case "api": {
        const set = API_ALLOWED[req.api];
        if (!set || !set.has(req.method)) throw new Error("API call not allowed: " + req.api + "." + req.method);
        const api = S.Platform[req.api];
        if (!api || typeof api[req.method] !== "function") throw new Error("This Spotify has no " + req.api + "." + req.method);
        const args = Array.isArray(req.args) ? req.args.slice(0, 60) : [];
        const out = await api[req.method].apply(api, args);
        return { json: plain(out, 0) };
      }
      default: throw new Error("unknown request");
    }
  }

  function playerCommand(m) {
    const P = S.Player;
    switch (m.cmd) {
      case "setShuffle": P.setShuffle(!!m.value); break;
      case "setRepeat": P.setRepeat(Number(m.value) || 0); break;
      case "setVolume": P.setVolume(Math.max(0, Math.min(1, Number(m.value)))); break;
      case "setMute": P.setMute(!!m.value); break;
      case "seek": P.seek(Number(m.value) || 0); break;
      case "play": P.play(); break;
      case "pause": P.pause(); break;
      case "setLiked": if (!!m.value !== !!P.getHeart()) P.toggleHeart(); break;
      case "skipTo": skipTo(String(m.uri || ""), Number(m.index) || 0); break;
    }
  }
  // Jump to a song in Up Next (the wallpaper sends its place in the list, skipping Spotify's separators).
  function skipTo(uri, index) {
    const q = (S.Queue && S.Queue.nextTracks) || (S.Player.data && S.Player.data.nextItems) || [];
    const list = [];
    for (const n of q) {
      const t = n.contextTrack || n, u = t.uri || "";
      if (!u || u.startsWith("spotify:delimiter") || u.startsWith("spotify:meta:")) continue;
      list.push(t);
    }
    let t = list[index];
    if (!t || t.uri !== uri) t = list.find((x) => x.uri === uri);
    if (!t) return;
    const api = S.Platform && S.Platform.PlayerAPI;
    if (api && api.skipTo) api.skipTo({ uri: t.uri, uid: t.uid });
    else if (list.indexOf(t) === 0) S.Player.next();
  }

  function onCommand(m) {
    if (!m || m.type !== "command") return;
    if (m.cmd === "refresh") { lastKey = ""; pushAll(); return; }
    if (m.cmd === "addonCatalog") { pushCatalog(); return; }
    if (m.cmd === "theme") { pushTheme(true); return; }
    if (m.cmd === "proxy" && m.id) {
      doProxy(m.req).then(
        (r) => send(Object.assign({ type: "proxyResult", id: m.id }, r)),
        (e) => send({ type: "proxyResult", id: m.id, error: String((e && e.message) || e) })
      );
      return;
    }
    if (PLAYER_COMMANDS.has(m.cmd)) { try { playerCommand(m); } catch (_) {} setTimeout(() => pushPlayer(true), 300); }
  }

  // ------------------------------------------------------------ your Spicetify theme
  // Sends the active theme's colours (--spice-*), fonts and corner rounding so the wallpaper can match it.
  // Read from what Spotify actually shows, so it works for any theme, including ones that change colours
  // while running (palette switchers, colours taken from the album art).
  const SPICE_NAMES = ["text", "subtext", "main", "main-elevated", "highlight", "highlight-elevated", "sidebar", "player", "card",
    "shadow", "selected-row", "button", "button-active", "button-disabled", "tab-active", "notification", "notification-error",
    "misc", "accent", "accent-active", "banner", "border-active", "border-inactive", "header"];
  let lastTheme = "";
  function themeSnapshot() {
    const root = document.documentElement, cs = getComputedStyle(root), vars = {};
    const take = (n) => { const v = cs.getPropertyValue(n).trim(); if (v && v.length < 200) vars[n] = v; };
    for (let i = 0; i < cs.length; i++) if (/^--spice-/.test(cs[i])) take(cs[i]);
    SPICE_NAMES.forEach((n) => { take("--spice-" + n); take("--spice-rgb-" + n); });
    const fontOf = (sels) => { for (const q of sels) { const el = document.querySelector(q); if (el) return getComputedStyle(el).fontFamily; } return ""; };
    const radiusOf = (sels) => { for (const q of sels) { const el = document.querySelector(q); if (el) return getComputedStyle(el).borderTopLeftRadius; } return ""; };
    // Web fonts the theme loads (e.g. from Google Fonts), so the wallpaper can load the same ones.
    const fonts = [];
    try {
      for (const sh of document.styleSheets) {
        let rules; try { rules = sh.cssRules; } catch (_) { continue; }
        for (const r of rules) {
          if (r.type === 3 && /^https:\/\//.test(r.href || "") && /font/i.test(r.href)) fonts.push({ href: r.href });
          else if (r.type === 5 && /url\(["']?https:/.test(r.cssText)) fonts.push({ css: r.cssText });
          if (fonts.length > 40) break;
        }
      }
    } catch (_) {}
    // How the theme draws Spotify's boxes and text (borders, labels, rounding, letter case...), so the
    // wallpaper's panels can be drawn the same way. Only computed values are read, never the theme's CSS.
    const PROPS = ["border-top-width", "border-top-style", "border-top-color", "border-right-width", "border-right-style", "border-right-color",
      "border-bottom-width", "border-bottom-style", "border-bottom-color", "border-left-width", "border-left-style", "border-left-color",
      "border-top-left-radius", "border-top-right-radius", "border-bottom-right-radius", "border-bottom-left-radius",
      "background-color", "background-image", "box-shadow", "backdrop-filter", "color", "font-family", "font-weight", "font-style",
      "letter-spacing", "text-transform", "text-shadow", "height", "opacity"];
    const LABEL_PROPS = ["content", "color", "background-color", "font-family", "font-weight", "font-style", "letter-spacing", "text-transform", "padding-left", "padding-right"];
    const styleOf = (sels, withLabel) => {
      for (const q of sels) {
        const el = document.querySelector(q);
        if (!el) continue;
        const cs = getComputedStyle(el), o = {};
        PROPS.forEach((k) => { const v = cs.getPropertyValue(k); if (v && v.length < 300) o[k] = v; });
        if (withLabel) {
          const b = getComputedStyle(el, "::before");
          if (b.content && b.content !== "none" && b.content !== "normal" && b.content.length < 60) {
            o.label = {}; LABEL_PROPS.forEach((k) => { o.label[k] = b.getPropertyValue(k); });
          }
        }
        return o;
      }
      return null;
    };
    const styles = {
      playing: styleOf([".main-nowPlayingBar-container", ".Root__now-playing-bar"], true),
      main: styleOf([".Root__main-view"], true),
      sidebar: styleOf([".Root__right-sidebar"], true),
      title: styleOf(['.main-nowPlayingWidget-nowPlaying [data-testid="context-item-info-title"]', ".main-trackInfo-name"]),
      artist: styleOf(['.main-nowPlayingWidget-nowPlaying [data-testid="context-item-info-subtitles"]', ".main-trackInfo-artists"]),
      progressBg: styleOf([".playback-bar .x-progressBar-progressBarBg", ".x-progressBar-progressBarBg"]),
      progressFg: styleOf([".playback-bar .x-progressBar-fillColor", ".x-progressBar-fillColor"]),
      cover: styleOf([".main-nowPlayingWidget-coverArt img", ".main-coverSlotCollapsed-container img", ".cover-art img"]),
    };
    let name = "", scheme = "";
    try { name = (S.Config && S.Config.current_theme) || ""; scheme = (S.Config && S.Config.color_scheme) || ""; } catch (_) {}
    return {
      type: "theme", name, scheme, vars, fonts, styles,
      font: getComputedStyle(document.body).fontFamily,
      titleFont: fontOf(['.main-nowPlayingWidget-nowPlaying [data-testid="context-item-info-title"]', ".main-trackInfo-name", '[data-testid="context-item-info-title"]']),
      radius: radiusOf([".main-nowPlayingWidget-coverArt img", ".main-coverSlotCollapsed-container img", ".cover-art img", ".main-image-image"]),
      cardRadius: radiusOf([".main-card-card", ".Card", '[data-encore-id="card"]']),
    };
  }
  function pushTheme(force) {
    let t; try { t = themeSnapshot(); } catch (_) { return; }
    const key = JSON.stringify(t);
    if (!force && key === lastTheme) return;
    lastTheme = key;
    send(t);
  }

  // ------------------------------------------------------------ events
  S.Player.addEventListener("songchange", () => setTimeout(() => pushPlayer(true), 150));
  S.Player.addEventListener("onplaypause", () => pushPlayer(true));
  // Tell the wallpaper when the queue or your Liked Songs change, so its Up Next panel re-reads them.
  function relayEvents(apiName, events) {
    try {
      const ev = S.Platform[apiName] && S.Platform[apiName].getEvents && S.Platform[apiName].getEvents();
      if (!ev || !ev.addListener) return;
      events.forEach((name) => ev.addListener(name, (e) => send({ type: "addonEvent", api: apiName, event: name, data: plain(e && e.data !== undefined ? e.data : null, 3) })));
    } catch (_) {}
  }
  relayEvents("PlayerAPI", ["queue_update"]);
  relayEvents("LibraryAPI", ["update_item"]);
  setInterval(() => pushPlayer(false), 2000);
  setInterval(pushSettings, 30000);
  setInterval(() => pushTheme(false), 2000);
  window.addEventListener("storage", (e) => { if (e.key && MIRROR_KEY.test(e.key)) pushSettings(); });

  connect();
})();
  }

// Marketplace can only install the Spotify half of Spicepaper. When the background helper (the Glow Link
// relay) can't be reached, this says so and where to get it: at most once a day, never again after
// "Don't show again". Used only in the one-file Marketplace build, whose installed() it calls. It only checks whether the helper answers. It sends nothing.

(function GlowLinkNotice() {
  const S = window.Spicetify;
  if (!S || !S.PopupModal || !S.PopupModal.display || !document.body) {
    setTimeout(GlowLinkNotice, 300);
    return;
  }

  const PORT = Number(localStorage.getItem("glowlink:port")) || 47615;
  const PAGE = "https://github.com/booltian/spicepaper";
  const SEEN = "glowlink:helper-seen", SHOWN = "glowlink:notice-shown", OFF = "glowlink:notice-off";
  const DAY = 24 * 60 * 60 * 1000;
  const CHECK_EVERY = 10000;
  let shownNow = null;                       // the window's content while it is open

  function helperAnswers() {
    return new Promise((done) => {
      let ws, timer;
      const end = (ok) => { clearTimeout(timer); try { ws && ws.close(); } catch (_) {} done(ok); };
      timer = setTimeout(() => end(false), 4000);
      try { ws = new WebSocket("ws://127.0.0.1:" + PORT); } catch (_) { return end(false); }
      ws.onopen = () => end(true);
      ws.onerror = () => end(false);
    });
  }

  function mayShow() {
    if (localStorage.getItem(OFF)) return false;
    return Date.now() - (Number(localStorage.getItem(SHOWN)) || 0) > DAY;
  }
  function isOpen(el) { return !!el && el.isConnected; }

  function show(hadHelper) {
    const box = document.createElement("div");
    const line = (text) => { const p = document.createElement("p"); p.textContent = text; p.style.margin = "0 0 12px"; box.append(p); };
    const button = (text, main, onClick) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = text;
      b.style.cssText = "border-radius:500px;padding:10px 20px;font:inherit;font-weight:700;cursor:pointer;" + (main
        ? "border:0;background:var(--spice-button,#1ed760);color:var(--spice-main,#000)"
        : "border:1px solid currentColor;background:transparent;color:inherit");
      b.addEventListener("click", onClick);
      return b;
    };
    if (hadHelper) {
      line("Spicepaper can't reach Glow Link, the small helper that connects your wallpaper to Spotify.");
      line("Restart your PC, or run Install.cmd from GlowLink.zip again.");
    } else {
      line("One more step: Spicepaper needs Glow Link, a small free helper that connects the wallpaper to Spotify. Marketplace can't install it for you.");
      line("The page below has Glow Link and the wallpaper. You need Windows and Wallpaper Engine.");
    }
    const row = document.createElement("div");
    row.style.cssText = "display:flex;flex-wrap:wrap;gap:12px;margin-top:20px";
    row.append(
      button("Get Glow Link", true, () => { window.open(PAGE + "#%EF%B8%8F-install", "_blank"); S.PopupModal.hide(); }),
      button("Don't show again", false, () => { localStorage.setItem(OFF, "1"); S.PopupModal.hide(); })
    );
    box.append(row);
    S.PopupModal.display({ title: "Spicepaper", content: box });
    shownNow = box;
    localStorage.setItem(SHOWN, String(Date.now()));
  }

  async function watch() {
    const hadHelper = !!localStorage.getItem(SEEN) || installed("glowlink.js");
    // The helper starts with Windows and can come up after Spotify, so give it longer if it was here before.
    const tries = hadHelper ? 9 : 1;
    for (let missed = 0; ; ) {
      await new Promise((r) => setTimeout(r, CHECK_EVERY));
      if (await helperAnswers()) {
        localStorage.setItem(SEEN, "1");
        if (isOpen(shownNow)) S.PopupModal.hide();
        return;
      }
      missed++;
      if (isOpen(shownNow)) continue;        // still open: keep checking, so it closes once the helper runs
      if (shownNow || !mayShow()) return;
      // Never replace a window that is already open, such as Marketplace's own.
      if (missed >= tries && !document.querySelector("generic-modal, .GenericModal")) show(hadHelper);
    }
  }
  watch();
})();
})();
