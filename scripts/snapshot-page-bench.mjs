#!/usr/bin/env node
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { loadavg, tmpdir } from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";

const require = createRequire(import.meta.url);
const [shape, runsText = "5"] = process.argv.slice(2);
const runs = Number(runsText);
if (!["many-files", "one-file"].includes(shape) || !Number.isSafeInteger(runs) || runs < 1) {
  console.error("usage: node scripts/snapshot-page-bench.mjs <many-files|one-file> [runs]\nRun it in the checkout to measure, after npm run build:desktop.");
  process.exit(2);
}
const dist = path.resolve("desktop/dist");

const BOUNDARY = "----MultipartBoundary--made-up----";
const SITE = "https://shop.example";

function storedFile(type, encoding, { id, location }, body) {
  return [`--${BOUNDARY}`, `Content-Type: ${type}`, ...(id ? [`Content-ID: <${id}>`] : []), `Content-Transfer-Encoding: ${encoding}`, ...(location ? [`Content-Location: ${location}`] : []), "", body, ""].join("\r\n");
}

const quotedPrintable = (text) => text.replace(/=/g, "=3D");

function madeUpBytes(seed, length) {
  const blocks = [];
  for (let block = 0; block * 64 < length; block++) blocks.push(createHash("sha512").update(`${seed}:${block}`).digest());
  return Buffer.concat(blocks).subarray(0, length);
}

function archive(files) {
  return ["From: <Saved by Blink>", `Snapshot-Content-Location: ${SITE}/orders`, "Subject: Orders", "MIME-Version: 1.0", "Content-Type: multipart/related;", "\ttype=\"text/html\";", `\tboundary="${BOUNDARY}"`, "", "", ""].join("\r\n")
    + files.join("") + `--${BOUNDARY}--\r\n`;
}

function manyFiles() {
  const sheets = Array.from({ length: 494 }, (_, sheet) => storedFile("text/css", "quoted-printable", { location: `cid:css-${sheet}@mhtml.blink` }, quotedPrintable(
    Array.from({ length: 26 }, (_, rule) => `.c${sheet}-${rule}{color:rgb(${rule},${sheet % 255},5);margin:${rule}px;padding:${rule % 7}px ${sheet % 5}px;border:1px solid rgba(${sheet % 255},${rule},9,0.5);font:400 ${12 + rule % 6}px/1.4 system-ui,sans-serif;background:${rule === 0 && sheet % 20 === 0 ? `url("${SITE}/asset/${sheet % 29}.png")` : "none"}}`).join("\n"))));
  const pictures = Array.from({ length: 29 }, (_, picture) => storedFile("image/png", "base64", { location: `${SITE}/asset/${picture}.png` }, madeUpBytes(`picture ${picture}`, 46_000).toString("base64")));
  const frames = Array.from({ length: 23 }, (_, frame) => storedFile("text/html", "quoted-printable", { id: `frame-${frame}@mhtml.blink`, location: `${SITE}/frame/${frame}` }, quotedPrintable(
    `<html><head><link rel="stylesheet" href="cid:css-${frame}@mhtml.blink"></head><body>${Array.from({ length: 230 }, (_, line) => `<p class="c${frame}-${line % 26}">Frame ${frame} line ${line}: order status in progress, expected to arrive by Friday.</p>`).join("")}<img src="${SITE}/asset/${frame % 29}.png"></body></html>`)));
  const rows = Array.from({ length: 5750 }, (_, row) => `<div class="order c${row % 494}-${row % 26}" data-key="${createHash("sha512").update(`row ${row}`).digest("hex").repeat(4)}"><h2>Order ${row}</h2><a href="https://ledger.example/detail/${row}">Detail for ${row}</a><p class="badge" title='Status (${row})'>Order status: in progress. Expected to arrive by Friday. Check the latest status here.</p></div>`).join("\n");
  const page = `<!DOCTYPE html><html><head><meta charset="UTF-8">${Array.from({ length: 494 }, (_, sheet) => `<link rel="stylesheet" href="cid:css-${sheet}@mhtml.blink" />`).join("")}</head><body><h1>Orders</h1>${rows}${Array.from({ length: 29 }, (_, picture) => `<img src="${SITE}/asset/${picture}.png">`).join("")}${Array.from({ length: 23 }, (_, frame) => `<iframe src="cid:frame-${frame}@mhtml.blink"></iframe>`).join("")}</body></html>`;
  return { embeddedFiles: sheets.length + pictures.length + frames.length, data: archive([storedFile("text/html", "quoted-printable", { id: "frame-MAIN@mhtml.blink", location: `${SITE}/orders` }, quotedPrintable(page)), ...sheets, ...pictures, ...frames]) };
}

