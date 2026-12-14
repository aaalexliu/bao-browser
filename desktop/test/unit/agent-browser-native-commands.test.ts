import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { frameRpc } from "../../src/mcp/frame";
import { validateAgentBrowserCommand } from "../../src/engines/agent-browser-proxy";
import { commandWords, parseBatch } from "../../src/engines/agent-browser-batch";
import { Library } from "../../src/v1/store";
import type { RecordedAgentBrowserCommand } from "../../src/engines/agent-browser-record";
import { scaledMs } from "../runtime";

// The pinned native agent-browser, staged with desktop/packaging/stage-agent-browser.mjs. Without it the browser tests skip.
const binary = process.env.AGENT_BROWSER_PROXY_BINARY;

interface Result { content: { type: string; text: string }[]; isError: boolean; structuredContent?: unknown }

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

/** A page whose "Add note" button appears 1.5 s after typing a name, and opens a focused note box. */
const DELAYED_PAGE = `<!doctype html><title>Delayed fixture</title>
<input id="name" aria-label="Name" oninput="setTimeout(() => { document.querySelector('#place').innerHTML = '<button onclick=note()>Add note</button>'; }, 1500)">
<div id="place"></div><p id="saved"></p>
<script>
function note() {
  const box = document.createElement('textarea');
  box.setAttribute('aria-label', 'Note');
  box.oninput = () => { document.querySelector('#saved').textContent = 'Note: ' + box.value; };
  document.querySelector('#place').append(box);
  box.focus();
}
</script>`;

/** ALE-1070's amount-mask.html: like ThrivePass's claim amount, the mask builds the value from keydown events only. */
const AMOUNT_MASK_PAGE = `<!doctype html><title>Keystroke-driven amount mask</title>
<input id="amt" aria-label="Enter the claim amount."><script>
let cents=0, log=[]; const amt=document.getElementById('amt');
const show=()=>{amt.value='$'+(cents/100).toFixed(2)};
amt.addEventListener('keydown',e=>{log.push('keydown:'+e.key); if(/^[0-9]$/.test(e.key)){cents=cents*10+Number(e.key);show();e.preventDefault()} else if(e.key.length===1) e.preventDefault();});
amt.addEventListener('input',e=>{log.push('input:'+e.inputType+':'+e.data)});
window.result=()=>amt.value+'  <-  '+log.join(' ');
</script>`;

/** ThrivePass's payment-method radios (ALE-1073): each `<input type=radio>` is `display:none` inside its `<label>`. */
const HIDDEN_RADIO_PAGE = `<!doctype html><title>Claim fixture</title>
<style>.engage_radio_field{display:flex;cursor:pointer;padding:8px}.engage_radio_field input[type="radio"]{display:none}</style>
<p>How would you like to receive this payment?</p>
<div><label class="engage_radio_field" for="gradSend me a check"><input type="radio" name="method" id="gradSend me a check"> Send me a check </label></div>
<div><label class="engage_radio_field" for="gradDeposit to account"><input type="radio" name="method" id="gradDeposit to account"> Deposit to account </label></div>`;

/** A form step whose Next button counts its clicks, and that has no radio. */
const NEXT_PAGE = `<!doctype html><title>Next fixture</title>
<button id="next" onclick="document.querySelector('#clicks').textContent++">Next</button><p id="clicks">0</p>`;

const PAGES: Record<string, string> = { "/delayed": DELAYED_PAGE, "/amount-mask": AMOUNT_MASK_PAGE, "/claim": HIDDEN_RADIO_PAGE, "/next": NEXT_PAGE };

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "bao-native-commands-"));
  const sourceRoot = path.join(root, "source");
  await mkdir(path.join(sourceRoot, "Default"), { recursive: true });
  await writeFile(path.join(sourceRoot, "Local State"), JSON.stringify({ profile: { info_cache: { Default: { name: "Native commands fixture" } } } }));
  await writeFile(path.join(sourceRoot, "Default", "Preferences"), "{}");
  const server: Server = createServer((req, res) => res.end(PAGES[req.url ?? ""] ?? PLACES_PAGE));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, HOME: root, BAO_HOME: path.join(root, "library"),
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

