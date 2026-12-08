import { LIST_TARGETS } from "../support/fake-agent-browser";
import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { McpClient } from "../support/mcp-client";
import type { LibraryIdentity } from "../../src/home";
import { frameRpc } from "../../src/mcp/frame";
import { pinTestBrowser } from "../../src/launch";
import { TOOL_NAMES, TOOLS } from "../../src/mcp/server";
import { createMcpVersionCheck, McpVersionError } from "../../src/mcp/version";
import { UI_EXTENSION, VIEWER_MIME, VIEWER_URI } from "../../src/mcp/viewer";
import { VIEWER_TOOLS } from "../../src/mcp/viewer-tools";
import type { BrowserToolCard } from "../../src/mcp/tool-card";
import { Library } from "../../src/v1/store";
import { scaledMs } from "../runtime";

interface HistoryPayload {
  library: LibraryIdentity;
  runs: { id: string }[];
}

const names = ["get_run", "list_runs", "start_task", "agent_browser", "finish_task"];
const retired = ["live_session_start", "live_snapshot", "live_click", "live_type", "live_key", "live_select", "live_scroll", "live_navigate", "live_read", "live_screenshot", "live_tabs", "live_switch_tab", "live_stop"];
/** A workflow file a Library kept from before replay was removed. Bao no longer reads it. */
function oldWorkflow(home: string, id = "saved"): string {
  const file = path.join(home, "workflows", `${id}.json`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ schema: "bao.workflow/v4", id, name: "Saved workflow", createdAt: 1, startUrl: "https://example.test/", inputs: [], steps: [] }));
  return file;
}

async function fixture(run: (client: McpClient, library: Library) => Promise<void>): Promise<void> {
  const home = mkdtempSync(path.join(tmpdir(), "bao-mcp-test-"));
  const sourceRoot = path.join(home, "chrome-source");
  mkdirSync(path.join(sourceRoot, "Default"), { recursive: true });
  writeFileSync(path.join(sourceRoot, "Local State"), JSON.stringify({ profile: { info_cache: { Default: { name: "Fixture" } } } }));
  const client = McpClient.start({ ...process.env, HOME: home, BAO_HOME: home, BAO_AGENT_BROWSER_PROFILE_ROOT: sourceRoot });
  try { await run(client, new Library(home)); }
  finally { await client.close(); rmSync(home, { recursive: true, force: true }); }
}

test("MCP advertises only run and pass-through tools, even with an old saved workflow in the Library", async () => {
  await fixture(async (client, library) => {
    assert.deepEqual(await client.handshake(), names);
    oldWorkflow(library.root);
    assert.deepEqual((await client.request("tools/list", {})).tools?.map((tool) => tool.name), names);
  });
});

test("retired tools fail without contacting an app or starting Chrome", async () => {
  await fixture(async (client, library) => {
    await client.handshake();
    for (const name of retired) {
      const result = await client.call(name, {});
      assert.equal(result.isError, true, name);
      assert.equal(result.text, "unknown tool", name);
    }
    assert.deepEqual(library.listRuns(), []);
  });
});

test("closing stdin completes a queued catalog request with newline replies to header framing", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "bao-mcp-framing-"));
  const child = spawn(process.execPath, [path.resolve(__dirname, "../../src/app/cli.js"), "mcp"], {
    env: { ...process.env, HOME: home, BAO_HOME: home },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let output = "";
  let errors = "";
  child.stdout.on("data", (bytes: Buffer) => { output += bytes.toString(); });
  child.stderr.on("data", (bytes: Buffer) => { errors += bytes.toString(); });
  try {
    const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
    child.stdin.end(frameRpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "headers"));
    assert.equal(await exited, 0, errors);
    const reply = JSON.parse(output.trim()) as { result: { tools: { name: string }[] } };
    assert.deepEqual(reply.result.tools.map((tool) => tool.name), names);
  } finally { child.kill(); rmSync(home, { recursive: true, force: true }); }
});

const cli = path.resolve(__dirname, "../../src/app/cli.js");

/** What Claude Code and Codex hand the model for a tool result: structuredContent when the result has it, else the text blocks. */
function modelReads(result: { structuredContent?: unknown; content?: { text?: string }[] }): string {
  return result.structuredContent ? JSON.stringify(result.structuredContent) : (result.content ?? []).map((block) => block.text ?? "").join("\n");
}

function frame(msg: unknown): Buffer {
  return Buffer.from(frameRpc(msg, "json"));
}

