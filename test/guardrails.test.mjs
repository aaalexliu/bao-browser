import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { acceptHelper, helperCertHash, parseCodesign, PINNED_CERT_HASH, signingPlan } from "../desktop/packaging/helper-identity.js";
import { baoUserHome, resolveLibraryHome, resolveLibraryIdentity, serverHomes, showOnce, tildePath } from "../desktop/src/home/library-home.cjs";
import { scaledMs, testTimeScale } from "../desktop/test/time-scale.cjs";

const root = fileURLToPath(new URL("../", import.meta.url));
function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "bao-guardrails-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  symlinkSync(path.join(root, "node_modules"), path.join(dir, "node_modules"), "dir");
  for (const file of ["eslint.config.mjs", ".dependency-cruiser.cjs", ".dependency-cruiser.runtime.cjs", "scripts/check-baselines.mjs", "scripts/deslop.sh"]) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    copyFileSync(path.join(root, file), path.join(dir, file));
  }
  for (const file of ["tsconfig.desktop.json", "extension/tsconfig.json"]) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), JSON.stringify({ compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "bundler", strict: true, types: ["node"] }, include: ["**/*.ts"] }));
  }
  return {
    dir,
    write(file, text) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), text);
    },
    run(command, args, env = {}) {
      const result = spawnSync(command, args, { cwd: dir, env: { ...process.env, ...env }, encoding: "utf8" });
      assert.ifError(result.error);
      return { status: result.status, output: result.stdout + result.stderr };
    },
    tool(name, args) {
      return this.run(path.join(root, "node_modules/.bin", name), args);
    },
  };
}
function expect(result, status, text) {
  assert.equal(result.status, status, result.output);
  if (text) assert.match(result.output, text);
}

test("typed lint rejects a new floating promise, keeps node:test registration safe, and rejects stale suppressions", (t) => {
  const f = fixture(t);
  const file = "desktop/src/check.ts";
  f.write(file, 'import test from "node:test";\ntest("safe registration", async () => {});\nPromise.resolve("lost");\n');
  expect(f.tool("eslint", [file]), 1, /no-floating-promises/);
  expect(f.tool("eslint", [file, "--suppress-all"]), 0);
  expect(f.tool("eslint", [file]), 0);
  f.write(file, 'import test from "node:test";\ntest("safe registration", async () => {});\n');
  expect(f.tool("eslint", [file]), 2, /suppressions left/);
  expect(f.tool("eslint", [file, "--prune-suppressions"]), 0);
});

test("lint rejects every comment, with no exception for doc blocks or tool directives, and leaves strings alone", (t) => {
  const f = fixture(t);
  const file = "shared/check.ts";
  for (const comment of ["// note", "/** Doc block. */", "/* aside */", "// eslint-disable-next-line", "// @ts-check"]) {
    f.write(file, `${comment}\nexport const value = 1;\n`);
    expect(f.tool("eslint", [file]), 1, /no-comments/);
  }
  f.write(file, 'export const link = "https://example.test/*";\n');
  expect(f.tool("eslint", [file]), 0);
});

test("graph gate rejects runtime and type-only cross-product imports and runtime cycles", (t) => {
  const f = fixture(t);
  const ownership = ["desktop/src", "extension/src", "--config", ".dependency-cruiser.cjs"];
  const runtime = ["desktop/src", "--config", ".dependency-cruiser.runtime.cjs"];
  f.write("extension/src/shared.ts", "export const value = 1; export type Value = number;\n");
  f.write("desktop/src/check.ts", 'export { value } from "../../extension/src/shared";\n');
  expect(f.tool("depcruise", ownership), 1, /no-desktop-cross-product-imports/);
  f.write("desktop/src/check.ts", 'export type { Value } from "../../extension/src/shared";\n');
  expect(f.tool("depcruise", ownership), 1, /no-desktop-cross-product-imports/);
  f.write("desktop/src/check.ts", "export {};\n");
  f.write("desktop/src/app/browser/view-types.ts", "export type View = string;\n");
  f.write("desktop/src/v1/check.ts", 'export type { View } from "../app/browser/view-types";\n');
  expect(f.tool("depcruise", ownership), 1, /no-domain-to-views/);
  f.write("desktop/src/v1/check.ts", "export {};\n");
  f.write("desktop/src/check.ts", 'export type { Value } from "../../extension/src/shared";\n');
  expect(f.tool("depcruise", [...ownership, "--baseline"]), 0);
  f.write("desktop/src/check.ts", "export {};\n");
  expect(f.tool("depcruise", [...ownership, "--ignore-known"]), 1, /stale known violations/);
  f.write("desktop/src/check.ts", 'export { b } from "./b"; export const a = 1;\n');
  f.write("desktop/src/b.ts", 'export { a } from "./check"; export const b = 2;\n');
  expect(f.tool("depcruise", runtime), 1, /no-runtime-cycles/);
  f.write("desktop/src/check.ts", 'import type { B } from "./b"; export type A = { b?: B };\n');
  f.write("desktop/src/b.ts", 'import type { A } from "./check"; export type B = { a?: A };\n');
  expect(f.tool("depcruise", runtime), 0);
});