test("type takes a field and printable ASCII text, and points other text to fill", () => {
  assert.throws(() => validateAgentBrowserCommand("type", ["#amt"]), /type takes a field and the text/);
  assert.throws(() => validateAgentBrowserCommand("type", ["#amt", ""]), /type takes a field and the text/);
  assert.throws(() => validateAgentBrowserCommand("type", ["#name", "José"]), /use fill/);
  assert.throws(() => validateAgentBrowserCommand("type", ["#note", "a\nb"]), /use fill/);
  assert.doesNotThrow(() => validateAgentBrowserCommand("type", ["#q", `Lungi's "1136" + $5.00 \\ ~`]));
});

test("type presses each key in one step, so a field that reads keydown gets the value", { skip: !binary, timeout: scaledMs(120_000) }, async () => {
  const f = await fixture();
  const client = mcp(f.env);
  try {
    await client.request("initialize");
    assert.equal((await client.call("open", [`${f.url}amount-mask`], { browser: "bao" })).isError, false);
    const typed = await client.call("type", ["#amt", "312.46"]);
    assert.equal(typed.isError, false, JSON.stringify(typed));
    assert.match(typed.content[0]!.text, /^Typed "312\.46" key by key into "Enter the claim amount\." \(text field\)\./);
    const read = await client.call("eval", ["result()"]);
    assert.ok(read.content.some((block) => block.text.includes("$312.46  <-  keydown:3 keydown:1 keydown:2 keydown:. keydown:4 keydown:6")), JSON.stringify(read));
    const run = f.library.listRuns().find((candidate) => candidate.status === "recording");
    assert.ok(run);
    const steps = run.steps as RecordedAgentBrowserCommand[];
    assert.deepEqual(steps.map((step) => [step.native.command, step.native.args]), [["open", [`${f.url}amount-mask`]], ["type", ["#amt", "312.46"]], ["eval", ["result()"]]]);
    assert.ok(steps.every((step) => !step.native.isError), "every step passed");
    const missing = await client.call("type", ["#nope", "1"]);
    assert.equal(missing.isError, true, JSON.stringify(missing));
    assert.match(missing.content[0]!.text, /^Could not type into "#nope"/);
  } finally {
    await client.close();
    await f.cleanup();
  }
});

test("wait, find, get, and eval run natively, record as steps, and lead with a sentence", { skip: !binary, timeout: scaledMs(120_000) }, async () => {
  const f = await fixture();
  const client = mcp(f.env);
  try {
    await client.request("initialize");
    const opened = await client.call("open", [f.url], { browser: "bao" });
    assert.equal(opened.isError, false);
    assert.ok(opened.content.some((block) => block.text.startsWith("Browser: Bao profile")), "the open names its browser");
    const calls: [string, string[], RegExp][] = [
      ["fill", ["#q", "Lungi"], /^Typed "Lungi" into "Search for a place to add" \(text field\)\./],
      ["wait", ["--text", "Lungi 1136"], /^Waited for "Lungi 1136"\./],
      ["find", ["role", "button", "click", "--name", "Lungi"], /^Clicked "Lungi" \(button\)\./],
      ["wait", ["--text", "Add note"], /^Waited for "Add note"\./],
      ["find", ["role", "button", "click", "--name", "Add note"], /^Clicked "Add note" \(button\)\./],
      ["fill", [":focus", "Indian, open late"], /^Typed "Indian, open late" into "Note" \(text field\)\./],
      ["get", ["text", "#saved"], /^Read the text of "#saved"\./],
      ["eval", ["document.title"], /^Ran "document.title" in the page\./],
    ];
    for (const [command, args, sentence] of calls) {
      const result = await client.call(command, args);
      assert.equal(result.isError, false, JSON.stringify(result));
      assert.match(result.content[0]!.text, sentence);
      assert.ok(!result.content.some((block) => block.text.startsWith("Browser: ")), `a later result does not repeat the browser: ${JSON.stringify(result)}`);
      const lines = result.content.flatMap((block) => block.text.replace(/\n+$/, "").split("\n"));
      if (lines.length > 3) assert.equal(lines.at(-1), result.content[0]!.text, "a result longer than the Codex CLI's 3-line preview ends with its sentence");
      if (command === "eval") assert.ok(result.content.some((block) => block.text.includes("Places fixture")), JSON.stringify(result));
      if (command === "get") assert.ok(result.content.some((block) => block.text.includes("Note: Indian, open late")), JSON.stringify(result));
    }
    const run = f.library.listRuns().find((candidate) => candidate.status === "recording");
    assert.ok(run);
    const steps = run.steps as RecordedAgentBrowserCommand[];
    assert.deepEqual(steps.map((step) => [step.native.command, step.native.args]), [["open", [f.url]], ...calls.map(([command, args]) => [command, args])]);
    assert.ok(steps.every((step) => !step.native.isError), "every step passed");
    const misordered = await client.call("find", ["text", "click", "Add note"]);
    assert.equal(misordered.isError, true, JSON.stringify(misordered));
    assert.equal(misordered.content[0]!.text, 'Could not find "Add note": the action goes after what to find, so write find text "Add note" click.');
  } finally {
    await client.close();
    await f.cleanup();
  }
});

