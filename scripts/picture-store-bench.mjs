#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { link } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const [keptHome] = process.argv.slice(2);
const dist = path.resolve("desktop/dist");
if (!existsSync(path.join(dist, "desktop/src/engines/agent-browser-record.js"))) {
  console.error("usage: node scripts/picture-store-bench.mjs [library folder to make and keep]\nRun it in the checkout, after npm run build:desktop.");
  process.exit(2);
}
const sharp = require("sharp");
const { AgentBrowserRun } = require(path.join(dist, "desktop/src/engines/agent-browser-record.js"));

const PAGES = [0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4, 5, 5, 5, 6, 6, 6, 7, 7, 7, 8, 8, 8, 0, 0, 0];
const TIMED_CALLS = 300;
const READ = [{ stdout: "", stderr: "", exitCode: 0 }];

function madeUpPage(page, format) {
  const width = 1280, height = 720, raw = Buffer.alloc(width * height * 3, 244);
  let seed = 1 + page;
  for (let row = 80; row < 240; row++) {
    for (let i = row * width * 3; i < (row + 1) * width * 3; i++) {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      raw[i] = seed >> 16;
    }
  }
  const image = sharp(raw, { raw: { width, height, channels: 3 } });
  return format === "png" ? image.png().toBuffer() : image.jpeg({ quality: 80 }).toBuffer();
}

const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1];
const spread = (values) => `${median(values).toFixed(3)} ms (range ${Math.min(...values).toFixed(3)} to ${Math.max(...values).toFixed(3)}, n=${values.length})`;

async function timed(work) {
  const start = process.hrtime.bigint();
  await work();
  return Number(process.hrtime.bigint() - start) / 1e6;
}

async function storedRun(home, format, pages) {
  const run = new AgentBrowserRun(home);
  const steps = [];
  for (const page of PAGES) {
    const step = run.begin("snapshot", []);
    steps.push(await timed(() => run.complete(step, READ, home, () => Promise.resolve(pages[page]))));
  }
  await run.finish();
  const dir = path.join(home, "shots", "runs", run.id);
  const files = readdirSync(dir).map((name) => statSync(path.join(dir, name)));
  return {
    format, runId: run.id, pictures: files.length, pagesShown: new Set(PAGES).size, filesStored: new Set(files.map((file) => file.ino)).size,
    bytesNamed: files.reduce((sum, file) => sum + file.size, 0),
    duKB: Number(execFileSync("du", ["-sk", dir], { encoding: "utf8" }).split(/\s/)[0]),
    recordingOneStep: spread(steps),
  };
}

async function pictureCalls(home, format, picture) {
  const run = new AgentBrowserRun(home);
  const changed = [], repeated = [], hash = [], hardLink = [];
  const stored = (step) => path.join(home, "shots", "runs", run.id, `${step.id}-after.${format}`);
  for (let i = 0; i < TIMED_CALLS; i++) {
    const bytes = Buffer.concat([picture, Buffer.from(String(i))]);
    const first = run.begin("snapshot", []), second = run.begin("snapshot", []);
    changed.push(await timed(() => run.picture(first, bytes, "after")));
    repeated.push(await timed(() => run.picture(second, bytes, "after")));
    hash.push(await timed(() => createHash("sha256").update(bytes).digest("hex")));
    hardLink.push(await timed(() => link(stored(second), `${stored(second)}.link`)));
  }
  return { format, pictureBytes: picture.length, changedPicture: spread(changed), repeatedPicture: spread(repeated), sha256Alone: spread(hash), hardLinkAlone: spread(hardLink) };
}

const scratch = mkdtempSync(path.join(tmpdir(), "bao-picture-store-"));
const home = keptHome ? path.resolve(keptHome) : path.join(scratch, "library");
mkdirSync(home, { recursive: true });
try {
  for (const format of ["png", "jpg"]) {
    const pages = await Promise.all([...new Set(PAGES)].map((page) => madeUpPage(page, format)));
    console.log(JSON.stringify(await storedRun(home, format, pages)));
    console.log(JSON.stringify(await pictureCalls(path.join(scratch, "timed"), format, pages[0])));
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