test("shared code stays in typed lint and both graphs without product runtime dependencies", (t) => {
  const f = fixture(t);
  const ownership = ["desktop/src", "extension/src", "shared", "--config", ".dependency-cruiser.cjs"];
  const runtime = ["desktop/src", "shared", "--config", ".dependency-cruiser.runtime.cjs"];
  f.write("shared/check.ts", 'Promise.resolve("lost in shared code");\n');
  expect(f.tool("eslint", ["shared/check.ts", "--max-warnings", "0"]), 1, /no-floating-promises/);
  f.write("shared/check.ts", "export const value = 1;\n");
  f.write("desktop/src/check.ts", 'export { value } from "../../shared/check"; export type Contract = string;\n');
  f.write("extension/src/check.ts", 'export { value } from "../../shared/check";\n');
  expect(f.tool("depcruise", ownership), 0);
  f.write("shared/check.ts", 'export const value = 1; export type { Contract } from "../desktop/src/check";\n');
  expect(f.tool("depcruise", ownership), 0);
  expect(f.tool("depcruise", runtime), 0);
  f.write("extension/src/check.ts", 'import { value } from "../../shared/check"; export const extensionValue: number = value;\n');
  f.write("shared/check.ts", 'import { extensionValue } from "../extension/src/check"; export const value: number = extensionValue;\n');
  expect(f.tool("tsc", ["-p", "tsconfig.desktop.json", "--noEmit"]), 0);
  expect(f.tool("depcruise", ownership), 1, /no-shared-runtime-to-products/);
  expect(f.tool("depcruise", runtime), 1, /no-runtime-cycles/);
  f.write("shared/check.ts", 'import type { Contract } from "../desktop/src/check"; export const value = 1; export type Value = Contract;\n');
  expect(f.tool("depcruise", runtime), 0);
});

