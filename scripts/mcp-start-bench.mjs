#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { cpus, loadavg, tmpdir } from "node:os";
import path from "node:path";

const ROUNDS = 6;
const CLI = "desktop/dist/desktop/src/app/cli.js";
const SERVER = "desktop/dist/desktop/src/mcp/server.js";

const checkouts = process.argv.slice(2);
if (checkouts.length === 0 || checkouts.some((dir) => !existsSync(path.join(dir, CLI)))) {
  console.error(`usage: node scripts/mcp-start-bench.mjs <checkout>...\nEach checkout needs ${CLI}: run npm ci and npm run build:desktop in it.`);
  process.exit(2);
}

function madeUpHome() {
  const home = mkdtempSync(path.join(tmpdir(), "bao-mcp-start-"));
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
  };
  return { home, env };
}

function workerRssMiB(relayPid) {
  const workers = execFileSync("ps", ["-axo", "pid=,ppid=,rss="], { encoding: "utf8" }).trim().split("\n")
    .map((row) => row.trim().split(/\s+/).map(Number))
    .filter(([, parent]) => parent === relayPid);
  assert.equal(workers.length, 1, "bao mcp runs one worker");
  return workers[0][2] / 1024;
}

async function startOnce(checkout) {
  const { home, env } = madeUpHome();
  const started = performance.now();
  const relay = spawn(process.execPath, [path.resolve(checkout, CLI), "mcp"], { cwd: home, env, stdio: ["pipe", "pipe", "inherit"] });
  const exited = once(relay, "exit");
  const waiting = new Map();
  let out = "";
  relay.stdout.setEncoding("utf8");
  relay.stdout.on("data", (chunk) => {
    out += chunk;
    for (let end = out.indexOf("\n"); end >= 0; end = out.indexOf("\n")) {
      const message = JSON.parse(out.slice(0, end));
      out = out.slice(end + 1);
      waiting.get(message.id)?.(message);
    }
  });
  const ask = (id, method, params) => new Promise((resolve) => {
    waiting.set(id, resolve);
    relay.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
  try {
    const hello = await ask(1, "initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "mcp-start-bench", version: "0" } });
    const initializeMs = performance.now() - started;
    const listed = await ask(2, "tools/list", {});
    const rssMiB = workerRssMiB(relay.pid);
    relay.stdin.end();
    const [code] = await exited;
    assert.equal(code, 0, `${checkout}: bao mcp exited ${code}`);
    return {
      initializeMs, rssMiB, answer: JSON.stringify([hello.result.instructions, listed.result.tools]),
      nodeStartMs: nodeStartMs(env), serverLoadMs: serverLoadMs(checkout, env),
    };
  } finally {
    relay.kill();
    rmSync(home, { recursive: true, force: true });
  }
}

function nodeStartMs(env) {
  const started = performance.now();
  execFileSync(process.execPath, ["-e", ""], { env });
  return performance.now() - started;
}

function serverLoadMs(checkout, env) {
  const script = `const started = performance.now(); require(${JSON.stringify(path.resolve(checkout, SERVER))}); console.log(performance.now() - started);`;
  return Number(execFileSync(process.execPath, ["-e", script], { env, encoding: "utf8" }));
}

function spread(values, digits) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length / 2;
  const median = sorted.length % 2 ? sorted[Math.floor(middle)] : (sorted[middle - 1] + sorted[middle]) / 2;
  return `${median.toFixed(digits)} (${sorted[0].toFixed(digits)} to ${sorted.at(-1).toFixed(digits)})`;
}

const load = () => loadavg()[0].toFixed(2);
const loadAtStart = load();
const runs = new Map(checkouts.map((checkout) => [checkout, []]));
for (const checkout of checkouts) await startOnce(checkout);
for (let round = 0; round < ROUNDS; round++) {
  for (const checkout of checkouts) runs.get(checkout).push(await startOnce(checkout));
}

const answers = new Set([...runs.values()].flat().map((run) => run.answer));
assert.equal(answers.size, 1, "every run answers with the same instructions and tools");
const tools = JSON.parse([...answers][0])[1].map((tool) => tool.name);
assert.ok(tools.includes("agent_browser"));

console.log(`node ${process.version}, ${cpus().length} cores, 1-minute load ${loadAtStart} at the start and ${load()} at the end`);
console.log(`${ROUNDS} runs a checkout after one warm-up each, checkouts taking turns; median (min to max)`);
console.log(`every run listed the same ${tools.length} tools and instructions, and exited 0`);
console.log(`node -e "" alone takes ${spread([...runs.values()].flat().map((run) => run.nodeStartMs), 1)} ms; bao mcp starts two node processes, the relay and then the server`);
for (const [checkout, rows] of runs) {
  console.log(`${checkout}: spawn to initialize ${spread(rows.map((run) => run.initializeMs), 1)} ms; a fresh node requires mcp/server.js in ${spread(rows.map((run) => run.serverLoadMs), 1)} ms; worker RSS after tools/list ${spread(rows.map((run) => run.rssMiB), 1)} MiB`);
}
