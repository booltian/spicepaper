// Builds the one-file version of Glow Link for the Spicetify Marketplace.
// Run this after changing anything in glowlink/spicetify:   node tools/build-marketplace.js
const fs = require("fs");
const path = require("path");
const dir = path.join(__dirname, "..", "glowlink", "spicetify");
const read = (f) => fs.readFileSync(path.join(dir, f), "utf8").replace(/\r\n/g, "\n").trim();

const out = `// NAME: Spicepaper (Glow Link)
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
${read("glowlink.js")}
  }

  if (!installed("glowlink-addons.js")) {
${read("glowlink-addons.js")}
  }

${read("marketplace-notice.js")}
})();
`;
fs.writeFileSync(path.join(dir, "glowlink-marketplace.js"), out);
console.log("Wrote glowlink/spicetify/glowlink-marketplace.js (" + out.length + " characters)");
