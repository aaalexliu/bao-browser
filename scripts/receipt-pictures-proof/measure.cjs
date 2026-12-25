const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const assert = require("node:assert/strict");
const playwright = require("playwright");
const sharp = require("sharp");

const [engineName = "chromium", runs = "5", ...sizes] = process.argv.slice(2);
const engine = playwright[engineName];
if (!engine || !sizes.length) {
  console.error("usage: node scripts/receipt-pictures-proof/measure.cjs <chromium|webkit> <opens a side> <steps in the run>...");
  process.exit(2);
}
const home = fs.mkdtempSync(path.join(os.tmpdir(), "bao-receipt-pictures-"));
process.env.HOME = process.env.BAO_HOME = home;
for (const key of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GROQ_API_KEY", "XAI_API_KEY", "CURSOR_API_KEY"]) delete process.env[key];
const { startApp } = require(path.join(__dirname, "../../desktop/dist/desktop/src/app/server.js"));

const HIDDEN_PICTURE_MARKS = [
  [' alt="" loading="lazy" data-before=', ' alt="" data-before='],
  ['alt="${esc(shotAlt)}" loading="lazy">', 'alt="${esc(shotAlt)}">'],
  ['alt="${esc(label)}" loading="lazy">', 'alt="${esc(label)}">'],
  ['img.loading = "lazy";', ""],
];

const sent = { responses: 0, bytes: 0 };
const end = http.ServerResponse.prototype.end;
http.ServerResponse.prototype.end = function (body, ...rest) {
  if (this.req.url.startsWith("/api/runs/long")) {
    sent.responses++;
    sent.bytes += Buffer.byteLength(body);
  }
  return end.call(this, body, ...rest);
};

function withoutHiddenPictureMarks(script) {
  return HIDDEN_PICTURE_MARKS.reduce((text, [mark, plain]) => {
    assert.equal(text.split(mark).length, 2, `app.js holds ${mark} once`);
    return text.replace(mark, plain);
  }, script);
}

async function noisePicture() {
  const raw = Buffer.alloc(1280 * 800 * 3, 255);
  let seed = 1;
  for (let i = 0; i < raw.length / 4; i++) raw[i] = (seed = seed * 16807 % 2147483647) % 256;
  return sharp(raw, { raw: { width: 1280, height: 800, channels: 3 } }).jpeg({ quality: 82 }).toBuffer();
}

function plantRun(app, steps, picture) {
  const shots = path.join(home, "shots", "runs", "long");
  fs.rmSync(shots, { recursive: true, force: true });
  fs.mkdirSync(shots, { recursive: true });
  app.library.saveRun({ id: "long", workflowId: "agent-browser", kind: "capture", pageEngine: "agent-browser", status: "passed", at: 1000, task: `Run of ${steps}`,
    steps: Array.from({ length: steps }, (_, index) => {
      const n = index + 1;
      fs.writeFileSync(path.join(shots, `command-${n}-after.jpg`), picture);
      return { id: `command-${n}`, afterShot: `command-${n}-after.jpg`, status: "passed", label: `Click Row ${n}`, startedAt: n * 1000, endedAt: n * 1000 + 400,
        native: { command: "click", args: [`@e${n}`], results: [{ stdout: `row ${n} ${"x".repeat(10900)}`, stderr: "", exitCode: 0 }] },
        summary: { text: "", page: { title: `Page ${Math.ceil(n / 2)}`, url: `https://fixture.test/${Math.ceil(n / 2)}` } } };
    }) });
}

async function rendererPids(browser, others) {
  if (engineName === "chromium") {
    const session = await browser.newBrowserCDPSession();
    const { processInfo } = await session.send("SystemInfo.getProcessInfo");
    await session.detach();
    return processInfo.filter((info) => info.type === "renderer").map((info) => info.id);
  }
  return webContentPids().filter((pid) => !others.includes(pid));
}

function webContentPids() {
  const root = path.dirname(engine.executablePath());
  return execFileSync("ps", ["-axo", "pid=,command="]).toString().split("\n")
    .filter((line) => line.includes(root) && line.includes("WebKit.WebContent"))
    .map((line) => Number(line.trim().split(/\s+/)[0]));
}

function residentMb(pids) {
  if (!pids.length) return 0;
  const rows = execFileSync("ps", ["-o", "rss=", "-p", pids.join(",")]).toString().trim().split(/\s+/).map(Number);
  return rows.reduce((sum, kb) => sum + kb, 0) / 1024;
}

async function openOnce(base, steps, side) {
  const others = engineName === "chromium" ? [] : webContentPids();
  const browser = await engine.launch({ headless: true, executablePath: engine.executablePath() });
  const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 1280, height: 860 } });
  const seen = { requests: 0, pictures: new Set(), errors: [], pending: 0, last: Date.now() };
  const ours = (request) => new URL(request.url()).pathname.startsWith("/api/runs/long");
  const settle = () => { seen.pending--; seen.last = Date.now(); };
  page.on("pageerror", (error) => seen.errors.push(String(error)));
  page.on("request", (request) => { if (ours(request)) seen.pending++; });
  page.on("requestfailed", (request) => { if (ours(request)) { settle(); seen.errors.push(`${request.url()} ${request.failure()?.errorText}`); } });
  page.on("requestfinished", async (request) => {
    if (!ours(request)) return;
    const response = await request.response();
    seen.requests++;
    const picture = /\/shots\/command-(\d+)-after\.jpg$/.exec(request.url());
    if (picture) seen.pictures.add(Number(picture[1]));
    if (response.status() >= 400) seen.errors.push(`${request.url()} ${response.status()}`);
    settle();
  });
  const quiet = async () => { while (seen.pending > 0 || Date.now() - seen.last < 750) await new Promise((resolve) => setTimeout(resolve, 50)); };
  try {
    if (side === "before") await page.route("**/app.js", async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: withoutHiddenPictureMarks(await response.text()) });
    });
    await page.goto(base);
    await page.waitForSelector('#run-host[data-run="starter"]', { state: "attached" });
    sent.responses = sent.bytes = 0;
    const pids = await rendererPids(browser, others);
    const memoryBefore = residentMb(pids);
    await page.evaluate(() => document.querySelector('[data-open-run="long"]').click());
    await page.waitForFunction(() => [".receipt-proof img", "#player-picture"].every((selector) => document.querySelector(`#run-host[data-run="long"] ${selector}`)?.naturalWidth > 0), null, { timeout: 120_000 });
    await quiet();
    assert.equal(sent.responses, seen.requests);
    const open = { requests: seen.requests, pictures: seen.pictures.size, megabytes: sent.bytes / 1e6, memoryMb: residentMb(pids) - memoryBefore };
    const onOpen = [...seen.pictures].sort((a, b) => a - b);
    const shown = await page.evaluate(() => ({
      rows: document.querySelectorAll(".receipt-list li[data-step]").length,
      inspectorPictures: document.querySelectorAll(".receipt-steps details img").length,
      frames: document.querySelectorAll("#filmstrip img").length,
      player: document.querySelector("#player-count").textContent,
    }));
    assert.deepEqual(shown, { rows: steps, inspectorPictures: steps, frames: steps, player: `1 / ${steps}` });
    const picked = { frame: Math.min(steps, 3), inspector: Math.min(steps, 5), player: Math.min(steps, 7) };
    const later = await page.evaluate(async (picked) => {
      const loaded = async (img) => { while (!img.naturalWidth) await new Promise((resolve) => setTimeout(resolve, 20)); return Number(img.currentSrc.split("-").at(-2)); };
      document.querySelector("#receipt-details").open = true;
      document.querySelector("#run-evidence").open = true;
      const film = document.querySelector(`#filmstrip [data-select-step="command-${picked.frame}"]`);
      film.scrollIntoView();
      const frame = await loaded(film.querySelector("img"));
      const row = document.querySelector(`#receipt-step-${picked.inspector} details`);
      row.open = true;
      row.scrollIntoView();
      const inspector = await loaded(row.querySelector("img"));
      const seek = document.querySelector("#player-seek");
      seek.value = String(picked.player);
      seek.dispatchEvent(new Event("input"));
      const player = await loaded(document.querySelector("#player-picture"));
      return { frame, inspector, player };
    }, picked);
    assert.deepEqual(later, picked);
    await quiet();
    assert.deepEqual(seen.errors, []);
    return { ...open, stepsPicturedOnOpen: onOpen.length > 6 ? "all" : onOpen.join(" "), picturesAfterShowingThree: seen.pictures.size };
  } finally {
    await browser.close();
  }
}

