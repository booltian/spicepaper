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
