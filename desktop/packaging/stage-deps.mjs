import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const destBao = process.argv[2];
if (!destBao) {
  process.stderr.write("usage: stage-deps.mjs DEST_BAO\n");
  process.exit(2);
}

// Root "dependencies" is the shipped set. npm ci installs it, and every
// transitive package, at the version and integrity in the root lockfile.
const { scripts, ...pkg } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const stage = mkdtempSync(path.join(tmpdir(), "bao-runtime-"));
writeFileSync(path.join(stage, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
copyFileSync(path.join(root, "package-lock.json"), path.join(stage, "package-lock.json"));
const npm = spawnSync("npm", ["ci", "--omit=dev", "--no-audit", "--no-fund"], {
  cwd: stage,
  env: { ...process.env, PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1" },
  stdio: "inherit",
});
if (npm.status !== 0) process.exit(npm.status || 1);
cpSync(path.join(stage, "node_modules"), path.join(destBao, "node_modules"), {
  recursive: true,
  verbatimSymlinks: true,
});
rmSync(stage, { recursive: true, force: true });
