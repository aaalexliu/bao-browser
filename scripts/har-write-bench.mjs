#!/usr/bin/env node
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism, loadavg, tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { constants, gzip, zstdCompress } from "node:zlib";

const require = createRequire(import.meta.url);
const checkouts = process.argv.slice(2);
if (!checkouts.length) {
  console.error("usage: node scripts/har-write-bench.mjs <built checkout>...\nTimes RunFiles.writeHar in each checkout in turn, after npm run build:desktop in each.");
  process.exit(2);
}
const ROUNDS = 7;
const WORDS = "get set load render update fetch parse build create remove handle on is has to from with async init state props node list item index value key name type data event error result config option cache store view model route page user account token session request response header body query param field form input button link image style class id ref child parent root next prev first last count size width height top left color text title label message status code time date start end open close show hide enable disable select change click submit reset scroll resize focus blur".split(" ");

function madeUpHar() {
  let seed = 2099;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (below) => Math.floor(rand() * below);
  const pick = (list) => list[int(list.length)];
  const hex = (length) => Array.from({ length }, () => int(16).toString(16)).join("");
  const names = Array.from({ length: 2000 }, () => { const tail = pick(WORDS); return pick(WORDS) + tail[0].toUpperCase() + tail.slice(1) + (rand() < 0.3 ? int(100) : ""); });
  const short = () => "abcdefghijklmnopqrstuvwxyz"[int(26)] + (rand() < 0.4 ? "abcdefghijklmnopqrstuvwxyz0123456789_$"[int(38)] : "");
  const script = () => {
    const kind = rand();
    if (kind < 0.25) return `${short()}.${pick(names)}(${short()},${short()})`;
    if (kind < 0.4) return `function ${short()}(${short()},${short()}){return ${short()}.${pick(names)}}`;
    if (kind < 0.55) return `var ${short()}=${short()}(${int(90000)})`;
    if (kind < 0.7) return `${short()}.${pick(names)}=${rand() < 0.5 ? `"${pick(WORDS)} ${pick(WORDS)} ${pick(WORDS)}"` : rand() < 0.5 ? "!0" : "void 0"}`;
    if (kind < 0.82) return `if(${short()}===${short()}.${pick(names)})return null`;
    if (kind < 0.92) return `${short()}=${short()}?${short()}.${pick(names)}:${short()}[${int(64)}]`;
    return `throw new Error("${pick(WORDS)} ${pick(WORDS)} ${hex(6)}")`;
  };
  const rule = () => `.${pick(names)}${rand() < 0.3 ? ":hover" : ""}{${pick(["display:flex", "position:relative", "margin:0", "padding:8px 16px", `color:#${hex(6)}`, `font-size:${10 + int(20)}px`, `border:1px solid #${hex(3)}`])};${pick(["width:100%", `height:${int(900)}px`, `opacity:.${int(10)}`, `z-index:${int(999)}`, `background:#${hex(6)}`])}}`;
  const row = () => `{"id":"${hex(8)}-${hex(4)}-${hex(4)}","${pick(names)}":${int(100000)},"${pick(names)}":"${pick(WORDS)} ${pick(WORDS)}","updatedAt":"2026-12-${10 + int(15)}T0${int(10)}:${10 + int(50)}:00.000Z","${pick(names)}":${rand() < 0.5}}`;
  const tag = () => `<div class="${pick(names)} ${pick(names)}"><a href="/${pick(WORDS)}/${int(1000)}">${pick(WORDS)} ${pick(WORDS)} ${pick(WORDS)}</a></div>`;
  const body = (piece, join, bytes) => {
    const parts = [];
    for (let size = 0; size < bytes;) {
      const next = parts.length > 8 && rand() < 0.54 ? parts[parts.length - 1 - int(Math.min(parts.length, 200))] : piece();
      parts.push(next);
      size += next.length + join.length;
    }
    return parts.join(join);
  };
  const KINDS = [
    { share: 0.56, mime: "text/javascript", type: "script", ext: "js", piece: script, join: ";", bytes: 16800 },
    { share: 0.09, mime: "application/json", type: "fetch", ext: "json", piece: row, join: ",", bytes: 23400 },
    { share: 0.11, mime: "text/css", type: "stylesheet", ext: "css", piece: rule, join: "", bytes: 11700 },
    { share: 0.02, mime: "text/html", type: "document", ext: "html", piece: tag, join: "\n", bytes: 11000 },
    { share: 0.22, mime: "application/javascript", type: "script", ext: "js", piece: script, join: ";", bytes: 33600 },
  ];
  const started = Date.parse("2026-12-25T08:00:00.000Z");
  const header = (name, value) => ({ name, value });
  const entries = Array.from({ length: 950 }, (_, index) => {
    let at = rand();
    const kind = KINDS.find((item) => (at -= item.share) < 0) ?? KINDS[0];
    const text = body(kind.piece, kind.join, kind.bytes * (0.2 + rand() * 1.6));
    return {
      startedDateTime: new Date(started + index * 137).toISOString(), time: int(4000) / 10, _resourceType: kind.type,
      request: { method: "GET", url: `https://static-${int(6)}.example.test/assets/${pick(names)}.${hex(8)}.${kind.ext}`, httpVersion: "h2", cookies: [], queryString: [], headersSize: -1, bodySize: 0, headers: [
        header("accept", "*/*"), header("accept-language", "en-US,en;q=0.9"), header("referer", `https://www.example.test/${pick(WORDS)}/${int(50)}`),
        header("cookie", `sid=${hex(64)}; csrf=${hex(32)}; prefs=${pick(WORDS)}`), header("user-agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36"),
        header("sec-ch-ua", '"Chromium";v="143", "Not A(Brand";v="24"'), header("sec-fetch-dest", kind.type), header("sec-fetch-mode", "no-cors"), header("sec-fetch-site", "same-site"),
      ] },
      response: { status: 200, statusText: "", httpVersion: "h2", cookies: [], redirectURL: "", headersSize: -1, bodySize: text.length, headers: [
        header("content-type", kind.mime), header("cache-control", "public, max-age=31536000, immutable"), header("etag", `"${hex(32)}"`), header("x-request-id", hex(32)),
        header("content-security-policy", `default-src 'self' https://*.example.test; script-src 'self' 'unsafe-inline' https://static-0.example.test https://static-1.example.test; img-src 'self' data: https:; report-uri /csp/${hex(16)}`),
        header("date", new Date(started + index * 137).toUTCString()), header("server-timing", `edge;dur=${int(90)}, origin;dur=${int(400)}`), header("strict-transport-security", "max-age=63072000; includeSubDomains; preload"),
        header("set-cookie", `track=${hex(96)}; Path=/; Secure; HttpOnly; SameSite=Lax`),
      ], content: { size: text.length, mimeType: kind.mime, text } },
      cache: {}, timings: { blocked: int(50) / 10, dns: -1, connect: -1, send: int(10) / 10, wait: int(3000) / 10, receive: int(500) / 10, ssl: -1 },
    };
  });
  return { log: { version: "1.2", creator: { name: "agent-browser", version: "0.41.2" }, entries } };
}

