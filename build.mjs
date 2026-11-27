// Static build for Vercel: copies the page, its assets and the Motion bundle
// into dist/. The DialKit tuning panel is local-only, so the deployed page
// drops its tags and script.js falls back to the panel's default values.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const out = "dist";
rmSync(out, { recursive: true, force: true });
mkdirSync(out);

for (const path of ["styles.css", "script.js", "assets"]) {
  cpSync(path, `${out}/${path}`, { recursive: true });
}
cpSync("node_modules/motion/dist/motion.js", `${out}/node_modules/motion/dist/motion.js`);

const html = readFileSync("index.html", "utf8");
const withoutDialKit = html.replace(/^.*node_modules\/dialkit\/.*\n/gm, "");
if (withoutDialKit.includes("dialkit")) throw new Error("index.html still references DialKit");
writeFileSync(`${out}/index.html`, withoutDialKit);

console.log(`Built ${out}/ (without DialKit)`);
