import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir, userInfo } from "node:os";
import path from "node:path";
import test from "node:test";
import { pidsForDataDir, processesNaming } from "../../src/chrome/launch";
import { laneChildEnv, playwrightVersionError, scaledMs, testTimeScale } from "../runtime";
import { holds, until } from "../support/wait";

const RUNNER_DEPS = ["named-tests.mjs", "retry-run.mjs", "failed-files-reporter.mjs", "time-scale.cjs", "runner-flags.mjs", "run-root.mjs"];

function copyRunner(root: string, name: string): string {
  const runner = path.join(root, "desktop/test", name);
  mkdirSync(path.dirname(runner), { recursive: true });
  copyFileSync(path.resolve("desktop/test", name), runner);
  const deps = name === "run-v1.mjs" ? RUNNER_DEPS : ["time-scale.cjs", "runner-flags.mjs", "run-root.mjs"];
  for (const dep of deps) copyFileSync(path.resolve("desktop/test", dep), path.join(root, "desktop/test", dep));
  return runner;
}

function runnerEnv(root: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: root,
    PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH
      || path.join(userInfo().homedir, "Library", "Caches", "ms-playwright"),
    NODE_PATH: path.resolve("node_modules"),
    ...extra,
  };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  delete env.BAO_TEST_FAILED_FILES;
  delete env.BAO_TEST_TIME_SCALE;
  delete env.BAO_HEADED;
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

function linesIn(file: string): string[] {
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").slice(0, -1) : [];
}

test("the Playwright version comparison accepts the lock and reports either direction of drift", () => {
  assert.equal(playwrightVersionError("1.61.1", "1.61.1"), undefined);
  for (const installed of ["1.60.0", "1.65.0"]) {
    assert.equal(playwrightVersionError(installed, "1.61.1"),
      `Playwright version mismatch: installed ${installed}, package-lock.json 1.61.1. Run: npm ci`);
  }
});

