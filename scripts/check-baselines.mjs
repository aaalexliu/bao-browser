import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
function mergeBaseWithMain() {
  try {
    return git("merge-base", "HEAD", "origin/main");
  } catch (cause) {
    throw new Error("No merge base of HEAD and origin/main to compare with; run git fetch origin main, or set BASELINE_REF", { cause });
  }
}
const base = process.env.BASELINE_REF || mergeBaseWithMain();
const pathFromRoot = (file) => new URL(`../${file}`, import.meta.url);
const deslopPinnedIn = "scripts/deslop.sh";
function pinnedDeslop(script, where) {
  const sets = script.split("\n").filter((line) => /^\s*version=/.test(line));
  const version = sets.length === 1 ? /^version=(\d+\.\d+\.\d+)$/.exec(sets[0])?.[1] : undefined;
  if (!version) throw new Error(`${deslopPinnedIn} ${where} must set version once, on a line such as version=0.3.0`);
  return version;
}

function counts(file, text) {
  const result = new Map();
  if (file === ".gitleaksignore") {
    for (const line of text.split("\n")) if (line && !line.startsWith("#")) result.set(line, 1);
    return result;
  }
  if (file === ".deslop-please.allow") {
    for (const line of text.split("\n")) {
      if (!line || line.startsWith("#")) continue;
      const lint = line.slice(0, line.indexOf(" "));
      const members = lint === "module-cycle" || lint === "tangle" ? line.split(",").length : 1;
      result.set(lint, (result.get(lint) || 0) + members);
    }
    return result;
  }
  const value = JSON.parse(text);
  if (file === "eslint-suppressions.json") {
    for (const [path, rules] of Object.entries(value)) {
      for (const [rule, entry] of Object.entries(rules)) {
        if (!Number.isSafeInteger(entry.count) || entry.count < 1) {
          throw new Error(`Invalid suppression count: ${path}: ${rule}`);
        }
        const key = JSON.stringify([path, rule]);
        result.set(key, (result.get(key) || 0) + entry.count);
      }
    }
  } else {
    for (const entry of value) {
      if (entry.type !== "dependency" || !entry.from || !entry.to || !entry.rule?.name) {
        throw new Error(`Invalid graph baseline entry: ${JSON.stringify(entry)}`);
      }
      const key = JSON.stringify([entry.from, entry.to, entry.rule.name]);
      result.set(key, (result.get(key) || 0) + 1);
    }
  }
  return result;
}

let failed = false;
git("rev-parse", "--verify", `${base}^{commit}`); // Missing base must fail closed.
for (const file of ["eslint-suppressions.json", ".dependency-cruiser-known-violations.json", ".gitleaksignore", ".deslop-please.allow"]) {
  const baseline = readFileSync(pathFromRoot(file), "utf8");
  const current = counts(file, baseline);
  if (file === "eslint-suppressions.json") {
    for (const source of Object.keys(JSON.parse(baseline))) {
      if (!existsSync(pathFromRoot(source))) {
        console.error(`${file}: unused suppression for missing file ${source}`);
        failed = true;
      }
    }
  }
  if (!git("ls-tree", "--name-only", base, "--", file)) {
    console.log(`${file}: initial baseline; review this first addition in full`);
    continue;
  }
  if (file === ".deslop-please.allow") {
    const was = pinnedDeslop(git("show", `${base}:${deslopPinnedIn}`), `at ${base}`);
    const is = pinnedDeslop(readFileSync(pathFromRoot(deslopPinnedIn), "utf8"), "in this checkout");
    if (was !== is) {
      console.log(`${file}: ${base} pins deslop-please ${was} and this checkout pins ${is}, so the list starts over; review every line of it`);
      continue;
    }
  }
  const previous = counts(file, git("show", `${base}:${file}`));
  for (const [key, count] of current) {
    if (count > (previous.get(key) || 0)) {
      console.error(`${file}: baseline growth ${key}: ${previous.get(key) || 0} -> ${count}`);
      failed = true;
    }
  }
}
if (failed) process.exitCode = 1;
