import assert from "node:assert/strict";
import { copyFileSync, mkdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { startApp } from "../../src/app/server";
import { testChromium } from "../../src/chrome/test-browser";
import { scaledMs } from "../runtime";

function recorded(id: string, count: number, picture: (step: number) => string | undefined = () => "page.png") {
  return {
    id, workflowId: "agent-browser", kind: "capture" as const, pageEngine: "agent-browser" as const, status: "passed", at: 1_000, task: `Run of ${count}`,
    steps: Array.from({ length: count }, (_, index) => {
      const pageNumber = Math.floor(index / 2) + 1;
      return {
        id: `command-${index + 1}`, status: "passed" as const, label: `Click "Row ${index + 1}"`,
        startedAt: 1_000 + index * 1_000, endedAt: 1_500 + index * 1_000, afterShot: picture(index + 1),
        native: { command: "click", args: [`@e${index + 1}`] },
        summary: { text: "", page: { title: `Page ${pageNumber}`, url: `https://fixture.test/page/${pageNumber}` } },
      };
    }),
  };
}

test("a receipt leads with what got done beside a smaller last page, above a step list that scrolls inside its own pane", { timeout: scaledMs(60_000) }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-receipt-page-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  const app = await startApp({ home, extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  try {
    await page.goto(`http://127.0.0.1:${app.port}/fixture`);
    for (const id of ["short", "long"]) {
      const shots = path.join(home, "shots", "runs", id);
      mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: path.join(shots, "page.png") });
    }
    app.library.saveRun(recorded("short", 3));
    app.library.saveRun(recorded("long", 40));
    await page.goto(`http://127.0.0.1:${app.port}/`);

    await page.locator('[data-open-run="long"]').click();
    await page.locator("#run-receipt .receipt-proof img").waitFor();
    await page.waitForFunction(() => (document.querySelector(".receipt-proof img") as HTMLImageElement).naturalWidth > 0);
    const long = await page.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const list = document.querySelector<HTMLElement>(".receipt-list")!;
      return {
        proofWidth: box(".receipt-proof img").width,
        receiptWidth: box("#run-receipt").width,
        proofTop: box(".receipt-proof img").top,
        proofBottom: box(".receipt-proof img").bottom,
        doneTop: box(".receipt-done").top,
        doneRight: box(".receipt-done").right,
        proofLeft: box(".receipt-proof img").left,
        listTop: box(".receipt-list").top,
        rows: list.querySelectorAll("li[data-step]").length,
        chapters: [...list.querySelectorAll(".receipt-chapter-title")].map((node) => node.textContent),
        listHeight: list.clientHeight,
        listScroll: list.scrollHeight,
        viewport: innerHeight,
      };
    });
    assert.ok(long.proofWidth < long.receiptWidth * 0.5 && long.proofWidth > 200, `the last page is smaller than the receipt: ${long.proofWidth} of ${long.receiptWidth}`);
    assert.ok(long.doneRight <= long.proofLeft && Math.abs(long.doneTop - long.proofTop) < 8, "what got done sits beside it, on the left");
    assert.ok(long.proofBottom <= long.listTop, "the proof shot sits above the step list");
    assert.equal(long.rows, 40, "every step is listed");
    assert.deepEqual(long.chapters.slice(0, 2), ["Page 1", "Page 2"]);
    assert.equal(long.chapters.length, 20);
    assert.ok(long.listScroll > long.listHeight, "a long list scrolls inside its pane");
    assert.ok(long.listHeight < long.viewport, "and the pane is shorter than the window");

    await page.locator('[data-open-run="short"]').click();
    await page.waitForFunction(() => document.querySelectorAll(".receipt-list li[data-step]").length === 3);
    const short = await page.locator(".receipt-list").evaluate((list) => ({ height: list.clientHeight, scroll: list.scrollHeight }));
    assert.equal(short.scroll, short.height, "a short list shows whole, with no scrolling");
  } finally {
    await browser.close(); await app.close();
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});

