import { existsSync, readFileSync } from "node:fs";
import { laneChildEnv } from "../desktop/dist/desktop/test/runtime.js";
import { runnerTestArgs } from "../desktop/test/runner-flags.mjs";
import { openRunRoot } from "../desktop/test/run-root.mjs";

const manifest = JSON.parse(readFileSync(new URL("../test/essential.json", import.meta.url), "utf8"));
const group = manifest[process.argv[2]];
if (!group) throw new Error(`Unknown essential group: ${process.argv[2]}`);
for (const file of group.tests) {
  if (!existsSync(file)) throw new Error(`Essential test missing: ${file}`);
}
const needAgentBrowser = group.tests.filter((file) => readFileSync(file, "utf8").includes("process.env.AGENT_BROWSER_PROXY_BINARY"));
if (needAgentBrowser.length > 0 && !process.env.AGENT_BROWSER_PROXY_BINARY) {
  throw new Error(`These tests skip without AGENT_BROWSER_PROXY_BINARY: ${needAgentBrowser.join(", ")}. Run node desktop/packaging/stage-agent-browser.mjs <absolute folder>, then set it to <absolute folder>/agent-browser.`);
}
const run = openRunRoot();
const env = laneChildEnv("hermetic", process.env);
const files = group.tests.map((file) => file.replace(/^desktop\/test\//, "desktop/dist/desktop/test/").replace(/\.ts$/, ".js"));
const flags = runnerTestArgs();
const filter = group.names ? ["--test-name-pattern=" + group.names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$").join("|")] : [];
const args = ["--test", "--test-concurrency=2", "--test-reporter=tap", ...flags, ...filter];
// No retry: a file that fails once fails the gate. The local suite (desktop/test/run-v1.mjs) keeps its retry.
const child = run.spawn(process.execPath, [...args, ...files], { env, stdio: "inherit" });
const result = await new Promise((resolve, reject) => {
  child.on("error", reject);
  child.on("exit", (code, signal) => resolve({ code: code ?? 1, signal }));
});
await run.close();
if (result.signal) process.kill(process.pid, result.signal);
process.exit(result.code);