async function timed(work) {
  let longestGap = 0;
  let last = performance.now();
  const look = () => {
    const now = performance.now();
    longestGap = Math.max(longestGap, now - last);
    last = now;
  };
  const ticker = setInterval(look, 1);
  const start = performance.now();
  await work();
  const ms = performance.now() - start;
  look();
  clearInterval(ticker);
  return { ms, longestGap };
}

const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1];
const spread = (values) => `${median(values).toFixed(1)} (${Math.min(...values).toFixed(1)} to ${Math.max(...values).toFixed(1)}) ms`;
const megabytes = (bytes) => `${(bytes / 1e6).toFixed(2)} MB`;
const load = () => loadavg()[0].toFixed(2);

const har = madeUpHar();
const json = Buffer.from(JSON.stringify(har));
const codecs = [
  { name: "Zstandard level 1", pack: () => promisify(zstdCompress)(json, { params: { [constants.ZSTD_c_compressionLevel]: 1 } }), ms: [], bytes: 0 },
  { name: "gzip level 1", pack: () => promisify(gzip)(json, { level: 1 }), ms: [], bytes: 0 },
];
const sides = checkouts.map((checkout) => ({
  checkout,
  RunFiles: require(path.resolve(checkout, "desktop/dist/desktop/src/recording/run-files.js")).RunFiles,
  write: [], gap: [], files: "",
}));
const stringify = [];
const loadAtStart = load();
for (let round = 0; round < ROUNDS; round++) {
  const alone = await timed(async () => { JSON.stringify(har); });
  if (round > 0) stringify.push(alone.ms);
  for (const codec of codecs) {
    const packed = await timed(async () => { codec.bytes = (await codec.pack()).length; });
    if (round > 0) codec.ms.push(packed.ms);
  }
  for (const side of sides) {
    const home = mkdtempSync(path.join(tmpdir(), "bao-har-bench-"));
    try {
      const run = await timed(() => new side.RunFiles(home, "run-bench").writeHar([har]));
      const folder = path.join(home, "runs", "run-bench");
      side.files = readdirSync(folder).map((name) => `${name} ${megabytes(statSync(path.join(folder, name)).size)}`).join(", ");
      if (round > 0) {
        side.write.push(run.ms);
        side.gap.push(run.longestGap);
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }
}
console.log(`node ${process.version}, ${availableParallelism()} cores, 1-minute load ${loadAtStart} at the start and ${load()} at the end`);
console.log(`a made-up HAR of ${har.log.entries.length} requests, ${megabytes(json.length)} as JSON; ${ROUNDS - 1} writes a checkout after one warm-up each, checkouts taking turns; median (min to max)`);
console.log(`JSON.stringify of that HAR alone blocks for ${spread(stringify)}`);
for (const codec of codecs) console.log(`${codec.name} of that JSON alone, off the main thread: ${megabytes(codec.bytes)} in ${spread(codec.ms)}`);
for (const side of sides) console.log(`${side.checkout}: on disk ${side.files}; write ${spread(side.write)}; longest event-loop gap ${spread(side.gap)}`);