function spread(values, digits) {
  const sorted = [...values].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  return `${median.toFixed(digits)} (${sorted[0].toFixed(digits)} to ${sorted.at(-1).toFixed(digits)})`;
}

async function main() {
  const app = await startApp({ home, port: 0, extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  const base = `http://127.0.0.1:${app.port}`;
  const picture = await noisePicture();
  app.library.saveRun({ id: "starter", workflowId: "agent-browser", kind: "capture", pageEngine: "agent-browser", status: "passed", at: Date.now(), task: "Starter", steps: [] });
  console.log(`${engineName} ${engine.executablePath()}`);
  console.log(`picture ${picture.length} bytes a step, ${runs} opens a side, sides taken in turn, ${execFileSync("uptime").toString().trim()}`);
  const table = [];
  try {
    for (const size of sizes.map(Number)) {
      plantRun(app, size, picture);
      const samples = { before: [], after: [] };
      for (let run = 0; run < Number(runs); run++) {
        for (const side of ["before", "after"]) {
          const sample = await openOnce(base, size, side);
          samples[side].push(sample);
          console.log(JSON.stringify({ steps: size, side, ...sample }));
        }
      }
      for (const side of ["before", "after"]) {
        const of = (key, digits) => spread(samples[side].map((sample) => sample[key]), digits);
        table.push({ steps: size, side, "requests on open": of("requests", 0), "pictures on open": of("pictures", 0), "MB on open": of("megabytes", 1), "renderer MB added": of("memoryMb", 0) });
      }
    }
  } finally {
    await app.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
  console.log(`median (least to most) of ${runs} opens`);
  console.table(table);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
