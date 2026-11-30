import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { startApp } from "../../src/app/server";
import { testChromium } from "../../src/test-browser";
import { scaledMs } from "../runtime";

/** A recorded run: each step reads or clicks on one Maps page, ends a second after it starts, and returned `tokens` tokens. */
function recorded(id: string, task: string, at: number, steps: { command: "snapshot" | "click" | "fill"; label: string; tokens?: number; status?: "passed" | "failed"; picture?: string }[], extra: Record<string, unknown> = {}) {
  return {
    id, workflowId: "agent-browser", kind: "capture" as const, pageEngine: "agent-browser" as const, status: "passed", at, heals: [], task,
    steps: steps.map((step, index) => ({
      id: `command-${index + 1}`, status: step.status ?? "passed", label: step.label,
      startedAt: at + index * 1_000, endedAt: at + (index + 1) * 1_000, ...(step.picture ? { afterShot: step.picture } : {}),
      ...(step.tokens === undefined ? {} : { outputTokens: step.tokens }),
      native: { command: step.command, args: step.command === "fill" ? ["@e3", "Lungi"] : ["@e1"] },
      caption: step.command === "click" ? { text: step.label, citation: { text: "Add a place" } } : { text: step.label },
      summary: { text: step.label, page: { title: "Untitled list - Google Maps", url: "https://www.google.com/maps/list" } },
    })),
    ...extra,
  };
}

test("a run with a plan shows the agent's changes under a link to the past run, each opening to the past steps it names, beside time, steps and tool output of both runs", { timeout: scaledMs(60_000) }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-receipt-plan-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  const app = await startApp({ home, extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await page.goto(`http://127.0.0.1:${app.port}/fixture`);
    const shots = path.join(home, "shots", "runs", "run-past");
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: path.join(shots, "page.png") });
    // The past run: 7 steps over 7 s with 4 full page reads, 41,000 tokens of output in all.
    // It ran 6 minutes ago, when a run list would also give its age.
    app.library.saveRun(recorded("run-past", "Add NYT restaurants to a Maps list", Date.now() - 360_000, [
      { command: "snapshot", label: "Read the page", tokens: 9_000, picture: "page.png" },
      { command: "click", label: 'Click "Add a place"', tokens: 500, picture: "page.png" },
      { command: "snapshot", label: "Read the page", tokens: 10_000, picture: "page.png" },
      { command: "fill", label: 'Type into "Search for a place to add"', tokens: 500, status: "failed", picture: "page.png" },
      { command: "snapshot", label: "Read the page", tokens: 10_500 },
      { command: "snapshot", label: "Read the page", tokens: 10_000 },
      { command: "click", label: 'Click "Add a place"', tokens: 500 },
    ]) as never);
    // This run: 3 steps over 3 s, 2,400 tokens.
    app.library.saveRun(recorded("run-now", "Add NYT restaurants to a Maps list", 100_000, [
      { command: "click", label: 'Click "Add a place"', tokens: 800 },
      { command: "fill", label: 'Type into "Search for a place to add"', tokens: 800 },
      { command: "click", label: 'Click "Add a place"', tokens: 800 },
    ], { plan: { pastRunId: "run-past", changes: [
      { summary: "Skip the page reads; go straight to Add a place", detail: "The past run read the whole page four times. This run clicks Add a place by its name.", steps: [1, 3, 5, 6] },
      { summary: "Type the place, then wait for its suggestion", detail: "Step 4 typed before the search box was ready.", steps: [4] },
    ] } }) as never);
    await page.goto(`http://127.0.0.1:${app.port}/?run=run-now`);
    const plan = page.locator("#run-receipt .receipt-plan");
    await plan.waitFor();

    const heading = plan.locator("#receipt-plan-heading a");
    assert.equal(await heading.textContent(), "Add NYT restaurants to a Maps list");
    assert.equal(await heading.getAttribute("href"), "/?run=run-past");
    const kicker = await plan.locator(".receipt-quiet").first().textContent() ?? "";
    assert.match(kicker, /^The agent read that run, from .+\d [AP]M [A-Z]+, and said what it would do differently before it started\.$/);
    assert.doesNotMatch(kicker, /ago/, "the past run's clock, without a relative age beside it");
    assert.deepEqual(await plan.locator(".receipt-compare tbody tr").evaluateAll((rows) => rows.map((row) => [...row.children].map((cell) => cell.textContent))), [
      ["Time", "7 s", "→", "3 s", "4 s less"],
      ["Steps", "7", "→", "3", "4 fewer"],
      ["Tool output", "41k tokens", "→", "2.4k tokens", "39k tokens fewer"],
    ]);
    assert.deepEqual(await plan.locator(".receipt-change-line").allTextContents(), ["Skip the page reads; go straight to Add a place", "Type the place, then wait for its suggestion"]);
    assert.equal(await plan.locator(".receipt-past-step").first().isVisible(), false, "each change starts closed");
    const topOfReceipt = await page.evaluate(() => document.querySelector(".receipt-plan")!.getBoundingClientRect().top < document.querySelector(".receipt-top")!.getBoundingClientRect().top);
    assert.equal(topOfReceipt, true, "the changes come before what got done");

    await plan.locator('.receipt-change[data-change="1"] summary').click();
    const opened = plan.locator('.receipt-change[data-change="1"]');
    assert.match(await opened.locator("p").textContent() ?? "", /read the whole page four times/);
    assert.deepEqual(await opened.locator(".receipt-past-step").evaluateAll((rows) => rows.map((row) => [
      row.querySelector(".receipt-step-number")!.textContent, row.querySelector(".receipt-step-line")!.textContent, row.querySelector(".receipt-status")!.textContent, Boolean(row.querySelector("img")),
    ])), [
      ["1", "Read the page", "Passed", true],
      ["3", "Read the page", "Passed", true],
      ["5", "Read the page", "Passed", false],
      ["6", "Read the page", "Passed", false],
    ]);
    await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('.receipt-change[data-change="1"] img')].every((img) => img.naturalWidth > 0));
    await plan.locator('.receipt-change[data-change="2"] summary').click();
    assert.deepEqual(await plan.locator('.receipt-change[data-change="2"] .receipt-past-step').evaluateAll((rows: Element[]) => rows.map((row) => [row.className, row.querySelector(".receipt-status")!.textContent])),
      [["receipt-past-step failed", "Failed"]]);

    app.library.saveRun(recorded("run-orphan", "Add places", 200_000, [{ command: "click", label: 'Click "Add a place"' }],
      { plan: { pastRunId: "run-gone", changes: [{ summary: "Add each place by name", detail: "No reads.", steps: [2] }] } }) as never);
    await page.goto(`http://127.0.0.1:${app.port}/?run=run-orphan`);
    await page.locator("#run-receipt .receipt-plan").waitFor();
    assert.equal(await page.locator("#receipt-plan-heading").textContent(), "Changes from run-gone");
    assert.match(await page.locator(".receipt-plan").textContent() ?? "", /no longer in this Library, so Bao cannot compare the two runs/);
    await page.locator('.receipt-change[data-change="1"] summary').click();
    assert.equal(await page.locator('.receipt-change[data-change="1"] .receipt-quiet').textContent(), "Past step 2");
  } finally {
    await browser.close();
    await app.close();
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});