function oneFile() {
  const links = Array.from({ length: 93_000 }, (_, link) => `<a href="${SITE}/detail/${link}" title='Order ${link}' style="background:url(row-${link}.png)">Order &quot;${link}&quot;</a>`).join("");
  const page = `<!DOCTYPE html><html><body><p>${links}</p><img src="${SITE}/logo.png"></body></html>`;
  return { embeddedFiles: 1, data: archive([storedFile("text/html", "quoted-printable", { location: `${SITE}/orders` }, quotedPrintable(page)), storedFile("image/png", "base64", { location: `${SITE}/logo.png` }, madeUpBytes("logo", 46_000).toString("base64"))]) };
}

const CLIENT = `
const { parentPort, workerData } = require("node:worker_threads");
const { createHash } = require("node:crypto");
const { origin, pagePath, runs } = workerData;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
(async () => {
  const results = [];
  for (let run = 0; run <= runs; run++) {
    let polling = true, pageSent = Infinity, longestStateMs = 0, statePolls = 0;
    const poller = (async () => {
      while (polling) {
        const sent = performance.now();
        const reply = await fetch(origin + "/api/state");
        await reply.arrayBuffer();
        if (!reply.ok) throw new Error("GET /api/state answered " + reply.status);
        if (sent >= pageSent) {
          statePolls += 1;
          longestStateMs = Math.max(longestStateMs, performance.now() - sent);
        }
        await sleep(5);
      }
    })();
    await sleep(200);
    pageSent = performance.now();
    const reply = await fetch(origin + pagePath);
    const body = Buffer.from(await reply.arrayBuffer());
    const pageMs = performance.now() - pageSent;
    polling = false;
    await poller;
    results.push({ pageMs, longestStateMs, statePolls, status: reply.status, policy: reply.headers.get("content-security-policy") || "", bytes: body.length, dataUris: body.toString("latin1").split(";base64,").length - 1, sha256: createHash("sha256").update(body).digest("hex").slice(0, 12) });
  }
  parentPort.postMessage(results);
})();
`;

const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1];
const spread = (values) => `${Math.round(median(values))} ms (range ${Math.round(Math.min(...values))} to ${Math.round(Math.max(...values))}, n=${values.length})`;

const home = mkdtempSync(path.join(tmpdir(), "bao-snapshot-page-"));
const chrome = path.join(home, "chrome");
mkdirSync(chrome);
Object.assign(process.env, { HOME: home, BAO_HOME: home, BAO_CHROME_USER_DATA: chrome, BAO_AGENT_BROWSER_PROFILE_ROOT: chrome });
const { RunFiles } = require(path.join(dist, "desktop/src/recording/run-files.js"));
const { startApp } = require(path.join(dist, "desktop/src/app/server.js"));
const { embeddedFiles, data } = shape === "many-files" ? manyFiles() : oneFile();
const files = new RunFiles(home, "run-1");
const after = await files.writePage("command-1", "after", { state: {}, ms: 1, mhtml: { data } });
await files.writeStep({ schema: "bao.step-record/v1", id: "command-1", command: "snapshot", args: [], status: "passed", startedAt: "2026-12-25T12:00:00.000Z", waits: [], network: { entries: [] }, page: { after } });
const app = await startApp({ home, port: 0, extensionHost: false, chromeProfilesRoot: chrome });
try {
  const loadBefore = loadavg()[0];
  const client = new Worker(CLIENT, { eval: true, workerData: { origin: `http://127.0.0.1:${app.port}`, pagePath: "/api/runs/run-1/steps/command-1/after.html", runs } });
  const [first, ...rest] = await new Promise((resolve, reject) => client.once("message", resolve).once("error", reject));
  for (const result of [first, ...rest]) {
    if (result.status !== 200 || result.statePolls < 1 || !result.policy.startsWith("sandbox;") || result.sha256 !== first.sha256) throw new Error(`a reply differs: ${JSON.stringify(result)}`);
  }
  console.log(JSON.stringify({
    build: dist, shape, embeddedFiles, archiveMB: +(data.length / 1e6).toFixed(2), pageMB: +(first.bytes / 1e6).toFixed(2), dataUris: first.dataUris, pageSha256: first.sha256,
    firstPageMs: Math.round(first.pageMs), firstLongestStateWaitMs: Math.round(first.longestStateMs),
    page: spread(rest.map((result) => result.pageMs)), longestStateWait: spread(rest.map((result) => result.longestStateMs)),
    load1m: `${loadBefore.toFixed(1)} to ${loadavg()[0].toFixed(1)}`,
  }));
} finally {
  await app.close();
  rmSync(home, { recursive: true, force: true });
}
process.exit(0);
