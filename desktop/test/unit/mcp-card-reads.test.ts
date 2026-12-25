import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import { pinTestBrowser } from "../../src/chrome/launch";
import { AgentBrowserRun } from "../../src/engines/agent-browser-record";
import { MCP_UPDATED_EXIT } from "../../src/mcp/version";
import { UI_EXTENSION, VIEWER_MIME } from "../../src/mcp/viewer";
import { Library } from "../../src/v1/store";
import { baoDriver } from "../helpers/driver";
import { scaledMs } from "../runtime";
import { inTime, until } from "../support/wait";

interface Result {
  content?: { text?: string }[];
  isError?: boolean;
  _meta?: {
    baoViewer?: { run?: { id: string; status: string }; live?: boolean; ask?: string[] | null };
    baoThumbnails?: { thumbnails: unknown[] };
  };
}

function oneConnectionHost(root: string, env: NodeJS.ProcessEnv = {}, args?: string[]) {
  const home = path.join(root, "library");
  const sourceRoot = path.join(root, "chrome-source");
  mkdirSync(path.join(sourceRoot, "Default"), { recursive: true });
  writeFileSync(path.join(sourceRoot, "Local State"), JSON.stringify({ profile: { info_cache: { Default: { name: "Fixture" } } } }));
  const driver = baoDriver<Result>(
    { ...process.env, HOME: root, BAO_HOME: home, BAO_AGENT_BROWSER_PROFILE_ROOT: sourceRoot, BAO_HEADED: "0", ...env },
    undefined, args ? { args } : {},
  );
  const call = (name: string, input: Record<string, unknown>) => driver.send("tools/call", { name, arguments: input });
  const answer = (id: number) => driver.messages.find((message) => message.id === id)?.result;
  return {
    ...driver,
    home,
    library: new Library(home),
    call,
    answer,
    answered: (what: string, id: number, ms?: number) => until(what, () => answer(id), ms),
    start: () => driver.initialize({ protocolVersion: "2024-11-05", capabilities: { extensions: { [UI_EXTENSION]: { mimeTypes: [VIEWER_MIME] } } }, clientInfo: { name: "one-connection host", version: "0" } }),
  };
}

function nativeThatOpensPages(root: string): string {
  const native = path.join(root, "agent-browser");
  writeFileSync(native, `#!${process.execPath}
const fs = require("node:fs");
const { connectCdp } = require(${JSON.stringify(path.resolve(__dirname, "../../src/cdp/socket.js"))});
const args = process.argv.slice(2);
const command = args[args.indexOf("--idle-timeout") + 2];
const endpoint = new URL(args[args.indexOf("--cdp") + 1]);
(async () => {
  if (command === "close") return console.log("closed");
  const cdp = await connectCdp(Number(endpoint.port), endpoint.pathname);
  try {
    const pages = (await cdp.send("Target.getTargets", {})).targetInfos.filter((target) => target.type === "page");
    const boundFile = process.env.AGENT_BROWSER_SOCKET_DIR + "/bao.target";
    const bound = fs.existsSync(boundFile) ? JSON.parse(fs.readFileSync(boundFile, "utf8")).targetId : undefined;
    const tab = pages.find((page) => page.targetId === bound) ?? pages[0];
    if (command === "tab") return console.log(JSON.stringify({ data: { tabs: pages.map((page) => ({ targetId: page.targetId, url: page.url, title: page.title, active: page.targetId === tab.targetId })) } }));
    if (command !== "open") return console.log("native success");
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: tab.targetId, flatten: true });
    await cdp.send("Page.enable", {}, sessionId);
    const loaded = new Promise((resolve) => cdp.on("Page.loadEventFired", sessionId, resolve));
    await cdp.send("Page.navigate", { url: args.at(-1) }, sessionId);
    await loaded;
    console.log("Opened");
  } finally { cdp.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
`, { mode: 0o700 });
  return native;
}