for (const name of ["run-v1.mjs", "run-live.mjs"]) {
  test(`${name} stops on Playwright drift before planning tests or preparing a browser`, () => {
    const root = mkdtempSync(path.join(tmpdir(), "bao-runner-version-"));
    const runner = path.join(root, "desktop/test", name);
    const runtime = path.join(root, "desktop/dist/desktop/test/runtime.js");
    const message = "Playwright version mismatch: installed 1.65.0, package-lock.json 1.61.1. Run: npm ci";
    try {
      mkdirSync(path.dirname(runtime), { recursive: true });
      copyRunner(root, name);
      writeFileSync(runtime, `exports.playwrightVersionError = () => ${JSON.stringify(message)};
exports.compiledTestPlan = () => { throw new Error("must not plan tests"); };
exports.laneChildEnv = () => { throw new Error("must not prepare a browser"); };`);
      const result = spawnSync(process.execPath, [runner], { cwd: root, env: { ...process.env, HOME: root }, encoding: "utf8", timeout: scaledMs(10_000) });
      assert.equal(result.status, 1, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, `${message}\n`);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

function runLoaded(args: string[], slot: string | undefined) {
  const root = mkdtempSync(path.join(tmpdir(), "bao-loaded-"));
  const bin = path.join(root, "bin");
  const burnerLog = path.join(root, "burners");
  const runLog = path.join(root, "runs");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "yes"), `#!/bin/sh\necho $$ >> ${JSON.stringify(burnerLog)}\nexec sleep 600\n`, { mode: 0o755 });
  const runner = path.join(root, "desktop/test/run-loaded.mjs");
  mkdirSync(path.dirname(runner), { recursive: true });
  copyFileSync(path.resolve("desktop/test/run-loaded.mjs"), runner);
  writeFileSync(path.join(root, "desktop/test/run-v1.mjs"), `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(runLog)}, "run\\n");\nawait new Promise((resolve) => setTimeout(resolve, 1000));\n`);
  try {
    const result = spawnSync(process.execPath, [runner, ...args], {
      cwd: root,
      env: runnerEnv(root, { PATH: `${bin}:${process.env.PATH}`, HEAVY_SLOT: slot }),
      encoding: "utf8",
      timeout: scaledMs(20_000),
    });
    return { result, burners: linesIn(burnerLog).length, runs: linesIn(runLog).length };
  } finally {
    for (const pid of linesIn(burnerLog)) {
      try { process.kill(Number(pid), "SIGKILL"); } catch {}
    }
    rmSync(root, { recursive: true, force: true });
  }
}

test("run-loaded.mjs starts no burner outside the heavy slot and names the command that takes it", () => {
  const { result, burners, runs } = runLoaded(["--runs=1", "--min-load=0.01", "one.test.js"], undefined);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr.trim().split("\n").length, 1, result.stderr);
  assert.match(result.stderr, /heavy-slot run KEY -- npm run test:loaded -- --runs=1 --min-load=0\.01 one\.test\.js$/m);
  assert.equal(burners, 0);
  assert.equal(runs, 0);
});

test("run-loaded.mjs runs at most one burner per core, however high the load floor", () => {
  const { result, burners, runs } = runLoaded(["--runs=2", "--min-load=100000", "one.test.js"], "ALE-TEST");
  assert.ok(burners <= cpus().length, `${burners} burners on ${cpus().length} cores`);
  assert.ok(burners > 0, "burners start inside the slot when the load is under the floor");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(runs, 2);
});

test("run-loaded.mjs counts others' load toward the floor and adds no burner once it is met", () => {
  const { result, burners, runs } = runLoaded(["--runs=1", "--min-load=0.01", "one.test.js"], "ALE-TEST");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(burners, 0);
  assert.equal(runs, 1);
});

for (const [name, args, workers] of [
  ["defaults to two workers", [], 2],
  ["honors an explicit concurrency override", ["--test-concurrency=1"], 1],
] as const) test(`desktop runner ${name}`, { timeout: scaledMs(40_000) }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "bao-runner-"));
  const runner = path.join(root, "desktop/test/run-v1.mjs");
  const runtime = path.join(root, "desktop/dist/desktop/test/runtime.js");
  const dist = path.join(root, "desktop/dist/desktop/test/unit");
  const started = path.join(root, "started");
  const release = path.join(root, "release");
  mkdirSync(dist, { recursive: true });
  copyRunner(root, "run-v1.mjs");
  const files = ["one.test.js", "two.test.js", "three.test.js"];
  writeFileSync(runtime, `exports.compiledTestPlan = () => ({ run: ${JSON.stringify(files)}, stale: [], missing: [] });
exports.laneChildEnv = (_lane, env) => env;
exports.playwrightVersionError = () => undefined;`);
  for (const file of files) writeFileSync(path.join(dist, file), `
const { appendFileSync, existsSync } = require("node:fs");
require("node:test")("probe", async () => {
  appendFileSync(${JSON.stringify(started)}, process.pid + "\\n");
  while (!existsSync(${JSON.stringify(release)})) await new Promise(resolve => setTimeout(resolve, 20));
});`);
  const env = runnerEnv(root);
  const child = spawn(process.execPath, [runner, ...args], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  child.stderr.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", resolve);
  });
  try {
    const running = () => linesIn(started).length;
    await until(`${workers} runner workers`, () => {
      assert.equal(child.exitCode, null, output);
      return running() >= workers;
    }, 30_000);
    await holds("extra files wait for a worker slot", () => running() === workers, 300);
    writeFileSync(release, "");
    assert.equal(await exited, 0, output);
    assert.equal(running(), files.length, "every planned file runs");
  } finally {
    writeFileSync(release, "");
    child.kill("SIGTERM");
    await exited;
    rmSync(root, { recursive: true, force: true });
  }
});

test("BAO_TEST_TIME_SCALE defaults to 1 and the lane keeps only that inherited BAO name", () => {
  assert.equal(testTimeScale({}), 1);
  assert.equal(testTimeScale({ BAO_TEST_TIME_SCALE: "  " }), 1);
  assert.equal(scaledMs(2_000, {}), 2_000);
  assert.equal(scaledMs(2_000, { BAO_TEST_TIME_SCALE: "2" }), 4_000);
  assert.equal(scaledMs(2_000, { BAO_TEST_TIME_SCALE: "1.5" }), 3_000);
  assert.throws(() => testTimeScale({ BAO_TEST_TIME_SCALE: "0" }), /positive number/);
  assert.throws(() => testTimeScale({ BAO_TEST_TIME_SCALE: "nope" }), /positive number/);
  const kept = laneChildEnv("hermetic", { BAO_TEST_TIME_SCALE: "2.5", BAO_HOME: "/tmp/real-home" }, () => process.execPath);
  assert.equal(kept.BAO_TEST_TIME_SCALE, "2.5");
  assert.equal(kept.BAO_HOME, undefined);
  assert.equal(laneChildEnv("hermetic", { BAO_HOME: "/tmp/real-home" }, () => process.execPath).BAO_TEST_TIME_SCALE, undefined);
});

