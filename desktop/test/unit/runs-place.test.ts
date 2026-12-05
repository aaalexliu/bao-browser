import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { startApp } from "../../src/app/server";
import { rail, runAttention, runsList, shellAttentionCount, shellList } from "../../src/app/browser/views";
import { testChromium } from "../../src/test-browser";
import type { inspectRunView } from "../../src/mcp/run-view";
import { ROUTE_LABELS, type BrowserPick } from "../../src/profiles/browser-pick";
import { scaledMs } from "../runtime";
import { openEvidence, openReceiptDetails } from "../run-evidence";

test("Runs receipts name the saved browser and reason without guessing for older runs", { timeout: scaledMs(60_000) }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-runs-browser-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  const app = await startApp({ home, extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  const page = await browser.newPage();
  const profile = { root: path.join(home, "profiles"), directory: "Default", name: "Fixture", email: "", why: "the only profile" as const };
  const picks: { label: string; pick: BrowserPick }[] = [
    { label: "Bao profile", pick: { route: "bao", why: "fallback when running Chrome could not be used", chrome: "fixture", userDataDir: path.join(home, "bao") } },
    { label: "Chrome copy", pick: { route: "copy", why: "named by the agent", chrome: "fixture", userDataDir: path.join(home, "copy"), profile } },
    { label: "Running Chrome", pick: { route: "current", why: "this site ties its sign-in to your Chrome", chrome: "fixture", userDataDir: profile.root, profile } },
    { label: "Running Chrome through the Bao extension", pick: { route: "extension", why: "the default" } },
  ];
  try {
    for (const kind of ["replay", "capture"] as const) {
      for (const { pick } of picks) app.library.saveRun({
        id: `${kind}-${pick.route}`, kind, workflowId: "deleted-workflow", browser: pick,
        status: "passed", at: Date.now(), steps: [], heals: [],
      });
    }
    app.library.saveRun({ id: "legacy", workflowId: "deleted-workflow", status: "passed", at: Date.now(), steps: [], heals: [] });
    const bao = picks[0]!.pick;
    const current = picks[2]!.pick;
    app.library.saveRun({
      id: "history", workflowId: "deleted-workflow", browser: current, status: "passed", at: Date.now(), steps: [], heals: [],
      routes: [{ fromStep: 1, browser: bao }, { fromStep: 3, browser: current }],
    });
    app.library.saveRun({
      id: "one-route", workflowId: "deleted-workflow", browser: bao, status: "passed", at: Date.now(), steps: [], heals: [],
      routes: [{ fromStep: 1, browser: bao }],
    });
    const stored = JSON.stringify(app.library.listRuns());
    for (const theme of ["light", "dark"]) {
      await page.goto(`http://127.0.0.1:${app.port}/`);
      await page.evaluate((value) => localStorage.setItem("bao-theme", value), theme);
      await page.reload();
      for (const kind of ["replay", "capture"]) {
        for (const { label, pick } of picks) {
          const id = `${kind}-${pick.route}`;
          await page.locator(`[data-open-run="${id}"]`).first().click();
          await openReceiptDetails(page);
          const expected = `Browser: ${label}\nWhy: ${pick.why}.`;
          await page.waitForFunction((text) => document.querySelector<HTMLElement>(".receipt-browser")?.innerText === text, expected);
          assert.equal(await page.locator(".receipt-browser").innerText(), expected);
          if (pick.route === "copy") assert.equal((await page.locator(".receipt-browser").innerText()).split("\n")[0], `Browser: ${ROUTE_LABELS[pick.route]}`);
          await page.reload();
          await page.locator(`[data-open-run="${id}"]`).first().click();
          await openReceiptDetails(page);
          await page.waitForFunction((text) => document.querySelector<HTMLElement>(".receipt-browser")?.innerText === text, expected);
          assert.equal(await page.locator(".receipt-browser").innerText(), expected);
        }
      }
      await page.locator('[data-open-run="legacy"]').first().click();
      await page.locator(".receipt-browser").waitFor({ state: "hidden" });
      assert.equal(await page.locator(".receipt-browser").count(), 0);
      await page.locator('[data-open-run="history"]').first().click();
      await openReceiptDetails(page);
      await page.waitForFunction(() => document.querySelectorAll(".receipt-browser").length === 2);
      assert.deepEqual(await page.locator(".receipt-browser").allInnerTexts(), [
        `Browser: Bao profile\nWhy: ${bao.why}.\nFrom step: 1`,
        `Browser: Running Chrome\nWhy: ${current.why}.\nFrom step: 3`,
      ]);
      await page.locator('[data-open-run="one-route"]').first().click();
      await openReceiptDetails(page);
      await page.waitForFunction(() => document.querySelectorAll(".receipt-browser").length === 1);
      assert.deepEqual(await page.locator(".receipt-browser").allInnerTexts(), [
        `Browser: Bao profile\nWhy: ${bao.why}.\nFrom step: 1`,
      ]);
    }
    assert.equal(JSON.stringify(app.library.listRuns()), stored, "viewing receipts does not change stored browser choices");
  } finally {
    await browser.close(); await app.close();
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});

test("Runs shows stored step reasons for a run whose workflow Bao no longer reads, in both themes", { timeout: scaledMs(30_000) }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-runs-evidence-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  const app = await startApp({ home, extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  const page = await browser.newPage();
  try {
    app.library.saveRun({ id: "historical", workflowId: "edited", status: "paused", at: Date.now() - 1000, heals: [],
      steps: [{ id: "review", status: "paused", reason: "The saved report needs review." }],
      envelope: { status: "needs_human", step: "review", ask: "Review the report total.", reason: "Waiting for your review." } });
    for (const theme of ["light", "dark"]) {
      await page.goto(`http://127.0.0.1:${app.port}/`);
      await page.evaluate((value) => localStorage.setItem("bao-theme", value), theme);
      await page.reload();
      await page.locator('[data-open-run="historical"]').first().click();
      await page.locator("#run-receipt").waitFor();
      await openReceiptDetails(page);
      assert.match(await page.locator(".receipt-steps").innerText(), /The saved report needs review/);
      assert.match(await page.locator(".receipt-handoff").innerText(), /Review the report total/);
      assert.match(await page.locator("#run-receipt").innerText(), /Waiting for your review/);
      assert.doesNotMatch(await page.locator("#run-receipt").innerText(), /Details are hidden/);
    }
  } finally {
    await browser.close(); await app.close();
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});

test("Runs counts waiting runs and failures without changing records", () => {
  const runs = [
    { id: "waiting", workflowId: "wf", status: "paused" },
    { id: "passed", workflowId: "wf", status: "passed" },
    { id: "failed", workflowId: "wf", status: "failed" },
  ];
  const saved = JSON.stringify(runs);
  assert.deepEqual(runAttention(runs).map((item) => item.label), ["Needs you", "Failed"]);
  assert.equal(JSON.stringify(runs), saved);
});

test("Runs rows use filled glyphs, stop reasons and elapsed time without invented metrics", () => {
  const html = runsList([
    { id: "pass", workflowId: "wf", status: "passed", steps: [{ id: "step", status: "passed", startedAt: 1000, endedAt: 42000 }] },
    { id: "fail", workflowId: "wf", status: "failed", failure: { index: 4, reason: "The Download PDF button is gone." } },
    { id: "unknown", workflowId: "wf", status: "passed" },
  ]);
  assert.match(html, /<circle cx="7" cy="7" r="7"/);
  assert.match(html, />Recorded as passed<\/span> · 41 s/);
  assert.doesNotMatch(html, /class="run-state passed"/);
  assert.doesNotMatch(html, /class="run-glyph passed"/);
  assert.match(html, /Stopped at step 5\./);
  assert.match(html, /The Download PDF button is gone/);
  assert.doesNotMatch(html, /model calls|0 s/);
  const side = rail({ runs: [{ id: "fail", workflowId: "wf", status: "failed" }], helper: { label: "helper available", platform: "darwin", accessibility: false, screenCapture: false } });
  assert.match(side, /data-count="1"/);
  assert.match(side, /Nothing running/);
  assert.doesNotMatch(side, /Optional Mac permissions not granted/);
});

test("a stored wait shows its deadline and an ended wait shows its reason", () => {
  const now = Date.UTC(2026, 10, 6, 12);
  const waiting = { id: "active", workflowId: "wf", status: "paused", at: now, envelope: { status: "needs_human", ask: "Press Reserve", deadline: "Nov 6, 12:30 PM UTC" } };
  assert.equal(runAttention([waiting]).length, 1);
  const stored = runsList([waiting], "", now);
  assert.match(stored, /Waits until Nov 6, 12:30 PM UTC/);
  assert.doesNotMatch(stored, /min left|data-run-deadline|datetime=/);
  assert.match(stored, /<time[^>]*>\d{1,2}:\d{2} [AP]M (?:[A-Z]{2,5}|GMT[+-][\d:]+)</);
  for (const status of ["timed-out", "stopped", "failed"]) {
    const ended = runsList([{ ...waiting, status, envelope: { ...waiting.envelope, status, reason: "Owner wait ended." } }], "", now);
    assert.match(ended, /Owner wait ended\./);
    assert.doesNotMatch(ended, /Press Reserve|Nov 6, 12:30 PM UTC|data-run-deadline/);
  }
});

test("attention separates waiting runs from items and keeps imports", () => {
  const runs = [
    { id: "wait", workflowId: "wf", status: "paused" },
    { id: "failed", workflowId: "wf", status: "failed" },
  ];
  const state = { runs, pendingImport: { phase: "confirm" } };
  assert.equal(shellAttentionCount(state), 3);
  for (const phase of ["confirm", "pick", "running", "error"]) {
    assert.equal(shellAttentionCount({ pendingImport: { phase } }), 1, phase);
    assert.match(rail({ pendingImport: { phase } }), /Sign-in needs you/);
  }
  for (const phase of ["cancelled", "done"]) assert.equal(shellAttentionCount({ pendingImport: { phase } }), 0, phase);
  const side = rail(state);
  assert.match(side, /data-count="3" aria-label="3 need you"/);
  assert.match(side, /1 run is waiting for you · Sign-in needs you/);
  assert.doesNotMatch(side, /3 runs/);
  assert.match(shellList("runs", state), /aria-label="3 items">3</);
  assert.doesNotMatch(shellList("runs", state), /3 need you/);
  const list = runsList(runs, "", Date.now(), "confirm");
  assert.match(list, /aria-label="3 items">3</);
  assert.match(list, /Sign-in needs you/);
  assert.match(shellList("runs", {}), />No runs yet</);
  assert.match(rail({}), /aria-label="No runs yet"/);
  assert.match(shellList("runs", { runs: [runs[1]!] }), /aria-label="1 items">1</);
  assert.match(rail({ runs: [runs[1]!] }), /aria-label="1 needs you"/);
  assert.match(shellList("runs", { runs: [{ id: "done", workflowId: "wf", status: "passed" }] }), />Nothing needs you\.</);
});

test("the footer and Dock badge follow a pending import", { timeout: scaledMs(30_000) }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-runs-footer-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  const app = await startApp({ home, extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(8_000);
    const url = `http://127.0.0.1:${app.port}`;
    const state = await (await fetch(`${url}/api/state`)).json() as Record<string, unknown>;
    let extra: Record<string, unknown> = {};
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "setAppBadge", { value: async (count: number) => { document.documentElement.dataset.badge = String(count); } });
    });
    await page.route("**/api/state", (route) => route.fulfill({ json: { ...state, ...extra } }));
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector("#attention-label")?.textContent === "Nothing running");
    assert.equal(await page.locator("#attention").getAttribute("data-count"), "0");
    extra = { pendingImport: { id: "consent", phase: "confirm", domain: "example.com", message: "Review the import" } };
    await page.waitForFunction(() => document.querySelector("#attention")?.getAttribute("data-count") === "1");
    assert.equal(await page.locator("#attention-label").innerText(), "Sign-in needs you");
    assert.equal(await page.locator("#needs-you-heading .run-count").innerText(), "1");
    assert.equal(await page.locator("html").getAttribute("data-badge"), "1");
    for (const width of [1280, 720, 320]) {
      await page.setViewportSize({ width, height: 820 });
      const names = await page.locator('#runs ul[aria-label="Needs you"] .run-name').evaluateAll((nodes) => nodes.map((node) => {
        const glyph = node.parentElement!.querySelector(".run-glyph")!;
        return { text: node.textContent, fits: node.scrollWidth <= node.clientWidth, beside: node.getBoundingClientRect().left >= glyph.getBoundingClientRect().right };
      }));
      assert.deepEqual(names, [{ text: "Sign-in needs you", fits: true, beside: true }], `attention names fit beside glyphs at ${width}px`);
    }
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.locator(".rail-foot").click();
    await page.locator("#login-site").waitFor();
  } finally {
    await browser.close(); await app.close();
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});

test("Runs first load opens the top Needs-you run, else newest, without replacing a chosen run", { timeout: scaledMs(60_000) }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-runs-first-load-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  const app = await startApp({ home, extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  const page = await browser.newPage();
  page.setDefaultTimeout(8_000);
  const url = `http://127.0.0.1:${app.port}`;
  try {
    app.library.saveRun({ id: "newest", workflowId: "agent-browser", status: "passed", at: 300, steps: [], heals: [] });
    app.library.saveRun({ id: "waiting", workflowId: "agent-browser", status: "paused", at: 200, steps: [], heals: [], envelope: { status: "needs_human", ask: "Press Reserve yourself." } });
    await page.goto(url);
    await page.locator('#run-receipt').waitFor();
    assert.equal(await page.locator('#runs [aria-current=true]').count(), 1, "only the pinned copy carries the selection");
    assert.equal(await page.locator('#runs [aria-current=true]').getAttribute("data-open-run"), "waiting");
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), "BODY", "first load does not draw a keyboard focus ring around the receipt");
    assert.equal(await page.locator("#attention-label").innerText(), "1 run is waiting for you");
    assert.equal(await page.locator("#needs-you-heading .run-count").innerText(), "1");
    await page.locator('#rail [data-place=settings]').click();
    await page.locator('#rail [data-place=runs]').click();
    await page.locator('#run-receipt').waitFor();
    assert.equal(await page.locator('#runs [aria-current=true]').getAttribute("data-open-run"), "waiting");
    await page.locator('#rail [data-place=runs]').click();
    await page.locator('#run-receipt').waitFor();
    assert.equal(await page.locator('#runs [aria-current=true]').getAttribute("data-open-run"), "waiting");
    await page.locator('#runs [data-open-run=newest]').click();
    app.library.saveRun({ id: "another", workflowId: "agent-browser", status: "paused", at: 400, steps: [], heals: [] });
    await page.waitForFunction(() => document.querySelector('#attention')?.getAttribute('data-count') === '2');
    assert.equal(await page.locator('#runs [aria-current=true]').first().getAttribute("data-open-run"), "newest");
    await page.setViewportSize({ width: 720, height: 820 });
    await page.locator('#sidebar-toggle').click();
    await page.locator('.rail-foot').click();
    assert.equal(await page.locator('#sidebar-dialog').evaluate((dialog) => (dialog as HTMLDialogElement).open), false);
    assert.equal(await page.locator('#runs [aria-current=true]').getAttribute("data-open-run"), "another");
    await page.waitForFunction(() => document.activeElement?.id === "main");
    for (const id of ["waiting", "another"]) {
      const run = app.library.readRun(id);
      app.library.saveRun({ ...run, status: "passed", envelope: undefined });
    }
    await page.goto(url);
    await page.locator('#run-receipt').waitFor();
    assert.equal(await page.locator('#runs [aria-current=true]').getAttribute("data-open-run"), "another");
    await page.goto(url + '/?screen=live');
    await page.locator('#live-session').waitFor();
    assert.equal(await page.locator('#run-receipt').count(), 0, "explicit launch screen wins over the default run");
  } finally {
    await browser.close(); await app.close();
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});

test("Runs keeps current owner waits actionable and ended asks informational", { timeout: scaledMs(30_000) }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-runs-waits-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  const app = await startApp({ home, extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  const page = await browser.newPage();
  page.setDefaultTimeout(8_000);
  const cases = [
    { id: "signin", status: "paused", envelopeStatus: "needs_signin", waiting: true, ask: "Sign in in the Bao window." },
    { id: "human", status: "needs_human", envelopeStatus: "needs_human", waiting: true, ask: "Press Reserve in the Bao window." },
    { id: "timeout", status: "timed-out", envelopeStatus: "timed-out", waiting: false, ask: "Press Reserve in the Bao window." },
    { id: "cancelled", status: "stopped", envelopeStatus: "cancelled", waiting: false, ask: "Press Reserve in the Bao window." },
    { id: "stopped", status: "stopped", envelopeStatus: "stopped", waiting: false, ask: "Press Reserve in the Bao window." },
    { id: "ended-session", status: "failed", envelopeStatus: "failed", waiting: false, ask: "The Bao session ended before the owner wait completed. This session cannot continue.", shown: "The session ended while Bao was waiting for you, so the agent could not go on." },
  ];
  try {
    for (const item of cases) app.library.saveRun({
      id: item.id, workflowId: "agent-browser", kind: item.id === "ended-session" ? "capture" : "replay", status: item.status,
      at: Date.now(), steps: [], heals: [],
      envelope: { status: item.envelopeStatus, ask: item.ask, deadline: "Nov 6, 12:30 PM UTC" },
    });
    await page.goto(`http://127.0.0.1:${app.port}/`);
    await page.locator("#runs").waitFor();
    assert.deepEqual(await page.locator('#runs ul[aria-label="Needs you"] button:has(.run-state.paused)').evaluateAll((rows) => rows.map((row) => row.getAttribute("data-open-run")).sort()), ["human", "signin"], "only current human and sign-in waits contribute waiting rows");
    assert.equal(await page.locator("#needs-you-heading .run-count").innerText(), "3", "two waits and one timeout need attention; an ended agent session does not");
    for (const item of cases) {
      await page.locator(`#runs [data-open-run="${item.id}"]`).first().click();
      await page.locator("#run-receipt").waitFor();
      assert.equal((await page.locator("#run-receipt").innerText()).includes(("shown" in item && item.shown) || item.ask), true, "ended runs show the ask, in current words, as information");
      assert.equal(await page.locator(".receipt-handoff").count(), item.waiting ? 1 : 0, item.id);
      assert.equal((await page.locator("#run-receipt").innerText()).includes("Deadline:"), item.waiting, item.id);
      const recordedWord = item.waiting ? "needs you" : item.status === "timed-out" ? "stopped, timed out" : item.status;
      assert.equal(await page.locator(".receipt-recorded-status").innerText(), `Recorded as ${recordedWord}`);
      await openEvidence(page);
      assert.equal(await page.locator("#run-viewer").isVisible(), true);
    }
  } finally {
    await browser.close(); await app.close();
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});

test("running Runs groups history, opens shared receipts, survives polling and recovers failed loads", { timeout: scaledMs(60_000) }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-runs-place-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  const app = await startApp({ home, extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  app.library.updateSettings({ welcomeTour: "finished" });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, reducedMotion: "reduce" });
  const workflow = { id: "wf-runs", name: "Saved workflow run" };
  const now = +new Date(2026, 10, 6, 12);
  await page.clock.setFixedTime(new Date(now));
  const yesterday = new Date(now); yesterday.setDate(yesterday.getDate() - 1);
  const older = new Date(now); older.setDate(older.getDate() - 4);
  const url = `http://127.0.0.1:${app.port}`;
  let failState = true;
  let failReceipt = false;
  let dropReceipt = false;
  await page.route("**/api/state", (route) => failState ? route.fulfill({ status: 503, json: { error: "fixture disconnected" } }) : route.continue());
  await page.route("**/api/runs/*/receipt?*", (route) => dropReceipt ? route.abort() : failReceipt ? route.fulfill({ status: 503, json: { error: "fixture unavailable" } }) : route.continue());
  try {
    await page.goto(url);
    await page.locator("#connection-error").waitFor();
    assert.equal(await page.locator("#runs").count(), 0, "a failed first read must not claim history is empty");
    assert.equal(await page.getByRole("button", { name: "Retry", exact: true }).isVisible(), true);
    failState = false;
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await page.locator("#runs-welcome").waitFor();
    assert.equal(await page.locator("#needs-you-heading .run-count").innerText(), "0");
    app.library.saveRun({ id: "raw-old", workflowId: workflow.id, status: "passed", at: +older, steps: [], heals: [], modelCalls: 0 });
    app.library.saveRun({ id: "raw-yesterday", workflowId: workflow.id, status: "passed", at: +yesterday, steps: [], heals: [] });
    app.library.saveRun({ id: "raw-failed", workflowId: workflow.id, status: "failed", at: now - 1, steps: [{ id: "open", label: "Open account", status: "failed" }], heals: [], failure: { reason: "The Download PDF button is gone." } });
    app.library.saveRun({ id: "raw-paused", workflowId: workflow.id, status: "paused", at: now, steps: [], heals: [], envelope: { status: "needs_human", ask: "Press Reserve in the Bao window." } });
    app.library.saveRun({ id: "raw-browser", workflowId: "agent-browser", kind: "capture", status: "passed", at: now - 3, steps: Array.from({ length: 21 }, (_, index) => ({ id: `command-${index}`, label: "Read fixture", status: "passed" })), heals: [] });
    await page.locator("#rail [data-place=runs]").click();
    await page.locator("#needs-you-heading .run-count").filter({ hasText: "2" }).waitFor();
    const history = page.locator('#runs section[aria-label="Today"]');
    assert.deepEqual(await history.locator("button").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-open-run"))), ["raw-paused", "raw-failed", "raw-browser"]);
    assert.equal(await page.locator('#runs section[aria-label="Yesterday"]').count(), 1);
    assert.doesNotMatch(await page.locator("#runs").innerText(), /raw-/);
    assert.doesNotMatch(await history.locator("[data-open-run=raw-failed]").innerText(), /model calls/);
    assert.equal(await page.locator('#runs section[aria-label="Now"]').count(), 0);
    assert.equal(await page.locator('#runs ul[aria-label="Needs you"] [data-open-run=raw-paused]').count(), 1);
    assert.match(await page.locator("#runs [data-open-run=raw-old]").innerText(), /Recorded as passed/);
    assert.doesNotMatch(await page.locator("#runs [data-open-run=raw-old]").innerText(), /\bPassed\b/);
    assert.equal(await history.getByRole("button", { name: workflow.name, exact: true }).count(), 2);
    const row = history.locator("[data-open-run=raw-failed]");
    await row.focus();
    app.library.saveRun({ id: "raw-later", workflowId: "agent-browser", kind: "capture", status: "passed", at: now - 2, steps: [], heals: [] });
    await page.locator("#runs [data-open-run=raw-later]").waitFor();
    assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement)?.dataset.openRun), "raw-failed", "polling keeps focus on the same workflow row");
    assert.equal(await page.evaluate(() => document.activeElement?.closest("section")?.getAttribute("aria-label")), "Today", "polling does not move a history-row focus to its pinned copy");
    await page.keyboard.press("Enter");
    await page.locator("#run-receipt").waitFor();
    assert.equal(await page.locator("#run-receipt h2").innerText(), workflow.name);
    assert.match(await page.locator("#run-receipt").innerText(), /Download PDF button is gone/);
    assert.equal(await page.locator("#main").evaluate((node) => document.activeElement === node), true);
    const receipt = await (await fetch(`${url}/api/runs/raw-failed/receipt`)).json() as ReturnType<typeof inspectRunView>;
    assert.equal(receipt.run.name, workflow.name);
    assert.equal(receipt.run.modelCalls, null);
    await openEvidence(page);
    assert.equal(await page.locator("#run-viewer").isVisible(), true);
    await page.locator("#runs [data-open-run=raw-browser]").click();
    const search = page.locator("#receipt-search");
    await search.fill("Read fixture");
    await page.waitForFunction(() => document.querySelectorAll(".receipt-steps li:not([hidden])").length === 21);
    assert.equal(await page.locator(".receipt-steps").getAttribute("start"), "1");
    assert.equal(await search.evaluate((node) => node === document.activeElement), true, "search filters the open receipt without a refetch");
    await search.evaluate((node) => (node as HTMLInputElement).setSelectionRange(1, 4));
    const focusedRun = app.library.readRun("raw-browser");
    app.library.saveRun({ ...focusedRun, status: "failed", failure: { reason: "The page stopped." } });
    await page.locator("#run-receipt .run-state").filter({ hasText: "failed" }).waitFor();
    assert.deepEqual(await page.locator("#receipt-search").evaluate((node) => {
      const input = node as HTMLInputElement;
      return [document.activeElement === input, input.selectionStart, input.selectionEnd, input.value];
    }), [true, 1, 4, "Read fixture"], "a run-status change keeps the search field and its selection");
    await search.fill("missing command");
    await page.waitForFunction(() => document.querySelectorAll(".receipt-steps li:not([hidden])").length === 0);
    await search.fill("");
    await page.waitForFunction(() => document.querySelectorAll(".receipt-steps li:not([hidden])").length === 21);
    await page.waitForResponse((response) => response.url() === `${url}/api/state`);
    await page.waitForResponse((response) => response.url() === `${url}/api/state`);
    await page.locator("#run-receipt").waitFor();
    await openEvidence(page);
    await page.locator("#run-evidence").evaluate((node) => { node.dataset.retained = "yes"; });
    const capture = app.library.readRun("raw-browser");
    app.library.saveRun({ ...capture, steps: [...capture.steps, { id: "command-21", label: "Another read", status: "passed", startedAt: now + 1000, endedAt: now + 1100 }] });
    await page.waitForResponse((response) => response.url() === `${url}/api/state`);
    await page.waitForResponse((response) => response.url() === `${url}/api/state`);
    assert.equal(await page.locator("#run-evidence").getAttribute("data-retained"), "yes", "command evidence does not rebuild the open viewer");
    assert.equal(await page.locator("#run-evidence").getAttribute("open"), "");
    failReceipt = true;
    await row.click();
    await page.getByRole("heading", { name: "Can’t open this receipt" }).waitFor();
    await openEvidence(page);
    assert.equal(await page.locator("#run-viewer").isVisible(), true, "a bounded receipt read failure must not hide local evidence");
    failReceipt = false;
    dropReceipt = true;
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await page.waitForFunction(() => document.activeElement?.id === "main");
    assert.equal(await page.locator("#run-viewer").isVisible(), true, "a receipt network failure must not hide local evidence");
    dropReceipt = false;
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await page.locator("#run-receipt").waitFor();
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => localStorage.setItem("bao-theme", value), theme);
      for (const width of [1280, 720, 320]) {
        await page.setViewportSize({ width, height: 860 });
        await page.reload();
        await page.locator("#runs").waitFor();
        assert.equal(await page.locator("#runs .run-name").first().evaluate((node) => getComputedStyle(node.parentElement!).textAlign), "start");
        await page.locator("#runs [data-open-run=raw-failed]").first().focus();
        assert.notEqual(await page.locator("#runs [data-open-run=raw-failed]").first().evaluate((node) => getComputedStyle(node).outlineStyle), "none");
        await page.keyboard.press("Enter");
        await page.locator("#run-receipt").waitFor();
        assert.equal(await page.locator("#content").evaluate((node) => node.scrollWidth <= node.clientWidth + 1), true, `${theme} ${width}px`);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      }
    }
    await page.setViewportSize({ width: 640, height: 430 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "a 1280×860 window at 200% must reflow within its 640×430 CSS viewport");
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.keyboard.press("Meta+k");
    await page.locator("#palette-input").fill("Logins");
    await page.locator('#palette-list [data-command="logins"]').click();
    await page.locator("#login-site").waitFor();
    await page.keyboard.press("Meta+k");
    await page.locator("#palette-input").fill("Live");
    await page.locator('#palette-list [data-command="live"]').click();
    await page.locator("#live-session").waitFor();
  } finally {
    await browser.close(); await app.close();
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});
