/*
 * Glow Link add-on adapters
 * -------------------------
 * One small entry per supported fullscreen add-on: how to recognise your installed copy of it,
 * where to load it from, and how to open its fullscreen view inside the wallpaper.
 * No add-on code lives here. The add-on itself comes from your own Spotify (Spicetify) install,
 * or from the same public address Spicetify Marketplace loads it from.
 *
 * Fields:
 *   id, name     what the Wallpaper Engine setting shows
 *   match(entry) true for an entry of the catalog the Glow Link bridge sends from Spotify
 *                (entry = { url, file, source: "local" | "marketplace", name })
 *   url          load straight from this public address instead (no catalog needed)
 *   fallback     file shipped with the wallpaper, used only if you don't have the add-on installed
 *   module       load as a JavaScript module (.mjs)
 *   open(GL)     open the fullscreen view once the add-on has started; return true when done
 *   isOpen()     is the fullscreen view showing (used to re-open it if something closes it)
 */
(function () {
  "use strict";
  const file = (e) => String(e.file || e.url || "").split(/[?#]/)[0].split("/").pop().toLowerCase();
  const hasSong = () => !!(Spicetify.Player.data && Spicetify.Player.data.item);
  const pressTopbar = (label) => {
    const b = GlowLinkSpicetify.buttons.find((x) => !x.playbar && String(x.label).toLowerCase() === label.toLowerCase());
    if (!b || !hasSong()) return false;
    b.onClick(b);
    return true;
  };
  const spicyFullBtn = (b) => b.classList.contains("SpicyLyrics_PlaybarButton") && b.innerHTML.includes("M6.064 10.229");

  window.GlowLinkAdapters = [
    {
      id: "spicy",
      name: "Spicy Lyrics",
      // Spicy Lyrics' human check only answers Spotify's own app, so here it can only time out (30 s or more).
      // Don't wait for it. Its server still decides which lyrics you get without it.
      before: () => {
        const KEY = "SpicyLyrics_RemoteConfig_g1";
        const noCheck = (c) => { if (c && c.client_requirements) c.client_requirements.bt = false; return c; };
        try { const s = JSON.parse(localStorage.getItem(KEY)); if (s) { noCheck(s.Items.payload); localStorage.setItem(KEY, JSON.stringify(s)); } } catch (_) {}
        const next = window.fetch;
        window.fetch = async function (input) {
          const r = await next.apply(this, arguments);
          try {
            const u = new URL(typeof input === "string" ? input : input.url || input.href);
            if (!r.ok || !/(^|\.)spicylyrics\.org$/i.test(u.hostname) || u.searchParams.get("selector") !== "config") return r;
            return new Response(JSON.stringify(noCheck(await r.clone().json())), { status: r.status, headers: r.headers });
          } catch (_) { return r; }
        };
      },
      match: (e) => /spicy[-_ ]?lyrics/i.test(file(e)) || /spicy[-_ ]?lyrics/i.test(e.name || ""),
      fallback: "../spicy/spicy-lyrics.js",       // only on a PC that already has our pinned build
      preferFallback: true,                        // that build is known to work in Wallpaper Engine; use it when present
      openButton: spicyFullBtn,                    // Spicy's own "Enter Fullscreen" button (see shim boot)
      isOpen: () => { const pg = document.getElementById("SpicyLyricsPage"); return !!(pg && pg.classList.contains("Fullscreen")); },
      reopen: () => { const b = [...document.querySelectorAll("button")].find(spicyFullBtn); if (b) { b.click(); return true; } return false; },
    },
    {
      id: "fullscreen",
      name: "Full Screen (daksh2k)",
      match: (e) => /fullscreen(wrapper)?\.js$/i.test(file(e)) && /daksh2k|spicetify-stuff|fullscreen/i.test(e.url),
      // Its Marketplace entry is a two-line loader for this public file, so we load the same file.
      url: "https://daksh2k.github.io/Spicetify-stuff/Extensions/full-screen/dist/fullScreen.js",
      open: () => {
        if (!hasSong()) return false;
        const key = "trap:" + ((window.GlowLinkAddonOptions && GlowLinkAddonOptions.mode) === "tv" ? "t" : "f");
        if (!GlowLinkSpicetify.hasShortcut(key)) return false;
        GlowLinkSpicetify.shortcut(key);
        return true;
      },
      isOpen: () => document.body.classList.contains("fsd-activated") || !!document.querySelector("#full-screen-display.fsd-activated, body.fsd-activated"),
    },
    {
      id: "huhfad",
      name: "Full App Display Modified (huhridge)",
      match: (e) => /fullappdisplaymod(ified)?\.js$/i.test(file(e)),
      // Its settings are shared with the built-in Full App Display and have no background choice unless you
      // set one in Spotify (right-click it there); use the blurred album art until you do.
      before: () => {
        let c = {}; try { c = JSON.parse(localStorage.getItem("full-app-display-config") || "{}") || {}; } catch (_) {}
        if (!c.optionBackground) { c.optionBackground = "albumart"; localStorage.setItem("full-app-display-config", JSON.stringify(c)); }
      },
      // Its song panel covers the volume bar here, so clicks and the scroll wheel never reached it.
      css: "#fad-volume{z-index:20}",
      // Its volume bar only takes single clicks; let it be dragged too.
      setup: () => {
        let dragging = false, timer = 0;
        const apply = (ev) => {
          const bar = document.getElementById("fad-volbar"), inner = document.getElementById("fad-volbar-inner");
          if (!bar || !inner) return;
          const r = bar.getBoundingClientRect();
          const v = Math.max(0, Math.min(1, (r.bottom - ev.clientY) / r.height));
          inner.style.transition = "none"; inner.style.height = Math.round(v * 200) + "px";
          clearTimeout(timer); timer = setTimeout(() => Spicetify.Player.setVolume(v), 60);
        };
        document.addEventListener("pointerdown", (ev) => { if (ev.target.closest && ev.target.closest("#fad-volbar")) { dragging = true; apply(ev); } }, true);
        document.addEventListener("pointermove", (ev) => { if (dragging) apply(ev); }, true);
        const stop = () => { if (!dragging) return; dragging = false; const i = document.getElementById("fad-volbar-inner"); if (i) i.style.transition = ""; };
        document.addEventListener("pointerup", stop, true);
        document.addEventListener("pointercancel", stop, true);
      },
      open: () => pressTopbar("Full App Display"),
      isOpen: () => document.body.classList.contains("fad-activated"),
    },
    {
      id: "fad",
      name: "Full App Display (built into Spicetify)",
      match: (e) => file(e) === "fullappdisplay.js",
      // Spicetify's own extension (LGPL-2.1), shipped with its license in third-party/.
      fallback: "third-party/spicetify-full-app-display/fullAppDisplay.js",
      open: () => pressTopbar("Full App Display"),
      isOpen: () => document.body.classList.contains("fad-activated"),
    },
  ];
})();
