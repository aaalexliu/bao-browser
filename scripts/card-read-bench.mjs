#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { cpus, loadavg, tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";

const WAIT_MS = 40_000;
const POLL_EVERY_MS = 3_000;
const CARD_GIVES_UP_MS = 30_000;
const IDLE_READS = 5;
const CLI = "desktop/dist/desktop/src/app/cli.js";
const CDP = "desktop/dist/desktop/src/cdp/socket.js";
const UI = { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } };

const checkouts = process.argv.slice(2);
if (checkouts.length === 0 || checkouts.some((dir) => !existsSync(path.join(dir, CLI)))) {
  console.error(`usage: node scripts/card-read-bench.mjs <checkout>...\nEach checkout needs ${CLI}: run npm ci and npm run build:desktop in it.`);
  process.exit(2);
}

function nativeThatOpensPages(home, checkout) {
  const native = path.join(home, "agent-browser");
  writeFileSync(native, `#!${process.execPath}
const fs = require("node:fs");
const { connectCdp } = require(${JSON.stringify(path.resolve(checkout, CDP))});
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

function madeUpHome(checkout) {
  const home = mkdtempSync(path.join(tmpdir(), "bao-card-read-"));
  const chrome = path.join(home, "chrome");
  mkdirSync(path.join(chrome, "Default"), { recursive: true });
  writeFileSync(path.join(chrome, "Local State"), JSON.stringify({ profile: { info_cache: { Default: { name: "Fixture" } } } }));
  writeFileSync(path.join(chrome, "Default", "Preferences"), "{}");
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    TMPDIR: home,
    BAO_HOME: path.join(home, "library"),
    BAO_CHROME_USER_DATA: chrome,
    BAO_AGENT_BROWSER_PROFILE_ROOT: chrome,
    BAO_TEST_BROWSER: createRequire(path.resolve(checkout, "package.json"))("playwright").chromium.executablePath(),
    BAO_AGENT_BROWSER: nativeThatOpensPages(home, checkout),
    BAO_HEADED: "0",
  };
  return { home, env };
}

function connect(checkout, env, cwd) {
  const relay = spawn(process.execPath, [path.resolve(checkout, CLI), "mcp"], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  const waiting = new Map();
  let out = "";
  let errors = "";
  let next = 0;
  relay.stderr.setEncoding("utf8");
  relay.stderr.on("data", (chunk) => { errors += chunk; });
  relay.stdout.setEncoding("utf8");
  relay.stdout.on("data", (chunk) => {
    out += chunk;
    for (let end = out.indexOf("\n"); end >= 0; end = out.indexOf("\n")) {
      const message = JSON.parse(out.slice(0, end));
      out = out.slice(end + 1);
      waiting.get(message.id)?.(message);
    }
  });
  const ask = (method, params) => new Promise((resolve) => {
    const id = ++next;
    const sent = performance.now();
    waiting.set(id, (message) => resolve({ result: message.result, sentAt: sent, answeredAt: performance.now() }));
    relay.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
  return { relay, ask, call: (name, args) => ask("tools/call", { name, arguments: args }), errors: () => errors };
}

async function signInSite() {
  const site = createServer((_request, response) => {
    response.setHeader("content-type", "text/html");
    response.end("<!doctype html><title>Sign in</title><h1>Sign in to the made-up shop</h1><label>Password <input type=password></label>");
  });
  await once(site.listen(0, "127.0.0.1"), "listening");
  return { url: `http://127.0.0.1:${site.address().port}/login`, close: () => site.close() };
}

function ownerWaitShown(answer, run) {
  const view = answer.result?._meta?.baoViewer;
  return view?.run?.id === run && view.run.status === "needs_human" && Array.isArray(view.ask) && view.ask.length > 0;
}

async function oneWait(checkout) {
  const { home, env } = madeUpHome(checkout);
  const site = await signInSite();
  const host = connect(checkout, env, home);
  const exited = once(host.relay, "exit");
  try {
    await host.ask("initialize", { protocolVersion: "2024-11-05", capabilities: UI, clientInfo: { name: "card-read-bench", version: "0" } });
    const started = await host.call("start_task", { url: site.url, browser: "copy", task: "Made-up sign-in" });
    const run = started.result?._meta?.baoViewer?.run?.id;
    assert.ok(ownerWaitShown(started, run), `${checkout}: start_task did not stop at the sign-in page`);

    const idle = [];
    for (let read = 0; read < IDLE_READS; read++) {
      const answer = await host.call("inspect_run", { run_id: run });
      assert.ok(ownerWaitShown(answer, run));
      idle.push(answer.answeredAt - answer.sentAt);
    }

    const wait = host.call("agent_browser", { command: "wait_for_owner", args: [String(WAIT_MS)], run_id: run });
    const polls = [];
    for (let poll = 1; poll * POLL_EVERY_MS < WAIT_MS; poll++) {
      await pause(POLL_EVERY_MS);
      polls.push(host.call("inspect_run", { run_id: run }));
    }
    const waited = await wait;
    const answers = await Promise.all(polls);
    assert.ok(waited.answeredAt - waited.sentAt >= WAIT_MS, `${checkout}: the wait ended early`);
    assert.match(JSON.stringify(waited.result), /waiting/, `${checkout}: the wait did not end still waiting`);
    for (const answer of answers) assert.ok(ownerWaitShown(answer, run), `${checkout}: a poll did not show the owner wait`);

    await host.call("agent_browser", { command: "close", run_id: run });
    host.relay.stdin.end();
    const [code] = await exited;
    assert.equal(code, 0, `${checkout}: bao mcp exited ${code}`);
    return {
      idle,
      polls: answers.map((answer) => answer.answeredAt - answer.sentAt),
      afterTheWait: answers.filter((answer) => answer.answeredAt >= waited.answeredAt).length,
    };
  } catch (error) {
    console.error(host.errors());
    throw error;
  } finally {
    host.relay.kill();
    site.close();
    rmSync(home, { recursive: true, force: true });
  }
}

function spread(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length / 2;
  const median = sorted.length % 2 ? sorted[Math.floor(middle)] : (sorted[middle - 1] + sorted[middle]) / 2;
  const ms = (value) => value >= 100 ? `${(value / 1000).toFixed(1)} s` : `${value.toFixed(1)} ms`;
  return `${ms(median)} (${ms(sorted[0])} to ${ms(sorted.at(-1))})`;
}

const load = () => loadavg()[0].toFixed(2);
const loadAtStart = load();
const rows = [];
for (const checkout of checkouts) rows.push([checkout, await oneWait(checkout)]);

console.log(`node ${process.version}, ${cpus().length} cores, 1-minute load ${loadAtStart} at the start and ${load()} at the end`);
console.log(`one bao mcp connection that draws cards, a made-up sign-in page, one wait_for_owner of ${WAIT_MS / 1000} s, an inspect_run sent every ${POLL_EVERY_MS / 1000} s during it; median (min to max)`);
console.log("every answer showed the run waiting for the owner, with the ask; every wait ran its full time and ended still waiting");
for (const [checkout, { idle, polls, afterTheWait }] of rows) {
  const late = polls.filter((ms) => ms >= CARD_GIVES_UP_MS).length;
  console.log(`${checkout}: ${polls.length} polls during the wait answered in ${spread(polls)}; ${afterTheWait} answered only after the wait ended; ${late} took longer than the ${CARD_GIVES_UP_MS / 1000} s at which the card says "Bao did not answer"; ${idle.length} reads with nothing running took ${spread(idle)}`);
}