interface Reply {
  id?: number;
  error?: { code: number; message: string };
  result?: {
    capabilities?: Record<string, unknown>;
    resources?: { uri: string; mimeType: string }[];
    contents?: { uri: string; mimeType: string; text: string; _meta?: unknown }[];
    structuredContent?: unknown;
    _meta?: { baoToolCard?: BrowserToolCard; baoViewer?: { run?: { id: string; name?: string }; live?: boolean; runs?: { id: string }[] }; baoPictures?: { pictures: unknown[] }; baoThumbnails?: { runId: string; thumbnails: unknown[] } };
    tools?: { name: string; description?: string; inputSchema?: unknown; outputSchema?: { required: string[]; properties: Record<string, unknown> }; _meta?: { ui?: { resourceUri?: string; visibility?: string[] } } }[];
    instructions?: string;
    serverInfo?: { name?: string };
    content?: { text?: string }[];
    isError?: boolean;
  };
}

interface Mcp {
  home: string;
  child: ChildProcessWithoutNullStreams;
  request(method: string, params?: unknown, timeoutMs?: number): Promise<Reply>;
  tool(name: string, args?: Record<string, unknown>): Promise<{ text: string; isError: boolean }>;
}

// The child gets its own HOME, so it never reads or writes the person's library.
function startMcp(prefix: string, cmd = "mcp", setup?: (user: string, home: string) => void, automatic = false, bootstrap?: string): Mcp {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  const user = path.join(root, "user");
  const home = automatic
    ? path.join(user, ...(process.platform === "darwin" ? ["Library", "Application Support", "bao"] : [".local", "share", "bao"]))
    : path.join(root, "library");
  mkdirSync(user);
  const sourceRoot = path.join(root, "chrome-source");
  mkdirSync(path.join(sourceRoot, "Default"), { recursive: true });
  writeFileSync(path.join(sourceRoot, "Local State"), JSON.stringify({ profile: { info_cache: { Default: { name: "Fixture" } } } }));
  setup?.(user, home);
  const child = spawn(process.execPath, bootstrap ? ["-e", bootstrap] : [cli, cmd], {
    cwd: root,
    env: { ...process.env, HOME: user, BAO_HOME: automatic ? undefined : home, BAO_AGENT_BROWSER_PROFILE_ROOT: sourceRoot },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const messages: Reply[] = [];
  let buf = "";
  child.stdout.on("data", (chunk: Buffer) => {
    buf += chunk.toString("utf8");
    let nl = buf.indexOf("\n");
    while (nl >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line.startsWith("{")) messages.push(JSON.parse(line) as Reply);
      nl = buf.indexOf("\n");
    }
  });
  let nextId = 1;
  const request = async (method: string, params?: unknown, timeoutMs = 5000): Promise<Reply> => {
    const id = nextId++;
    child.stdin.write(frame({ jsonrpc: "2.0", id, method, params }));
    const start = Date.now();
    while (Date.now() - start < scaledMs(timeoutMs)) {
      const hit = messages.find((msg) => msg.id === id);
      if (hit) return hit;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`no reply ${id}`);
  };
  const tool = async (name: string, args: Record<string, unknown> = {}) => {
    const reply = await request("tools/call", { name, arguments: args });
    return { text: reply.result?.content?.[0]?.text || "", isError: reply.result?.isError === true };
  };
  child.once("exit", () => rmSync(root, { recursive: true, force: true }));
  return { home, child, request, tool };
}

async function initialize(mcp: Mcp): Promise<Reply> {
  const reply = await mcp.request("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "scripted", version: "0" } });
  mcp.child.stdin.write(frame({ jsonrpc: "2.0", method: "notifications/initialized" }));
  return reply;
}

function receiptPayload(home: string, reply: Reply): Record<string, unknown> {
  const { library, ...outcome } = JSON.parse(reply.result?.content?.[0]?.text || "null") as Record<string, unknown>;
  assert.deepEqual(library, { active: { path: home }, inactive: [] });
  return outcome;
}

// Claude Code, which Claude Desktop runs, cuts the server instructions and each tool description at 4096 characters
// (CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH) and sends inputSchema whole.
const HOST_TEXT_CAP = 4096;

function fieldDescriptions(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(fieldDescriptions);
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, inner]) => key === "description" && typeof inner === "string" ? [inner] : fieldDescriptions(inner));
}

