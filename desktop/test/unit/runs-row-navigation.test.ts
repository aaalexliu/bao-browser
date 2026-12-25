import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { Route } from "playwright";
import { startApp } from "../../src/app/server";
import { testChromium } from "../../src/chrome/test-browser";
import { formatClock } from "../../src/v1/time";
import { scaledMs } from "../runtime";

test("historical live sessions create no rows or attention, and stored waits keep their clock text", { timeout: scaledMs(30_000) }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-live-row-"));
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  const app = await startApp({ home, extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  app.library.updateSettings({ welcomeTour: "finished" });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  try {
    const file = path.join(home, "live-session", "session.json");
    await mkdir(path.dirname(file), { recursive: true });
    const session = { id: "live-row", status: "needs_human", intent: "Review the class schedule", host: "fixture.test", updatedAt: 1000, note: "Press Reserve yourself.", steps: [], audit: [] };
    await writeFile(file, JSON.stringify(session));
    const page = await browser.newPage({ viewport: { width: 720, height: 820 } });
    await page.goto(`http://127.0.0.1:${app.port}`);
    await page.locator('#runs-welcome').waitFor();
    const row = page.locator('#runs [data-screen="live"]');
    assert.equal(await row.count(), 0);
    assert.equal(await page.locator('#needs-you-heading .run-count').innerText(), "0");
    assert.equal(await page.locator('#runs [aria-current="true"]').count(), 0);
    assert.equal(await page.locator('#attention').getAttribute('data-count'), "0");
    assert.equal(await page.locator('#attention-label').innerText(), "Nothing running");
    await writeFile(file, JSON.stringify({ ...session, status: "running", updatedAt: 2000 }));
    await page.reload();
    await page.locator('#runs-welcome').waitFor();
    assert.equal(await row.count(), 0);
    assert.equal(await page.locator('#runs section[aria-label="Now"]').count(), 0);
    assert.equal(await page.locator('#needs-you-heading .run-count').innerText(), "0");
    const deadline = formatClock(Date.UTC(2026, 10, 6, 12));
    app.library.saveRun({ id: "waiting-replay", workflowId: "agent-browser", status: "paused", at: 3000, steps: [], envelope: { status: "needs_human", ask: "Press Reserve", deadline } });
    const waiting = page.locator('#runs [data-open-run="waiting-replay"]').first();
    await waiting.waitFor();
    assert.ok((await waiting.innerText()).includes(`Waits until ${deadline}`));
    assert.equal(await waiting.locator('[data-run-deadline]').count(), 0);
  } finally {
    await browser.close(); await app.close();
    if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
    await rm(home, { recursive: true, force: true });
  }
});

test("a recording run's row shows a new step after one poll, and its open receipt loads again only when the status changes", { timeout: scaledMs(60_000) }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-recording-row-"));
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  const app = await startApp({ home, extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  app.library.updateSettings({ welcomeTour: "finished" });
  const at = Date.UTC(2026, 10, 6, 12);
  const save = (status: string, steps: unknown[]) => app.library.saveRun({ id: "live", kind: "capture", pageEngine: "agent-browser", workflowId: "agent-browser", status, at, steps });
  const open = {
    id: "s1", label: "open step", status: "passed", startedAt: at, endedAt: at + 5000,
    native: { command: "open", args: ["https://example.test/"], results: [], isError: false, screenshots: [] },
  };
  save("recording", []);
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${app.port}`);
    const row = page.locator('#runs [data-open-run="live"]').first();
    await row.filter({ hasText: "Browser session" }).waitFor();
    await page.locator("#run-evidence").waitFor({ state: "attached" });
    await row.focus();

    let holdNext: (poll: Route) => void = () => undefined;
    const nextPoll = () => new Promise<Route>((resolve) => { holdNext = resolve; });
    const firstHeld = nextPoll();
    await page.route("**/api/state", (poll) => holdNext(poll));
    const onlyPollLetThrough = await firstHeld;
    const receiptRequests: string[] = [];
    page.on("request", (request) => { if (request.url().includes("/api/runs/")) receiptRequests.push(request.url()); });

    save("recording", [open]);
    const pollAfterStep = nextPoll();
    await onlyPollLetThrough.continue();
    await row.filter({ hasText: "example.test" }).waitFor({ timeout: scaledMs(10_000) });
    assert.match(await row.innerText(), /Recording · 5 s/);
    assert.equal(await row.evaluate((button) => button === document.activeElement), true);
    const pollAfterRedraw = await pollAfterStep;
    assert.deepEqual(receiptRequests, []);

    save("passed", [open]);
    const receiptAgain = page.waitForRequest("**/api/runs/live");
    await pollAfterRedraw.continue();
    await receiptAgain;
  } finally {
    await browser.close(); await app.close();
    if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
    await rm(home, { recursive: true, force: true });
  }
});

test("a new step in one run keeps a click on another run, the keyboard focus, and the list's scroll position", { timeout: scaledMs(60_000) }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-pressed-row-"));
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  const app = await startApp({ home, extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  app.library.updateSettings({ welcomeTour: "finished" });
  const at = Date.UTC(2026, 10, 6, 12);
  const session = { kind: "capture", pageEngine: "agent-browser", workflowId: "agent-browser" } as const;
  const step = (seconds: number) => ({ id: `s${seconds}`, label: "snapshot step", status: "passed", startedAt: at, endedAt: at + seconds * 1000 });
  app.library.saveRun({ ...session, id: "live", task: "Being recorded", status: "recording", at, steps: [step(2)] });
  app.library.saveRun({ ...session, id: "older", task: "Older run", status: "passed", at: at - 60_000, steps: [step(1)] });
  app.library.saveRun({ ...session, id: "waiting", task: "Waiting run", status: "needs_human", at: at - 120_000, steps: [step(1)] });
  for (let n = 1; n <= 40; n += 1) app.library.saveRun({ ...session, id: `past-${n}`, task: `Past run ${n}`, status: "passed", at: at - 120_000 - n * 60_000, steps: [] });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${app.port}`);
    const live = page.locator('#runs [data-open-run="live"]');
    const older = page.locator('#runs [data-open-run="older"]');
    await live.filter({ hasText: "Recording · 2 s" }).waitFor();
    await older.hover();
    await page.mouse.down();
    app.library.saveRun({ ...session, id: "live", task: "Being recorded", status: "recording", at, steps: [step(2), step(9)] });
    for (let polls = 0; polls < 2; polls += 1) await page.waitForResponse("**/api/state");
    await page.mouse.up();
    await live.filter({ hasText: "Recording · 9 s" }).waitFor();
    assert.equal(await older.getAttribute("aria-current"), "true");

    const footer = page.locator('#rail .rail-foot[data-open-run="waiting"]');
    await footer.focus();
    app.library.saveRun({ ...session, id: "live", task: "Being recorded", status: "recording", at, steps: [step(2), step(12)] });
    await live.filter({ hasText: "Recording · 12 s" }).waitFor();
    assert.equal(await footer.evaluate((button) => button === document.activeElement), true);

    await older.focus();
    const scrolledTo = await page.locator("#runs").evaluate((list) => { list.scrollTop = 900; return list.scrollTop; });
    assert.equal(scrolledTo, 900);
    app.library.saveRun({ ...session, id: "live", task: "Being recorded", status: "recording", at, steps: [step(2), step(15)] });
    await live.filter({ hasText: "Recording · 15 s" }).waitFor();
    assert.equal(await older.evaluate((button) => button === document.activeElement), true);
    assert.equal(await page.locator("#runs").evaluate((list) => list.scrollTop), scrolledTo);
  } finally {
    await browser.close(); await app.close();
    if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
    await rm(home, { recursive: true, force: true });
  }
});
