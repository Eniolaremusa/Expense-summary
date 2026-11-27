// Static build for Vercel: copies the page, its assets, and the two vendor
// bundles index.html loads from node_modules into dist/, at the same paths.
import { cpSync, mkdirSync, rmSync } from "node:fs";

const out = "dist";
rmSync(out, { recursive: true, force: true });
mkdirSync(out);

for (const path of ["index.html", "styles.css", "script.js", "assets"]) {
  cpSync(path, `${out}/${path}`, { recursive: true });
}

for (const path of [
  "node_modules/motion/dist/motion.js",
  "node_modules/dialkit/dist/vanilla/browser.global.js",
  "node_modules/dialkit/dist/vanilla/styles.css",
]) {
  cpSync(path, `${out}/${path}`);
}

console.log(`Built ${out}/`);
