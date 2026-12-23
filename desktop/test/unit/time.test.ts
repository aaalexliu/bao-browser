import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { emptyLogin, loginsScreen } from "../../src/app/browser/logins-view";
import { consolePane, importCard, networkPane, runsList } from "../../src/app/browser/views";

const AT = Date.parse("2026-10-22T04:50:16.442Z");
const NOW = Date.parse("2026-10-22T05:13:00.000Z");

const ISO_Z = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z/;
const ISO_DAY = /\b\d{4}-\d{2}-\d{2}\b/;
const BARE_CLOCK = /\b\d{1,2}:\d{2}\s*(?:AM|PM)\b(?!\s*(?:[A-Z]{2,5}|GMT[+-]?\d{0,2}|UTC))/;

test("clock times use the machine zone and a recent row says how long ago", () => {
  const compiled = path.resolve(__dirname, "../../src/v1/time.js");
  assert.equal(zoned(compiled, `formatClock(${AT})`, "America/New_York"), "Oct 22, 12:50 AM EDT");
  const utc = zoned(compiled, `formatClock(${AT})`, "UTC");
  assert.match(utc, /4:50 AM/);
  assert.match(utc, /UTC|GMT/);
  assert.equal(utc.includes("12:50"), false);
  assert.equal(zoned(compiled, `formatWhen(${AT - 3 * 60 * 1000}, ${AT})`, "America/New_York"), "3 min ago · Oct 22, 12:47 AM EDT");
  assert.equal(zoned(compiled, `formatWhen(${AT - 20 * 1000}, ${AT})`, "America/New_York"), "just now · Oct 22, 12:49 AM EDT");
  assert.equal(zoned(compiled, `formatWhen(${AT}, ${NOW})`, "America/New_York"), "23 min ago · Oct 22, 12:50 AM EDT");
});

test("rendered pages have no ISO timestamp and no clock without a zone", () => {
  const login = emptyLogin();
  login.saved = [{
    origin: "https://example.com",
    probeUrl: "",
    signedInSelector: "",
    signedInText: "",
    botCookies: "skip",
    origins: [],
    lastProbeAt: AT,
  }];
  const pages = [
    runsList([{ id: "run-new", workflowId: "wf", status: "passed", at: AT, steps: [] }], "", NOW),
    importCard({ phase: "done", audit: { domain: "example.com", count: 1, at: AT } }),
    loginsScreen(login),
    consolePane([{ stepId: "s1", type: "info", text: "ready", ts: AT }], "s1"),
    networkPane([{ stepId: "s1", method: "GET", url: "http://127.0.0.1/fixture", status: 200, ts: AT }], "s1"),
  ].join("\n");

  assertNoRawTimes(pages);
  assert.match(pages, /Oct 22,/);
  assert.match(pages, /(UTC|GMT|EDT|EST|CDT|CST|MDT|MST|PDT|PST)/);

  assert.throws(() => assertNoRawTimes("<p>2026-10-22T04:50:16.442Z</p>"), /ISO Z timestamp/);
  assert.throws(() => assertNoRawTimes("<p>2026-10-22</p>"), /ISO date/);
  assert.throws(() => assertNoRawTimes("<time>4:50 AM</time>"), /no zone/);
  assertNoRawTimes("<time>Oct 22, 12:50 AM EDT</time>");
  assertNoRawTimes("<time>Oct 22, 4:50 AM UTC</time>");
  assertNoRawTimes("<time>Oct 22, 4:50 AM GMT-4</time>");
});

function assertNoRawTimes(html: string): void {
  const iso = html.match(ISO_Z);
  assert.equal(iso, null, `ISO Z timestamp in a rendered page: ${iso?.[0] ?? ""}`);
  const day = html.match(ISO_DAY);
  assert.equal(day, null, `ISO date in a rendered page: ${day?.[0] ?? ""}`);
  const bare = html.match(BARE_CLOCK);
  assert.equal(bare, null, `clock with no zone in a rendered page: ${bare?.[0] ?? ""}`);
}

function zoned(compiled: string, call: string, tz: string): string {
  const result = spawnSync(process.execPath, ["-e", `process.stdout.write(String(require(${JSON.stringify(compiled)}).${call}))`], {
    env: { ...process.env, TZ: tz },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout;
}
