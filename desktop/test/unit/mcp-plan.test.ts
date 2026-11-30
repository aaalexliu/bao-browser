import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pinTestBrowser } from "../../src/launch";
import { fakeNative, startMcp } from "../support/scripted-mcp";
import { scaledMs } from "../runtime";

const text = (reply: { result?: { content?: { text?: string }[] } }) => (reply.result?.content ?? []).map((block) => block.text ?? "").join("\n");

test("start_task stores the agent's changes against a past run, and refuses a past run or step that does not exist before opening anything", { timeout: scaledMs(120_000) }, async () => {
  const page = createServer((_req, res) => { res.setHeader("content-type", "text/html"); res.end("<!doctype html><title>Places fixture</title><h1>Lungi</h1>"); });
  await new Promise<void>((resolve) => page.listen(0, "127.0.0.1", resolve));
  const address = page.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/`;
  pinTestBrowser();
  const root = mkdtempSync(path.join(tmpdir(), "bao-plan-"));
  const mcp = startMcp(root, "library", fakeNative(root));
  const past = "run-past-maps";
  mcp.library.saveRun({ id: past, kind: "capture", workflowId: "agent-browser", status: "passed", at: 1, heals: [], task: "Add places to a Maps list",
    steps: Array.from({ length: 5 }, (_, index) => ({ id: `command-${index + 1}`, status: "passed" })) });
  const changes = [
    { summary: "  Skip the page reads;\n go straight to Add a place ", detail: "The past run read the whole page before each place. Search and add each place in one batch.", steps: [4, 2, 2, 3] },
    { summary: "Name the list once", detail: "Step 5 renamed the list a second time.", steps: [5] },
  ];
  let run = "";
  try {
    await mcp.request("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "scripted", version: "0" } });
    const refusals = [
      [{ past_run_id: "run-nowhere", changes }, /past_run_id run-nowhere names no run in this Library/],
      [{ past_run_id: past, changes: [{ ...changes[1], steps: [6] }] }, /change 1 needs steps: 1 to 100 of the past run's step numbers, each from 1 to 5/],
      [{ changes }, /start_task takes past_run_id and changes together/],
      [{ past_run_id: past, changes: [{ ...changes[1], summary: " " }] }, /change 1 needs a summary/],
    ] as const;
    for (const [plan, message] of refusals) {
      const refused = await mcp.call("start_task", { url, browser: "copy", ...plan });
      assert.equal(refused.result?.isError, true);
      assert.match(text(refused), message);
    }
    assert.deepEqual(mcp.library.listRuns().map((item) => item.id), [past], "a refused plan opens nothing and records no run");

    const started = await mcp.call("start_task", { url, browser: "copy", task: "Add places to a Maps list", past_run_id: past, changes });
    assert.equal(started.result?.isError, false, text(started));
    run = /Run (run-\S+)/.exec(text(started))?.[1] ?? "";
    assert.match(run, /^run-/);
    const plan = {
      pastRunId: past,
      changes: [
        { summary: "Skip the page reads; go straight to Add a place", detail: changes[0]!.detail, steps: [2, 3, 4] },
        { summary: "Name the list once", detail: changes[1]!.detail, steps: [5] },
      ],
    };
    assert.deepEqual(mcp.library.readRun(run).plan, plan, "the summary is one line; the step numbers are sorted, each once");
    const read = JSON.parse(text(await mcp.call("get_run", { run_id: run }))) as { plan?: unknown };
    assert.deepEqual(read.plan, plan);
  } finally {
    if (run) await mcp.call("agent_browser", { command: "close", run_id: run }).catch(() => undefined);
    await mcp.stop();
    await new Promise<void>((resolve) => page.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
});