test("find role reaches a radio the snapshot lists when its input is hidden inside a label", { skip: !binary, timeout: scaledMs(120_000) }, async () => {
  const f = await fixture();
  const client = mcp(f.env);
  const checked = async () => {
    const read = await client.call("eval", [`[...document.querySelectorAll('input[type=radio]')].filter((input) => input.checked).map((input) => input.id).join()`]);
    assert.equal(read.isError, false, JSON.stringify(read));
    return read.content.map((block) => block.text).join("\n");
  };
  try {
    await client.request("initialize");
    assert.equal((await client.call("open", [`${f.url}claim`], { browser: "bao" })).isError, false);
    const missing = await client.call("find", ["role", "radio", "click", "--name", "Nothing"]);
    assert.equal(missing.isError, true, JSON.stringify(missing));
    assert.doesNotMatch(await checked(), /grad/, "a name no radio has checks nothing");
    const deposit = await client.call("find", ["role", "radio", "click", "--name", "Deposit to account"]);
    assert.equal(deposit.isError, false, JSON.stringify(deposit));
    assert.match(deposit.content[0]!.text, /^Clicked "Deposit to account" \(radio\)\./);
    assert.match(await checked(), /gradDeposit to account/);
  } finally {
    await client.close();
    await f.cleanup();
  }
});

test("a batch splits each command line as a shell does and refuses what cannot run inside it", () => {
  assert.deepEqual(commandWords(`find role button click --name "Add note"`), ["find", "role", "button", "click", "--name", "Add note"]);
  assert.deepEqual(commandWords(`fill :focus 'It'"'"'s "great"' x\\ y ""`), ["fill", ":focus", `It's "great"`, "x y", ""]);
  assert.throws(() => commandWords(`fill #q "open`), /unclosed double quote/);
  assert.deepEqual(parseBatch(["--bail", "fill #q Lungi", "wait 1000"]), { bail: true, commands: [{ command: "fill", args: ["#q", "Lungi"] }, { command: "wait", args: ["1000"] }] });
  assert.throws(() => parseBatch(["close"]), /close cannot run inside a batch/);
  assert.throws(() => parseBatch(["--json", "snapshot"]), /only --bail/);
  assert.throws(() => parseBatch(["get cdp-url"]), /get cdp-url is not available/);
  assert.throws(() => parseBatch(["pdf page.pdf"]), /unknown agent-browser command/);
});

