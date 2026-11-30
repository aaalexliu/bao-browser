import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { frameRpc } from "../../src/mcp/frame";
import { validateAgentBrowserCommand } from "../../src/engines/agent-browser-proxy";
import { Library } from "../../src/v1/store";
import type { RecordedAgentBrowserCommand } from "../../src/engines/agent-browser-record";
import { scaledMs } from "../runtime";

// The pinned native agent-browser, staged with desktop/packaging/stage-agent-browser.mjs. Without it the browser tests skip.
const binary = process.env.AGENT_BROWSER_PROXY_BINARY;

interface Result { content: { type: string; text: string }[]; isError: boolean }

function mcp(env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, [path.resolve(__dirname, "../../src/app/cli.js"), "mcp"], { env, stdio: ["pipe", "pipe", "pipe"] });
  let buffer = "";
  let sequence = 0;
  const pending = new Map<number, (result: Result) => void>();
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
  child.stdout.on("data", (chunk: Buffer) => {
    buffer += chunk.toString();
    let newline: number;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const message = JSON.parse(buffer.slice(0, newline)) as { id: number; result: Result };
      buffer = buffer.slice(newline + 1);
      pending.get(message.id)?.(message.result);
      pending.delete(message.id);
    }
  });
  const request = (method: string, params = {}): Promise<Result> => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`MCP timed out: ${stderr}`)); }, 60_000);
    pending.set(id, (result) => { clearTimeout(timer); resolve(result); });
    child.stdin.write(frameRpc({ jsonrpc: "2.0", id, method, params }, "json"));
  });
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  let run: string | undefined;
  return {
    request,
    async call(command: string, args: string[] = [], extra: Record<string, unknown> = {}) {
      const result = await request("tools/call", { name: "agent_browser", arguments: { command, args, ...extra, ...(run ? { run_id: run } : {}) } });
      run = result.content.map((block) => /^Run (\S+)(?: · \w+)?$/.exec(block.text)?.[1]).find(Boolean) ?? run;
      return result;
    },
    async close() { child.stdin.end(); await exited; },
  };
}

/** A page shaped like the Maps loop: suggestions 1 s after typing, and "Add note" 1.5 s after picking one. */
const PLACES_PAGE = `<!doctype html><title>Places fixture</title>
<input id="q" placeholder="Search for a place to add" oninput="clearTimeout(window.t); window.t = setTimeout(suggest, 1000)">
<div id="suggestions"></div><div id="place"></div><p id="saved"></p>
<script>
function suggest() {
  const q = document.querySelector('#q').value;
  document.querySelector('#suggestions').innerHTML = '<button onclick="pick(this.textContent)">' + q + ' 1136 First Avenue</button>';
}
function pick(name) {
  document.querySelector('#suggestions').innerHTML = '';
  setTimeout(() => {
    document.querySelector('#place').innerHTML = '<h2>' + name + '</h2><button onclick="note()">Add note</button>';
  }, 1500);
}
function note() {
  const box = document.createElement('textarea');
  box.setAttribute('aria-label', 'Note');
  box.oninput = () => { document.querySelector('#saved').textContent = 'Note: ' + box.value; };
  document.querySelector('#place').append(box);
  box.focus();
}
</script>`;

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "bao-native-commands-"));
  const sourceRoot = path.join(root, "source");
  await mkdir(path.join(sourceRoot, "Default"), { recursive: true });
  await writeFile(path.join(sourceRoot, "Local State"), JSON.stringify({ profile: { info_cache: { Default: { name: "Native commands fixture" } } } }));
  await writeFile(path.join(sourceRoot, "Default", "Preferences"), "{}");
  const server: Server = createServer((_req, res) => res.end(PLACES_PAGE));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, HOME: root, BAO_HOME: path.join(root, "library"), BAO_HEAL_CURSOR_ACCOUNT: "0",
    BAO_AGENT_BROWSER: binary, BAO_AGENT_BROWSER_PROFILE_ROOT: sourceRoot, BAO_TEST_BROWSER: process.env.BAO_TEST_BROWSER,
  };
  return {
    url: `http://127.0.0.1:${address.port}/`, env, library: new Library(env.BAO_HOME!),
    async cleanup() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    },
  };
}

test("get cdp-url, wait --download, and eval --stdin are refused before anything runs", () => {
  assert.throws(() => validateAgentBrowserCommand("get", ["cdp-url"]), /get cdp-url is not available/);
  assert.throws(() => validateAgentBrowserCommand("wait", ["--download", "file.pdf"]), /wait --download is not available/);
  assert.throws(() => validateAgentBrowserCommand("eval", ["--stdin"]), /eval --stdin is not available/);
  assert.doesNotThrow(() => validateAgentBrowserCommand("get", ["text", "#saved"]));
});

test("wait, find, get, and eval run natively, record as steps, and lead with a sentence", { skip: !binary, timeout: scaledMs(120_000) }, async () => {
  const f = await fixture();
  const client = mcp(f.env);
  try {
    await client.request("initialize");
    assert.equal((await client.call("open", [f.url], { browser: "bao" })).isError, false);
    const calls: [string, string[], RegExp][] = [
      ["fill", ["#q", "Lungi"], /^Typed "Lungi" into "#q"\./],
      ["wait", ["--text", "Lungi 1136"], /^Waited for "Lungi 1136"\./],
      ["find", ["role", "button", "click", "--name", "Lungi"], /^Clicked "Lungi" \(button\)\./],
      ["wait", ["--text", "Add note"], /^Waited for "Add note"\./],
      ["find", ["role", "button", "click", "--name", "Add note"], /^Clicked "Add note" \(button\)\./],
      ["fill", [":focus", "Indian, open late"], /^Typed "Indian, open late" into ":focus"\./],
      ["get", ["text", "#saved"], /^Read the text of "#saved"\./],
      ["eval", ["document.title"], /^Ran "document.title" in the page\./],
    ];
    for (const [command, args, sentence] of calls) {
      const result = await client.call(command, args);
      assert.equal(result.isError, false, JSON.stringify(result));
      assert.match(result.content[0]!.text, sentence);
      if (command === "eval") assert.ok(result.content.some((block) => block.text.includes("Places fixture")), JSON.stringify(result));
      if (command === "get") assert.ok(result.content.some((block) => block.text.includes("Note: Indian, open late")), JSON.stringify(result));
    }
    const run = f.library.listRuns().find((candidate) => candidate.status === "recording");
    assert.ok(run);
    const steps = run.steps as RecordedAgentBrowserCommand[];
    assert.deepEqual(steps.map((step) => [step.native.command, step.native.args]), [["open", [f.url]], ...calls.map(([command, args]) => [command, args])]);
    assert.ok(steps.every((step) => !step.native.isError), "every step passed");
  } finally {
    await client.close();
    await f.cleanup();
  }
});
