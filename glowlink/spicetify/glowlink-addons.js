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
