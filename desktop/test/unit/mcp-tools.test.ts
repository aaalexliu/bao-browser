import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { baoDriver } from "../helpers/driver";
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
