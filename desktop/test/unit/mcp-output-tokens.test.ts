import { LIST_TARGETS } from "../support/fake-agent-browser";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { countTokens } from "gpt-tokenizer/encoding/o200k_base";
import { frameRpc } from "../../src/mcp/frame";
import { pinTestBrowser } from "../../src/launch";
import { UI_EXTENSION, VIEWER_MIME } from "../../src/mcp/viewer";
import { Library } from "../../src/v1/store";
import { scaledMs } from "../runtime";

type Block = { type: string; text?: string };
interface Reply { id?: number; result?: { content?: Block[]; isError?: boolean; structuredContent?: { run_id?: string } } }

/** The yardstick docs/bao.md names: o200k_base, with a special token's spelling counted as plain text. */
const tokens = (blocks: readonly Block[]) => blocks.reduce((sum, block) =>
  sum + (block.type === "text" && block.text ? countTokens(block.text, { allowedSpecial: new Set(), disallowedSpecial: new Set() }) : 0), 0);

const NATIVE = `#!${process.execPath}
${LIST_TARGETS}
const args = process.argv.slice(2);
if (args.includes('--json')) {
  listTargets(new URL(args[args.indexOf('--cdp') + 1]).href).then((tabs) => {
    process.stdout.write(JSON.stringify({ data: { tabs: tabs.filter((tab) => tab.type === 'page').map((tab) => ({ active: true, targetId: tab.id })) } }));
  }).catch((error) => { console.error(String(error && error.message || error)); process.exitCode = 1; });
} else if (args.includes('snapshot')) process.stdout.write('- heading "Lungi <|endoftext|> menu" [level=1, ref=e1]\\n- button "Add note" [ref=e2]');
else if (args.includes('get')) process.stdout.write('Places fixture');
else process.stdout.write('native success');
`;

function startMcp(root: string, name: string, native: string) {
  const home = path.join(root, name);
  const sourceRoot = path.join(root, `${name}-chrome`);
  mkdirSync(path.join(sourceRoot, "Default"), { recursive: true });
  writeFileSync(path.join(sourceRoot, "Local State"), JSON.stringify({ profile: { info_cache: { Default: { name: "Fixture" } } } }));
  const child = spawn(process.execPath, [path.resolve(__dirname, "../../src/app/cli.js"), "mcp"], {
    env: { ...process.env, HOME: root, BAO_HOME: home, BAO_AGENT_BROWSER_PROFILE_ROOT: sourceRoot, BAO_AGENT_BROWSER: native, BAO_HEADED: "0" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const replies = new Map<number, Reply>();
  let buffer = "";
  child.stdout.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line.startsWith("{")) {
        const reply = JSON.parse(line) as Reply;
        if (reply.id !== undefined) replies.set(reply.id, reply);
      }
    }
  });
  let next = 1;
  const request = async (method: string, params?: unknown): Promise<Reply> => {
    const id = next++;
    child.stdin.write(frameRpc({ jsonrpc: "2.0", id, method, params }, "json"));
    const start = Date.now();
    while (Date.now() - start < scaledMs(60_000)) {
      const reply = replies.get(id);
      if (reply) return reply;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`no reply to ${method}`);
  };
  const call = (tool: string, args: Record<string, unknown>) => request("tools/call", { name: tool, arguments: args });
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, "exit");
    child.kill();
    await exited;
  };
  return { library: new Library(home), request, call, stop };
}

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
  const native = path.join(root, "agent-browser");
  writeFileSync(native, NATIVE, { mode: 0o700 });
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
    uiRun = started.result?.structuredContent?.run_id ?? "";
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