test("one batch --bail call records each of its commands as its own step", { skip: !binary, timeout: scaledMs(120_000) }, async () => {
  const f = await fixture();
  const client = mcp(f.env);
  try {
    await client.request("initialize");
    assert.equal((await client.call("open", [`${f.url}delayed`], { browser: "bao" })).isError, false);
    const result = await client.call("batch", ["--bail", "fill #name 'Lungi 1136'", "wait --text 'Add note'", "find role button click --name 'Add note'", "fill :focus 'Indian, open late'"]);
    assert.equal(result.isError, false, JSON.stringify(result));
    const text = result.content.map((block) => block.text);
    assert.equal(result.structuredContent, undefined, "Claude Code would show the model structuredContent instead of this text");
    assert.equal(text[0], "Ran 4 commands in one call.");
    assert.ok(text.includes(`1. Typed "Lungi 1136" into "Name" (text field).`), JSON.stringify(text));
    assert.ok(text.includes(`2. Waited for "Add note".`), JSON.stringify(text));
    assert.ok(text.some((line) => line.startsWith(`3. Clicked "Add note" (button).`)), JSON.stringify(text));
    assert.ok(text.includes(`4. Typed "Indian, open late" into "Note" (text field).`), JSON.stringify(text));
    const run = f.library.listRuns().find((candidate) => candidate.status === "recording");
    assert.ok(run);
    const steps = (run.steps as RecordedAgentBrowserCommand[]).slice(1);
    assert.deepEqual(steps.map((step) => [step.native.command, step.native.args]), [
      ["fill", ["#name", "Lungi 1136"]], ["wait", ["--text", "Add note"]], ["find", ["role", "button", "click", "--name", "Add note"]], ["fill", [":focus", "Indian, open late"]],
    ]);
    assert.ok(steps.every((step) => !step.native.isError), "every step passed");
    const saved = await client.call("get", ["text", "#saved"]);
    assert.ok(saved.content.some((block) => block.text.includes("Note: Indian, open late")), JSON.stringify(saved));
    const stopped = await client.call("batch", ["--bail", "find role button click --name 'Delete place'", "get title"]);
    assert.equal(stopped.isError, true, "a text-only client sees a failed batch as an error, as it does a failed lone call");
    const lines = stopped.content.map((block) => block.text);
    assert.equal(lines[0], "Ran 1 of 2 commands in one call, then stopped.");
    assert.ok(lines.includes(`1. Could not find "Delete place" (button).`), JSON.stringify(lines));
    assert.ok(lines.includes("Not run: get title."), JSON.stringify(lines));
    assert.equal((f.library.listRuns().find((candidate) => candidate.status === "recording")!.steps as unknown[]).length, 7, "the failed find is step 7, and the command --bail skipped records no step");
  } finally {
    await client.close();
    await f.cleanup();
  }
});

test("after a failed command, a batch without --bail skips the commands that act and still runs its reads", { skip: !binary, timeout: scaledMs(120_000) }, async () => {
  const f = await fixture();
  const client = mcp(f.env);
  try {
    await client.request("initialize");
    assert.equal((await client.call("open", [`${f.url}next`], { browser: "bao" })).isError, false);
    const result = await client.call("batch", ["find role radio click --name 'Deposit to account'", "click #next", "snapshot"]);
    assert.equal(result.isError, true, "a text-only client sees a failed batch as an error");
    const lines = result.content.map((block) => block.text);
    assert.equal(lines[0], "Ran 2 of 3 commands in one call. A command failed, so Bao ran only the reads after it.");
    assert.ok(lines.includes(`1. Could not find "Deposit to account" (radio).`), JSON.stringify(lines));
    assert.ok(lines.some((line) => line.startsWith(`2. Read the page "Next fixture"`)), JSON.stringify(lines));
    assert.ok(lines.includes("Not run: click #next."), JSON.stringify(lines));
    const run = f.library.listRuns().find((candidate) => candidate.status === "recording");
    assert.ok(run);
    assert.deepEqual((run.steps as RecordedAgentBrowserCommand[]).map((step) => step.native.command), ["open", "find", "snapshot"]);
    const clicks = await client.call("get", ["text", "#clicks"]);
    assert.ok(clicks.content.some((block) => block.text.trim() === "0"), `Next was never clicked: ${JSON.stringify(clicks)}`);
  } finally {
    await client.close();
    await f.cleanup();
  }
});