test("baseline gate rejects added/increased lint suppressions, new graph edges, new ignored secrets and more listed structure findings, but accepts pruning and a list from a newer deslop-please", (t) => {
  const f = fixture(t);
  const lint = { "src/old.ts": { "@typescript-eslint/no-unsafe-assignment": { count: 2 } } };
  const edge = { type: "dependency", from: "desktop/src/old.ts", to: "extension/src/old.ts", rule: { name: "no-desktop-cross-product-imports", severity: "error" } };
  f.write("src/old.ts", "export {};\n");
  f.write("eslint-suppressions.json", JSON.stringify(lint));
  f.write(".dependency-cruiser-known-violations.json", JSON.stringify([edge]));
  f.write(".gitleaksignore", "# reason\nabc:old.ts:jwt:1\n");
  const structure = ["module-cycle bao/desktop/src/app,bao/desktop/src/engines", "time-in-test bao/desktop/test/unit/old.test/until"];
  const listed = (...lines) => f.write(".deslop-please.allow", ["# reason", ...lines].join("\n") + "\n");
  listed(...structure);
  expect(f.run("git", ["init", "--quiet"]), 0);
  expect(f.run("git", ["add", "eslint-suppressions.json", ".dependency-cruiser-known-violations.json", ".gitleaksignore", ".deslop-please.allow", "scripts/deslop.sh"]), 0);
  expect(f.run("git", ["-c", "user.name=Guardrail test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "Seed baseline"]), 0);
  const check = () => f.run(process.execPath, ["scripts/check-baselines.mjs"], { BASELINE_REF: "HEAD" });
  expect(check(), 0);
  lint["src/old.ts"]["@typescript-eslint/no-unsafe-assignment"].count = 3;
  f.write("eslint-suppressions.json", JSON.stringify(lint));
  expect(check(), 1, /baseline growth.*2 -> 3/);
  lint["src/old.ts"]["@typescript-eslint/no-unsafe-assignment"].count = 1;
  f.write("src/new.ts", "export {};\n");
  f.write("eslint-suppressions.json", JSON.stringify({ ...lint, "src/new.ts": lint["src/old.ts"] }));
  expect(check(), 1, /baseline growth.*src\/new.ts/);

  f.write("eslint-suppressions.json", JSON.stringify(lint));
  expect(f.run(process.execPath, ["-e", 'require("node:fs").rmSync("src/old.ts")']), 0);
  expect(check(), 1, /unused suppression for missing file/);
  f.write("src/old.ts", "export {};\n");
  f.write(".dependency-cruiser-known-violations.json", JSON.stringify([edge, { ...edge, from: "desktop/src/new.ts" }]));
  expect(check(), 1, /baseline growth.*desktop\/src\/new.ts/);
  f.write(".dependency-cruiser-known-violations.json", "[]");
  expect(check(), 0);
  f.write(".gitleaksignore", "# reason\nabc:old.ts:jwt:1\ndef:new.ts:jwt:1\n");
  expect(check(), 1, /baseline growth def:new.ts:jwt:1/);
  f.write(".gitleaksignore", "# reason\n");
  expect(check(), 0);
  listed(...structure, "time-in-test bao/desktop/test/unit/new.test/until");
  expect(check(), 1, /baseline growth time-in-test: 1 -> 2/);
  listed(structure[0] + ",bao/desktop/src/launch", structure[1]);
  expect(check(), 1, /baseline growth module-cycle: 2 -> 3/);
  const pinned = readFileSync(path.join(root, "scripts/deslop.sh"), "utf8");
  f.write("scripts/deslop.sh", pinned.replace(/^version=.*$/m, "version=99.0.0"));
  expect(check(), 0, /HEAD pins deslop-please \d+\.\d+\.\d+ and this checkout pins 99\.0\.0, so the list starts over; review every line of it/);
  for (const unreadable of ["$1 ", "version=0.2.0\n$1", "$1\n  $1"]) {
    f.write("scripts/deslop.sh", pinned.replace(/^(version=.*)$/m, unreadable));
    expect(check(), 1, /scripts\/deslop\.sh in this checkout must set version once, on a line such as version=0\.3\.0/);
  }
  f.write("scripts/deslop.sh", pinned);
  expect(check(), 1, /baseline growth module-cycle: 2 -> 3/);
  listed(structure[0], "time-in-test bao/desktop/test/support/until,then.test/until");
  expect(check(), 0);
  listed();
  expect(check(), 0);
  expect(f.run(process.execPath, ["scripts/check-baselines.mjs"], { BASELINE_REF: "missing-ref" }), 1, /missing-ref/);
});

test("baseline gate, with no BASELINE_REF, accepts a head behind an origin/main that has since removed an entry, still rejects an entry that head adds, and fails when there is no merge base", (t) => {
  const f = fixture(t);
  const git = (...args) => expect(f.run("git", ["-c", "user.name=Guardrail test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args]), 0);
  const suppress = (...files) => {
    for (const file of files) f.write(file, "export {};\n");
    f.write("eslint-suppressions.json", JSON.stringify(Object.fromEntries(files.map((file) => [file, { "@typescript-eslint/no-unsafe-assignment": { count: 1 } }]))));
  };
  const check = () => f.run(process.execPath, ["scripts/check-baselines.mjs"], { BASELINE_REF: undefined });
  suppress("src/kept.ts", "src/fixed-on-main.ts");
  f.write(".dependency-cruiser-known-violations.json", "[]");
  f.write(".gitleaksignore", "");
  f.write(".deslop-please.allow", "");
  git("init", "--quiet");
  git("add", "eslint-suppressions.json", ".dependency-cruiser-known-violations.json", ".gitleaksignore", ".deslop-please.allow", "scripts/deslop.sh");
  git("commit", "--quiet", "-m", "Seed baseline");
  suppress("src/kept.ts");
  git("commit", "--quiet", "-a", "-m", "Remove an entry on main");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("reset", "--quiet", "--hard", "HEAD~1");
  expect(check(), 0);
  suppress("src/kept.ts", "src/fixed-on-main.ts", "src/new.ts");
  expect(check(), 1, /baseline growth.*src\/new.ts/);
  suppress("src/kept.ts", "src/fixed-on-main.ts");
  git("checkout", "--quiet", "--orphan", "unrelated");
  git("commit", "--quiet", "-m", "Start an unrelated history");
  expect(check(), 1, /No merge base of HEAD and origin\/main/);
  git("update-ref", "-d", "refs/remotes/origin/main");
  expect(check(), 1, /No merge base of HEAD and origin\/main/);
});

test("structure gate rejects a test that sleeps and a list that names a fixed finding, and accepts a listed one", (t) => {
  const f = fixture(t);
  const deslop = (...args) => f.run("sh", ["scripts/deslop.sh", ...args]);
  const waits = (body) => f.write("desktop/test/waits.test.ts", `import test from "node:test";\ntest("waits", async () => {${body}});\n`);
  waits(" await new Promise((done) => setTimeout(done, 50)); ");
  f.write("package.json", '{ "name": "bao" }');
  f.write(".deslop-please.allow", "");
  expect(deslop(), 1, /time-in-test[\s\S]*fix the structure/);
  expect(deslop("allow"), 0);
  expect(deslop(), 0);
  waits("");
  expect(deslop(), 1, /names a finding that is gone/);
  expect(deslop("allow"), 0);
  expect(deslop(), 0);
  f.write("desktop/.ignore", "test/\n");
  expect(deslop(), 1, /desktop\/\.ignore hides code from this check/);
});

test("dead-code gate rejects an unused export, in an entry file too, and a file or script nothing reaches", (t) => {
  const f = fixture(t);
  for (const file of ["knip.json", "package.json"]) copyFileSync(path.join(root, file), path.join(f.dir, file));
  const knip = () => f.tool("knip", ["--no-progress", "--no-suppressions", "--no-config-hints", "--exclude", "dependencies,devDependencies,unlisted,unresolved,binaries"]);
  f.write("shared/used.ts", "export const used = 1;\n");
  f.write("desktop/src/app/cli.ts", 'import { used } from "../../../shared/used";\nconsole.log(used);\n');
  expect(knip(), 0);
  f.write("shared/used.ts", "export const used = 1;\nexport const planted = 2;\nexport type Planted = string;\n");
  expect(knip(), 1, /planted[\s\S]*Planted/);
  f.write("shared/used.ts", "export const used = 1;\n");
  f.write("desktop/src/app/cli.ts", 'import { used } from "../../../shared/used";\nexport const plantedInEntry = used;\n');
  expect(knip(), 1, /plantedInEntry/);
  f.write("desktop/src/app/cli.ts", 'import { used } from "../../../shared/used";\nconsole.log(used);\n');
  f.write("shared/used.ts", "export const used = 1;\n");
  f.write("shared/orphan.ts", "console.log(1);\n");
  f.write("scripts/orphan.mjs", "console.log(1);\n");
  expect(knip(), 1, /scripts\/orphan\.mjs[\s\S]*shared\/orphan\.ts/);
});

test("each name TypeScript reads from a file it loads by path is there, since tsc cannot check it", () => {
  for (const read of [acceptHelper, helperCertHash, parseCodesign, signingPlan, baoUserHome, resolveLibraryHome, resolveLibraryIdentity, serverHomes, showOnce, tildePath, scaledMs, testTimeScale]) {
    assert.equal(typeof read, "function");
  }
  assert.match(PINNED_CERT_HASH, /^[0-9A-F]{40}$/i);
});
