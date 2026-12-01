import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { countTokens } from "gpt-tokenizer/encoding/o200k_base";
import { pinTestBrowser } from "../../src/launch";
import { UI_EXTENSION, VIEWER_MIME } from "../../src/mcp/viewer";
import type { Library } from "../../src/v1/store";
import { fakeNative, startMcp, type Block } from "../support/scripted-mcp";
import { scaledMs } from "../runtime";

/** The yardstick docs/bao.md names: o200k_base, with a special token's spelling counted as plain text. */
const tokens = (blocks: readonly Block[]) => blocks.reduce((sum, block) =>
  sum + (block.type === "text" && block.text ? countTokens(block.text, { allowedSpecial: new Set(), disallowedSpecial: new Set() }) : 0), 0);

const stepTokens = (library: Library, runId: string) =>
  library.readRun(runId).steps.map((step) => (step as { outputTokens?: number }).outputTokens);

test("each step stores the o200k_base tokens of the text Bao returned for it, and a batch splits its result by command", { timeout: scaledMs(120_000) }, async () => {
  const page = createServer((_req, res) => { res.setHeader("content-type", "text/html"); res.end("<!doctype html><title>Places fixture</title><h1>Lungi</h1>"); });
  await new Promise<void>((resolve) => page.listen(0, "127.0.0.1", resolve));
  const address = page.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/`;
  pinTestBrowser();
  const root = mkdtempSync(path.join(tmpdir(), "bao-output-tokens-"));
  const native = fakeNative(root);
  const text = startMcp(root, "text", native);
  const ui = startMcp(root, "ui", native);
  let textRun = "";
  let uiRun = "";
  try {
    await text.request("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "scripted", version: "0" } });
    const opened = await text.call("agent_browser", { command: "open", args: [url], browser: "copy" });
    assert.equal(opened.result?.isError, false, JSON.stringify(opened));
    textRun = /Run (run-\S+)/.exec((opened.result?.content ?? []).map((block) => block.text).join("\n"))?.[1] ?? "";
    assert.match(textRun, /^run-/);
    const read = await text.call("agent_browser", { command: "snapshot", args: [], run_id: textRun });
    const batch = await text.call("agent_browser", { command: "batch", args: ["snapshot", "get title"], run_id: textRun });
    const batchBlocks = batch.result?.content ?? [];
    const second = batchBlocks.findIndex((block) => block.text?.startsWith("2. "));
    assert.ok(second > 0, JSON.stringify(batchBlocks));
    const firstPart = batchBlocks.slice(batchBlocks.findIndex((block) => block.text?.startsWith("1. ")), second);
    const refused = await text.call("agent_browser", { command: "snapshot", args: [] });
    assert.equal(refused.result?.isError, true, "a call with no run_id is refused and records no step");

    assert.deepEqual(stepTokens(text.library, textRun), [
      tokens(opened.result?.content ?? []),
      tokens(read.result?.content ?? []),
      tokens(firstPart),
      tokens(batchBlocks) - tokens(firstPart),
    ], "each command's part of a batch goes to its step; the lead and run lines go to the batch's last step");
    assert.ok(stepTokens(text.library, textRun).every((count) => typeof count === "number" && count > 0));

    await ui.request("initialize", { protocolVersion: "2024-11-05", capabilities: { extensions: { [UI_EXTENSION]: { mimeTypes: [VIEWER_MIME] } } }, clientInfo: { name: "scripted", version: "0" } });
    const started = await ui.call("start_task", { url, browser: "copy", task: "Read the menu" });
    const runKey = started.result?.content?.map((block) => block.text ?? "").find((text) => text.includes('"card":"run"'));
    uiRun = (JSON.parse(runKey ?? "null") as { run_id?: string } | null)?.run_id ?? "";
    assert.match(uiRun, /^run-/);
    assert.deepEqual(stepTokens(ui.library, uiRun), [tokens(started.result?.content ?? [])], "start_task counts the blocks an MCP Apps host hands the model");
  } finally {
    if (textRun) await text.call("agent_browser", { command: "close", run_id: textRun }).catch(() => undefined);
    if (uiRun) await ui.call("agent_browser", { command: "close", run_id: uiRun }).catch(() => undefined);
    await text.stop();
    await ui.stop();
    await new Promise<void>((resolve) => page.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
});
