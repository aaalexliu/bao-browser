import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import { compiledTestPlan, laneChildEnv, playwrightVersionError } from "../dist/desktop/test/runtime.js";
import { runnerTestArgs } from "./runner-flags.mjs";
import { runWithFileRetry } from "./retry-run.mjs";
import { openRunRoot } from "./run-root.mjs";

const versionError = playwrightVersionError();
if (versionError) {
  console.error(versionError);
  process.exit(1);
}

function isolationArg() {
  const help = execFileSync(process.execPath, ["--test", "--help"], { encoding: "utf8" });
  if (help.includes("--test-isolation=")) return "--test-isolation=process";
  return "--experimental-test-isolation=process";
}

// The runner runs desktop/test/unit.
const argv = process.argv.slice(2);
// --shard=2/3 runs every third file, starting at the second. CI runs the shards side by side.
const shardFlag = argv.find((arg) => arg.startsWith("--shard="));
const shard = /^--shard=([1-9]\d*)\/([1-9]\d*)$/.exec(shardFlag ?? "--shard=1/1");
if (!shard || Number(shard[1]) > Number(shard[2])) {
  console.error(`bad shard: ${shardFlag}. Use --shard=<index>/<total>, such as --shard=2/3.`);
  process.exit(1);
}
// Named test files (mcp.test.js, mcp.test.ts, unit/mcp.test.js or desktop/test/unit/mcp.test.ts) run alone.
// --focused, which npm run test:focused passes, refuses to run without a name.
const names = argv.filter((arg) => !arg.startsWith("-"));
if (argv.includes("--focused") && names.length === 0) {
  console.error("name the test files to run, such as: npm run test:focused -- mcp.test.js run-view.test.js");
  process.exit(1);
}

const distDir = "desktop/dist/desktop/test/unit";
const plan = compiledTestPlan("desktop/test/unit", distDir);
for (const stale of plan.stale) rmSync(path.join(distDir, stale), { force: true });
if (plan.missing.length) {
  console.error(`compiled unit test missing: ${plan.missing.join(", ")}`);
  process.exit(1);
}
const planned = plan.run.map((name) => ({ key: `unit/${name}`, name, file: path.join(distDir, name) }));

function namedFile(asked) {
  const name = asked.replace(/\.ts$/, ".js");
  const found = planned.find((test) => name === test.name || name === test.key || name.endsWith(`/${test.key}`));
  if (found) return found.file;
  console.error(`${asked} is not a test in desktop/test/unit`);
  process.exit(1);
}

const chosen = names.length ? [...new Set(names.map(namedFile))] : planned.map((test) => test.file);
const files = chosen.filter((_, index) => index % Number(shard[2]) === Number(shard[1]) - 1);
const run = openRunRoot();
const env = laneChildEnv("hermetic", process.env);
const result = await runWithFileRetry({
  run,
  execPath: process.execPath,
  args: ["--test", isolationArg(), "--test-concurrency=2", ...runnerTestArgs(), ...argv.filter((arg) => arg.startsWith("-") && arg !== shardFlag && arg !== "--focused")],
  files,
  env,
});
await run.close();
if (result.signal) process.kill(process.pid, result.signal);
process.exit(result.code);
