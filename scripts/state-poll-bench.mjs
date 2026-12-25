#!/usr/bin/env node
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const [mode, countText = "117", keptHome] = process.argv.slice(2);
const count = Number(countText);
if (!["poll", "window"].includes(mode) || !Number.isSafeInteger(count) || count < 1) {
  console.error("usage: node scripts/state-poll-bench.mjs <poll|window> <runs> [library folder to make once and keep]\nRun it in the checkout to measure, after npm run build:desktop.");
  process.exit(2);
}
const dist = path.resolve("desktop/dist");
const chromium = mode === "window" ? require("playwright").chromium : undefined;
const chromiumPath = chromium?.executablePath();

const RUN_SHAPES = [[1,2714],[1,1229],[1,989],[1,4015],[1,3085],[1,1130],[1,2400],[1,1037],[1,2687],[1,2708],[1,2687],[1,1437],[1,1229],[1,2687],[1,5080],[1,2226],[1,2983],[1,1229],[1,495],[1,495],[2,1567],[2,5442],[2,3457],[2,11841],[2,12853],[2,4947],[2,6290],[2,4153],[2,4028],[2,1516],[2,5076],[2,6127],[2,3645],[2,6055],[2,6534],[2,14860],[2,15544],[2,5090],[2,1516],[2,1516],[2,2814],[2,1516],[2,5112],[2,5096],[2,5512],[2,630],[3,7213],[3,7306],[3,5241],[3,57649],[3,81470],[3,81470],[4,45128],[4,17927],[4,15260],[4,17894],[4,138893],[4,57444],[4,29780],[4,15264],[4,13834],[4,17908],[4,18407],[4,13705],[4,17897],[4,17562],[4,50045],[4,8961],[4,8001],[4,13818],[4,128972],[4,13801],[4,53904],[4,128910],[4,13860],[4,13797],[4,42196],[4,30009],[4,18407],[4,18407],[4,13789],[4,21376],[5,26129],[5,473790],[5,11415],[5,17548],[5,16230],[5,705025],[5,10255],[6,18549],[6,98372],[6,138900],[6,11875],[6,15525],[7,39551],[7,167724],[9,95223],[9,1535],[12,72179],[14,50706],[17,980241],[30,82505],[55,411247],[58,8001],[60,303177],[86,822860],[88,684831],[97,472137],[98,638808],[98,648771],[110,1165440],[149,294316],[160,929160],[161,856444],[176,822824],[176,872438],[222,2628577]];
const SNAPSHOT_LINE = '- link "Statements and tax documents for account ending 4471" [ref=e118] [cursor=pointer]\n';

function madeUpRun(index, steps, bytes, at) {
  const stdoutBytes = Math.max(0, Math.floor((bytes - 700) / steps) - 900);
  const site = `site-${index % 40}.example`;
  const failed = index % 7 === 3;
  return {
    schema: "bao.run/v4", id: runId(index), kind: "capture", pageEngine: "agent-browser", workflowId: "agent-browser",
    ...(index % 5 === 0 ? {} : { task: `Download the statements for account ${index}` }), status: failed ? "failed" : "passed", at,
    steps: Array.from({ length: steps }, (_, i) => {
      const command = i === 0 ? "open" : i % 3 === 1 ? "snapshot" : "click";
      const startedAt = at + i * 4000;
      const stepFailed = i % 37 === 36 || (failed && i === steps - 1);
      return {
        id: `s${i + 1}`, label: `${command} step ${i + 1}`,
        caption: { text: i === 0 ? `Opened ${site}` : "Clicked the Statements link" },
        status: stepFailed ? "failed" : "passed", ...(stepFailed ? { reason: "The Statements link is gone." } : {}), startedAt, endedAt: startedAt + 1800,
        afterShot: `s${i + 1}-after.jpg`, outputTokens: 700,
        summary: { url: `https://${site}/accounts/${i}`, title: "Accounts" },
        native: {
          command, args: i === 0 ? [`https://${site}/`] : command === "click" ? ["@e118"] : ["-i"],
          results: [{ stdout: SNAPSHOT_LINE.repeat(Math.ceil(stdoutBytes / SNAPSHOT_LINE.length)).slice(0, stdoutBytes), stderr: "", exitCode: 0 }],
          isError: stepFailed, screenshots: [],
        },
      };
    }),
    envelope: failed ? { status: "failed" } : { status: "passed", reason: "Saved 9 statements to the Downloads folder." },
  };
}

function runId(index) {
  return `run-${String(index).padStart(8, "0")}-0000-4000-8000-000000000000`;
}

function makeLibrary(home) {
  mkdirSync(path.join(home, "runs"), { recursive: true });
  const noon = Date.UTC(2026, 11, 24, 12);
  for (let i = 0; i < count; i++) {
    const [steps, bytes] = RUN_SHAPES[(i * 37) % RUN_SHAPES.length];
    writeFileSync(path.join(home, "runs", `${runId(i)}.json`), JSON.stringify(madeUpRun(i, steps, bytes, noon - i * 3_600_000), null, 2));
  }
  writeFileSync(path.join(home, "settings.json"), JSON.stringify({ welcomeTour: "finished" }));
}

const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1];
const spread = (values, unit) => `${median(values).toFixed(1)} ${unit} (range ${Math.min(...values).toFixed(1)} to ${Math.max(...values).toFixed(1)}, n=${values.length})`;