test("an open receipt stays in place when another run changes the state", { timeout: scaledMs(60_000) }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-receipt-keep-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  const app = await startApp({ home, extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, reducedMotion: "reduce" });
  const statePolls = async (count: number) => {
    for (let n = 0; n < count; n++) await page.waitForResponse((response) => new URL(response.url()).pathname === "/api/state");
  };
  try {
    app.library.saveRun(recorded("open", 40));
    await page.goto(`http://127.0.0.1:${app.port}/`);
    await page.locator('[data-open-run="open"]').click();
    await page.locator("#run-receipt").waitFor();
    await statePolls(2);
    const scrolled = await page.evaluate(() => {
      document.getElementById("run-receipt")!.dataset.kept = "yes";
      document.getElementById("content")!.scrollTop = 600;
      document.querySelector(".receipt-list")!.scrollTop = 300;
      return document.getElementById("content")!.scrollTop;
    });
    assert.ok(scrolled > 0, "the pane scrolls");

    app.library.saveRun(recorded("another", 2));
    await page.locator('[data-open-run="another"]').waitFor();
    await statePolls(2);
    assert.deepEqual(await page.evaluate(() => ({
      kept: document.getElementById("run-receipt")?.dataset.kept,
      page: document.getElementById("content")!.scrollTop,
      list: document.querySelector(".receipt-list")?.scrollTop,
    })), { kept: "yes", page: scrolled, list: 300 }, "a new run in the list does not rebuild the open receipt or move its scrolling");

    const open = app.library.readRun("open");
    app.library.saveRun({ ...open, status: "failed" });
    await page.locator("#run-receipt .receipt-recorded-status").filter({ hasText: "Recorded as failed" }).waitFor();
    assert.equal(await page.locator("#run-receipt").getAttribute("data-kept"), null, "a change to the open run itself still redraws it");
  } finally {
    await browser.close(); await app.close();
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});

async function playerNow(page: import("playwright").Page) {
  return page.evaluate(() => {
    const list = document.querySelector<HTMLElement>(".receipt-list")!;
    const current = [...list.querySelectorAll<HTMLElement>("li.current")];
    const row = current[0]?.getBoundingClientRect();
    const pane = list.getBoundingClientRect();
    const picture = document.querySelector<HTMLImageElement>("#player-picture")!;
    return {
      count: document.querySelector("#player-count")!.textContent,
      toggle: document.querySelector("#player-toggle")!.getAttribute("aria-label"),
      picture: picture.hidden ? "" : (picture.getAttribute("src") || "").split("/").pop(),
      stale: picture.classList.contains("stale"),
      notch: document.querySelector<HTMLElement>("#player-notch")!.hidden ? "" : document.querySelector("#player-notch")!.textContent,
      chapter: document.querySelector("#player-chapter")!.textContent,
      line: document.querySelector("#player-line")!.textContent,
      current: current.map((item) => Number(item.dataset.step)),
      rowInPane: Boolean(row) && row!.top >= pane.top && row!.bottom <= pane.bottom,
      listScroll: list.scrollTop,
      pageScroll: document.getElementById("content")!.scrollTop,
    };
  });
}

