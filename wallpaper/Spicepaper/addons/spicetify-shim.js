/*
 * Glow Link Spicetify shim
 * ------------------------
 * Gives a Spicetify add-on (Spicy Lyrics, Full App Display...) the `window.Spicetify` it expects, inside the
 * Wallpaper Engine wallpaper. Player data comes from the Glow Link extension running in Spotify,
 * through the Glow Link relay on ws://127.0.0.1:47615. Anything that needs your Spotify login
 * (Spotify's own servers, GraphQL, and the add-on's own lyrics server) is not done here: the
 * request is handed to the Glow Link extension, which makes it inside Spotify and sends back
 * only the answer. Your Spotify token never reaches the wallpaper.
 */
(function () {
  "use strict";
  const PORT = Number(localStorage.getItem("glowlink:port")) || 47615;
  const TOKEN_PLACEHOLDER = "glowlink-proxied-token";
  const log = (...a) => console.log("[GlowLink shim]", ...a);

  // ---------------------------------------------------------------- relay connection
  let ws = null, retry = 1000;
  const pending = new Map();          // proxy id -> {resolve, reject, timer}
  const outbox = [];

  // Your Spicetify theme's colours (sent by the Glow Link bridge): add-ons build their look from these,
  // just like in Spotify.
  function applyTheme(t) {
    if (!t || !t.vars) return;
    const r = document.documentElement.style;
    Object.keys(t.vars).forEach((k) => { if (/^--spice-[a-z0-9-]+$/.test(k)) r.setProperty(k, t.vars[k]); });
    const sys = ', "Segoe UI", system-ui, sans-serif';
    if (t.font) { r.setProperty("--encore-body-font-stack", t.font + sys); r.setProperty("--fallback-fonts", t.font + sys); }
    if (t.titleFont || t.font) r.setProperty("--encore-title-font-stack", (t.titleFont || t.font) + sys);
    (t.fonts || []).forEach((f) => {
      if (f.href && /^https:\/\//.test(f.href) && !document.querySelector('link[href="' + f.href.replace(/"/g, "") + '"]')) {
        const l = document.createElement("link"); l.rel = "stylesheet"; l.href = f.href; (document.head || document.documentElement).appendChild(l);
      }
    });
  }
  try { applyTheme(JSON.parse(localStorage.getItem("glowlink:theme") || "null")); } catch (_) {}

  function connect() {
    try { ws = new WebSocket("ws://127.0.0.1:" + PORT); } catch (e) { return later(); }
    ws.onopen = () => {
      retry = 1000;
      ws.send(JSON.stringify({ type: "hello", role: "wallpaper", version: 1, wants: ["player", "proxy"] }));
      ws.send(JSON.stringify({ type: "command", cmd: "refresh" }));
      while (outbox.length) ws.send(outbox.shift());
      GL.connected = true; emitLocal("connection", true);
    };
    ws.onmessage = (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch (err) { stats.errors++; stats.lastError = "bad JSON (" + String(e.data).length + " chars)"; return; }
      try { onMessage(m); } catch (err) { stats.errors++; stats.lastError = m.type + ": " + err.message; console.error(err); }
    };
    ws.onclose = () => { ws = null; GL.connected = false; emitLocal("connection", false); later(); };
    ws.onerror = () => { try { ws && ws.close(); } catch (_) {} };
  }
  function later() { setTimeout(connect, retry); retry = Math.min(retry * 2, 10000); }
  function send(obj) {
    const s = JSON.stringify(obj);
    if (ws && ws.readyState === 1) ws.send(s); else { outbox.push(s); if (outbox.length > 50) outbox.shift(); }
  }
  function command(cmd, extra) { send(Object.assign({ type: "command", cmd }, extra || {})); }

  /** Ask the Glow Link extension in Spotify to do a request for us. */
  function proxy(req, timeoutMs) {
    const id = Math.random().toString(36).slice(2) + Date.now().toString(36);
    if (window.GlowDiag) GlowDiag.step("ask Spotify: " + String(req.url || req.name || req.kind).replace(/^https:\/\//, "").slice(0, 70));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error("Glow Link proxy timeout")); }, timeoutMs || 20000);
      pending.set(id, { resolve, reject, timer });
      command("proxy", { id, req });
    });
  }

  /** Call one of Spotify's own Platform APIs (queue, library) through the bridge. */
  async function callApi(api, method, args) {
    const r = await proxy({ kind: "api", api, method, args }, 10000);
    return r.json;
  }
  const apiEventHubs = {};
  function apiEvents(api) {
    if (apiEventHubs[api]) return apiEventHubs[api];
    const subs = {};
    const hub = {
      addListener(name, fn) { (subs[name] = subs[name] || []).push(fn); return () => hub.removeListener(name, fn); },
      removeListener(name, fn) { subs[name] = (subs[name] || []).filter((f) => f !== fn); },
      emit(name, data) { (subs[name] || []).slice().forEach((f) => { try { f({ type: name, data }); } catch (e) { console.error(e); } }); },
    };
    return (apiEventHubs[api] = hub);
  }

  // ---------------------------------------------------------------- player state
  const listeners = {};
  const localListeners = {};
  function emit(type, data) { (listeners[type] || []).slice().forEach((f) => { try { f({ type, data }); } catch (e) { console.error(e); } }); }
  function emitLocal(type, data) { (localListeners[type] || []).slice().forEach((f) => { try { f(data); } catch (e) { console.error(e); } }); }

  const clock = { ms: 0, at: performance.now(), playing: false };
  let liked = false, shuffle = false, repeat = 0, volume = 1, muted = false, preMute = 0.5;

  const Player = {
    data: { item: null, isPaused: true, isBuffering: false, context: {}, duration: 0, nextItems: [], previousItems: [] },
    origin: { _state: {}, seekTo: (ms) => Player.seek(ms) },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    removeEventListener(type, fn) { listeners[type] = (listeners[type] || []).filter((f) => f !== fn); },
    getProgress() { return clock.playing ? clock.ms + (performance.now() - clock.at) : clock.ms; },
    getProgressPercent() { const d = Player.getDuration(); return d ? Player.getProgress() / d : 0; },
    getDuration() { const it = Player.data.item; return (it && it.duration && it.duration.milliseconds) || Number(it && it.metadata && it.metadata.duration) || 0; },
    isPlaying() { return clock.playing; },
    getHeart() { return liked; },
    toggleHeart() { command("toggleLike"); },
    getShuffle() { return shuffle; }, setShuffle(v) { command("setShuffle", { value: !!v }); },
    getRepeat() { return repeat; }, setRepeat(v) { command("setRepeat", { value: v }); },
    getVolume() { return volume; }, setVolume(v) { command("setVolume", { value: v }); },
    // Mute is tracked here right away (Spotify's answer can take a moment), and the volume from before muting
    // is remembered so unmuting brings it back.
    getMute() { return muted; },
    setMute(v) {
      v = !!v;
      if (v && !muted) preMute = volume || preMute;
      if (!v && muted && !volume) { volume = preMute || 0.5; apiEvents("PlaybackAPI").emit("volume", { volume }); }
      muted = v; command("setMute", { value: v });
    },
    toggleMute() { Player.setMute(!muted); },
    togglePlay() { command("playPause"); }, play() { command("play"); }, pause() { command("pause"); },
    next() { command("next"); }, back() { command("previous"); },
    seek(ms) { command("seek", { value: ms }); },
    playUri(uri) { command("playUri", { value: uri }); },
    toggleShuffle() { command("setShuffle", { value: !shuffle }); },
    toggleRepeat() { command("setRepeat", { value: (repeat + 1) % 3 }); },
    formatTime(ms) {
      const t = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
      const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
      return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(s).padStart(2, "0");
    },
  };
  // Spotify's internal player state, which some add-ons (Full App Display Modified) read directly.
  Object.defineProperty(Player.origin, "_state", { get: () => ({
    item: Player.data.item, isPaused: !clock.playing, duration: Player.getDuration(),
    shuffle, repeat, restrictions: { canToggleShuffle: true, canToggleRepeatContext: true, canToggleRepeatTrack: true, canSeek: true, canSkipNext: true, canSkipPrevious: true },
    positionAsOfTimestamp: Player.getProgress(), timestamp: Date.now(),
  }) });

  // Spotify's player data names covers "spotify:image:<id>", which only Spotify's app can open.
  // Turn them into the normal web address of the same picture.
  const IMG_RX = /^spotify:image:([0-9a-f]+)$/i;
  // Album covers come in 64/300/640 px versions that differ only in the address; always use 640.
  const bigCover = (u) => String(u).replace(/(i\.scdn\.co\/image\/ab67616d0000)(1e02|4851)/, "$1b273");
  function fixImages(v, depth) {
    if (!v || typeof v !== "object" || depth > 8) return v;
    for (const k in v) {
      const x = v[k];
      if (typeof x === "string") { const mm = IMG_RX.exec(x); if (mm) v[k] = bigCover("https://i.scdn.co/image/" + mm[1]); }
      else if (x && typeof x === "object") fixImages(x, depth + 1);
    }
    return v;
  }
  function applyPlayer(m) {
    fixImages(m.data, 0);
    if (Array.isArray(m.nextTracks)) fixImages(m.nextTracks, 0);
    const oldUri = Player.data.item && Player.data.item.uri;
    const wasPlaying = clock.playing;
    if (m.data) Player.data = Object.assign({}, Player.data, m.data);
    if (typeof m.progress === "number") { clock.ms = m.progress; clock.at = performance.now() - (m.age || 0); }
    if (typeof m.playing === "boolean") { clock.playing = m.playing; Player.data.isPaused = !m.playing; }
    if (typeof m.liked === "boolean") liked = m.liked;
    if (typeof m.shuffle === "boolean") shuffle = m.shuffle;
    if (m.repeat != null) repeat = m.repeat;
    if (typeof m.muted === "boolean") muted = m.muted;
    if (typeof m.volume === "number" && m.volume !== volume && !(muted && m.volume === 0)) { volume = m.volume; apiEvents("PlaybackAPI").emit("volume", { volume }); }
    if (Array.isArray(m.nextTracks)) Spicetify.Queue.nextTracks = m.nextTracks;
    const newUri = Player.data.item && Player.data.item.uri;
    if (newUri && newUri !== oldUri) emit("songchange", Player.data);
    if (wasPlaying !== clock.playing) emit("onplaypause", Player.data);
    emit("onprogress", Player.getProgress());
  }

  // Settings keys copied from Spotify, so each add-on looks like it does in your Spotify.
  const MIRRORED = /^(SL:|experiment:|full-app-display-config$|full-screen-config$|full-screen:inverted$|whats-new_)/;
  const stats = { counts: {}, last: "", playerItem: false, errors: 0 };
  function onMessage(m) {
    stats.counts[m.type] = (stats.counts[m.type] || 0) + 1;
    stats.last = m.type;
    if (m.type === "player") stats.playerItem = !!(m.data && m.data.item);
    switch (m.type) {
      case "player": applyPlayer(m); break;
      case "progress":
        clock.ms = m.progress; clock.at = performance.now() - Math.max(0, Date.now() - (m.at || Date.now()));
        if (typeof m.playing === "boolean" && m.playing !== clock.playing) { clock.playing = m.playing; Player.data.isPaused = !m.playing; emit("onplaypause", Player.data); }
        emit("onprogress", Player.getProgress());
        break;
      case "proxyResult": {
        const p = pending.get(m.id);
        if (!p) return;
        pending.delete(m.id); clearTimeout(p.timer);
        if (m.error) p.reject(new Error(m.error)); else { if (m.json && typeof m.json === "object") fixImages(m.json, 0); p.resolve(m); }
        break;
      }
      case "addonSettings":
        if (m.items && typeof m.items === "object") {
          for (const k in m.items) if (MIRRORED.test(k) && typeof m.items[k] === "string") localStorage.setItem(k, m.items[k]);
          GL.settingsMirrored = true; emitLocal("settings", m.addon);
        }
        break;
      case "addonEvent":
        if (m.api === "PlayerAPI" || m.api === "LibraryAPI" || m.api === "PlaybackAPI") apiEvents(m.api).emit(String(m.event), m.data);
        break;
      case "source": GL.spotifyLinked = !!m.spicetify; emitLocal("source", GL.spotifyLinked); break;
      case "theme": applyTheme(m); try { localStorage.setItem("glowlink:theme", JSON.stringify(m)); } catch (_) {} break;
      case "addonCatalog":
        GL.catalog = Array.isArray(m.items) ? m.items.filter((x) => x && typeof x.url === "string") : [];
        emitLocal("catalog", GL.catalog);
        break;
    }
  }

  // ---------------------------------------------------------------- network: route logged-in calls through Spotify
  // Hosts whose requests must come from inside Spotify (your login, or a server that only answers Spotify's app).
  const PROXY_HOSTS = [/(^|\.)spotify\.com$/i, /(^|\.)spicylyrics\.org$/i];
  const FALLBACK_HOSTS = [/(^|\.)scdn\.co$/i, /(^|\.)spotifycdn\.com$/i];
  const realFetch = window.fetch.bind(window);

  // The wallpaper is a file:// page, and the Cache API refuses file:// keys. Give them an https name.
  if (window.caches && /^(file|about):$/.test(location.protocol)) {   // about: = written into a frame by the wallpaper
    const fix = (r) => {
      const u = typeof r === "string" ? r : r instanceof URL ? r.href : r && r.url;
      if (!u) return r;
      const abs = new URL(u, document.baseURI);
      if (abs.protocol !== "file:") return r;
      return "https://glowlink.local" + abs.pathname + abs.search;
    };
    const wrapCache = (c) => new Proxy(c, { get(t, k) {
      const v = t[k];
      if (["put", "match", "delete", "add", "matchAll", "keys"].includes(k)) return (r, ...rest) => v.call(t, r === undefined ? r : fix(r), ...rest);
      return typeof v === "function" ? v.bind(t) : v;
    } });
    const open = caches.open.bind(caches), match = caches.match.bind(caches);
    caches.open = async (n) => wrapCache(await open(n));
    caches.match = (r, o) => match(fix(r), o);
  }
  // Spotify's app lets add-ons draw album art into canvases (dynamic backgrounds). In a normal browser that
  // only works when the image is requested with CORS, so ask for it that way (Spotify's image CDNs allow it).
  {
    const CORS_IMG = /^https:\/\/([a-z0-9-]+\.)*(scdn\.co|spotifycdn\.com)\//i;
    const d = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
    if (d && d.set && window.GlowLinkHostTexts) framePictures(CORS_IMG, d);
    else if (d && d.set) Object.defineProperty(HTMLImageElement.prototype, "src", {
      configurable: true, enumerable: d.enumerable, get: d.get,
      set(v) {
        v = String(v); const mm = IMG_RX.exec(v); if (mm) v = bigCover("https://i.scdn.co/image/" + mm[1]);
        if (this.crossOrigin === null && CORS_IMG.test(v) && !this.__glNoCors) {
          this.crossOrigin = "anonymous";
          // If the server refuses CORS, show the picture anyway (only the canvas effect is lost).
          const img = this, url = v;
          img.addEventListener("error", function retry() { img.__glNoCors = true; img.removeAttribute("crossorigin"); d.set.call(img, url); }, { once: true });
        }
        d.set.call(this, v);
      },
    });
  }
  // Written into a frame by the wallpaper, this page can't load pictures from the web by address in Wallpaper
  // Engine. Fetch them in the wallpaper page (or through Spotify) and hand them to the add-on as data.
  function framePictures(CORS_IMG, d) {
    const cache = new Map();
    const picture = (url) => {
      if (!cache.has(url)) {
        const load = async () => {
          for (const get of [(u) => window.parent.fetch(u), (u) => window.fetch(u)]) {
            try {
              const r = await get(url); if (!r.ok) continue;
              const buf = await r.arrayBuffer(), type = r.headers.get("content-type") || "image/jpeg";
              return await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(new Blob([buf], { type })); });
            } catch (_) {}
          }
          cache.delete(url);
          return url;                      // let the add-on see the normal error
        };
        cache.set(url, load());
        if (cache.size > 40) cache.delete(cache.keys().next().value);
      }
      return cache.get(url);
    };
    const nice = (v) => { v = String(v); const mm = IMG_RX.exec(v); return mm ? bigCover("https://i.scdn.co/image/" + mm[1]) : v; };
    const job = new WeakMap();             // img -> { url, busy }
    const show = (img, url) => {
      const j = { url, busy: true }; job.set(img, j);
      j.done = picture(url).then((data) => { if (job.get(img) === j) { j.busy = false; d.set.call(img, data); } });
    };
    Object.defineProperty(HTMLImageElement.prototype, "src", {
      configurable: true, enumerable: d.enumerable,
      get() { const j = job.get(this); return j ? j.url : d.get.call(this); },
      set(v) { v = nice(v); if (CORS_IMG.test(v)) show(this, v); else { job.delete(this); d.set.call(this, v); } },
    });
    // While a picture is still being fetched, the image must not look finished.
    const c = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "complete");
    Object.defineProperty(HTMLImageElement.prototype, "complete", { configurable: true, enumerable: true, get() { const j = job.get(this); return j && j.busy ? false : c.get.call(this); } });
    const decode = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = async function () { const j = job.get(this); if (j) await j.done; return decode.call(this); };

    // Pictures set through attributes (React, innerHTML) and CSS backgrounds.
    const URL_RX = /url\((["']?)(https:\/\/[^"')]+)\1\)/g;
    const check = (el) => {
      if (el.tagName === "IMG") { const v = nice(el.getAttribute("src") || ""); if (CORS_IMG.test(v) && !(job.get(el) && !job.get(el).busy && job.get(el).url === v)) show(el, v); }
      if (el.style && el.hasAttribute("style")) for (const prop of ["background-image", "border-image-source", "--image_url"]) {
        const was = el.style.getPropertyValue(prop);
        for (const m of was.matchAll(URL_RX)) if (CORS_IMG.test(m[2])) picture(m[2]).then((data) => {
          const now = el.style.getPropertyValue(prop);
          if (data !== m[2] && now.includes(m[2])) el.style.setProperty(prop, now.split(m[2]).join(data), el.style.getPropertyPriority(prop));
        });
      }
    };
    const watch = new MutationObserver((list) => list.forEach((m) => {
      if (m.type === "attributes") return check(m.target);
      m.addedNodes.forEach((n) => { if (n.nodeType !== 1) return; check(n); n.querySelectorAll("img[src],[style]").forEach(check); });
    }));
    watch.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["src", "style"] });
  }
  function b64ToBuf(b64) { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u.buffer; }
  function headersToObject(h) {
    const o = {};
    if (!h) return o;
    if (h instanceof Headers) h.forEach((v, k) => (o[k] = v));
    else if (Array.isArray(h)) h.forEach(([k, v]) => (o[k] = v));
    else Object.assign(o, h);
    return o;
  }
  // Wallpaper Engine refuses some web requests made from inside a frame (Spicy Lyrics' terms pages, its Japanese
  // dictionary). The wallpaper page itself may make them, so let it try when ours is refused.
  async function outsideFetch(input, init, url) {
    try { return await realFetch(input, init); }
    catch (e) {
      const method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
      const signal = (init && init.signal) || (input && input.signal);
      if (method !== "GET" || (signal && signal.aborted) || window.parent === window || !/^https:/.test(url)) throw e;
      try { return await window.parent.fetch(url, init); } catch (_) { throw e; }
    }
  }
  window.fetch = async function (input, init) {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input && input.url;
    let host = "";
    try { host = new URL(url, document.baseURI).hostname; } catch (_) {}
    if (!PROXY_HOSTS.some((r) => r.test(host))) {
      // Spotify's image/video CDNs: try directly, and go through Spotify only if the wallpaper is refused.
      if (!FALLBACK_HOSTS.some((r) => r.test(host))) return outsideFetch(input, init, url);
      try { return await realFetch(input, init); } catch (e) { if (init && init.signal && init.signal.aborted) throw e; }
    }
    init = init || {};
    if (init.signal && init.signal.aborted) throw new DOMException("Aborted", "AbortError");
    const headers = headersToObject(init.headers || (input instanceof Request ? input.headers : null));
    let body = init.body;
    if (body != null && typeof body !== "string") body = await new Response(body).text();
    const job = proxy({ kind: "fetch", url, method: (init.method || "GET").toUpperCase(), headers, body: body == null ? null : body });
    const r = await (init.signal ? Promise.race([job, new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(new DOMException("Aborted", "AbortError")), { once: true }))]) : job);
    const resBody = r.bodyB64 != null ? b64ToBuf(r.bodyB64) : r.body;
    return new Response(r.status === 204 || r.status === 304 ? null : resBody, { status: r.status || 200, statusText: r.statusText || "", headers: r.headers || {} });
  };

  // ---------------------------------------------------------------- fake Spotify history (the add-on opens itself at /SpicyLyrics)
  const historyListeners = [];
  const History = {
    location: { pathname: "/", search: "", hash: "", state: null },
    entries: [],
    listen(fn) { historyListeners.push(fn); return () => { const i = historyListeners.indexOf(fn); if (i >= 0) historyListeners.splice(i, 1); }; },
    push(p) {
      const loc = typeof p === "string" ? { pathname: p, search: "", hash: "", state: null } : Object.assign({ search: "", hash: "", state: null }, p);
      History.entries.push(History.location); History.location = loc;
      historyListeners.slice().forEach((f) => { try { f(loc); } catch (e) { console.error(e); } });
    },
    replace(p) { History.location = typeof p === "string" ? { pathname: p, search: "", hash: "", state: null } : p; historyListeners.forEach((f) => f(History.location)); },
    goBack() { const loc = History.entries.pop() || { pathname: "/", search: "", hash: "", state: null }; History.location = loc; historyListeners.slice().forEach((f) => f(loc)); },
    back() { History.goBack(); },
  };

  // ---------------------------------------------------------------- the Spicetify object
  const shortcuts = {};
  const buttons = [];
  /** Album-art colours in Spicetify's preset names, for a track (or image) address. */
  async function presetColors(uri) {
    let image = uri;
    if (!/^(https:|spotify:image:)/.test(uri)) {
      const all = [Player.data.item].concat((Spicetify.Queue.nextTracks || []).map((t) => t && t.contextTrack), Spicetify.Queue.prevTracks || []);
      const hit = all.find((t) => t && t.uri === uri);
      const md = (hit && hit.metadata) || {};
      image = md.image_xlarge_url || md.image_large_url || md.image_url;
      if (!image) return null;
    }
    const sp = String(image).replace(/^https:\/\/i\.scdn\.co\/image\//, "spotify:image:");
    const r = await proxy({ kind: "graphql", name: "fetchExtractedColors", vars: { uris: [sp] } }, 8000);
    const c = r.json && r.json.data && r.json.data.extractedColors && r.json.data.extractedColors[0];
    if (!c) return null;
    const raw = (c.colorRaw && c.colorRaw.hex) || "#535353", light = (c.colorLight && c.colorLight.hex) || raw, dark = (c.colorDark && c.colorDark.hex) || raw;
    return { VIBRANT: raw, PROMINENT: raw, VIBRANT_NON_ALARMING: raw, LIGHT_VIBRANT: light, DARK_VIBRANT: dark, DESATURATED: dark };
  }
  async function webApiFallback(kind, id) {
    const it = Player.data.item || {}, md = it.metadata || {};
    const big = bigCover(md.image_xlarge_url || md.image_large_url || md.image_url || "");
    const imgs = (u) => (u ? [{ height: 640, width: 640, url: u }, { height: 300, width: 300, url: u.replace("b273", "1e02") }] : []);
    if (kind === "tracks") {
      if (!String(it.uri || "").endsWith(":" + id)) return null;
      return { id, name: md.title || it.name, album: { name: md.album_title, uri: md.album_uri, images: imgs(big) } };
    }
    // albums: release date from Spotify's own album query (made inside Spotify)
    const r = await proxy({ kind: "graphql", name: "getAlbum", vars: { uri: "spotify:album:" + id, locale: "", offset: 0, limit: 1 } }, 8000);
    const a = r.json && r.json.data && r.json.data.albumUnion;
    if (!a) return null;
    const src = ((a.coverArt && a.coverArt.sources) || []).sort((x, y) => (y.width || 0) - (x.width || 0))[0];
    return { id, name: a.name, release_date: a.date && a.date.isoString ? a.date.isoString.slice(0, 10) : "", images: imgs(src ? src.url : big) };
  }
  function MousetrapStub() {
    // The wallpaper gets no keyboard input; key bindings are remembered so the wallpaper can call them
    // (that is how Full Screen opens). Shaped like the real Mousetrap so its plugins can extend it.
    function Mousetrap() { if (!(this instanceof Mousetrap)) return new Mousetrap(); }
    Object.assign(Mousetrap.prototype, {
      bind(keys, fn) { [].concat(keys).forEach((k) => (shortcuts["trap:" + k] = fn)); return this; },
      unbind(keys) { [].concat(keys).forEach((k) => delete shortcuts["trap:" + k]); return this; },
      reset() { return this; }, trigger(k) { const f = shortcuts["trap:" + k]; if (f) f(new KeyboardEvent("keydown")); return this; },
      handleKey() {}, stopCallback() { return false; }, addKeycodes() {},
    });
    const def = new Mousetrap();
    ["bind", "unbind", "reset", "trigger", "handleKey", "stopCallback", "addKeycodes"].forEach((k) => (Mousetrap[k] = (...a) => Mousetrap.prototype[k].apply(def, a)));
    Mousetrap.init = () => {};
    return Mousetrap;
  }
  function URIStub() {
    const Type = new Proxy({ TRACK: "track", EPISODE: "episode", ALBUM: "album", ARTIST: "artist", PLAYLIST: "playlist", PLAYLIST_V2: "playlist-v2",
      SHOW: "show", LOCAL: "local", LOCAL_TRACK: "local", SEARCH: "search", COLLECTION: "collection", STATION: "station", RADIO: "radio",
      FOLDER: "folder", USER: "user", APPLICATION: "application" }, { get: (t, k) => (k in t ? t[k] : typeof k === "string" ? k.toLowerCase() : undefined) });
    const fromString = (uri) => {
      const parts = String(uri || "").split(":");
      let type = parts[1] || "";
      if (type === "user" && parts[3] === "playlist") return { type: Type.PLAYLIST_V2, id: parts[4], username: parts[2], toString: () => uri, toURI: () => uri };
      if (type === "user" && parts[3] === "collection") return { type: Type.COLLECTION, username: parts[2], toString: () => uri, toURI: () => uri };
      return { type, id: parts[2], toString: () => uri, toURI: () => uri, toURLPath: () => "/" + type + "/" + parts[2] };
    };
    const is = (t) => (u) => fromString(u && u.toString ? u.toString() : u).type === t;
    return { Type, fromString, from: fromString, isTrack: is("track"), isEpisode: is("episode"), isAlbum: is("album"), isArtist: is("artist"),
      isPlaylistV1OrV2: (u) => /:playlist:/.test(String(u)), isLocalTrack: is("local"), isLocal: is("local"), isShow: is("show"),
      isCollection: (u) => /:collection/.test(String(u)) };
  }
  const R = window.__GL_React, RD = window.__GL_ReactDOM, JSX = window.__GL_ReactJSX;
  function markup(el) {
    const box = document.createElement("div"), root = RD.createRoot(box);
    RD.flushSync(() => root.render(el));
    const html = box.innerHTML;
    root.unmount();
    return html;
  }
  const Spicetify = {
    __glowlink: true,
    React: R, ReactDOM: RD, ReactJSX: JSX,
    // Spicy Lyrics' loader waits for this one to exist. Same result as React's own for simple markup.
    ReactDOMServer: { renderToString: markup, renderToStaticMarkup: markup },
    Player,
    Queue: { nextTracks: [], prevTracks: [] },
    Platform: {
      version: "1.2.70.409",
      operatingSystem: "Windows",
      PlatformData: { app: { version: "1.2.70.409" }, os_name: "windows" },
      History,
      PlayerAPI: {
        _contextPlayer: {
          getPositionState: async () => ({ position: Player.getProgress() }),
          resume: async () => {},
        },
        get _state() { return Player.origin._state; },
        get _events() { return apiEvents("PlayerAPI"); },
        getState: () => ({ positionAsOfTimestamp: Player.getProgress(), timestamp: Date.now(), isPaused: !clock.playing, item: Player.data.item }),
        // Up Next: the real queue, read and changed inside Spotify by the Glow Link bridge
        getQueue: () => callApi("PlayerAPI", "getQueue", []),
        skipTo: (t) => callApi("PlayerAPI", "skipTo", [t]),
        removeFromQueue: (l) => callApi("PlayerAPI", "removeFromQueue", [l]),
        reorderQueue: (l, pos) => callApi("PlayerAPI", "reorderQueue", [l, pos]),
        clearQueue: () => callApi("PlayerAPI", "clearQueue", []),
        getEvents: () => apiEvents("PlayerAPI"),
      },
      PlaybackAPI: { _isLocal: true, _isAvailable: true, get _volume() { return volume; }, get _events() { return apiEvents("PlaybackAPI"); }, getEvents: () => apiEvents("PlaybackAPI"),
        getVolume: async () => ({ volume }), setVolume: async (v) => Player.setVolume(v) },
      LibraryAPI: {
        add: (o) => callApi("LibraryAPI", "add", [o]),
        remove: (o) => callApi("LibraryAPI", "remove", [o]),
        contains: (...uris) => callApi("LibraryAPI", "contains", uris),
        getEvents: () => apiEvents("LibraryAPI"),
      },
      LocalFilesAPI: { getTracks: async () => [] },
      ClipboardAPI: { copy: async (t) => { try { await navigator.clipboard.writeText(String(t)); } catch (_) {} } },
      Session: { get accessToken() { return TOKEN_PLACEHOLDER; }, get accessTokenExpirationTimestampMs() { return Date.now() + 3600e3; } },
      // Spotify's request helper (some add-ons use it for track info); requests go through the bridge.
      RequestBuilder: {
        pendingRequests: {},
        resetPendingRequests() { this.pendingRequests = {}; },
        build() {
          const b = {
            host: "", path: "", endpointIdentifier: "", query: {}, headers: {}, method: "GET",
            withHost(h) { b.host = h; return b; }, withPath(p) { b.path = p; return b; },
            withEndpointIdentifier(e) { b.endpointIdentifier = e; return b; },
            withQueryParameters(q) { Object.assign(b.query, q); return b; }, withHeaders(h) { Object.assign(b.headers, h); return b; },
            withMethod(m) { b.method = m; return b; },
            onAfterSend() {},
            async send() {
              const qs = new URLSearchParams(b.query).toString();
              const r = await window.fetch(b.host + b.path + (qs ? "?" + qs : ""), { method: b.method,
                headers: Object.assign({ Authorization: "Bearer " + TOKEN_PLACEHOLDER, Accept: "application/json" }, b.headers) });
              let body = null; try { body = await r.json(); } catch (_) {}
              try { b.onAfterSend(); } catch (_) {}
              return { ok: r.ok, status: r.status, body, headers: {} };
            },
          };
          return b;
        },
      },
      AuthorizationAPI: {
        get _state() { return this.getState(); },      // Full Screen reads its token here (a stand-in, never the real one)
        getState: () => ({ isAuthorized: true, token: { accessToken: TOKEN_PLACEHOLDER, accessTokenExpirationTimestampMs: Date.now() + 3600e3 } }),
      },
    },
    LocalStorage: {
      get: (k) => localStorage.getItem(k),
      set: (k, v) => localStorage.setItem(k, v),
      remove: (k) => localStorage.removeItem(k),
      clear: () => localStorage.clear(),
    },
    Config: { current_theme: "", color_scheme: "", extensions: [], custom_apps: [] },
    CosmosAsync: {
      async resolver(method, url, body, headers) {
        // Your login token: the add-on gets a stand-in; the bridge swaps in the real one inside Spotify.
        if (/^sp:\/\/oauth\/v2\/token/.test(url)) return { accessToken: TOKEN_PLACEHOLDER, expiresAtTime: Date.now() + 3600e3, tokenType: "Bearer" };
        const r = await proxy({ kind: "cosmos", method, url, body: body == null ? null : body, headers: headers || null });
        return r.json !== undefined ? r.json : r.body;
      },
      async get(url, body, headers) {
        // Spotify's old colour service (Full App Display Modified's background) no longer answers;
        // give the same answer from Spotify's current colour query.
        const cx = /^https:\/\/spclient\.wg\.spotify\.com\/colorextractor\/v1\/extract-presets\?uri=([^&]+)/.exec(String(url));
        if (cx) {
          try { const r0 = await this.resolver("GET", url, body, headers); if (r0 && r0.entries && r0.entries.length) return r0; } catch (_) {}
          const sw = await presetColors(decodeURIComponent(cx[1])).catch(() => null);
          if (sw) return { entries: [{ color_swatches: Object.keys(sw).map((preset) => ({ preset, color: parseInt(sw[preset].slice(1), 16) })) }] };
        }
        const m = /^https:\/\/api\.spotify\.com\/v1\/(tracks|albums)\/([A-Za-z0-9]{22})(\?|$)/.exec(String(url));
        let r, err;
        try { r = await this.resolver("GET", url, body, headers); } catch (e) { err = e; }
        // Spotify's Web API often refuses add-ons now (rate limits). Full App Display Modified needs these two
        // calls for the cover and release date, so answer them from what Spotify already gave us.
        if (m && !(r && (r.album || r.release_date || r.images))) {
          const fb = await webApiFallback(m[1], m[2]).catch(() => null);
          if (fb) return fb;
        }
        if (err) throw err;
        return r;
      },
      post(url, body, headers) { return this.resolver("POST", url, body, headers); },
      put(url, body, headers) { return this.resolver("PUT", url, body, headers); },
      del(url, body, headers) { return this.resolver("DELETE", url, body, headers); },
    },
    GraphQL: {
      // Only the name travels; the extension looks up Spotify's real query of that name.
      Definitions: new Proxy({}, { get: (_, name) => (typeof name === "string" ? { name, __glowlinkGraphQL: true } : undefined) }),
      async Request(def, vars) {
        const r = await proxy({ kind: "graphql", name: def && def.name, vars: vars || {} });
        return r.json;
      },
      Handler: null,
    },
    Keyboard: {
      KEYS: { ESCAPE: "ESCAPE", F11: "F11", SPACE: "SPACE" },
      registerImportantShortcut(key, cb) { shortcuts[key] = cb; },
      registerShortcut(key, cb) { shortcuts[key] = cb; },
      _deregisterShortcut(key) { delete shortcuts[key]; },
    },
    Menu: { Item: class { constructor() {} register() {} deregister() {} }, SubMenu: class { register() {} deregister() {} } },
    ContextMenu: { Item: class { register() {} deregister() {} }, SubMenu: class { register() {} deregister() {} } },
    // Buttons add-ons put in Spotify's top bar / play bar: nothing is shown, but the wallpaper can press them
    // (that is how Full App Display opens).
    Topbar: { Button: class {
      constructor(label, icon, onClick, disabled) { Object.assign(this, { label, icon, onClick, disabled }); buttons.push(this); emitLocal("button", this); }
      register() {} deregister() {}
    } },
    Playbar: { Button: class {
      constructor(label, icon, onClick, disabled, active) {
        Object.assign(this, { label, icon, onClick, disabled, active, playbar: true });
        this.element = document.createElement("button");
        this.element.addEventListener("click", () => onClick && onClick(this));
        buttons.push(this); emitLocal("button", this);
      }
      register() {} deregister() {}
    }, Widget: class { register() {} deregister() {} } },
    Mousetrap: MousetrapStub(),
    PopupModal: { display() {}, hide() {} },
    Snackbar: { enqueueSnackbar() {}, closeSnackbar() {} },
    Locale: { getLocale: () => (navigator.language || "en").split("-")[0], getSmartlingLocale: () => navigator.language || "en-US", get: (k) => k },
    // Tooltips: a do-nothing stand-in (the wallpaper has no hover tooltips).
    Tippy: (target) => {
      const inst = { popper: document.createElement("div"), props: {}, state: {}, reference: target,
        setContent() {}, setProps() {}, show() {}, hide() {}, enable() {}, disable() {}, destroy() {}, unmount() {} };
      return inst;
    },
    TippyProps: {},
    // Spotify's icon paths: add-ons only use them for buttons we don't show.
    // Simple icons of our own (16x16) for the buttons add-ons draw; anything else is left blank.
    SVGIcons: new Proxy({
      play: '<path d="M4 2.5v11l9-5.5z"/>',
      pause: '<path d="M4 2h3v12H4zM9 2h3v12H9z"/>',
      "skip-forward": '<path d="M3 2.5v11l7.5-5.5zM11.5 2.5H13.5v11H11.5z"/>',
      "skip-back": '<path d="M13 2.5v11L5.5 8zM2.5 2.5H4.5v11H2.5z"/>',
      heart: '<path fill="none" stroke="currentColor" stroke-width="1.4" d="M8 14s-5.5-3.4-5.5-7.4A3 3 0 0 1 8 4.6a3 3 0 0 1 5.5 2C13.5 10.6 8 14 8 14z"/>',
      "heart-active": '<path d="M8 14s-5.5-3.4-5.5-7.4A3 3 0 0 1 8 4.6a3 3 0 0 1 5.5 2C13.5 10.6 8 14 8 14z"/>',
      shuffle: '<path fill="none" stroke="currentColor" stroke-width="1.4" d="M1.5 4h3l6 8h4M1.5 12h3l1.8-2.4M9.7 6.4 10.5 4h4M12.5 2l2 2-2 2M12.5 10l2 2-2 2"/>',
      repeat: '<path fill="none" stroke="currentColor" stroke-width="1.4" d="M2 8V6a2 2 0 0 1 2-2h9M14 8v2a2 2 0 0 1-2 2H3M11 2l2 2-2 2M5 10l-2 2 2 2"/>',
      "repeat-once": '<path fill="none" stroke="currentColor" stroke-width="1.4" d="M2 8V6a2 2 0 0 1 2-2h9M14 8v2a2 2 0 0 1-2 2H3M11 2l2 2-2 2M5 10l-2 2 2 2"/>',
      queue: '<path d="M2 3h12v1.5H2zM2 7h12v1.5H2zM2 11h7v1.5H2z"/>',
      check: '<path fill="none" stroke="currentColor" stroke-width="1.6" d="M2.5 8.5l3.5 3.5 7.5-8"/>',
      x: '<path fill="none" stroke="currentColor" stroke-width="1.6" d="M3 3l10 10M13 3 3 13"/>',
      plus: '<path d="M7.25 2h1.5v12h-1.5zM2 7.25h12v1.5H2z"/>',
      "plus-alt": '<path d="M7.25 2h1.5v12h-1.5zM2 7.25h12v1.5H2z"/>',
      volume: '<path d="M2 6h3l4-3v10L5 10H2z"/><path fill="none" stroke="currentColor" stroke-width="1.3" d="M11 5.5a3.5 3.5 0 0 1 0 5"/>',
      "volume-off": '<path d="M2 6h3l4-3v10L5 10H2z"/><path fill="none" stroke="currentColor" stroke-width="1.3" d="M11 6l3 4M14 6l-3 4"/>',
      album: '<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="8" cy="8" r="1.5"/>',
      artist: '<circle cx="8" cy="5" r="3" fill="none" stroke="currentColor" stroke-width="1.4"/><path fill="none" stroke="currentColor" stroke-width="1.4" d="M2.5 14a5.5 5.5 0 0 1 11 0"/>',
      playlist: '<path d="M2 3h9v1.5H2zM2 7h9v1.5H2zM2 11h5v1.5H2z"/><circle cx="12" cy="12" r="2"/><path d="M13.3 6h1.4v6h-1.4z"/>',
      fullscreen: '<path fill="none" stroke="currentColor" stroke-width="1.4" d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4"/>',
      "minimize": '<path fill="none" stroke="currentColor" stroke-width="1.4" d="M6 2v4H2M14 6h-4V2M10 14v-4h4M2 10h4v4"/>',
      lyrics: '<path d="M2 3h12v1.5H2zM2 7h8v1.5H2zM2 11h10v1.5H2z"/>',
    }, { get: (t, k) => (typeof k === "string" ? t[k] || "" : undefined) }),
    // Spotify's own React pieces: plain stand-ins (tooltips just show their content).
    ReactComponent: {
      TooltipWrapper: (p) => (p && p.children) || null,
      ButtonPrimary: (p) => R.createElement("button", { className: p.className, onClick: p.onClick }, p.children),
      ButtonSecondary: (p) => R.createElement("button", { className: p.className, onClick: p.onClick }, p.children),
      ButtonTertiary: (p) => R.createElement("button", { className: p.className, onClick: p.onClick }, p.children),
      TextComponent: (p) => R.createElement(p.as || "span", { className: p.className }, p.children),
      Menu: (p) => R.createElement("div", null, p.children), MenuItem: (p) => R.createElement("div", { onClick: p.onClick }, p.children),
    },
    /** Album-art colours, the way Spicetify gets them (Spotify's extracted-colours query, made inside Spotify). */
    async extractColorPreset(image) {
      const uris = [].concat(image);
      const r = await proxy({ kind: "graphql", name: "fetchExtractedColors", vars: { uris } }, 10000);
      const list = (r.json && r.json.data && r.json.data.extractedColors) || [];
      const conv = (c) => ({ hex: c && c.hex, rgb: c && c.hex ? parseInt(c.hex.slice(1), 16) : 0, isFallback: !!(c && c.isFallback) });
      return list.map((c) => ({ colorRaw: conv(c.colorRaw), colorLight: conv(c.colorLight), colorDark: conv(c.colorDark), isFallback: !!(c.colorRaw && c.colorRaw.isFallback) }));
    },
    URI: Object.assign(URIStub(), {
      idToHex(id) {
        const A = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
        let n = 0n; for (const c of id) n = n * 62n + BigInt(A.indexOf(c));
        return n.toString(16).padStart(32, "0");
      },
      hexToId(hex) {
        const A = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
        let n = BigInt("0x" + hex), out = "";
        while (n > 0n) { out = A[Number(n % 62n)] + out; n /= 62n; }
        return out.padStart(22, "0");
      },
    }),
    colorExtractor: async (uri) => (await presetColors(String(uri)).catch(() => null)) ||
      ({ DESATURATED: "#535353", VIBRANT: "#7c7c7c", LIGHT_VIBRANT: "#a0a0a0", PROMINENT: "#535353", DARK_VIBRANT: "#3a3a3a", VIBRANT_NON_ALARMING: "#7c7c7c" }),
    showNotification(msg) { log("notification:", msg); },
    _fontStyle: undefined,
  };
  if (RD && !RD.render && RD.createRoot) {
    const roots = new WeakMap();
    RD.render = (el, container, cb) => { let r = roots.get(container); if (!r) { r = RD.createRoot(container); roots.set(container, r); } r.render(el); if (cb) setTimeout(cb, 0); };
    RD.unmountComponentAtNode = (container) => { const r = roots.get(container); if (!r) return false; r.unmount(); roots.delete(container); return true; };
  }
  window.Spicetify = Spicetify;

  // ---------------------------------------------------------------- the page skeleton the add-on mounts into
  // Spicy Lyrics puts its page inside Spotify's main view; recreate just that container.
  function buildSkeleton() {
    if (document.querySelector(".Root__main-view")) return;
    const root = document.createElement("div");
    root.className = "Root";
    root.innerHTML =
      '<div class="Root__top-container">' +
      '  <div class="Root__main-view" id="main-view"><div class="main-view-container">' +
      '    <div class="main-view-container__scroll-node" data-overlayscrollbars-initialize>' +
      '      <div data-overlayscrollbars-viewport><div class="main-view-container__scroll-node-child"></div></div>' +
      '    </div>' +
      '  </div></div>' +
      '  <aside class="Root__right-sidebar"></aside>' +
      '  <div class="main-topBar-container"><div class="main-globalNav-navRight main-topBar-topbarContentRight"><div class="main-actionButtons"></div></div></div>' +
      '  <footer class="Root__now-playing-bar" data-testid="now-playing-bar"><div class="main-nowPlayingBar-right"><div class="main-nowPlayingBar-extraControls"><div></div></div></div></footer>' +
      '</div>';
    (document.getElementById("glowlink-spicetify-root") || document.body).appendChild(root);
  }
  if (document.body) buildSkeleton(); else document.addEventListener("DOMContentLoaded", buildSkeleton);

  // ---------------------------------------------------------------- public helper for the wallpaper
  const GL = (window.GlowLinkSpicetify = {
    connected: false, spotifyLinked: false,
    on(type, fn) { (localListeners[type] = localListeners[type] || []).push(fn); },
    proxy,
    command,
    shortcut(key) { const cb = shortcuts[key]; if (cb) return cb(new KeyboardEvent("keydown")); },
    hasShortcut: (key) => typeof shortcuts[key] === "function",
    buttons,
    catalog: null,
    /** Ask Spotify which add-ons you have installed (local Extensions and Marketplace). */
    requestCatalog() { command("addonCatalog"); },
    requestTheme() { command("theme"); },
    /** Get the code of one of your installed add-ons, read inside Spotify. */
    async loadCode(entry) {
      const r = await proxy({ kind: "addonCode", url: entry.url }, 30000);
      if (typeof r.body !== "string") throw new Error("no code");
      return r.body;
    },
    navigate(path) { History.push(path); },
    setTokenPlaceholder: TOKEN_PLACEHOLDER,
    stats,
    _testInject: onMessage,           // used by the offline test page
    _debug: () => ({ historyListeners: historyListeners.length, listeners: Object.fromEntries(Object.entries(listeners).map(([k, v]) => [k, v.length])), shortcuts: Object.keys(shortcuts) }),
  });

  // ---------------------------------------------------------------- modules (import) from the web
  // Marketplace add-ons such as Spicy Lyrics are small loaders that import() their real code from the author's
  // servers. A page the wallpaper wrote into a frame can't do that: Wallpaper Engine cancels the request, and the
  // author's server only answers Spotify. So read the code as text (through Spotify where needed), run it here,
  // and send the import() calls inside it the same way.
  const HAS_EXPORTS = /(^|[;}\n])\s*(export\s*[{*]|export\s+(default|const|let|var|function|async|class)\b|import\s*(["'{*]|[\w$]+\s*(,|from\b)))/;
  const modules = new Map();
  let moduleCount = 0;
  const importFailed = (url) => new TypeError("Failed to fetch dynamically imported module: " + url);   // the browser's own wording; loaders look for it
  const routeImports = (code, base) =>
    code.replace(/(^|[^.\w$])import\s*\((?!\s*\))/g, (all, before) => before + "window.GlowLinkImport(" + JSON.stringify(base) + ",");

  async function moduleText(url) {
    for (const get of [(u) => window.fetch(u), (u) => window.parent.fetch(u)]) {
      try { const r = await get(url); if (r.ok) return await r.text(); } catch (_) {}
    }
    throw importFailed(url);
  }
  /** Run module code that exports nothing, as an inline script. Rejects if it throws while starting. */
  function runModule(code, name) {
    return new Promise((resolve, reject) => {
      const id = "m" + (++moduleCount), label = "glowlink-module/" + id + "/" + String(name).split(/[?#]/)[0].replace(/[^\w.@-]+/g, "_");
      let adding = true;      // code that doesn't parse reports its error without that name
      const onError = (e) => { if ((adding && e.error instanceof SyntaxError) || String(e.filename || "").includes(label)) finish(reject, e.error || new Error(e.message)); };
      const finish = (fn, v) => { window.removeEventListener("error", onError); delete runModule[id]; fn(v); };
      runModule[id] = () => finish(resolve, {});
      window.addEventListener("error", onError);
      const sc = document.createElement("script");
      sc.type = "module";
      sc.textContent = code + "\n;window.GlowLinkImport.ran(" + JSON.stringify(id) + ");\n//# sourceURL=" + label;
      sc.onload = () => { adding = false; };
      sc.onerror = () => finish(reject, new Error("could not run " + name));
      document.body.appendChild(sc);
    });
  }
  window.GlowLinkImport = function (base, spec) {
    let url;
    try { url = new URL(String(spec), base).href; } catch (e) { return Promise.reject(new TypeError("Failed to resolve module specifier " + spec)); }
    if (!/^https:/.test(url)) return import(url);
    if (!modules.has(url)) {
      modules.set(url, (async () => {
        const code = routeImports(await moduleText(url), url);
        if (!HAS_EXPORTS.test(code)) return runModule(code, url);
        // Its exports are needed, which an inline script can't hand over.
        try { return await import("data:text/javascript;charset=utf-8," + encodeURIComponent(code)); }
        catch (_) { return import(url); }
      })());
      modules.get(url).catch(() => modules.delete(url));     // a later try may work
    }
    return modules.get(url);
  };
  window.GlowLinkImport.ran = (id) => { if (runModule[id]) runModule[id](); };

  /**
   * Load an add-on once Spotify has sent its settings (or after a short wait if Spotify isn't open),
   * so it starts with your settings, then open its page.
   */
  GL.boot = function (src, opts) {
    opts = opts || {};
    let started = false;
    const start = () => {
      if (started) return; started = true;
      emitLocal("loading", src);
      const sc = document.createElement("script");
      if (opts.module) {
        const base = opts.url || src;
        (typeof opts.code === "string" ? runModule(routeImports(opts.code, base), src) : window.GlowLinkImport(location.href, src)).then(
          () => emitLocal("loaded", src),
          (e) => { console.error("[GlowLink shim] could not load", src, e); emitLocal("loadError", src); });
      } else if (typeof opts.code === "string") {
        // Your own installed copy, read from Spotify: run it as an inline script.
        sc.textContent = opts.code + "\n//# sourceURL=glowlink-addon/" + String(src).replace(/[^\w.-]+/g, "_");
        document.body.appendChild(sc);
        setTimeout(() => emitLocal("loaded", src), 0);
      } else {
        sc.src = src;
        sc.onload = () => emitLocal("loaded", src);
        const failed = () => { console.error("[GlowLink shim] could not load", src); emitLocal("loadError", src); };
        sc.onerror = async () => {
          if (!/^https:/.test(src)) return failed();
          // The frame may not be allowed to load it as a file: read it as text, here or in the wallpaper page.
          for (const f of [realFetch, (u) => window.parent.fetch(u)]) {
            try {
              const r = await f(src); if (!r.ok) continue;
              const inl = document.createElement("script");
              inl.textContent = (await r.text()) + "\n//# sourceURL=" + src;
              document.body.appendChild(inl); emitLocal("loaded", src); return;
            } catch (_) {}
          }
          failed();
        };
        document.body.appendChild(sc);
      }
      if (opts.openButton) {
        // Press the add-on's own button (here: Spicy Lyrics' "Enter Fullscreen") once it exists.
        const t0 = Date.now();
        let late = false;
        const tryOpen = () => {
          const btn = [...document.querySelectorAll("button")].find(opts.openButton);
          if (btn && historyListeners.length) { btn.click(); emitLocal("opened", true); }
          else {
            if (!late && Date.now() - t0 > 45000) { late = true; emitLocal("openLate", src); }
            setTimeout(tryOpen, late ? 2000 : 300);
          }
        };
        setTimeout(tryOpen, 500);
      }
    };
    if (GL.settingsMirrored) start(); else { GL.on("settings", start); setTimeout(start, opts.waitMs || 4000); }
  };

  connect();
  log("ready");
})();