const said = (result: Result) => (result.content ?? []).map((block) => block.text ?? "").join("\n");

test("on one connection, an inspect_run sent while wait_for_owner runs is answered before the wait ends and shows the owner wait, and get_run keeps its place behind the wait", { timeout: scaledMs(120_000) }, async () => {
  let signedIn = false;
  const site = createServer((req, res) => {
    if (req.url === "/signed-in") { res.end(signedIn ? "yes" : "no"); return; }
    res.setHeader("content-type", "text/html");
    res.end(req.url === "/login"
      ? "<!doctype html><title>Sign in</title><h1>Sign in to the made-up shop</h1><script>setInterval(async () => { if (await (await fetch('/signed-in')).text() === 'yes') location.href = '/account'; }, 100)</script>"
      : "<!doctype html><title>Account</title><h1>Signed in</h1>");
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const address = site.address();
  assert.ok(address && typeof address !== "string");
  pinTestBrowser();
  const root = mkdtempSync(path.join(tmpdir(), "bao-card-reads-"));
  const host = oneConnectionHost(root, { BAO_AGENT_BROWSER: nativeThatOpensPages(root) });
  let run = "";
  try {
    await host.start();
    const started = await host.answered("start_task", host.call("start_task", { url: `http://127.0.0.1:${address.port}/login`, browser: "copy", task: "Read the made-up account" }), 60_000);
    run = started._meta?.baoViewer?.run?.id ?? "";
    assert.match(run, /^run-/, said(started));
    assert.equal(started._meta?.baoViewer?.run?.status, "needs_human", "the sign-in page halts the task");

    const wait = host.call("agent_browser", { command: "wait_for_owner", args: ["120000"], run_id: run });
    await until("the wait to start", () => (host.library.readRun(run).steps as { status?: string; native?: { command?: string } }[])
      .some((step) => step.native?.command === "wait_for_owner" && step.status === "pending"));
    const receipt = host.call("get_run", { run_id: run });
    const view = (await host.answered("inspect_run to be answered while the wait runs", host.call("inspect_run", { run_id: run }), 10_000))._meta?.baoViewer;
    assert.equal(host.answer(wait), undefined, "the wait still runs");
    assert.equal(host.answer(receipt), undefined, "get_run stays behind the running command");
    assert.equal(view?.run?.id, run);
    assert.equal(view?.run?.status, "needs_human");
    assert.equal(view?.live, true);
    assert.match(view?.ask?.join("\n") ?? "", /sign in/i, "the card still shows the owner's ask");

    signedIn = true;
    assert.match(said(await host.answered("the wait to end once the owner signed in", wait)), /ready/i);
    assert.equal((await host.answered("get_run", receipt)).isError, false);
    const order = host.messages.map((message) => message.id);
    assert.ok(order.indexOf(wait) < order.indexOf(receipt), "get_run is answered after the command it was sent behind");
  } finally {
    if (run) await host.reply("tools/call", { name: "agent_browser", arguments: { command: "close", run_id: run } }).catch(() => undefined);
    await host.close().catch(() => undefined);
    await new Promise<void>((resolve) => site.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
});

test("a page of thumbnails and an inspect_run sent just before stdin closes still get their replies", { timeout: scaledMs(60_000) }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "bao-card-reads-eof-"));
  const host = oneConnectionHost(root);
  try {
    const width = 1600, height = 900;
    const picture = await sharp(Buffer.alloc(width * height * 3, 90), { raw: { width, height, channels: 3 } }).jpeg().toBuffer();
    const recording = new AgentBrowserRun(host.home);
    for (let n = 1; n <= 20; n++) {
      const step = recording.begin("snapshot", ["-i"]);
      await recording.complete(step, [{ stdout: "- heading \"Your cart\" [ref=e1]\n", stderr: "", exitCode: 0 }], host.home, () => Promise.resolve(picture), undefined, false, { page: { url: `https://shop.test/${n}`, title: "Shop" } });
    }
    await host.start();
    const thumbnails = host.call("open_step_thumbnails", { run_id: recording.id, step_ids: Array.from({ length: 20 }, (_, index) => `command-${index + 1}`) });
    const view = host.call("inspect_run", { run_id: recording.id });
    await host.close();
    assert.equal(host.answer(thumbnails)?._meta?.baoThumbnails?.thumbnails.length, 20, host.stderr());
    assert.equal(host.answer(view)?._meta?.baoViewer?.run?.id, recording.id, host.stderr());
  } finally {
    await host.close().catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  }
});

test("an inspect_run sent during a long call after a Bao update is answered, and the update still waits for that call", { timeout: scaledMs(60_000) }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "bao-card-reads-update-"));
  const entry = path.join(root, "server.js");
  const started = path.join(root, "started");
  const finish = path.join(root, "finish");
  const found = path.join(root, "found");
  writeFileSync(entry, "loaded");
  const built = (file: string) => JSON.stringify(path.resolve(__dirname, "../../src", file));
  const host = oneConnectionHost(root, {}, ["-e", `
    const fs = require("node:fs");
    const versions = require(${built("mcp/version.js")});
    const createCheck = versions.createMcpVersionCheck;
    versions.createMcpVersionCheck = () => {
      const check = createCheck(${JSON.stringify(entry)});
      return () => check().catch((error) => { fs.appendFileSync(${JSON.stringify(found)}, "."); throw error; });
    };
    const proxy = require(${built("engines/agent-browser-proxy.js")}).AgentBrowserProxy.prototype;
    const stopped = new AbortController();
    const disconnect = proxy.disconnect;
    proxy.hasSession = () => false;
    proxy.disconnect = function () { stopped.abort(); disconnect.call(this); };
    proxy.execute = async function () {
      fs.writeFileSync(${JSON.stringify(started)}, "");
      const aborted = await new Promise((resolve) => {
        const timer = setInterval(() => { if (fs.existsSync(${JSON.stringify(finish)})) { clearInterval(timer); resolve(false); } }, 20);
        stopped.signal.addEventListener("abort", () => { clearInterval(timer); resolve(true); }, { once: true });
      });
      return aborted
        ? { ok: false, reply: { results: [], pick: [], current: false }, cause: new Error("browser operation was aborted") }
        : { ok: true, reply: { results: [{ stdout: "finished", stderr: "", exitCode: 0 }], pick: [], current: false } };
    };
    require(${built("mcp/server.js")}).mcpMain();
  `]);
  try {
    host.library.saveRun({ id: "run-read-during-update", kind: "capture", workflowId: "agent-browser", status: "passed", at: 1_700_000_000_000, steps: [] });
    await host.start();
    const open = host.call("agent_browser", { command: "open", args: ["https://example.test/"] });
    await until("the long call to start", () => existsSync(started));
    writeFileSync(entry, "replacement installed");
    await until("two polls to find the update during the call", () => existsSync(found) && statSync(found).size >= 2);
    const view = await host.answered("inspect_run to be answered during the call", host.call("inspect_run", { run_id: "run-read-during-update" }), 10_000);
    assert.equal(view._meta?.baoViewer?.run?.id, "run-read-during-update");
    assert.equal(host.answer(open), undefined, "the long call still runs");
    assert.equal(host.child.exitCode, null, "the server did not stop under the call");
    writeFileSync(finish, "");
    const opened = said(await host.answered("the long call to finish", open));
    assert.match(opened, /finished/);
    assert.doesNotMatch(opened, /aborted/);
    await inTime("the idle server to stop for the update", host.exited, 15_000);
    assert.equal(host.child.exitCode, MCP_UPDATED_EXIT, host.stderr());
  } finally {
    if (host.child.exitCode === null && host.child.signalCode === null) {
      host.child.kill();
      await host.exited;
    }
    rmSync(root, { recursive: true, force: true });
  }
});
