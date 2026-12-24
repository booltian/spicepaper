/*
 * Fixes for running Spicetify add-ons inside Wallpaper Engine's built-in browser (Chrome 146).
 *
 * CSS anchor positioning (anchor-name / position-anchor / anchor()) crashes that browser's page
 * process ("Aw, Snap!"). Found 2026-12-04 with the crash finder. Spicy Lyrics already ships
 * fallbacks for browsers without anchor positioning, so we make the page look like such a browser:
 *   - @supports (anchor-name: ...) blocks never apply, @supports not (...) blocks always do
 *   - any remaining anchor declarations are removed
 *   - CSS.supports("anchor-name", ...) answers false
 */
(function () {
  "use strict";
  const ANCHOR_PROP = "(?:anchor-name|position-anchor|position-area|position-try(?:-[a-z]+)?|position-visibility|anchor-scope)";

  function fixCss(text) {
    if (!/anchor|position-area|position-try/.test(text)) return text;
    return text
      // feature queries: pretend anchor positioning is not supported
      .replace(/@supports\s+not\s*\(\s*anchor-name\s*:[^)]*\)/g, "@supports not (glowlink-no-anchor: 1)")
      .replace(/@supports\s*\(\s*anchor-name\s*:[^)]*\)/g, "@supports (glowlink-no-anchor: 1)")
      // the anchor properties themselves
      .replace(new RegExp(ANCHOR_PROP + "\\s*:[^;{}]*;?", "g"), "")
      // any declaration whose value uses anchor() / anchor-size()
      .replace(/(?<=^|[;{\s])-*[a-z][a-z-]*\s*:[^;{}]*\banchor(?:-size)?\([^;{}]*;?/gi, "");
  }

  function fixStyle(el) {
    const t = el.textContent || "";
    if (el.dataset.glAnchorFixed === String(t.length)) return;
    const f = fixCss(t);
    if (f !== t) el.textContent = f;
    el.dataset.glAnchorFixed = String(el.textContent.length);
  }

  function scan(node) {
    if (node.nodeType !== 1) return;
    if (node.tagName === "STYLE") fixStyle(node);
    else if (node.querySelectorAll) node.querySelectorAll("style").forEach(fixStyle);
  }

  new MutationObserver((ms) => {
    for (const m of ms) {
      if (m.type === "characterData" || (m.type === "childList" && m.target.tagName === "STYLE")) {
        const st = m.target.nodeType === 1 ? m.target : m.target.parentNode;
        if (st && st.tagName === "STYLE") fixStyle(st);
      }
      for (const n of m.addedNodes) scan(n);
    }
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });

  // Constructed stylesheets (adoptedStyleSheets / insertRule)
  try {
    const rs = CSSStyleSheet.prototype.replaceSync, r = CSSStyleSheet.prototype.replace, ir = CSSStyleSheet.prototype.insertRule;
    CSSStyleSheet.prototype.replaceSync = function (t) { return rs.call(this, fixCss(String(t))); };
    CSSStyleSheet.prototype.replace = function (t) { return r.call(this, fixCss(String(t))); };
    CSSStyleSheet.prototype.insertRule = function (t, i) { return ir.call(this, fixCss(String(t)), i); };
  } catch (_) {}

  // element.style.setProperty("anchor-name", ...)
  try {
    const sp = CSSStyleDeclaration.prototype.setProperty;
    CSSStyleDeclaration.prototype.setProperty = function (p, v, pr) {
      if (new RegExp("^" + ANCHOR_PROP + "$").test(p) || /\banchor(-size)?\(/.test(String(v))) return;
      return sp.call(this, p, v, pr);
    };
  } catch (_) {}

  // JS feature checks
  try {
    const sup = CSS.supports.bind(CSS);
    CSS.supports = function (a, b) {
      const s = String(a) + " " + String(b === undefined ? "" : b);
      if (/anchor-name|position-anchor|position-area|anchor\(/.test(s)) return false;
      return b === undefined ? sup(a) : sup(a, b);
    };
  } catch (_) {}

  window.GlowLinkWEFix = { fixCss };
})();