function forcedOnce(marker: string): string {
  return `
const { existsSync, writeFileSync } = require("node:fs");
require("node:test")("forced once", () => {
  if (!existsSync(${JSON.stringify(marker)})) {
    writeFileSync(${JSON.stringify(marker)}, "1");
    throw new Error("forced once");
  }
});
`;
}

function runPlanned(files: Record<string, string>, args: string[] = []): { status: number | null; output: string } {
  const root = mkdtempSync(path.join(tmpdir(), "bao-runner-flaky-"));
  const runtime = path.join(root, "desktop/dist/desktop/test/runtime.js");
  const dist = path.join(root, "desktop/dist/desktop/test/unit");
  const names = Object.keys(files);
  mkdirSync(path.dirname(runtime), { recursive: true });
  mkdirSync(dist, { recursive: true });
  const runner = copyRunner(root, "run-v1.mjs");
  writeFileSync(runtime, `exports.compiledTestPlan = () => ({ run: ${JSON.stringify(names)}, stale: [], missing: [] });
exports.laneChildEnv = (_lane, env) => env;
exports.playwrightVersionError = () => undefined;`);
  for (const [name, body] of Object.entries(files)) writeFileSync(path.join(dist, name), body);
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: root };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  delete env.BAO_TEST_FAILED_FILES;
  try {
    const result = spawnSync(process.execPath, [runner, ...args], { cwd: root, env, encoding: "utf8", timeout: scaledMs(20_000) });
    return { status: result.status, output: `${result.stdout}${result.stderr}` };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("a file that fails once is flaky and a file that fails twice fails the run", { timeout: scaledMs(40_000) }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), "bao-once-"));
  const marker = path.join(dir, "failed-once");
  try {
    const both = runPlanned({
      "once.test.js": forcedOnce(marker),
      "twice.test.js": "require('node:test')('forced twice', () => { throw new Error('forced twice'); });\n",
    });
    assert.notEqual(both.status, 0, both.output);
    assert.match(both.output, /flaky: .*once\.test\.js/);
    assert.match(both.output, /failed: .*twice\.test\.js/);
    assert.equal(/flaky: .*twice\.test\.js/.test(both.output), false);
    rmSync(marker, { force: true });
    const once = runPlanned({ "once.test.js": forcedOnce(marker) });
    assert.equal(once.status, 0, once.output);
    assert.match(once.output, /flaky: .*once\.test\.js/);
    assert.equal(once.output.includes("failed:"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the essential gate fails a file that fails once, with no retry", { timeout: scaledMs(40_000) }, () => {
  const root = mkdtempSync(path.join(tmpdir(), "bao-essential-once-"));
  const marker = path.join(root, "failed-once");
  try {
    const script = path.join(root, "scripts/test-essential.mjs");
    mkdirSync(path.dirname(script), { recursive: true });
    copyFileSync(path.resolve("scripts/test-essential.mjs"), script);
    copyRunner(root, "run-v1.mjs");
    mkdirSync(path.join(root, "test"));
    writeFileSync(path.join(root, "test/essential.json"), JSON.stringify({ group: { reason: "test", tests: ["desktop/test/unit/once.test.ts"] } }));
    mkdirSync(path.join(root, "desktop/test/unit"), { recursive: true });
    writeFileSync(path.join(root, "desktop/test/unit/once.test.ts"), "");
    const dist = path.join(root, "desktop/dist/desktop/test");
    mkdirSync(path.join(dist, "unit"), { recursive: true });
    writeFileSync(path.join(dist, "runtime.js"), "exports.laneChildEnv = (_lane, env) => env;\n");
    writeFileSync(path.join(dist, "unit/once.test.js"), forcedOnce(marker));
    const result = spawnSync(process.execPath, [script, "group"], { cwd: root, env: runnerEnv(root), encoding: "utf8", timeout: scaledMs(20_000) });
    const output = `${result.stdout}${result.stderr}`;
    assert.ok(existsSync(marker), output);
    assert.notEqual(result.status, 0, output);
    assert.equal(output.includes("flaky:"), false, output);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("shards run each file once between them", { timeout: scaledMs(60_000) }, () => {
  const log = path.join(mkdtempSync(path.join(tmpdir(), "bao-runner-shards-")), "ran.txt");
  const names = ["a", "b", "c", "d", "e"].map((name) => `${name}.test.js`);
  const files = Object.fromEntries(names.map((name) => [name, `require("node:test")(${JSON.stringify(name)}, () => { require("node:fs").appendFileSync(${JSON.stringify(log)}, ${JSON.stringify(`${name}\n`)}); });\n`]));
  const ran = (): string[] => {
    const lines = readFileSync(log, "utf8").trim().split("\n");
    rmSync(log);
    return lines.sort();
  };
  try {
    const perShard = ["1/3", "2/3", "3/3"].map((shard) => {
      const result = runPlanned(files, [`--shard=${shard}`]);
      assert.equal(result.status, 0, result.output);
      return ran();
    });
    assert.deepEqual(perShard, [["a.test.js", "d.test.js"], ["b.test.js", "e.test.js"], ["c.test.js"]]);
    for (const bad of ["--shard=4/3", "--shard=0/3", "--shard=two"]) {
      const refused = runPlanned(files, [bad]);
      assert.notEqual(refused.status, 0, bad);
      assert.equal(existsSync(log), false, bad);
    }
  } finally {
    rmSync(path.dirname(log), { recursive: true, force: true });
  }
});

test("named files run alone, and an unknown or missing name runs nothing", { timeout: scaledMs(60_000) }, () => {
  const root = mkdtempSync(path.join(tmpdir(), "bao-runner-named-"));
  const log = path.join(root, "ran.txt");
  const runtime = path.join(root, "desktop/dist/desktop/test/runtime.js");
  try {
    const runner = copyRunner(root, "run-v1.mjs");
    mkdirSync(path.dirname(runtime), { recursive: true });
    writeFileSync(runtime, `const fs = require("node:fs");
exports.compiledTestPlan = (_source, dist) => ({ run: fs.existsSync(dist) ? fs.readdirSync(dist).sort() : [], stale: [], missing: [] });
exports.laneChildEnv = (_lane, env) => env;
exports.playwrightVersionError = () => undefined;`);
    const dist = path.join(root, "desktop/dist/desktop/test/unit");
    mkdirSync(dist, { recursive: true });
    for (const name of ["a.test.js", "b.test.js", "c.test.js"]) writeFileSync(path.join(dist, name), `require("node:test")(${JSON.stringify(name)}, () => { require("node:fs").appendFileSync(${JSON.stringify(log)}, ${JSON.stringify(`unit/${name}\n`)}); });\n`);
    const run = (args: string[]) => {
      const result = spawnSync(process.execPath, [runner, ...args], { cwd: root, env: runnerEnv(root), encoding: "utf8", timeout: scaledMs(20_000) });
      const ran = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").sort() : [];
      rmSync(log, { force: true });
      return { status: result.status, output: `${result.stdout}${result.stderr}`, ran };
    };

    const named = run(["--focused", "a.test.js", "desktop/test/unit/b.test.ts"]);
    assert.equal(named.status, 0, named.output);
    assert.deepEqual(named.ran, ["unit/a.test.js", "unit/b.test.js"]);
    const qualified = run(["unit/c.test.js"]);
    assert.equal(qualified.status, 0, qualified.output);
    assert.deepEqual(qualified.ran, ["unit/c.test.js"]);
    const bare = run(["--focused", "a", "unit/b", "desktop/test/unit/c.test"]);
    assert.equal(bare.status, 0, bare.output);
    assert.deepEqual(bare.ran, ["unit/a.test.js", "unit/b.test.js", "unit/c.test.js"]);
    const all = run([]);
    assert.equal(all.status, 0, all.output);
    assert.deepEqual(all.ran, ["unit/a.test.js", "unit/b.test.js", "unit/c.test.js"]);
    for (const bad of [["--focused"], ["a.test.js", "nope.test.js"], ["replay/a.test.js"]]) {
      const refused = run(bad);
      assert.equal(refused.status, 1, `${bad.join(" ")}: ${refused.output}`);
      assert.deepEqual(refused.ran, [], bad.join(" "));
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("test:focused refuses a missing or unknown name before the build, and names at most five near files", { timeout: scaledMs(60_000) }, () => {
  const root = mkdtempSync(path.join(tmpdir(), "bao-focused-names-"));
  const built = path.join(root, "built");
  try {
    copyRunner(root, "run-v1.mjs");
    const { scripts } = JSON.parse(readFileSync("package.json", "utf8")) as { scripts: Record<string, string> };
    writeFileSync(path.join(root, "build.cjs"), `require("node:fs").writeFileSync(${JSON.stringify(built)}, ""); process.exit(1);`);
    writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { "test:focused": scripts["test:focused"], "build:desktop": "node build.cjs" } }));
    mkdirSync(path.join(root, "desktop/test/unit"));
    for (const name of ["time", "wait", "login-a", "login-b", "login-c", "login-d", "login-e", "login-f"]) writeFileSync(path.join(root, `desktop/test/unit/${name}.test.ts`), "");
    const focused = (...names: string[]) => {
      const result = spawnSync("npm", ["run", "--silent", "test:focused", "--", ...names], { cwd: root, env: runnerEnv(root), encoding: "utf8", timeout: scaledMs(20_000) });
      const output = `${result.stdout}${result.stderr}`;
      const reachedBuild = existsSync(built);
      rmSync(built, { force: true });
      assert.equal(result.status, 1, output);
      return { output, reachedBuild, near: output.match(/[\w-]+\.test\.js/g) ?? [] };
    };

    assert.equal(focused("time", "unit/wait.test.ts").reachedBuild, true, "known names go on to the build");
    assert.equal(focused().reachedBuild, false, "no name");
    const typo = focused("time", "tmie");
    assert.equal(typo.reachedBuild, false, typo.output);
    assert.match(typo.output, /tmie is not a test in desktop\/test\/unit/);
    assert.equal(typo.near[0], "time.test.js", typo.output);
    const part = focused("unit/login");
    assert.equal(part.reachedBuild, false, part.output);
    assert.equal(part.near.length, 5, part.output);
    assert.ok(part.near.every((name) => name.startsWith("login-")), part.output);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

function stubRuntime(root: string, files: string[], lane: "unit" | "live" = "unit"): string {
  const runnerName = lane === "live" ? "run-live.mjs" : "run-v1.mjs";
  const dist = path.join(root, "desktop/dist/desktop/test", lane);
  const runtime = path.join(root, "desktop/dist/desktop/test/runtime.js");
  mkdirSync(dist, { recursive: true });
  mkdirSync(path.dirname(runtime), { recursive: true });
  writeFileSync(runtime, `exports.compiledTestPlan = () => ({ run: ${JSON.stringify(files)}, stale: [], missing: [] });
exports.laneChildEnv = (_lane, env) => env;
exports.playwrightVersionError = () => undefined;`);
  return copyRunner(root, runnerName);
}

function runStub(root: string, runner: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ status: number | null; output: string }> {
  const child = spawn(process.execPath, [runner, ...args], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"], timeout: scaledMs(100_000) });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  child.stderr.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (status) => resolve({ status, output }));
  });
}

const HANG_LIMIT = `--test-timeout=${scaledMs(40_000)}`;

function assertFixtureEndedItself(result: { status: number | null; output: string }): void {
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /fixture failed/);
  assert.doesNotMatch(result.output, /timed out after/, "the fixture hung until the test timeout");
}

test("runners pass a scaled timeout and force the process to exit", { timeout: scaledMs(20_000) }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "bao-runner-flags-"));
  const flagFile = path.join(root, "flags.txt");
  try {
    const unit = stubRuntime(root, ["flags.test.js"]);
    writeFileSync(path.join(root, "desktop/dist/desktop/test/unit/flags.test.js"), `
require("node:test")("flags", () => {
  require("node:fs").writeFileSync(${JSON.stringify(flagFile)}, process.execArgv.join(${JSON.stringify("\n")}));
});`);
    const overridden = await runStub(root, unit, ["--test-timeout=5000"], runnerEnv(root));
    assert.equal(overridden.status, 0, overridden.output);
    const flags = readFileSync(flagFile, "utf8").split("\n");
    assert.equal(flags.filter((flag) => flag.startsWith("--test-timeout=")).at(-1), "--test-timeout=5000");
    assert.equal(flags.includes("--test-force-exit"), true);

    const liveRoot = mkdtempSync(path.join(tmpdir(), "bao-runner-live-flags-"));
    try {
      const live = stubRuntime(liveRoot, ["flags.test.js"], "live");
      const liveFlags = path.join(liveRoot, "flags.txt");
      writeFileSync(path.join(liveRoot, "desktop/dist/desktop/test/live/flags.test.js"), `
require("node:test")("flags", () => {
  require("node:fs").writeFileSync(${JSON.stringify(liveFlags)}, process.execArgv.join(${JSON.stringify("\n")}));
});`);
      const scaled = await runStub(liveRoot, live, [], runnerEnv(liveRoot, { BAO_TEST_TIME_SCALE: "2" }));
      assert.equal(scaled.status, 0, scaled.output);
      assert.equal(readFileSync(liveFlags, "utf8").includes("--test-timeout=240000"), true, scaled.output);
      assert.equal(readFileSync(liveFlags, "utf8").includes("--test-force-exit"), true);
    } finally { rmSync(liveRoot, { recursive: true, force: true }); }

    const bad = spawnSync(process.execPath, [unit], { cwd: root, env: runnerEnv(root, { BAO_TEST_TIME_SCALE: "0" }), encoding: "utf8", timeout: 10_000 });
    assert.notEqual(bad.status, 0);
    assert.match(`${bad.stdout}${bad.stderr}`, /BAO_TEST_TIME_SCALE must be a positive number/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a failed fixture with an open server still exits", { timeout: scaledMs(110_000) }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "bao-runner-open-server-"));
  try {
    const runner = stubRuntime(root, ["open-server.test.js"]);
    writeFileSync(path.join(root, "desktop/dist/desktop/test/unit/open-server.test.js"), `
const http = require("node:http");
require("node:test")("open server", async () => {
  const server = http.createServer((_req, res) => res.end("open"));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  throw new Error("fixture failed");
});`);
    assertFixtureEndedItself(await runStub(root, runner, [HANG_LIMIT], runnerEnv(root)));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a failed fixture exits within the timeout and leaves no Chrome", { timeout: scaledMs(110_000) }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "bao-runner-chrome-"));
  const profile = path.join(root, "chrome-profile");
  const cleaned = path.join(root, "cleaned");
  const commandFile = path.join(root, "chrome-command.txt");
  mkdirSync(profile);
  const killLeftovers = () => {
    for (const pid of pidsForDataDir(profile)) {
      try { process.kill(pid, "SIGKILL"); } catch {}
    }
  };
  try {
    const runner = stubRuntime(root, ["failed-fixture.test.js"]);
    writeFileSync(path.join(root, "desktop/dist/desktop/test/unit/failed-fixture.test.js"), `
const http = require("node:http");
const fs = require("node:fs");
const test = require("node:test");
const { chromium } = require("playwright");
test("fixture fails while server and chrome are open", async (t) => {
  const server = http.createServer((_req, res) => res.end("fixture"));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  let browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      await new Promise((resolve) => server.close(() => resolve()));
      fs.writeFileSync(${JSON.stringify(cleaned)}, "1");
    }
  });
  browser = await chromium.launchPersistentContext(${JSON.stringify(profile)}, {
    headless: true,
    timeout: 30_000,
    args: ["--use-mock-keychain", "--password-store=basic"],
  });
  const listed = require("node:child_process").spawnSync("ps", ["-axww", "-o", "command="], { encoding: "utf8" });
  const chrome = String(listed.stdout || "").split(${JSON.stringify("\n")}).filter((line) => line.includes("--user-data-dir=" + ${JSON.stringify(profile)}));
  if (!chrome.length) throw new Error("headless Chrome did not start");
  fs.writeFileSync(${JSON.stringify(commandFile)}, chrome.join(${JSON.stringify("\n")}));
  throw new Error("fixture failed");
});`);
    const result = await runStub(root, runner, [HANG_LIMIT], runnerEnv(root));
    assertFixtureEndedItself(result);
    assert.equal(existsSync(cleaned), true, result.output);
    const command = readFileSync(commandFile, "utf8");
    assert.equal(command.includes(profile), true, command);
    assert.match(command, /headless/);
    assert.equal(command.includes("/Applications/Google Chrome.app"), false, command);
    assert.deepEqual(pidsForDataDir(profile), [], "headless Chrome still owns the fixture profile");
  } finally {
    killLeftovers();
    rmSync(root, { recursive: true, force: true });
  }
});

function leakyChromeFixture(log: string): string {
  return `
const { appendFileSync, mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { launchOwnedChromeEndpoint } = require(${JSON.stringify(path.resolve("desktop/dist/desktop/src/chrome/launch.js"))});
require("node:test")("launches Chrome and outlives its timeout", async () => {
  const userDataDir = mkdtempSync(path.join(tmpdir(), "bao-leak-"));
  const chrome = await launchOwnedChromeEndpoint({ userDataDir, headless: true, args: ["--no-startup-window"] });
  try {
    appendFileSync(${JSON.stringify(log)}, JSON.stringify({ userDataDir, pid: process.pid }) + "\\n");
    await new Promise((resolve) => setTimeout(resolve, 600_000));
  } finally {
    await chrome.close();
    rmSync(userDataDir, { recursive: true, force: true });
  }
});`;
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

for (const ending of ["a test timeout", "SIGKILL of the runner", "SIGKILL of the command that started the runner"] as const) {
  test(`after ${ending}, no Chrome or test process of the run is left and its temp folders are gone`, { timeout: scaledMs(120_000) }, async () => {
    const root = mkdtempSync(path.join(tmpdir(), "bao-runner-reap-"));
    const runTmp = path.join(root, "tmp");
    const log = path.join(root, "launched.jsonl");
    mkdirSync(runTmp);
    const launched = (): { userDataDir: string; pid: number }[] => linesIn(log).map((line) => JSON.parse(line) as { userDataDir: string; pid: number });
    let bystander: ReturnType<typeof spawn> | undefined;
    try {
      const runner = stubRuntime(root, ["leaky.test.js"]);
      writeFileSync(path.join(root, "desktop/dist/desktop/test/unit/leaky.test.js"), leakyChromeFixture(log));
      const env = runnerEnv(root, { TMPDIR: runTmp });
      const args = ending === "a test timeout" ? [`--test-timeout=${scaledMs(15_000)}`] : [];
      const command = `${JSON.stringify(process.execPath)} ${[runner, ...args].map((arg) => JSON.stringify(arg)).join(" ")}; true`;
      const child = ending === "SIGKILL of the command that started the runner"
        ? spawn("/bin/sh", ["-c", `/bin/sh -c ${JSON.stringify(command)}; true`], { cwd: root, env, stdio: "ignore" })
        : spawn(process.execPath, [runner, ...args], { cwd: root, env, stdio: "ignore" });
      const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
      const [first] = await until("the fixture's Chrome", () => launched().length ? launched() : undefined, 60_000);
      bystander = spawn(process.execPath, ["-e", "setTimeout(() => {}, 600_000)", path.join(path.dirname(first!.userDataDir), "report.log")], { stdio: "ignore", detached: true });
      if (ending === "a test timeout") assert.equal(await exited, 1);
      else {
        child.kill("SIGKILL");
        await exited;
      }
      const runs = launched();
      await until("the run's processes to end", () => runs.every((run) => pidsForDataDir(run.userDataDir).length === 0 && !alive(run.pid)), 20_000);
      await until("the run's temp folders to go", () => readdirSync(runTmp).length === 0, 10_000)
        .catch(() => assert.deepEqual(readdirSync(runTmp), []));
      assert.equal(alive(bystander.pid!), true, "a process that only names a file in the run root is not the run's");
    } finally {
      bystander?.kill("SIGKILL");
      for (const { pid } of processesNaming(root)) {
        try { process.kill(pid, "SIGKILL"); } catch {}
      }
      rmSync(root, { recursive: true, force: true });
    }
  });
}