test("the player steps through a run by itself, and the step list follows it", { timeout: scaledMs(90_000) }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-receipt-player-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  const app = await startApp({ home, extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 440 } });
  const step = (count: string) => Number(count.split(" / ")[0]);
  const reach = (count: string) => page.waitForFunction((text) => document.querySelector("#player-count")?.textContent === text, count);
  try {
    const shots = path.join(home, "shots", "runs", "long");
    mkdirSync(shots, { recursive: true });
    await page.goto(`http://127.0.0.1:${app.port}/fixture`);
    await page.screenshot({ path: path.join(shots, "shot-1.png") });
    for (let n = 2; n <= 40; n++) copyFileSync(path.join(shots, "shot-1.png"), path.join(shots, `shot-${n}.png`));
    app.library.saveRun(recorded("long", 40, (n) => n === 5 ? undefined : `shot-${n}.png`));
    await page.goto(`http://127.0.0.1:${app.port}/`);
    await page.locator('[data-open-run="long"]').click();
    await page.locator("#receipt-player").waitFor();
    await page.waitForFunction(() => document.querySelector<HTMLImageElement>(".receipt-proof img")?.naturalWidth);

    await page.waitForTimeout(scaledMs(1_600));
    const waiting = await playerNow(page);
    assert.deepEqual([waiting.count, waiting.toggle, waiting.picture], ["1 / 40", "Play", "shot-1.png"], "below the fold, the player waits on the first step");

    await page.locator("#player-speed").click();
    await page.locator("#player-speed").click();
    assert.equal(await page.locator("#player-speed").innerText(), "4×");
    await page.locator("#receipt-player").evaluate((node) => node.scrollIntoView());
    const pageScroll = (await playerNow(page)).pageScroll;
    assert.ok(pageScroll > 0);
    await page.waitForFunction(() => Number(document.querySelector("#player-count")!.textContent.split(" / ")[0]) >= 3);
    const early = await playerNow(page);
    const at = step(early.count);
    assert.equal(early.toggle, "Pause", "in view, it plays by itself");
    assert.deepEqual([early.picture, early.current, early.chapter, early.line], [at === 5 ? "" : `shot-${at}.png`, [at], `Page ${Math.ceil(at / 2)}`, `Clicked "Row ${at}"`], "the picture, the caption and the one highlighted row are the same step");

    await page.waitForFunction(() => Number(document.querySelector("#player-count")!.textContent.split(" / ")[0]) >= 14);
    await page.waitForTimeout(scaledMs(250));
    const later = await playerNow(page);
    assert.ok(later.listScroll > 0, "the list scrolled with the player");
    assert.equal(later.rowInPane, true, "and the highlighted row is in view in its pane");
    assert.equal(later.pageScroll, pageScroll, "the page itself did not move");

    await page.locator(".receipt-list").hover();
    await page.mouse.wheel(0, -150);
    await page.waitForTimeout(scaledMs(500));
    const browsing = await playerNow(page);
    await page.waitForFunction((from) => Number(document.querySelector("#player-count")!.textContent.split(" / ")[0]) >= from + 3, step(browsing.count));
    assert.equal((await playerNow(page)).listScroll, browsing.listScroll, "the reader's own scrolling of the list stops it from following");

    await page.locator("#player-toggle").click();
    const paused = await playerNow(page);
    assert.equal(paused.toggle, "Play");
    await page.waitForTimeout(scaledMs(900));
    assert.equal((await playerNow(page)).count, paused.count, "paused, it stays on its step");

    await page.locator('.player-mark[data-receipt-step="29"]').click();
    await reach("29 / 40");
    const jumped = await playerNow(page);
    assert.deepEqual([jumped.chapter, jumped.current, jumped.picture, jumped.toggle], ["Page 15", [29], "shot-29.png", "Play"], "a chapter mark jumps to that chapter's first step");
    await page.waitForFunction(() => { const list = document.querySelector(".receipt-list")!.getBoundingClientRect(); const row = document.querySelector(".receipt-list li.current")!.getBoundingClientRect(); return row.top >= list.top && row.bottom <= list.bottom; }, undefined, { timeout: scaledMs(5_000) });
    assert.equal(await page.locator('.player-mark[data-receipt-step="29"]').getAttribute("title"), "Page 15");

    await page.locator('.receipt-list li[data-step="4"] button').click();
    await reach("4 / 40");
    assert.deepEqual([(await playerNow(page)).picture, (await playerNow(page)).current], ["shot-4.png", [4]], "a step row seeks the player to that step");

    await page.locator('.receipt-list li[data-step="5"] button').click();
    await reach("5 / 40");
    const blind = await playerNow(page);
    assert.deepEqual([blind.picture, blind.stale, blind.notch], ["shot-4.png", true, `BaoClicked "Row 5"No picture · showing step 4`], "a step with no picture shows the one before it, dimmed, under the notch");

    await page.locator('.receipt-chapter-head[data-receipt-step="11"]').click();
    await reach("11 / 40");

    await page.locator("#player-seek").fill("38");
    await reach("38 / 40");
    await page.locator("#player-toggle").click();
    await reach("40 / 40");
    await page.waitForFunction(() => document.querySelector("#player-toggle")?.getAttribute("aria-label") === "Play");
    await page.waitForTimeout(scaledMs(700));
    assert.equal((await playerNow(page)).count, "40 / 40", "it stops on the last step");

    await page.locator("#player-toggle").click();
    await page.waitForFunction(() => { const n = Number(document.querySelector("#player-count")!.textContent.split(" / ")[0]); return n >= 2 && n < 10; });
    assert.equal((await playerNow(page)).toggle, "Pause", "Play on the last step starts again from the first");

    await page.locator("#player-toggle").click();
    const held = await playerNow(page);
    const open = app.library.readRun("long");
    app.library.saveRun({ ...open, status: "failed" });
    await page.locator("#run-receipt .receipt-recorded-status").filter({ hasText: "Recorded as failed" }).waitFor();
    assert.deepEqual([(await playerNow(page)).count, (await playerNow(page)).toggle], [held.count, "Play"], "a redraw of the open receipt keeps the player on its step");

    app.library.saveRun(recorded("other", 2));
    await page.locator('[data-open-run="other"]').click();
    await page.locator("#run-receipt h2").filter({ hasText: "Run of 2" }).waitFor();
    await page.locator('[data-open-run="long"]').click();
    await reach("1 / 40");
  } finally {
    await browser.close(); await app.close();
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});

