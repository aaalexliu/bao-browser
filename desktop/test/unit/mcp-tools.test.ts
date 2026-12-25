import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { BAO_MCP, baoDriver } from "../helpers/driver";
import { baoFixtureEnv, syntheticChromeProfile } from "../helpers/fixtures";
import { scaledMs } from "../runtime";

interface Reply {
  instructions?: string;
  tools?: { name: string; description: string }[];
}

test("bao mcp lists only the run and browser tools and never mentions workflow replay", { timeout: scaledMs(60_000) }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-mcp-tools-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "user"));
  const env = baoFixtureEnv({ user: path.join(root, "user"), library: path.join(root, "library"), profiles: await syntheticChromeProfile(path.join(root, "profiles"), { name: "Fixture" }) });
  const mcp = baoDriver<Reply>(env);
  t.after(() => mcp.close());
  const hello = await mcp.initialize();
  const listed = (await mcp.request("tools/list")).tools!;
  assert.deepEqual(listed.map((tool) => tool.name), ["get_run", "list_runs", "start_task", "agent_browser", "finish_task"]);
  assert.doesNotMatch(JSON.stringify(listed) + hello.instructions, /workflow|replay/i);
});

async function playwrightFilesLoaded(root: string, name: string, run: (preload: string) => Promise<void> | void): Promise<string[][]> {
  const preload = path.join(root, `${name}.cjs`);
  const report = path.join(root, `${name}.jsonl`);
  await writeFile(preload, `process.on("exit", () => require("node:fs").appendFileSync(${JSON.stringify(report)}, JSON.stringify(Object.keys(require.cache)) + "\\n"));\n`);
  await run(preload);
  const marker = `${path.sep}node_modules${path.sep}playwright`;
  return (await readFile(report, "utf8")).trim().split("\n")
    .map((line) => (JSON.parse(line) as string[]).filter((file) => file.includes(marker)));
}

test("bao mcp answers initialize and tools/list, and the app server loads, before any Playwright file is loaded", { timeout: scaledMs(60_000) }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-mcp-start-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "user"));
  const env = baoFixtureEnv({ user: path.join(root, "user"), library: path.join(root, "library"), profiles: await syntheticChromeProfile(path.join(root, "profiles"), { name: "Fixture" }) });
  const node = (preload: string, script: string) => { execFileSync(process.execPath, ["--require", preload, "-e", script], { env }); };

  const relayAndWorker = await playwrightFilesLoaded(root, "mcp", async (preload) => {
    const mcp = baoDriver<Reply>(env, 60_000, { args: ["--require", preload, ...BAO_MCP] });
    await mcp.initialize();
    assert.equal((await mcp.request("tools/list")).tools!.length, 5);
    await mcp.close();
  });
  const appServer = await playwrightFilesLoaded(root, "app-server", (preload) => node(preload, `require(${JSON.stringify(path.resolve(__dirname, "../../src/app/server.js"))})`));
  const playwrightItself = await playwrightFilesLoaded(root, "playwright", (preload) => node(preload, `require(${JSON.stringify(require.resolve("playwright"))})`));

  assert.deepEqual({ relayAndWorker, appServer }, { relayAndWorker: [[], []], appServer: [[]] });
  assert.equal(playwrightItself.length, 1);
  assert.ok(playwrightItself[0]!.length > 0);
});
