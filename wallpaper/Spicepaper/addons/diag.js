/*
 * Crash finder for the Spicy Lyrics wallpaper layout.
 * Every step writes a note to localStorage *before* it happens, so after a crash the next load can
 * show the last step that started. After a crash it also switches off the last risky feature it saw
 * (WebGL background, Canvas video, ...) so each reload narrows it down. Shown as an overlay.
 */
(function () {
  "use strict";
  const KEY = "glowlink:diag7:log", RUN = "glowlink:diag7:running", OFF = "glowlink:diag7:off";
  const prev = JSON.parse(localStorage.getItem(KEY) || "[]");
  const crashed = localStorage.getItem(RUN) === "1";
  const off = new Set(JSON.parse(localStorage.getItem(OFF) || "[]"));
  const log = [];
  const t0 = Date.now();
  let lastRisky = null;

  // after a crash, switch off the last risky feature the previous run started
  // Order to try when the crash log names nothing new: CSS blur effects, then video, then workers.
  const FALLBACK = ["css-anim", "css-anchor", "css-property", "css-container", "css-all"];
  if (crashed) {
    // This round tests Spicy Lyrics' CSS (page styling), one group at a time, cumulatively.
    const pick = FALLBACK.find((f) => !off.has(f));
    if (pick) off.add(pick);
    localStorage.setItem(OFF, JSON.stringify([...off]));
  }
  if (off.has("blur")) {
    const st = document.createElement("style");
    st.textContent = "*,*::before,*::after{backdrop-filter:none!important;-webkit-backdrop-filter:none!important;filter:none!important;mask-image:none!important;-webkit-mask-image:none!important}";
    (document.head || document.documentElement).appendChild(st);
  }

  function mem() { return performance.memory ? " [" + Math.round(performance.memory.usedJSHeapSize / 1048576) + "MB]" : ""; }
  function step(msg, risky) {
    log.push({ t: Date.now() - t0, msg: msg + mem(), risky: risky || undefined });
    if (log.length > 80) log.splice(0, log.length - 80);
    try { localStorage.setItem(KEY, JSON.stringify(log)); } catch (_) {}
    if (risky) lastRisky = risky;
    render();
  }
  window.GlowDiag = { step, off, crashed, reset() { localStorage.removeItem(KEY); localStorage.removeItem(RUN); localStorage.removeItem(OFF); location.reload(); } };
  localStorage.setItem(RUN, "1");

  // ---------- overlay ----------
  let box = null;
  function render() {
    if (!document.body) return;
    if (!box) {
      box = document.createElement("pre");
      box.style.cssText = "position:fixed;left:12px;top:12px;z-index:2147483647;max-width:46vw;max-height:92vh;overflow:hidden;margin:0;padding:10px 12px;" +
        "background:rgba(0,0,0,.82);color:#9f9;font:12px/1.35 Consolas,monospace;border-radius:8px;white-space:pre-wrap;pointer-events:auto";
      box.title = "Double-click to reset the crash finder";
      box.ondblclick = () => window.GlowDiag.reset();
      document.body.appendChild(box);
    }
    const lines = [];
    lines.push("GLOW LINK CRASH FINDER  (double-click = reset)");
    lines.push("Browser: " + navigator.userAgent.replace(/^Mozilla\/5\.0 /, ""));
    if (crashed) {
      lines.push("");
      lines.push("!! LAST RUN CRASHED. Last steps before it died:");
      prev.slice(-14).forEach((e) => lines.push("   " + (e.t / 1000).toFixed(1) + "s  " + e.msg));
    } else if (prev.length) lines.push("(last run did not crash)");
    lines.push("");
    lines.push("Switched off now: " + (off.size ? [...off].join(", ") : "nothing"));
    lines.push("");
    lines.push("This run:");
    log.slice(-22).forEach((e) => lines.push("   " + (e.t / 1000).toFixed(1) + "s  " + e.msg));
    box.textContent = lines.join("\n");
  }
  document.addEventListener("DOMContentLoaded", render);

  // ---------- hooks on the risky things ----------
  window.addEventListener("error", (e) => step("JS error: " + (e.message || e.type)));
  window.addEventListener("unhandledrejection", (e) => step("Promise error: " + String((e.reason && e.reason.message) || e.reason).slice(0, 120)));

  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, opts) {
    if (/webgl/i.test(type)) {
      if (off.has("webgl")) { step("BLOCKED WebGL " + type + " (switched off)"); return null; }
      step("start WebGL " + type + " " + this.width + "x" + this.height, "webgl");
    }
    return getContext.call(this, type, opts);
  };

  if (window.MediaSource) {
    const MS = window.MediaSource;
    window.MediaSource = function () {
      if (off.has("video")) { step("BLOCKED Canvas video (switched off)"); throw new Error("video switched off by crash finder"); }
      step("start Canvas video (MediaSource)", "video");
      return new MS();
    };
    window.MediaSource.prototype = MS.prototype;
    window.MediaSource.isTypeSupported = (t) => !off.has("video") && MS.isTypeSupported(t);
  }
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    if (off.has("video")) { step("BLOCKED video play"); return Promise.reject(new Error("off")); }
    step("video play " + (this.src || "").slice(0, 60), "video");
    return play.call(this);
  };

  if (window.OffscreenCanvas) {
    const gc = OffscreenCanvas.prototype.getContext;
    OffscreenCanvas.prototype.getContext = function (type, opts) {
      if (/webgl/i.test(type)) {
        if (off.has("webgl")) { step("BLOCKED offscreen WebGL"); return null; }
        step("start offscreen WebGL " + type, "webgl");
      }
      return gc.call(this, type, opts);
    };
  }
  const W = window.Worker;
  if (W) window.Worker = function (url, o) {
    if (off.has("workers")) { step("BLOCKED worker"); throw new Error("workers switched off"); }
    step("start worker " + String(url).slice(0, 60), "workers");
    return new W(url, o);
  };

  // log what the add-on's page is doing (its class list says which view/mode is active)
  let lastCls = "";
  const mo = new MutationObserver(() => {
    const pg = document.getElementById("SpicyLyricsPage");
    if (!pg) return;
    const cls = [...pg.classList].filter((c) => !/^Exp_|^UseSpicyFont$|^DuetLinePadding$|^ShowVolumeSlider$|^SpicyRenderer$/.test(c)).join(" ");
    if (cls !== lastCls) { lastCls = cls; step("page: " + (cls || "(plain)")); }
  });
  document.addEventListener("DOMContentLoaded", () => mo.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] }));

  // Frames from other websites (Spicy Lyrics' "Quick check" verification) start a new browser process.
  const isOther = (u) => { try { const x = new URL(u, location.href); return x.protocol === "http:" || x.protocol === "https:"; } catch (_) { return false; } };
  const srcDesc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, "src");
  function frameGate(el, url) {
    if (!isOther(url)) return true;
    const host = new URL(url, location.href).hostname;
    if (off.has("frames")) { step("BLOCKED web frame " + host + " (switched off)"); el.dataset.glBlocked = url; return false; }
    step("start web frame " + host, "frames");
    return true;
  }
  Object.defineProperty(HTMLIFrameElement.prototype, "src", {
    get() { return srcDesc.get.call(this); },
    set(v) { if (frameGate(this, v)) srcDesc.set.call(this, v); },
    configurable: true,
  });
  const setAttr = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (n, v) {
    if (this instanceof HTMLIFrameElement && String(n).toLowerCase() === "src" && !frameGate(this, v)) return;
    return setAttr.call(this, n, v);
  };

  // First use of browser features that could take down Wallpaper Engine's renderer. Each is logged
  // before it runs; after a crash the last one gets switched off (made to fail) on the next run.
  const seen = new Set();
  function guard(obj, name, id, failValue) {
    if (!obj || typeof obj[name] !== "function") return;
    const orig = obj[name];
    obj[name] = function () {
      if (off.has(id)) {
        if (!seen.has("x" + id)) { seen.add("x" + id); step("BLOCKED " + id + " (switched off)"); }
        if (failValue === "throw") throw new Error(id + " switched off by crash finder");
        return typeof failValue === "function" ? failValue.apply(this, arguments) : failValue;
      }
      if (!seen.has(id)) { seen.add(id); step("first " + id, id); }
      return orig.apply(this, arguments);
    };
  }
  const rejected = () => Promise.reject(new Error("switched off"));
  guard(window, "createImageBitmap", "createImageBitmap", rejected);
  guard(Document.prototype, "startViewTransition", "viewTransition", "throw");
  guard(HTMLElement.prototype, "showPopover", "popover", undefined);
  guard(Element.prototype, "animate", "animate", "throw");
  guard(HTMLImageElement.prototype, "decode", "imageDecode", () => Promise.resolve());
  guard(window.indexedDB, "open", "indexedDB", "throw");
  if (navigator.storage) { guard(navigator.storage, "persist", "storagePersist", () => Promise.resolve(false)); guard(navigator.storage, "persisted", "storagePersist", () => Promise.resolve(false)); }
  if (window.FontFace) guard(FontFace.prototype, "load", "fontLoad", rejected);
  if (document.fonts) guard(document.fonts, "load", "fontLoad", () => Promise.resolve([]));
  if (window.IntersectionObserver) guard(IntersectionObserver.prototype, "observe", "intersection", undefined);
  if (window.ResizeObserver) guard(ResizeObserver.prototype, "observe", "resize", undefined);
  guard(HTMLCanvasElement.prototype, "toBlob", "canvasEncode", undefined);
  guard(CanvasRenderingContext2D.prototype, "drawImage", "canvasDraw", undefined);
  guard(CanvasRenderingContext2D.prototype, "getImageData", "canvasRead", "throw");
  guard(URL, "createObjectURL", "blobUrl", "throw");
  if (window.CSS && CSS.highlights) guard(CSS.highlights, "set", "highlight", undefined);
  if (window.AudioContext) { const AC = AudioContext; window.AudioContext = function (o) { if (off.has("audio")) throw new Error("off"); if (!seen.has("audio")) { seen.add("audio"); step("first AudioContext", "audio"); } return new AC(o); }; window.AudioContext.prototype = AC.prototype; }
  // images loading (first one only)
  const imgSrc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
  Object.defineProperty(HTMLImageElement.prototype, "src", { configurable: true, get() { return imgSrc.get.call(this); },
    set(v) { if (!seen.has("img")) { seen.add("img"); step("first image " + String(v).slice(0, 50), "img"); } imgSrc.set.call(this, v); } });

  // ---------- CSS groups ----------
  function cssFix(text) {
    let t = text;
    if (off.has("css-all")) return "/* Spicy Lyrics CSS switched off by crash finder */";
    if (off.has("css-anchor")) t = t.replace(/(anchor-name|position-anchor|position-area|position-try[a-z-]*|position-visibility)\s*:[^;}]*;?/g, "").replace(/anchor\([^)]*\)/g, "auto");
    if (off.has("css-property")) t = t.replace(/@property\s+--[\w-]+\s*\{[^}]*\}/g, "");
    if (off.has("css-container")) t = t.replace(/@container\b[^{]*\{/g, "@media (max-width: 0px) {").replace(/container(-type|-name)?\s*:[^;}]*;?/g, "");
    return t;
  }
  const cssOff = ["css-anim", "css-anchor", "css-property", "css-container", "css-all"].some((g) => off.has(g));
  if (off.has("css-anim")) {
    const st = document.createElement("style");
    st.textContent = "*,*::before,*::after{animation:none!important;transition:none!important}";
    (document.head || document.documentElement).appendChild(st);
  }
  if (cssOff) {
    const fixStyle = (el) => {
      if (el.dataset.glFixed || (el.textContent || "").length < 2000) return;
      el.dataset.glFixed = "1";
      const before = el.textContent.length;
      el.textContent = cssFix(el.textContent);
      step("CSS rewritten " + before + " -> " + el.textContent.length + " chars");
    };
    new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.tagName === "STYLE") fixStyle(n); })
      .observe(document.documentElement, { childList: true, subtree: true });
  }

  // heartbeat: shows the page is still alive and how much memory it uses
  setInterval(() => {
    const last = log[log.length - 1];
    if (last && last.msg.startsWith("alive")) log.pop();
    step("alive " + Math.round((Date.now() - t0) / 1000) + "s");
  }, 500);

  // a clean close (switching layout away) is not a crash
  window.addEventListener("pagehide", () => localStorage.setItem(RUN, "0"));
  step("crash finder ready" + (crashed ? " (after crash)" : ""));
})();
