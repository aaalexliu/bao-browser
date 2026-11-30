// Bundle the extension: the relay service worker and the popup.

import { build } from "esbuild";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = process.argv[2] ? path.resolve(process.argv[2]) : path.join(here, "dist");
mkdirSync(dist, { recursive: true });

await build({
  entryPoints: {
    background: path.join(here, "src/background.ts"),
    popup: path.join(here, "src/popup.ts"),
  },
  bundle: true,
  outdir: dist,
  format: "iife",
  target: ["chrome120"],
  platform: "browser",
  logLevel: "info",
});

copyFileSync(path.join(here, "manifest.json"), path.join(dist, "manifest.json"));
copyFileSync(path.join(here, "src/popup.html"), path.join(dist, "popup.html"));

const manifest = JSON.parse(readFileSync(path.join(dist, "manifest.json"), "utf8"));
if (manifest.content_scripts || (manifest.host_permissions || []).length) {
  throw new Error("the extension must not ship content scripts or install-time host permissions");
}
writeFileSync(path.join(dist, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
