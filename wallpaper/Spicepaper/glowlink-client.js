/* Glow Link client for Wallpaper Engine web wallpapers.
 *
 * Connects to the Glow Link relay (ws://127.0.0.1:47615), which gets exact now-playing data,
 * liked status, Up Next and Spotify's own lyrics from the Spicetify extension.
 * When the relay or Spicetify isn't running it falls back to Windows media info (fed in by the
 * wallpaper) and looks lyrics up on LRCLIB (lrclib.net) by title and artist.
 *
 * It draws its own lyrics and Up Next overlays. The host wallpaper:
 *   1. includes this file:            <script src="glowlink-client.js"></script>
 *   2. forwards Windows media info:   GlowLink.feedMedia(e) / feedTimeline(e) / feedPlayback(isPlaying)
 *   3. forwards its properties:       GlowLink.applyProperties(p)   (inside applyUserProperties)
 *   4. optionally listens:            GlowLink.on("nowplaying" | "timeline" | "connection" | "lyrics", fn)
 */
(function () {
  "use strict";
  const PORT = 47615;
  const URL = "ws://127.0.0.1:" + PORT;

  const cfg = {
    enabled: true,
    showLyrics: true,
    lyricsPos: "left",      // left | right | center | bottom
    lyricsSize: 34,         // px for the current line
    lyricsOffset: 0,        // ms, + shows lines earlier
    lyricsSource: "auto",   // auto | spotify | lrclib
    showQueue: false,
    queueCompact: false,    // just the next song, bottom-left (used by the "Lyrics + big cover" layout)
    queueCount: 6,
    dimOthers: 0.35,        // opacity of non-current lines
  };

  // ---------------- tiny event emitter ----------------
  const handlers = {};
  function on(name, fn) { (handlers[name] = handlers[name] || []).push(fn); return api; }
  function emit(name, data) { (handlers[name] || []).forEach(fn => { try { fn(data); } catch (e) { console.error(e); } }); }

  // ---------------- state ----------------
  const st = {
    relayUp: false,          // socket to relay open
    spicetify: false,        // Spotify (Spicetify) is connected to the relay
    track: null,             // {key, title, artist, album, image, duration(ms), uri}
    liked: null,
    playing: false,
    progress: 0, at: 0,      // ms position at Date.now() == at
    timelineKnown: false,
    estimated: false,        // position guessed from when the song started
    queue: [], queueContext: "",
    lyrics: null,            // {key, synced, lines:[{t,text}], source}
    lyricsStatus: "",        // "", loading, none
    win: { media: null, playing: null, timeline: null, changedAt: 0 },
  };
  const spotifyLyrics = new Map();   // trackUri -> lyrics message from Spicetify
  const lrcCache = new Map();        // key -> {synced, lines} | null

  function position() {               // ms, including user offset
    let p = st.progress + (st.playing ? Date.now() - st.at : 0);
    if (st.track && st.track.duration) p = Math.min(p, st.track.duration);
    return p + cfg.lyricsOffset;
  }

  // ---------------- relay connection ----------------
  let ws = null, retry = 1000, retryTimer = 0;
  function connect() {
    clearTimeout(retryTimer);
    if (!cfg.enabled) return;
    try { ws = new WebSocket(URL); } catch (e) { schedule(); return; }
    ws.onopen = () => {
      retry = 1000; st.relayUp = true;
      ws.send(JSON.stringify({ type: "hello", role: "wallpaper", version: 1 }));
      command("theme");
    };
    ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch (_) { return; } onRelay(m); };
    ws.onclose = () => {
      ws = null;
      const was = st.spicetify;
      st.relayUp = false; st.spicetify = false;
      if (was) { emit("connection", false); useWindowsMedia(); }
      schedule();
    };
    ws.onerror = () => { try { ws && ws.close(); } catch (_) {} };
  }
  function schedule() {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, retry);
    retry = Math.min(retry * 1.6, 10000);
  }
  function command(cmd, extra) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(Object.assign({ type: "command", cmd }, extra || {})));
  }

  function onRelay(m) {
    switch (m.type) {
      case "source": {
        const was = st.spicetify;
        st.spicetify = !!m.spicetify;
        if (was !== st.spicetify) {
          emit("connection", st.spicetify);
          renderQueue();
          if (!st.spicetify) useWindowsMedia();
        }
        if (st.spicetify) command("theme");
        break;
      }
      case "state": {
        if (!st.spicetify) { st.spicetify = true; emit("connection", true); renderQueue(); }
        const t = m.track;
        const key = t ? (t.uri || (t.title + "|" + t.artist)) : "";
        const changed = !st.track || st.track.key !== key;
        st.track = t ? { key, uri: t.uri, title: t.title, artist: t.artist, artists: t.artists || [], album: t.album,
          image: t.image, duration: t.duration || 0, isPodcast: !!t.isPodcast } : null;
        st.liked = m.liked;
        if (m.shuffle !== undefined || m.repeat !== undefined) {
          st.ctl = Object.assign({}, st.ctl, { shuffle: !!m.shuffle, repeat: Number(m.repeat) || 0 });
          emit("controls", st.ctl);
        }
        setClock(m.progress, m.at, m.playing);
        st.timelineKnown = true; st.estimated = false;
        if (changed) loadLyrics();
        emitNowPlaying();
        break;
      }
      case "progress":
        if (!st.spicetify) break;
        setClock(m.progress, m.at, m.playing);
        break;
      case "lyrics":
        spotifyLyrics.set(m.trackUri, m);
        if (st.spicetify && st.track && st.track.uri === m.trackUri) loadLyrics();
        break;
      case "player":                 // full player state from the Glow Link add-on bridge (volume, shuffle...)
        st.ctl = { shuffle: !!m.shuffle, repeat: Number(m.repeat) || 0, volume: typeof m.volume === "number" ? m.volume : (st.ctl && st.ctl.volume),
          muted: !!m.muted, playing: !!m.playing, liked: !!m.liked, full: true };
        emit("controls", st.ctl);
        break;
      case "theme":                  // your Spicetify theme's colours and fonts (from the Glow Link bridge)
        st.theme = m;
        emit("theme", m);
        break;
      case "queue":
        st.queue = Array.isArray(m.items) ? m.items : [];
        st.queueContext = m.context || "";
        renderQueue();
        emit("queue", { items: st.queue, context: st.queueContext });
        break;
    }
  }

  function setClock(progress, at, playing) {
    // The relay timestamp comes from the same PC clock, so this lines up within a few ms.
    st.progress = Number(progress) || 0;
    st.at = Number(at) || Date.now();
    if (st.at > Date.now()) st.at = Date.now();
    const was = st.playing;
    st.playing = !!playing;
    emitTimeline();
    if (was !== st.playing) emitNowPlaying();
    kick();
  }

  function emitNowPlaying() {
    emit("nowplaying", st.track ? Object.assign({}, st.track, {
      liked: st.liked, playing: st.playing, source: st.spicetify ? "spicetify" : "windows",
    }) : null);
  }
  function emitTimeline() {
    const dur = st.track && st.track.duration ? st.track.duration / 1000 : 0;
    emit("timeline", { position: (st.progress + (st.playing ? Date.now() - st.at : 0)) / 1000, duration: dur,
      playing: st.playing, known: st.timelineKnown, source: st.spicetify ? "spicetify" : "windows" });
  }

  // ---------------- Windows media fallback (fed by the wallpaper) ----------------
  function feedMedia(e) {
    st.win.media = e || null;
    if (!st.spicetify) useWindowsMedia();
  }
  function feedPlayback(isPlaying) {
    st.win.playing = !!isPlaying;
    if (!st.spicetify) {
      if (st.playing !== !!isPlaying) setClock(st.progress + (st.playing ? Date.now() - st.at : 0), Date.now(), !!isPlaying);
    }
  }
  function feedTimeline(e) {
    if (!e) return;
    st.win.timeline = { position: (e.position || 0) * 1000, duration: (e.duration || 0) * 1000, at: Date.now() };
    if (!st.spicetify) {
      st.timelineKnown = true; st.estimated = false;
      if (st.track && e.duration) st.track.duration = e.duration * 1000;
      setClock(st.win.timeline.position, st.win.timeline.at, st.win.playing !== false);
    }
  }
  function useWindowsMedia() {
    if (st.spicetify) return;
    const e = st.win.media;
    if (!e || !e.title) { st.track = null; st.lyrics = null; renderLyrics(); emitNowPlaying(); return; }
    const key = e.title + "|" + (e.artist || "");
    const changed = !st.track || st.track.key !== key;
    if (changed) {
      const tl = st.win.timeline;
      st.track = { key, uri: "", title: e.title, artist: e.artist || e.albumArtist || "", artists: [],
        album: e.albumTitle || "", image: "", duration: tl ? tl.duration : 0 };
      st.liked = null;
      st.queue = []; renderQueue();
      // No timeline from Windows yet: assume the song just started (good enough when songs change
      // while the wallpaper is running; the Lyrics timing slider can nudge it).
      st.timelineKnown = false; st.estimated = true;
      setClock(0, Date.now(), st.win.playing !== false);
      loadLyrics();
    }
    emitNowPlaying();
  }

  // ---------------- lyrics ----------------
  let lyricsReq = 0;
  async function loadLyrics() {
    const t = st.track;
    const req = ++lyricsReq;
    st.lyrics = null; st.lyricsStatus = "loading"; lineIdx = -2;
    renderLyrics();
    if (!t || t.isPodcast) { st.lyricsStatus = "none"; renderLyrics(); return; }

    let got = null;
    if (cfg.lyricsSource !== "lrclib" && st.spicetify && t.uri) {
      const m = spotifyLyrics.get(t.uri);
      if (!m) { st.lyricsStatus = "loading"; return; }        // wait for the extension's lyrics message
      if (m.lines && m.lines.length) got = { synced: m.synced, lines: m.lines, source: "Spotify" };
    }
    if (!got && cfg.lyricsSource !== "spotify") {
      got = await lrclib(t);
      if (req !== lyricsReq) return;                             // song changed while loading
    }
    st.lyrics = got ? Object.assign({ key: t.key }, got) : null;
    st.lyricsStatus = got ? "" : "none";
    lineIdx = -2;
    renderLyrics();
    emit("lyrics", st.lyrics);
    kick();
  }

  function cleanTitle(s) {
    return String(s || "")
      .replace(/\s*[\(\[](feat|ft|with)\.?[^\)\]]*[\)\]]/gi, "")
      .replace(/\s+-\s+(.*(remaster|remastered|version|edit|mono|stereo|live|mix)).*$/i, "")
      .trim();
  }
  function firstArtist(s) { return String(s || "").split(/,|&| feat\.? | x /i)[0].trim(); }

  function parseLRC(text) {
    const lines = [];
    String(text || "").split(/\r?\n/).forEach(raw => {
      const tags = [];
      let rest = raw.replace(/\[(\d+):(\d+(?:[.:]\d+)?)\]/g, (_, m, s) => { tags.push((+m * 60 + parseFloat(s.replace(":", "."))) * 1000); return ""; });
      rest = rest.replace(/<\d+:\d+(?:\.\d+)?>/g, "").trim();     // strip word-level tags if any
      tags.forEach(t => lines.push({ t: Math.round(t), text: rest }));
    });
    return lines.sort((a, b) => a.t - b.t);
  }

  async function lrclib(t) {
    const key = (cleanTitle(t.title) + "|" + firstArtist(t.artist)).toLowerCase();
    if (lrcCache.has(key)) return lrcCache.get(key);
    const pick = r => {
      if (!r) return null;
      if (r.instrumental) return { synced: true, lines: [{ t: 0, text: "♪ Instrumental ♪" }], source: "LRCLIB" };
      if (r.syncedLyrics) return { synced: true, lines: parseLRC(r.syncedLyrics), source: "LRCLIB" };
      if (r.plainLyrics) return { synced: false, lines: r.plainLyrics.split(/\r?\n/).map(x => ({ t: 0, text: x.trim() })), source: "LRCLIB" };
      return null;
    };
    const get = async url => { const r = await fetch(url); if (!r.ok) return null; return r.json(); };
    const q = o => Object.keys(o).filter(k => o[k]).map(k => k + "=" + encodeURIComponent(o[k])).join("&");
    let result = null;
    try {
      const dur = t.duration ? Math.round(t.duration / 1000) : 0;
      if (dur) {
        result = pick(await get("https://lrclib.net/api/get?" + q({ track_name: t.title, artist_name: firstArtist(t.artist), album_name: t.album, duration: dur })));
      }
      if (!result || !result.synced) {
        const list = await get("https://lrclib.net/api/search?" + q({ track_name: cleanTitle(t.title), artist_name: firstArtist(t.artist) }));
        if (Array.isArray(list) && list.length) {
          const score = r => (r.syncedLyrics ? 0 : 100) + (dur && r.duration ? Math.abs(r.duration - dur) : 5);
          const best = list.slice().sort((a, b) => score(a) - score(b))[0];
          if (!dur || !best.duration || Math.abs(best.duration - dur) < 8) result = pick(best) || result;
        }
      }
    } catch (e) {
      console.warn("Glow Link: LRCLIB lookup failed", e);
      return null;   // don't cache network errors
    }
    lrcCache.set(key, result);
    return result;
  }

  // ---------------- overlay UI ----------------
  const css = `
  #gl-lyrics { position: fixed; z-index: 4; pointer-events: none; overflow: hidden;
    font-family: "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif; color: #fff;
    -webkit-mask-image: linear-gradient(transparent 0, #000 18%, #000 78%, transparent 100%);
            mask-image: linear-gradient(transparent 0, #000 18%, #000 78%, transparent 100%);
    opacity: 0; transition: opacity .8s ease; }
  #gl-lyrics.on { opacity: 1; }
  /* room at the sides so the current line's glow isn't cut off in a hard edge (text stays where it was) */
  #gl-lyrics { box-sizing: content-box; padding-left: 4rem; padding-right: 4rem; }
  #gl-lyrics.left { margin-left: -4rem; }
  #gl-lyrics.right { margin-right: -4rem; }
  #gl-lyrics.left   { left: 6vw;  top: 14vh; height: 66vh; width: 38vw; text-align: left; }
  #gl-lyrics.right  { right: 6vw; top: 14vh; height: 66vh; width: 38vw; text-align: right; }
  #gl-lyrics.center { left: 50%; top: 14vh; height: 66vh; width: 60vw; transform: translateX(-50%); text-align: center; }
  #gl-lyrics.bottom { left: 50%; bottom: 5vh; height: calc(var(--gl-size) * 4.2); width: 56vw; transform: translateX(-50%); text-align: center;
    -webkit-mask-image: linear-gradient(transparent 0, #000 25%, #000 75%, transparent 100%);
            mask-image: linear-gradient(transparent 0, #000 25%, #000 75%, transparent 100%); }
  #gl-lines { will-change: transform; transition: transform .7s cubic-bezier(.2,.7,.2,1); }
  .gl-line { font-size: var(--gl-size); font-weight: 700; line-height: 1.22; padding: calc(var(--gl-size) * .22) 0;
    opacity: var(--gl-dim); filter: blur(1.5px); transform-origin: left center;
    transition: opacity .5s ease, filter .5s ease, transform .5s ease, text-shadow .5s ease;
    text-shadow: 0 2px 14px rgba(0,0,0,.45); overflow-wrap: anywhere; }
  #gl-lyrics.right .gl-line { transform-origin: right center; }
  #gl-lyrics.center .gl-line, #gl-lyrics.bottom .gl-line { transform-origin: center center; }
  .gl-line.near { filter: blur(.6px); }
  .gl-line.far  { filter: blur(2.6px); opacity: calc(var(--gl-dim) * .6); }
  .gl-line.cur  { opacity: 1; filter: none; transform: scale(1.04);
    text-shadow: 0 0 18px rgba(255,255,255,.55), 0 0 42px var(--gl-accent, rgba(255,255,255,.25)), 0 2px 12px rgba(0,0,0,.4); }
  .gl-line.past { opacity: calc(var(--gl-dim) * .8); }
  #gl-lyrics.unsynced .gl-line { filter: none; opacity: .75; font-size: calc(var(--gl-size) * .7); }
  #gl-lyrics .gl-note { font-size: calc(var(--gl-size) * .45); opacity: .5; font-weight: 600; margin-top: .6em; }
  #gl-queue { position: fixed; z-index: 4; top: 14vh; width: min(calc(min(30vw, 420px) * var(--q-zoom, 1)), 46vw); pointer-events: none;
    font-family: "Segoe UI", system-ui, sans-serif; color: #fff; opacity: 0; transition: opacity .8s ease;
    text-shadow: 0 2px 10px rgba(0,0,0,.6); }
  #gl-queue.on { opacity: .92; }
  #gl-queue.right { right: 4vw; } #gl-queue.left { left: 4vw; }
  #gl-queue.compact { top: auto; bottom: 5vh; left: 6vw; right: auto; }
  #gl-queue.compact h4 { font-size: calc(12px * var(--q-zoom, 1)); opacity: .7; margin-bottom: calc(6px * var(--q-zoom, 1)); }
  #gl-queue.compact .ctx { display: none; }
  #gl-queue h4 { margin: 0 0 calc(4px * var(--q-zoom, 1)); font-size: calc(15px * var(--q-zoom, 1)); font-weight: 700; letter-spacing: .02em; }
  #gl-queue .ctx { font-size: calc(12px * var(--q-zoom, 1)); opacity: .55; margin-bottom: calc(12px * var(--q-zoom, 1)); }
  #gl-queue .q { display: flex; align-items: center; gap: calc(12px * var(--q-zoom, 1)); margin: 0 0 calc(10px * var(--q-zoom, 1)); }
  #gl-queue .q img { width: calc(40px * var(--q-zoom, 1)); height: calc(40px * var(--q-zoom, 1)); border-radius: calc(5px * var(--q-zoom, 1)); object-fit: cover; flex: none; box-shadow: 0 3px 12px rgba(0,0,0,.4); }
  #gl-queue .q img:not([src]), #gl-queue .q img[src=""] { visibility: hidden; }
  #gl-queue .q .tx { min-width: 0; flex: 1; }
  #gl-queue .q .t { font-size: calc(14px * var(--q-zoom, 1)); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #gl-queue .q .a { font-size: calc(12px * var(--q-zoom, 1)); opacity: .65; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #gl-queue .q .d { font-size: calc(12px * var(--q-zoom, 1)); opacity: .55; font-variant-numeric: tabular-nums; }
  `;
  let box, linesEl, queueEl, lineEls = [], lineIdx = -2;

  function mountUI() {
    if (box) return;
    const style = document.createElement("style"); style.textContent = css; document.head.appendChild(style);
    box = document.createElement("div"); box.id = "gl-lyrics";
    linesEl = document.createElement("div"); linesEl.id = "gl-lines"; box.appendChild(linesEl);
    queueEl = document.createElement("div"); queueEl.id = "gl-queue";
    const host = document.getElementById("stage") || document.body; host.appendChild(box); host.appendChild(queueEl);
    layout();
  }

  function layout() {
    if (!box) return;
    box.className = cfg.lyricsPos;
    box.style.setProperty("--gl-size", cfg.lyricsSize + "px");
    box.style.setProperty("--gl-dim", cfg.dimOthers);
    queueEl.className = cfg.queueCompact ? "compact" : cfg.lyricsPos === "right" ? "left" : "right";
    renderLyrics(); renderQueue();
  }

  function renderLyrics() {
    if (!box) return;
    const L = st.lyrics;
    const show = cfg.enabled && cfg.showLyrics && !!L && L.lines.length > 0;
    box.classList.toggle("on", show);
    box.classList.toggle("unsynced", !!L && !L.synced);
    linesEl.textContent = ""; lineEls = []; lineIdx = -2;
    if (!L) return;
    const frag = document.createDocumentFragment();
    L.lines.forEach(l => {
      const d = document.createElement("div");
      d.className = "gl-line";
      d.textContent = l.text || "♪";
      if (L.synced) d.addEventListener("click", () => seekTo(l.t - cfg.lyricsOffset + 30));
      frag.appendChild(d); lineEls.push(d);
    });
    if (!L.synced) {
      const n = document.createElement("div"); n.className = "gl-note";
      n.textContent = "Lyrics not synced (" + L.source + ")"; frag.appendChild(n);
    }
    linesEl.appendChild(frag);
    linesEl.style.transition = "none";
    linesEl.style.transform = "translateY(0)";
    void linesEl.offsetHeight;
    linesEl.style.transition = "";
    tick();
  }

  function currentIndex(L, pos) {
    if (!L.synced) {
      const dur = st.track && st.track.duration;
      if (!dur) return -1;
      return Math.min(L.lines.length - 1, Math.floor((pos / dur) * L.lines.length));
    }
    let lo = 0, hi = L.lines.length - 1, ans = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (L.lines[mid].t <= pos) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
    return ans;
  }

  function tick() {
    const L = st.lyrics;
    if (!L || !lineEls.length || !box.classList.contains("on")) return;
    const idx = currentIndex(L, position());
    if (idx === lineIdx) return;
    lineIdx = idx;
    lineEls.forEach((el, i) => {
      const d = i - idx;
      el.className = "gl-line" + (L.synced && i === idx ? " cur" : "") + (d < 0 ? " past" : "")
        + (Math.abs(d) === 1 ? " near" : Math.abs(d) > 3 ? " far" : "");
    });
    const anchor = cfg.lyricsPos === "bottom" ? box.clientHeight * 0.5 : box.clientHeight * 0.38;
    const target = lineEls[Math.max(0, idx)];
    const y = anchor - (target.offsetTop + target.offsetHeight / 2);
    linesEl.style.transform = "translateY(" + Math.round(Math.min(anchor * 0.6, y)) + "px)";
  }

  function fmt(ms) { const s = Math.max(0, Math.round(ms / 1000)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); }
  // Clicking a lyric line or an Up Next song (only while the playback controls are switched on).
  function seekTo(ms) {
    ms = Math.max(0, Math.round(ms));
    command("seek", { value: ms });
    setClock(ms, Date.now(), st.playing);     // move the lyrics right away instead of waiting for Spotify
  }
  function renderQueue() {
    if (!queueEl) return;
    const items = st.queue.slice(0, cfg.queueCompact ? 1 : cfg.queueCount);
    const show = cfg.enabled && cfg.showQueue && st.spicetify && items.length > 0;
    queueEl.classList.toggle("on", show);
    queueEl.textContent = "";
    if (!items.length) return;
    const h = document.createElement("h4"); h.textContent = "Up Next"; queueEl.appendChild(h);
    if (st.queueContext) { const c = document.createElement("div"); c.className = "ctx"; c.textContent = "Next from " + st.queueContext; queueEl.appendChild(c); }
    items.forEach(it => {
      const row = document.createElement("div"); row.className = "q";
      const img = document.createElement("img"); img.alt = ""; img.onerror = () => { img.style.visibility = "hidden"; }; if (it.image) img.src = it.image;
      const tx = document.createElement("div"); tx.className = "tx";
      const t = document.createElement("div"); t.className = "t"; t.textContent = it.title;
      const a = document.createElement("div"); a.className = "a"; a.textContent = it.artist;
      tx.appendChild(t); tx.appendChild(a);
      const d = document.createElement("div"); d.className = "d"; d.textContent = it.duration ? fmt(it.duration) : "";
      row.appendChild(img); row.appendChild(tx); row.appendChild(d);
      const i = st.queue.indexOf(it);
      row.addEventListener("click", () => { row.classList.add("picked"); command("skipTo", { uri: it.uri, index: i }); });
      queueEl.appendChild(row);
    });
  }

  // Lyrics clock: runs only while something is shown and playing.
  let timer = 0;
  function kick() {
    if (timer) return;
    timer = setInterval(() => {
      tick();
      if (!st.playing || !st.lyrics) { clearInterval(timer); timer = 0; }
    }, 80);
    tick();
  }

  // ---------------- Wallpaper Engine properties ----------------
  function applyProperties(p) {
    const has = k => p && p[k] !== undefined;
    const v = k => p[k].value;
    let reload = false;
    if (has("gl_enabled")) {
      cfg.enabled = !!v("gl_enabled");
      if (cfg.enabled && !ws) connect();
      if (!cfg.enabled && ws) { try { ws.close(); } catch (_) {} }
    }
    if (has("gl_showlyrics")) cfg.showLyrics = !!v("gl_showlyrics");
    if (has("gl_lyricspos")) cfg.lyricsPos = v("gl_lyricspos");
    if (has("gl_lyricssize")) cfg.lyricsSize = +v("gl_lyricssize");
    if (has("gl_lyricsoffset")) cfg.lyricsOffset = +v("gl_lyricsoffset");
    if (has("gl_lyricssource")) { reload = cfg.lyricsSource !== v("gl_lyricssource"); cfg.lyricsSource = v("gl_lyricssource"); }
    if (has("gl_showqueue")) cfg.showQueue = !!v("gl_showqueue");
    if (has("gl_queuecount")) cfg.queueCount = +v("gl_queuecount");
    if (has("gl_queuecompact")) cfg.queueCompact = !!v("gl_queuecompact");
    layout();
    if (reload) loadLyrics();
  }

  function setAccent(rgb) {
    if (box && rgb) box.style.setProperty("--gl-accent", "rgba(" + rgb.map(x => x | 0).join(",") + ",.55)");
  }

  const api = {
    on, feedMedia, feedTimeline, feedPlayback, applyProperties, setAccent, command,
    get state() { return st; }, get config() { return cfg; }, position, parseLRC,
    // For testing in a normal browser: GlowLink._inject({type:"state",...})
    _inject: onRelay,
    // Browser preview: stop trying the relay and play the given messages.
    _demo(msgs) { cfg.enabled = false; clearTimeout(retryTimer); if (ws) { ws.onclose = null; try { ws.close(); } catch (_) {} ws = null; }
      cfg.enabled = true; msgs.forEach(onRelay); },
  };
  window.GlowLink = api;

  if (document.body) mountUI(); else document.addEventListener("DOMContentLoaded", mountUI);
  addEventListener("resize", () => { lineIdx = -2; tick(); });
  connect();
})();