test("a receipt fetches a step's picture when that picture is shown, not when the receipt opens", { timeout: scaledMs(60_000) }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-receipt-pictures-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  const app = await startApp({ home, extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, reducedMotion: "reduce" });
  const fetched = new Set<number>();
  page.on("request", (request) => {
    const shot = /\/shots\/shot-(\d+)\.png$/.exec(new URL(request.url()).pathname);
    if (shot) fetched.add(Number(shot[1]));
  });
  const fetchedNow = async () => {
    for (let seen = -1; seen !== fetched.size;) {
      seen = fetched.size;
      await page.waitForTimeout(scaledMs(300));
    }
    return [...fetched].sort((a, b) => a - b);
  };
  const shows = (selector: string, step: number) => page.waitForFunction(([target, file]) => {
    const picture = document.querySelector<HTMLImageElement>(target!);
    return picture?.currentSrc.endsWith(file!) && picture.naturalWidth > 0;
  }, [selector, `/shot-${step}.png`]);
  try {
    const shots = path.join(home, "shots", "runs", "pictures");
    mkdirSync(shots, { recursive: true });
    await page.goto(`http://127.0.0.1:${app.port}/fixture`);
    await page.screenshot({ path: path.join(shots, "shot-1.png") });
    for (let n = 2; n <= 12; n++) copyFileSync(path.join(shots, "shot-1.png"), path.join(shots, `shot-${n}.png`));
    const run = recorded("pictures", 12, (n) => `shot-${n}.png`);
    app.library.saveRun({ ...run, status: "failed", steps: run.steps.map((step, index) => index === 5 ? { ...step, status: "failed" as const } : step) });
    await page.goto(`http://127.0.0.1:${app.port}/`);

    await page.locator('[data-open-run="pictures"]').click();
    await shows(".receipt-proof img", 12);
    await shows("#player-picture", 1);
    assert.deepEqual(await fetchedNow(), [1, 2, 12], "an open receipt has the last page, the player's step and the step the player shows next");
    assert.equal(await page.locator(".receipt-steps details img").count(), 12, "the closed inspector holds every step's picture");
    assert.equal(await page.locator("#filmstrip img").count(), 12, "and so do the closed film frames");

    await page.locator('.receipt-list li[data-step="7"] button').click();
    await shows("#player-picture", 7);
    assert.deepEqual(await fetchedNow(), [1, 2, 7, 8, 12], "a seek fetches the step it shows and the one after it");

    await page.locator("#receipt-details > summary").click();
    await page.locator("#receipt-step-4 details > summary").click();
    await shows("#receipt-step-4 details img", 4);
    assert.deepEqual(await fetchedNow(), [1, 2, 4, 7, 8, 12], "an inspector row fetches its picture when its evidence opens");

    await page.locator(".receipt-proof-open").click();
    await shows("#receipt-picture img", 12);
    await page.locator("#receipt-picture button").click();

    await page.locator("#run-evidence > summary").click();
    await shows("#shot-stage img", 6);
    await page.locator("#filmstrip").scrollIntoViewIfNeeded();
    for (let n = 1; n <= 12; n++) await shows(`#filmstrip [data-select-step="command-${n}"] img`, n);
  } finally {
    await browser.close(); await app.close();
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});