test("the instructions and every tool description fit Claude's 4096-character cap, with and without MCP Apps", async () => {
  for (const capabilities of [{}, { extensions: { [UI_EXTENSION]: { mimeTypes: [VIEWER_MIME] } } }]) {
    const mcp = startMcp("bao-mcp-cap-");
    try {
      const first = await mcp.request("initialize", { protocolVersion: "2024-11-05", capabilities, clientInfo: { name: "scripted", version: "0" } });
      const instructions = first.result?.instructions ?? "";
      assert.ok(instructions.length > 0 && instructions.length <= HOST_TEXT_CAP, `instructions are ${instructions.length} characters`);
      const tools = (await mcp.request("tools/list")).result?.tools ?? [];
      assert.ok(tools.length > 0);
      for (const tool of tools) {
        const length = tool.description?.length ?? 0;
        assert.ok(length > 0 && length <= HOST_TEXT_CAP, `${tool.name} description is ${length} characters`);
      }
    } finally { mcp.child.kill(); }
  }
});

test("non-UI clients retain the catalog and identify their active Library, including unsupported UI MIME types", async () => {
  const legacy = startMcp("bao-mcp-no-ui-");
  const unsupported = startMcp("bao-mcp-unsupported-ui-");
  try {
    const first = await initialize(legacy);
    const other = await unsupported.request("initialize", { capabilities: { extensions: { [UI_EXTENSION]: { mimeTypes: ["text/plain"] } } } });
    assert.deepEqual(first.result?.capabilities, { tools: { listChanged: true } });
    assert.deepEqual(other.result?.capabilities, first.result?.capabilities);
    const advertised = (await legacy.request("tools/list")).result?.tools;
    assert.deepEqual(advertised, TOOLS);
    assert.deepEqual((await unsupported.request("tools/list")).result?.tools, TOOLS);
    // Each piece of guidance reaches the model whole: in the instructions, a tool description, or an inputSchema
    // field description, which Claude sends uncut.
    const reached = [first.result?.instructions ?? "", ...(advertised ?? []).flatMap((tool) => [tool.description ?? "", ...fieldDescriptions(tool.inputSchema)])]
      .filter((text) => text.length <= HOST_TEXT_CAP).join("\n");
    assert.match(reached, /For browser=copy, open loads in Bao's own tab[^.]*; switch to a signed-in restored tab with tab <id> only when the task needs that tab/);
    assert.match(reached, /When the owner wants work done on a page he has open, open that page's URL in your task tab \(it shares his sign-ins\)/);
    assert.match(reached, /native daemon restart returns to the task tab but loses refs; take a fresh snapshot/);
    assert.match(reached, /If Bao's task tab was closed[^.]*, start a new session with open and an explicit browser/);
    assert.match(reached, /browser=current (only on the first open to drive|drives) the owner's own running Chrome over remote debugging/);
    assert.match(reached, /Bao's Device Control and Data Access grant/);
    assert.match(reached, /with profile on the first open/);
    assert.match(reached, /exact calls to fall back to browser=current on the same Chrome profile/);
    assert.match(reached, /browser=bao session stops at a sign-in or check[^.]+Bao first moves the session by itself to the owner's running Chrome over remote debugging on the same Chrome profile/);
    assert.match(reached, /Do not ask the owner to [^.]+before Bao has tried Running Chrome\./);
    assert.match(reached, /No browser choice needs a running Bao app/);
    assert.match(reached, /command=wait_for_owner args=\[\\?"60000\\?"\]/);
    assert.match(reached, /call finish_task with outcome=passed or failed/);
    assert.match(reached, /command=batch args=\[/);
    assert.match(reached, /command=upload args=\[/);
    assert.match(reached, /command=download args=\[/);
    assert.doesNotMatch(reached, /extension|Default when unset/);
    assert.match(first.result?.instructions || "", /Use Bao's tools to find and read runs, not filesystem browsing/);
    assert.match(first.result?.instructions || "", /Bao does not use or search those roots/);
    for (const client of [legacy, unsupported]) {
      const run = { id: "run-capture", workflowId: "agent-browser", kind: "capture" as const, at: 1_700_000_000_000, steps: [], status: "passed", task: "Download October receipt" };
      new Library(client.home).saveRun(run);
      const history = await client.request("tools/call", { name: "list_runs", arguments: {} });
      assert.equal(history.result?.isError, false);
      assert.equal(history.result?._meta, undefined);
      const data = JSON.parse(history.result?.content?.[0]?.text || "null") as HistoryPayload;
      assert.deepEqual(data.library, { active: { path: client.home }, inactive: [] });
      assert.equal(data.runs.length, 1);
      assert.deepEqual(data.runs[0], { id: run.id, workflowId: run.workflowId, name: "Download October receipt", status: "passed", at: run.at, kind: "capture", stepCount: 0, hosts: [] });
      const receipt = await client.request("tools/call", { name: "get_run", arguments: { run_id: data.runs[0].id } });
      assert.equal(receipt.result?.isError, false);
      assert.equal(receiptPayload(client.home, receipt).run_id, run.id);
      for (const name of ["inspect_run", "open_step_thumbnails"]) assert.equal((await client.tool(name)).text, "unknown tool");
    }
    assert.deepEqual(await legacy.tool("agent_browser", { command: "snapshot" }), { text: "start agent-browser with open before sending commands", isError: true });
    assert.equal((await legacy.request("resources/list")).error?.code, -32601);
    assert.equal((await legacy.request("resources/read", { uri: VIEWER_URI })).error?.code, -32601);
  } finally { legacy.child.kill(); unsupported.child.kill(); }
});

test("catalog errors identify the active Library and unsearched legacy data for every client", async () => {
  const updatedAt = new Date("2026-10-28T12:00:00.000Z");
  let inactivePath = "";
  const mcp = startMcp("bao-mcp-error-identity-", "mcp", (user, home) => {
    oldWorkflow(home);
    inactivePath = path.join(path.dirname(user), ".bao-mcp");
    const old = oldWorkflow(inactivePath, "inactive-only");
    inactivePath = realpathSync(inactivePath);
    utimesSync(old, updatedAt, updatedAt);
  }, true);
  try {
    for (const capabilities of [{}, { extensions: { [UI_EXTENSION]: { mimeTypes: [VIEWER_MIME] } } }]) {
      await mcp.request("initialize", { capabilities });
      for (const [name, args, message] of [
        ["get_run", { run_id: "missing" }, "run not found"],
        ["list_runs", { offset: -1 }, "Invalid viewer page"],
      ] as const) {
        const result = await mcp.tool(name, args);
        assert.equal(result.isError, true, name);
        const expectedMessage = name === "list_runs" && "extensions" in capabilities
          ? "Bao viewer data unavailable: invalid request, missing, linked, or oversized record. Open Bao desktop for local details."
          : message;
        assert.deepEqual(JSON.parse(result.text), { error: expectedMessage, library: {
          active: { path: process.platform === "darwin" ? "~/Library/Application Support/bao" : "~/.local/share/bao" },
          inactive: [{ path: inactivePath, state: "not_used_or_searched", contents: { workflows: 1 }, lastUpdated: updatedAt.toISOString() }],
        } }, name);
      }
    }
  } finally { mcp.child.kill(); }
});

test("get_run attaches a bounded exact-run view for a capture larger than two MiB", async () => {
  const mcp = startMcp("bao-mcp-large-capture-");
  try {
    await mcp.request("initialize", { capabilities: { extensions: { [UI_EXTENSION]: { mimeTypes: [VIEWER_MIME] } } } });
    new Library(mcp.home).saveRun({
      id: "run-large-capture", kind: "capture", workflowId: "agent-browser", status: "recording", at: Date.now(),
      steps: [{ id: "command-1", status: "passed", native: { command: "snapshot", results: [{ stdout: "large snapshot content ".repeat(150000), stderr: "", exitCode: 0 }] } }],
    });
    const reply = await mcp.request("tools/call", { name: "get_run", arguments: { run_id: "run-large-capture" } });
    assert.equal(reply.result?.isError, false);
    assert.equal(reply.result?._meta?.baoViewer?.run?.id, "run-large-capture");
    const receipt = JSON.parse(reply.result!.content![0]!.text!) as { outcome: string; status: string; link?: string };
    assert.equal(receipt.outcome, "recording");
    assert.equal(receipt.status, "recording");
    assert.equal(receipt.link, "bao://receipt/run-large-capture");
    assert.ok(JSON.stringify(reply).length < 10000);
  } finally { mcp.child.kill(); }
});

test("UI clients negotiate one bundled resource, read history/receipt, and keep images out of model results", async () => {
  const mcp = startMcp("bao-mcp-ui-");
  const legacy = startMcp("bao-mcp-ui-compare-");
  try {
    const init = await mcp.request("initialize", { capabilities: { extensions: { [UI_EXTENSION]: { mimeTypes: [VIEWER_MIME] } } } });
    await initialize(legacy);
    assert.deepEqual(init.result?.capabilities, { tools: { listChanged: true }, resources: {}, extensions: { [UI_EXTENSION]: { mimeTypes: [VIEWER_MIME] } } });
    const tools = (await mcp.request("tools/list")).result?.tools || [];
    assert.deepEqual(tools.map((tool) => tool.name), [...TOOL_NAMES, ...VIEWER_TOOLS.map((tool) => tool.name)]);
    for (const name of TOOL_NAMES) assert.deepEqual(tools.find((tool) => tool.name === name)?._meta?.ui?.visibility, name === "list_runs" ? ["model", "app"] : ["model"]);
    assert.equal(tools.find((tool) => tool.name === "list_runs")?._meta?.ui?.resourceUri, VIEWER_URI);
    assert.deepEqual(tools.find((tool) => tool.name === "open_browser_picture")?._meta?.ui?.visibility, ["app"]);
    assert.deepEqual(tools.find((tool) => tool.name === "open_step_thumbnails")?._meta?.ui?.visibility, ["app"]);
    assert.equal(tools.find((tool) => tool.name === "start_task")?._meta?.ui?.resourceUri, VIEWER_URI, "start_task owns the run's one card");
    assert.equal(tools.find((tool) => tool.name === "agent_browser")?._meta?.ui?.resourceUri, undefined, "agent_browser calls draw no card");
    assert.equal(tools.find((tool) => tool.name === "finish_task")?._meta?.ui?.resourceUri, VIEWER_URI);
    assert.deepEqual(tools.find((tool) => tool.name === "open_browser_card")?._meta?.ui?.visibility, ["app"]);
    for (const name of ["agent_browser", "start_task"]) assert.equal(tools.find((tool) => tool.name === name)?.outputSchema, undefined, `${name} declares no structured result for Claude Code to read in place of its text`);
    const browserError = await mcp.request("tools/call", { name: "agent_browser", arguments: { command: "snapshot" } });
    assert.equal(browserError.result?.isError, false);
    assert.equal(browserError.result?.structuredContent, undefined);
    assert.equal(browserError.result?._meta?.baoToolCard?.picture.kind, "unavailable");
    assert.deepEqual(JSON.parse(browserError.result!.content!.at(-1)!.text!), { run_id: null, step_id: null, status: "failed" });
    assert.notEqual(browserError.result?.content?.[0]?.text, "start agent-browser with open before sending commands");
    assert.equal(browserError.result?.content?.[1]?.text, "start agent-browser with open before sending commands");
    const invalidCommand = await mcp.request("tools/call", { name: "agent_browser", arguments: { command: "retired" } });
    assert.equal(invalidCommand.result?.isError, false);
    assert.deepEqual(JSON.parse(invalidCommand.result!.content!.at(-1)!.text!), { run_id: null, step_id: null, status: "failed" });
    assert.equal(invalidCommand.result?.content?.[1]?.text, "unknown agent-browser command");
    const resources = await mcp.request("resources/list");
    assert.equal(resources.result?.resources?.length, 1);
    assert.equal(resources.result?.resources?.[0]?.uri, VIEWER_URI);
    const resource = await mcp.request("resources/read", { uri: VIEWER_URI });
    assert.equal(resource.result?.contents?.[0]?.mimeType, VIEWER_MIME);
    assert.match(resource.result?.contents?.[0]?.text || "", /^<!doctype html>/);
    assert.equal((await mcp.request("resources/read", { uri: "file:///etc/passwd" })).error?.code, -32002);
    const run = { id: "run-ui", workflowId: "wf-shelf", at: 1, steps: [], status: "passed" };
    for (const home of [mcp.home, legacy.home]) new Library(home).saveRun(run);
    const history = await mcp.request("tools/call", { name: "list_runs", arguments: {} });
    assert.equal(history.result?._meta?.baoViewer?.runs?.[0]?.id, run.id);
    assert.match(history.result?.content?.[0]?.text || "", /run-ui/);
    assert.deepEqual((JSON.parse(history.result?.content?.[0]?.text || "null") as HistoryPayload).library, { active: { path: mcp.home }, inactive: [] });
    const receipt = await mcp.request("tools/call", { name: "get_run", arguments: { run_id: run.id } });
    const plainReceipt = await legacy.request("tools/call", { name: "get_run", arguments: { run_id: run.id } });
    assert.deepEqual(receiptPayload(mcp.home, receipt), receiptPayload(legacy.home, plainReceipt));
    const detail = await mcp.request("tools/call", { name: "inspect_run", arguments: { run_id: run.id } });
    assert.equal(detail.result?._meta?.baoViewer?.run?.id, run.id);
    assert.equal(detail.result?._meta?.baoPictures, undefined);
    const thumbnails = await mcp.request("tools/call", { name: "open_step_thumbnails", arguments: { run_id: run.id, step_ids: [] } });
    assert.deepEqual(thumbnails.result?._meta?.baoThumbnails, { runId: run.id, thumbnails: [] });
    const invalid = await mcp.request("tools/call", { name: "inspect_run", arguments: { run_id: "../outside" } });
    assert.equal(invalid.result?.isError, true);
    assert.doesNotMatch(invalid.result?.content?.[0]?.text || "", new RegExp(mcp.home));
    const startedAt = 1_700_000_000_000;
    for (const reason of ["ZXQLEFTZXQRIGHT.txt", "open /Users/owner/private/report.csv"]) {
      for (const home of [mcp.home, legacy.home]) {
        new Library(home).saveRun({ ...run, at: startedAt + 1000, status: "failed", steps: [{ id: "preview", status: "failed", startedAt, reason }], envelope: { status: "failed", step: "preview", reason, ask: reason } });
      }
      const projected = await mcp.request("tools/call", { name: "get_run", arguments: { run_id: run.id } });
      const plain = await legacy.request("tools/call", { name: "get_run", arguments: { run_id: run.id } });
      assert.deepEqual(receiptPayload(mcp.home, projected), receiptPayload(legacy.home, plain));
      assert.ok(projected.result?.content?.[0]?.text?.includes(reason));
      const metadata = projected.result?._meta?.baoViewer as { reason?: string; handoff?: { ask?: string }; steps: { reason?: string; picturesAllowed: boolean }[] };
      assert.ok(metadata);
      assert.equal(metadata.reason, reason);
      assert.equal(metadata.steps[0]?.reason, reason);
      assert.equal(metadata.steps[0]?.picturesAllowed, true);
      assert.equal(metadata.handoff?.ask, reason);
      const inspected = await mcp.request("tools/call", { name: "inspect_run", arguments: { run_id: run.id } });
      assert.deepEqual(inspected.result?._meta?.baoViewer, metadata);
      assert.deepEqual(JSON.parse(inspected.result?.content?.[0]?.text || "null"), metadata);
    }
  } finally { mcp.child.kill(); legacy.child.kill(); }
});

test("MCP version checks wait for stable replacement entries before reporting updates", async (t) => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const home = mkdtempSync(path.join(tmpdir(), "bao-mcp-version-"));
  const entry = path.join(home, "server.js");
  writeFileSync(entry, "original");
  const check = createMcpVersionCheck(entry);
  try {
    await check();
    const loaded = statSync(entry);
    renameSync(entry, `${entry}.old`);
    await check();
    writeFileSync(entry, "original");
    utimesSync(entry, loaded.atime, loaded.mtime);
    await check();
    await check();
    now = 1999;
    await check();
    now = 2000;
    await assert.rejects(check, (error: unknown) => error instanceof McpVersionError && /Bao was updated/.test(error.message));
    const rebuilt = createMcpVersionCheck(entry);
    utimesSync(entry, loaded.atime, new Date(loaded.mtimeMs + 1000));
    await rebuilt();
    now = 4000;
    await assert.rejects(rebuilt, (error: unknown) => error instanceof McpVersionError);
    rmSync(entry);
    await check();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("changing, missing, or restored entries reset the replacement wait", async (t) => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const home = mkdtempSync(path.join(tmpdir(), "bao-mcp-stable-"));
  const entry = path.join(home, "server.js");
  writeFileSync(entry, "loaded");
  const check = createMcpVersionCheck(entry);
  try {
    renameSync(entry, `${entry}.loaded`);
    writeFileSync(entry, "first replacement");
    await check();
    now = 2000;
    writeFileSync(entry, "second replacement still being copied");
    await check();
    now = 4000;
    rmSync(entry);
    await check();
    writeFileSync(entry, "complete replacement");
    await check();
    now = 6000;
    renameSync(entry, `${entry}.replacement`);
    renameSync(`${entry}.loaded`, entry);
    await check();
    renameSync(entry, `${entry}.loaded`);
    renameSync(`${entry}.replacement`, entry);
    await check();
    now = 7999;
    await check();
    now = 8000;
    await assert.rejects(check, /Bao was updated/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("update polling preserves a long in-flight call and an idle browser session", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "bao-mcp-inflight-"));
  const entry = path.join(root, "server.js");
  const started = path.join(root, "started");
  writeFileSync(entry, "loaded");
  const bootstrap = `
    const versions = require(${JSON.stringify(path.resolve(__dirname, "../../src/mcp/version.js"))});
    const createCheck = versions.createMcpVersionCheck;
    versions.createMcpVersionCheck = () => createCheck(${JSON.stringify(entry)});
    const proxy = require(${JSON.stringify(path.resolve(__dirname, "../../src/engines/agent-browser-proxy.js"))}).AgentBrowserProxy.prototype;
    const abort = new AbortController();
    const disconnect = proxy.disconnect;
    let active = false;
    proxy.hasSession = () => active;
    proxy.disconnect = function () { abort.abort(); disconnect.call(this); };
    proxy.execute = async function (command) {
      if (command === "close") {
        active = false;
        return { ok: true, reply: { results: [{ stdout: "closed", stderr: "", exitCode: 0 }], pick: [], current: false } };
      }
      require("node:fs").writeFileSync(${JSON.stringify(started)}, "started");
      const aborted = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), 6000);
        abort.signal.addEventListener("abort", () => {
          clearTimeout(timer);
          resolve(true);
        }, { once: true });
      });
      if (aborted) return { ok: false, reply: { results: [], pick: [], current: false }, cause: new Error("browser operation was aborted") };
      active = true;
      return { ok: true, reply: { results: [{ stdout: "finished", stderr: "", exitCode: 0 }], pick: [], current: false } };
    };
    require(${JSON.stringify(path.resolve(__dirname, "../../src/mcp/server.js"))}).mcpMain();
  `;
  const mcp = startMcp("bao-mcp-inflight-home-", "mcp", undefined, false, bootstrap);
  try {
    await initialize(mcp);
    const reply = mcp.request("tools/call", { name: "agent_browser", arguments: { command: "open", args: ["https://example.test/"] } }, 12_000);
    const deadline = Date.now() + scaledMs(5000);
    while (!existsSync(started) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(existsSync(started), "browser operation started");
    writeFileSync(entry, "replacement installed");
    const result = await reply;
    assert.equal(result.error, undefined);
    assert.equal(result.result?.isError, false);
    assert.deepEqual(result.result?.content, [{ type: "text", text: "Went to https://example.test/." }, { type: "text", text: "finished" }]);
    await new Promise((resolve) => setTimeout(resolve, 4500));
    assert.equal(mcp.child.exitCode, null, "idle browser session prevents poll shutdown");
    const close = await mcp.tool("agent_browser", { command: "close", args: [] });
    assert.equal(close.isError, false);
    assert.equal(close.text, "Closed the Bao browser window.");
  } finally {
    if (mcp.child.exitCode === null && mcp.child.signalCode === null) {
      const exited = once(mcp.child, "exit");
      mcp.child.kill();
      await exited;
    }
    rmSync(root, { recursive: true, force: true });
  }
});

test("a bad browser value returns only that error and leaves the open session alone", { timeout: scaledMs(120_000) }, async () => {
  const page = createServer((_req, res) => {
    res.setHeader("content-type", "text/html");
    res.end("<!doctype html><h1 id=marker>CHAT_A_MARKER</h1>");
  });
  await new Promise<void>((resolve) => page.listen(0, "127.0.0.1", resolve));
  const address = page.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/a`;
  pinTestBrowser();
  const headed = process.env.BAO_HEADED;
  const nativeEnv = process.env.BAO_AGENT_BROWSER;
  process.env.BAO_HEADED = "0";
  const native = path.join(tmpdir(), `bao-bad-browser-native-${process.pid}`);
  writeFileSync(native, `#!${process.execPath}
${LIST_TARGETS}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--json')) {
  const endpoint = new URL(args[args.indexOf('--cdp') + 1]);
  listTargets(endpoint.href).then((tabs) => {
    process.stdout.write(JSON.stringify({ data: { tabs: tabs.filter((tab) => tab.type === 'page').map((tab) => ({ active: true, targetId: tab.id })) } }));
  }).catch((error) => {
    console.error(error && error.message ? error.message : String(error));
    process.exitCode = 1;
  });
} else if (args.includes('snapshot')) process.stdout.write('- heading CHAT_A_MARKER [level=1, ref=e1]');
else process.stdout.write('native success');
`, { mode: 0o700 });
  process.env.BAO_AGENT_BROWSER = native;
  const mcp = startMcp("bao-mcp-bad-browser-");
  const ui = startMcp("bao-mcp-bad-browser-ui-");
  let run = "";
  let uiRun = "";
  try {
    await initialize(mcp);
    await ui.request("initialize", { protocolVersion: "2024-11-05", capabilities: { extensions: { [UI_EXTENSION]: { mimeTypes: [VIEWER_MIME] } } }, clientInfo: { name: "scripted", version: "0" } });
    ui.child.stdin.write(frame({ jsonrpc: "2.0", method: "notifications/initialized" }));
    const opened = await mcp.request("tools/call", { name: "agent_browser", arguments: { command: "open", args: [url], browser: "copy" } }, 60_000);
    const openText = (opened.result?.content ?? []).map((block) => block.text ?? "").join("\n");
    assert.equal(opened.result?.isError, false, openText);
    run = openText.match(/Run (run-\S+)/)?.[1] ?? "";
    assert.match(run, /^run-/);
    const shot = await mcp.request("tools/call", { name: "agent_browser", arguments: { command: "snapshot", args: ["-s", "#marker"], run_id: run } }, 30_000);
    const shotText = (shot.result?.content ?? []).map((block) => block.text ?? "").join("\n");
    assert.equal(shot.result?.isError, false, shotText);
    assert.match(shotText, /CHAT_A_MARKER/);
    const uiOpen = await ui.request("tools/call", { name: "start_task", arguments: { url, browser: "copy", task: "Read the marker" } }, 60_000);
    assert.equal(uiOpen.result?.isError, false);
    const runKey = uiOpen.result!.content!.map((block) => block.text ?? "").find((text) => text.includes('"card"'));
    uiRun = (JSON.parse(runKey ?? "null") as { run_id?: string } | null)?.run_id ?? "";
    assert.match(uiRun, /^run-/);
    assert.deepEqual(JSON.parse(runKey ?? "null"), { run_id: uiRun, card: "run" }, "a host that drops _meta reads the run card's run from content");
    assert.match(modelReads(uiOpen.result!), /Went to/, "Claude Code reads start_task's sentence");
    assert.equal(uiOpen.result?._meta?.baoViewer?.run?.id, uiRun);
    assert.equal(uiOpen.result?._meta?.baoViewer?.run?.name, "Read the marker");
    assert.equal(uiOpen.result?._meta?.baoViewer?.live, true, "the card follows the run while it records");
    assert.equal(uiOpen.result?._meta?.baoToolCard, undefined, "start_task draws the run card, not the open step's card");
    const bad = await mcp.request("tools/call", { name: "agent_browser", arguments: { command: "open", args: [url], browser: "chrome" } });
    const badText = (bad.result?.content ?? []).map((block) => block.text ?? "").join("\n");
    assert.equal(bad.result?.isError, true);
    assert.equal(bad.result?.content?.length, 1);
    assert.equal(badText, "Choose browser=current (default), browser=bao, or browser=copy.");
    assert.equal(bad.result?.structuredContent, undefined);
    const uiBad = await ui.request("tools/call", { name: "agent_browser", arguments: { command: "open", args: [url], browser: "chrome" } });
    const uiBadText = (uiBad.result?.content ?? []).map((block) => block.text ?? "").join("\n");
    assert.equal(uiBad.result?.isError, true);
    assert.equal(uiBadText, "Choose browser=current (default), browser=bao, or browser=copy.");
    assert.equal(uiBad.result?.structuredContent, undefined);
    assert.equal(uiBad.result?.content?.length, 1);
    const again = await mcp.request("tools/call", { name: "agent_browser", arguments: { command: "snapshot", args: ["-s", "#marker"], run_id: run } }, 30_000);
    const againText = (again.result?.content ?? []).map((block) => block.text ?? "").join("\n");
    assert.equal(again.result?.isError, false, againText);
    assert.match(againText, /CHAT_A_MARKER/);
    assert.match(againText, new RegExp(run));
    const uiAgain = await ui.request("tools/call", { name: "agent_browser", arguments: { command: "snapshot", args: ["-s", "#marker"], run_id: uiRun } }, 30_000);
    assert.equal(uiAgain.result?.isError, false);
    assert.match(modelReads(uiAgain.result!), /CHAT_A_MARKER/, "Claude Code in third-party Claude Desktop reads the snapshot text");
    assert.match(modelReads(uiAgain.result!), new RegExp(uiRun));
  } finally {
    if (headed === undefined) delete process.env.BAO_HEADED;
    else process.env.BAO_HEADED = headed;
    if (nativeEnv === undefined) delete process.env.BAO_AGENT_BROWSER;
    else process.env.BAO_AGENT_BROWSER = nativeEnv;
    rmSync(native, { force: true });
    if (run) await mcp.request("tools/call", { name: "agent_browser", arguments: { command: "close", run_id: run } }, 20_000).catch(() => undefined);
    if (uiRun) await ui.request("tools/call", { name: "agent_browser", arguments: { command: "close", run_id: uiRun } }, 20_000).catch(() => undefined);
    for (const child of [mcp, ui]) {
      if (child.child.exitCode === null && child.child.signalCode === null) {
        const exited = once(child.child, "exit");
        child.child.kill();
        await exited;
      }
    }
    await new Promise<void>((resolve) => page.close(() => resolve()));
  }
});
