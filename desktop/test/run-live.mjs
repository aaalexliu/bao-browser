import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import { compiledTestPlan, laneChildEnv, playwrightVersionError } from "../dist/desktop/test/runtime.js";
import { runnerTestArgs } from "./runner-flags.mjs";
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

const sourceDir = "desktop/test/live";
const distDir = "desktop/dist/desktop/test/live";
const plan = compiledTestPlan(sourceDir, distDir);
for (const stale of plan.stale) rmSync(path.join(distDir, stale), { force: true });
if (plan.missing.length) {
  console.error(`compiled live test missing: ${plan.missing.join(", ")}`);
  process.exit(1);
}

const named = process.argv.slice(2);
const unknown = named.filter((name) => !plan.run.includes(name));
if (unknown.length) {
  console.error(`no compiled live test named: ${unknown.join(", ")}`);
  process.exit(1);
}

const files = plan.run
  .filter((name) => named.length === 0 || named.includes(name))
  .map((name) => path.join(distDir, name));
const run = openRunRoot();
const env = laneChildEnv("live", process.env);
const child = run.spawn(process.execPath, ["--test", isolationArg(), ...runnerTestArgs(), ...files], {
  env,
  stdio: "inherit",
});
child.on("exit", async (code, signal) => {
  await run.close();
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 1);
});
