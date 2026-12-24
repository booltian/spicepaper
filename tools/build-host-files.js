/*
 * Packs the add-on page (addons/host.html and its scripts) into addons/host-files.js, so the wallpaper
 * can write it into its frame. Wallpaper Engine cancels every local file a frame tries to load.
 * Run after changing anything in addons/:  node build-host-files.js <Spicepaper folder>
 */
"use strict";
const fs = require("fs"), path = require("path");
const root = process.argv[2];
if (!root) { console.error("usage: node build-host-files.js <Spicepaper folder>"); process.exit(1); }
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
// "<" is escaped so the text can sit inside a <script> element unharmed.
const js = (v) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

const html = read("addons/host.html");
const scripts = [];
let page = html.replace(/<script(?: src="([^"?]+)[^"]*")?>([\s\S]*?)<\/script>\s*/g, (all, src, code) => {
  if (src) scripts.push({ name: src, code: read("addons/" + src) });
  else if (!/diag\.js/.test(code)) scripts.push({ name: "host-" + scripts.length + ".js", code });
  else scripts.push({ name: "nodiag.js", code: 'window.GlowDiag = { step() {}, off: new Set(), crashed: false };' });
  return scripts.length === 1 ? "<!--SCRIPTS-->" : "";
});
if (!page.includes("<!--SCRIPTS-->")) throw new Error("no scripts found in host.html");
const FAD = "third-party/spicetify-full-app-display/fullAppDisplay.js";
fs.writeFileSync(path.join(root, "addons/host-files.js"),
  "// Generated from addons/host.html and its scripts by build-host-files.js. Do not edit.\n" +
  "window.GlowLinkHostFiles = " + js({ page, scripts, texts: { [FAD]: read("addons/" + FAD) } }) + ";\n");

const spicy = path.join(root, "spicy/spicy-lyrics.js");
if (fs.existsSync(spicy)) fs.writeFileSync(path.join(root, "spicy/spicy-lyrics.text.js"),
  "// Generated from spicy-lyrics.js (Spicy Lyrics, AGPL-3.0, unmodified) by build-host-files.js. Do not edit.\n" +
  "window.GlowLinkSpicyText = " + js(fs.readFileSync(spicy, "utf8")) + ";\n");
