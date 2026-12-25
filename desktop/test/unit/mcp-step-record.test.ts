import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pinTestBrowser } from "../../src/chrome/launch";
import { fakeNative, startMcp, type Reply } from "../support/scripted-mcp";
import { readPageState, readStepRecord } from "../support/run-files";
import { scaledMs } from "../runtime";

const CONSOLE_READ_MS = 300;

const runOf = (reply: Reply) => /Run (run-\S+)/.exec((reply.result?.content ?? []).map((block) => block.text).join("\n"))?.[1] ?? "";

test("a batch's next command, finish_task, and an agent that leaves all wait for the step being recorded", { timeout: scaledMs(120_000) }, async () => {
  const page = createServer((_req, res) => { res.setHeader("content-type", "text/html"); res.end("<!doctype html><title>List fixture</title><h1>List</h1>"); });
  await new Promise<void>((resolve) => page.listen(0, "127.0.0.1", resolve));
  const address = page.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/`;
  pinTestBrowser();
  const root = mkdtempSync(path.join(tmpdir(), "bao-step-record-"));
  const home = path.join(root, "text");
  const mcp = startMcp(root, "text", fakeNative(root, CONSOLE_READ_MS));
  const pages = async (runId: string, stepId: string) => {
    const step = await readStepRecord(home, runId, stepId);
    const after = await readPageState(home, runId, step.page?.after);
    assert.ok(after, `${stepId} keeps the page after it: ${JSON.stringify(step.page?.after)}`);
    assert.match(JSON.stringify(step.console), /list ready/, `${stepId} keeps its console read`);
    return { step, after, before: await readPageState(home, runId, step.page?.before) };
  };
  try {
    await mcp.request("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "scripted", version: "0" } });
    const first = runOf(await mcp.call("agent_browser", { command: "open", args: [url], browser: "copy" }));
    assert.match(first, /^run-/);
    const batch = await mcp.call("agent_browser", { command: "batch", args: ["snapshot", "get title", "snapshot"], run_id: first });
    assert.equal(batch.result?.isError, false, JSON.stringify(batch));
    const finished = await mcp.call("finish_task", { run_id: first, outcome: "passed", reason: "Read the list." });
    assert.equal(finished.result?.structuredContent?.run_id, first);
    assert.equal(mcp.library.readRun(first).status, "passed");
    const steps = [];
    for (const id of ["command-1", "command-2", "command-3", "command-4"]) steps.push(await pages(first, id));
    for (const [index, next] of steps.entries()) {
      const prior = steps[index - 1];
      if (!prior) continue;
      assert.ok(next.before, `${next.step.id} keeps the page before it`);
      assert.ok(Date.parse(prior.after.capturedAt) <= Date.parse(next.before.capturedAt), `${next.step.id} read its page only after ${prior.step.id} was recorded`);
      assert.ok(Date.parse(prior.after.capturedAt) <= Date.parse(next.step.startedAt), `${next.step.id} started only after ${prior.step.id} was recorded`);
    }

    const second = runOf(await mcp.call("agent_browser", { command: "open", args: [url], browser: "copy" }));
    assert.match(second, /^run-/);
    const read = await mcp.call("agent_browser", { command: "snapshot", args: [], run_id: second });
    assert.equal(read.result?.isError, false, JSON.stringify(read));
    await mcp.leave();
    assert.notEqual(mcp.library.readRun(second).status, "recording");
    await pages(second, "command-2");
  } finally {
    await mcp.stop();
    await new Promise<void>((resolve) => page.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
});