async function poll(port, runsDir) {
  const fs = require("node:fs");
  const readFileSync = fs.readFileSync;
  let runFilesRead = 0;
  fs.readFileSync = (file, ...rest) => {
    if (typeof file === "string" && path.dirname(file) === runsDir) runFilesRead += 1;
    return readFileSync(file, ...rest);
  };
  const wall = [], cpu = [], reads = [];
  let last = {}, firstPollMs = 0;
  for (let i = 0; i < 17; i++) {
    runFilesRead = 0;
    const cpuStart = process.cpuUsage(), start = process.hrtime.bigint();
    const response = await fetch(`http://127.0.0.1:${port}/api/state`);
    const body = Buffer.from(await response.arrayBuffer());
    const end = process.hrtime.bigint(), used = process.cpuUsage(cpuStart);
    const answer = JSON.parse(body.toString());
    last = { status: response.status, ...(response.ok ? { runsListed: answer.runs.length } : { error: answer.error }), payloadKB: +(body.length / 1000).toFixed(1), stepOutputInPayload: body.includes("Statements and tax documents") };
    if (i === 0) firstPollMs = +(Number(end - start) / 1e6).toFixed(1);
    if (i < 2) continue;
    wall.push(Number(end - start) / 1e6);
    cpu.push((used.user + used.system) / 1000);
    reads.push(runFilesRead);
  }
  fs.readFileSync = readFileSync;
  return { ...last, firstPollMs, runFilesReadPerPoll: median(reads), wall: spread(wall, "ms"), cpu: spread(cpu, "ms") };
}

async function idleWindow(app) {
  const browser = await chromium.launch({ headless: true, executablePath: chromiumPath });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 820 } });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    await cdp.send("Network.enable");
    let polls = 0, bytes = 0;
    const statePolls = new Set();
    cdp.on("Network.responseReceived", (event) => {
      if (!event.response.url.endsWith("/api/state")) return;
      polls += 1;
      statePolls.add(event.requestId);
    });
    cdp.on("Network.loadingFinished", (event) => { if (statePolls.has(event.requestId)) bytes += event.encodedDataLength; });
    const opened = Date.now();
    await page.goto(`http://127.0.0.1:${app.port}`);
    const rows = page.locator("#runs [data-open-run]");
    const loaded = await rows.first().waitFor({ timeout: 60_000 }).then(() => true, () => false);
    if (!loaded) return { listLoaded: false, windowSays: (await page.locator("#main").innerText()).replace(/\s+/g, " ").slice(0, 120) };
    const firstListMs = Date.now() - opened;
    const listSha256 = createHash("sha256").update(await page.locator("#runs").innerHTML()).digest("hex").slice(0, 12);
    const metrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((metric) => [metric.name, metric.value]));
    await page.waitForTimeout(3000);
    const before = await metrics(), serverBefore = process.cpuUsage(), pollsBefore = polls, bytesBefore = bytes, start = Date.now();
    await page.waitForTimeout(20_000);
    const after = await metrics(), server = process.cpuUsage(serverBefore), seconds = (Date.now() - start) / 1000;
    return {
      listLoaded: true, firstListMs, rows: await rows.count(), listSha256, idleSeconds: +seconds.toFixed(1), polls: polls - pollsBefore,
      mbPerMinute: +(((bytes - bytesBefore) / 1e6) * 60 / seconds).toFixed(1),
      serverCpuPct: +((((server.user + server.system) / 1e6) / seconds) * 100).toFixed(1),
      pageCpuPct: +(((after.TaskDuration - before.TaskDuration) / seconds) * 100).toFixed(1),
      pageHeapMB: Math.round(after.JSHeapUsedSize / 1e6),
      rewrittenRunShown: await rewrittenRunShown(app, page),
    };
  } finally {
    await browser.close();
  }
}

async function rewrittenRunShown(app, page) {
  const recording = { ...madeUpRun(0, 2, 12_000, Date.now()), id: "run-being-recorded", status: "recording" };
  const oneMoreStep = { ...recording.steps[1], id: "s3", status: "failed", reason: "The Statements link is gone." };
  const recorded = { ...recording, status: "passed", steps: [...recording.steps, oneMoreStep] };
  const row = page.locator('#runs [data-open-run="run-being-recorded"]').first();
  const waits = [];
  try {
    for (const [run, rowSays] of [[recording, "Recording"], [recorded, "1 failed"], [recording, "Recording"], [recorded, "1 failed"], [recording, "Recording"]]) {
      const saved = Date.now();
      app.library.saveRun(run);
      await row.filter({ hasText: rowSays }).waitFor({ timeout: 60_000 });
      waits.push(Date.now() - saved);
    }
  } finally {
    rmSync(path.join(app.library.root, "runs", "run-being-recorded.json"), { force: true });
  }
  return spread(waits, "ms");
}

const home = keptHome ? path.resolve(keptHome) : mkdtempSync(path.join(tmpdir(), "bao-state-poll-"));
if (!existsSync(path.join(home, "runs"))) makeLibrary(home);
process.env.HOME = home;
process.env.BAO_HOME = home;
const { startApp } = require(path.join(dist, "desktop/src/app/server.js"));
const app = await startApp({ home, port: 0, extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
try {
  const result = mode === "poll" ? await poll(app.port, path.join(home, "runs")) : await idleWindow(app);
  console.log(JSON.stringify({ build: dist, runs: count, ...result }));
} finally {
  await app.close();
  if (!keptHome) rmSync(home, { recursive: true, force: true });
}
process.exit(0);