test("steps with no picture show the last picture before them, or the run's first, dimmed under Bao's notch", { timeout: scaledMs(60_000) }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-receipt-notch-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  const app = await startApp({ home, extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, reducedMotion: "reduce" });
  try {
    const shots = path.join(home, "shots", "runs", "gaps");
    mkdirSync(shots, { recursive: true });
    await page.goto(`http://127.0.0.1:${app.port}/fixture`);
    await page.screenshot({ path: path.join(shots, "shot-3.png") });
    copyFileSync(path.join(shots, "shot-3.png"), path.join(shots, "shot-6.png"));
    app.library.saveRun(recorded("gaps", 6, (n) => n === 3 || n === 6 ? `shot-${n}.png` : undefined));
    await page.goto(`http://127.0.0.1:${app.port}/`);
    await page.locator('[data-open-run="gaps"]').click();
    await page.locator("#receipt-player").evaluate((node) => node.scrollIntoView());
    const seen = [];
    for (const step of [1, 2, 3, 4, 5, 6]) {
      await page.locator(`.receipt-list li[data-step="${step}"] button`).click();
      await page.waitForFunction((text) => document.querySelector("#player-count")?.textContent === text, `${step} / 6`);
      const now = await playerNow(page);
      seen.push([step, now.picture, now.stale, now.notch]);
    }
    assert.deepEqual(seen, [
      [1, "shot-3.png", true, `BaoClicked "Row 1"No picture · showing step 3`],
      [2, "shot-3.png", true, `BaoClicked "Row 2"No picture · showing step 3`],
      [3, "shot-3.png", false, ""],
      [4, "shot-3.png", true, `BaoClicked "Row 4"No picture · showing step 3`],
      [5, "shot-3.png", true, `BaoClicked "Row 5"No picture · showing step 3`],
      [6, "shot-6.png", false, ""],
    ]);
    assert.equal(await page.locator("#player-notch .notch .avatar svg").count(), 1, "the notch carries the Bao face");
  } finally {
    await browser.close(); await app.close();
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});

test("with reduced motion the player does not start by itself", { timeout: scaledMs(60_000) }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-receipt-calm-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  const app = await startApp({ home, extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, reducedMotion: "reduce" });
  try {
    const shots = path.join(home, "shots", "runs", "calm");
    mkdirSync(shots, { recursive: true });
    await page.goto(`http://127.0.0.1:${app.port}/fixture`);
    await page.screenshot({ path: path.join(shots, "page.png") });
    app.library.saveRun(recorded("calm", 6));
    await page.goto(`http://127.0.0.1:${app.port}/`);
    await page.locator('[data-open-run="calm"]').click();
    await page.locator("#receipt-player").evaluate((node) => node.scrollIntoView());
    await page.waitForTimeout(scaledMs(2_600));
    assert.deepEqual([(await playerNow(page)).count, (await playerNow(page)).toggle], ["1 / 6", "Play"]);
    await page.locator("#player-toggle").click();
    await page.waitForFunction(() => document.querySelector("#player-count")?.textContent === "2 / 6");
  } finally {
    await browser.close(); await app.close();
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});
