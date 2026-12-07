import assert from "node:assert/strict";
import test from "node:test";
import type { Browser, Page } from "playwright";
import { pinTestBrowser } from "../../src/launch";
import { viewerHtml } from "../../src/mcp/viewer";
import { testChromium } from "../../src/test-browser";

type Call = { id: number; params: { name: string } };
type HostWindow = Window & { baoCalls: Call[] };

async function calls(page: Page, count: number): Promise<Call[]> {
  await page.waitForFunction((size) => (window as unknown as HostWindow).baoCalls.length >= size, count);
  return page.evaluate(() => (window as unknown as HostWindow).baoCalls);
}

async function deliver(page: Page, message: unknown): Promise<void> {
  await page.evaluate(async (data) => {
    window.dispatchEvent(new MessageEvent("message", { source: window, data }));
    await Promise.resolve();
  }, message);
}

const finish = { outcome: "passed", reason: "", done: [] as string[], steps: 0, pageLoads: 0, reads: 0, clicks: 0, typed: 0, failedSteps: 0 };

function receipt(name: string) {
  return {
    view: "receipt", run: { id: "run-fixture", workflowId: "fixture", name, at: 1, kind: "replay", status: "passed", stepCount: 0 },
    live: false, latest: null, finish, steps: [], handoff: null, stepOffset: 0, nextStepOffset: null,
  };
}

const history = { view: "history", runs: [], offset: 0, nextOffset: null, skipped: 0, order: "recently updated" };
const listed = (name: string) => ({ ...history, runs: [receipt(name).run] });
const result = (baoViewer: unknown) => ({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { _meta: { baoViewer } } });

async function mount(browser: Browser, hostContext: object, clock = false): Promise<Page> {
  const page = await browser.newPage();
  // Paused, so the card's timers move only with runFor, however slow the machine is.
  if (clock) { await page.clock.install({ time: 0 }); await page.clock.pauseAt(1_000); }
  await page.addInitScript((context) => {
    const host = window as unknown as HostWindow;
    host.baoCalls = [];
    window.addEventListener("message", (event) => {
      if (event.source !== window) return;
      const message: unknown = event.data;
      if (typeof message !== "object" || message === null || !("method" in message) || !("id" in message)) return;
      // Requests the app sends stop here; a host-to-app request such as teardown goes on to the app.
      if (message.method && message.id !== undefined && message.method !== "ui/resource-teardown") event.stopImmediatePropagation();
      if (message.method === "ui/initialize") window.postMessage({ jsonrpc: "2.0", id: message.id, result: { hostCapabilities: { serverTools: {} }, hostContext: context } }, "*");
      if (message.method === "tools/call" && typeof message.id === "number" && "params" in message &&
          typeof message.params === "object" && message.params !== null && "name" in message.params &&
          typeof message.params.name === "string") {
        host.baoCalls.push({ ...message, id: message.id, params: { ...message.params, name: message.params.name } });
      }
    });
  }, hostContext);
  await page.goto(`data:text/html;base64,${Buffer.from(viewerHtml()).toString("base64")}`);
  await page.waitForFunction(() => document.documentElement.dataset.theme !== undefined);
  return page;
}

test("viewer keeps the latest host view and user request when replies arrive out of order", async (t) => {
  pinTestBrowser();
  const browser = await testChromium.launch({ headless: true, executablePath: process.env.BAO_TEST_BROWSER });
  t.after(() => browser.close());
  const page = await mount(browser, { toolInfo: { tool: { name: "list_runs" } } });
  const initial = (await calls(page, 1))[0]!;
  assert.equal(initial.params.name, "list_runs");
  await deliver(page, result(receipt("Host receipt")));
  await deliver(page, { jsonrpc: "2.0", id: initial.id, result: { _meta: { baoViewer: history } } });
  assert.equal(await page.locator("h1").textContent(), "Host receipt");

  await deliver(page, result(listed("Visible run")));
  await page.getByRole("button", { name: "Inspect run", exact: true }).click();
  const older = (await calls(page, 2))[1]!;
  assert.equal(older.params.name, "inspect_run");
  await deliver(page, result(receipt("Late model receipt")));
  assert.equal(await page.locator("h1").textContent(), "Run history");
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  const latest = (await calls(page, 3))[2]!;
  assert.equal(latest.params.name, "list_runs");
  await deliver(page, result(receipt("Another late model receipt")));
  assert.equal(await page.locator("h1").textContent(), "Run history");
  await deliver(page, { jsonrpc: "2.0", id: latest.id, result: { _meta: { baoViewer: listed("Refreshed run") } } });
  await deliver(page, { jsonrpc: "2.0", id: older.id, result: { _meta: { baoViewer: receipt("Stale receipt") } } });
  assert.equal(await page.locator("h1").textContent(), "Run history");
  assert.equal(await page.locator("h2").textContent(), "Refreshed run");

  await page.getByRole("button", { name: "Inspect run", exact: true }).click();
  const staleError = (await calls(page, 4))[3]!;
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  const newer = (await calls(page, 5))[4]!;
  await deliver(page, { jsonrpc: "2.0", id: staleError.id, error: { message: "stale request failed" } });
  assert.equal(await page.getByRole("alert").textContent(), "");
  await deliver(page, result(receipt("Late result after stale error")));
  assert.equal(await page.locator("h1").textContent(), "Run history");
  await deliver(page, { jsonrpc: "2.0", id: newer.id, result: { _meta: { baoViewer: listed("Latest run") } } });
  assert.equal(await page.locator("h2").textContent(), "Latest run");

  await page.getByRole("button", { name: "Inspect run", exact: true }).click();
  const inspect = (await calls(page, 6))[5]!;
  assert.equal(inspect.params.name, "inspect_run");
  await deliver(page, result(receipt("Old model navigation")));
  assert.equal(await page.locator("h1").textContent(), "Run history");
  await deliver(page, { jsonrpc: "2.0", id: inspect.id, result: { _meta: { baoViewer: receipt("User-selected run") } } });
  assert.equal(await page.locator("h1").textContent(), "User-selected run");
  assert.equal(await page.getByRole("button", { name: "Recent runs", exact: true }).count(), 1, "a run opened from the list leads back to it");
  await deliver(page, result(receipt("New model navigation")));
  assert.equal(await page.locator("h1").textContent(), "New model navigation");
  assert.equal(await page.getByRole("button", { name: "Recent runs", exact: true }).count(), 0, "a run Claude opened has no list to go back to");

  await deliver(page, result(listed("Visible run")));
  await page.getByRole("button", { name: "Inspect run", exact: true }).click();
  const failed = (await calls(page, 7))[6]!;
  await deliver(page, { jsonrpc: "2.0", id: failed.id, error: { message: "current request failed" } });
  assert.equal(await page.getByRole("alert").textContent(), "current request failed");
  await deliver(page, result(receipt("Model navigation after failure")));
  assert.equal(await page.locator("h1").textContent(), "Model navigation after failure");

  const message = "Bao viewer data unavailable: invalid request, missing, linked, or oversized record. Open Bao desktop for local details.";
  const oneStep = { ...receipt("Picture receipt"), run: { ...receipt("Picture receipt").run, stepCount: 1 } };
  await deliver(page, result(listed("Picture receipt")));
  await page.getByRole("button", { name: "Inspect run", exact: true }).click();
  const opened = (await calls(page, 8))[7]!;
  await deliver(page, { jsonrpc: "2.0", id: opened.id, result: { _meta: { baoViewer: oneStep } } });
  await page.getByRole("button", { name: "Recent runs", exact: true }).click();
  const failedHistory = (await calls(page, 9))[8]!;
  assert.equal(failedHistory.params.name, "list_runs");
  await deliver(page, { jsonrpc: "2.0", id: failedHistory.id, result: { isError: true, content: [{ type: "text", text: JSON.stringify({ error: message, library: { active: { path: "/synthetic/library" }, inactive: [] } }) }] } });
  assert.equal(await page.getByRole("alert").textContent(), message);
  assert.equal(await page.locator("h1").textContent(), "Picture receipt");

  await page.getByRole("button", { name: "See 1 step", exact: true }).click();
  const failedSteps = (await calls(page, 10))[9]!;
  assert.equal(failedSteps.params.name, "inspect_run");
  await deliver(page, { jsonrpc: "2.0", id: failedSteps.id, result: { isError: true, content: [{ type: "text", text: message }] } });
  assert.equal(await page.getByRole("alert").textContent(), message);
  assert.equal(await page.locator("h1").textContent(), "Picture receipt");
});

test("a recording run's card leads with its task and latest step, reads the run again by itself, and stops when the run ends", async (t) => {
  pinTestBrowser();
  const browser = await testChromium.launch({ headless: true, executablePath: process.env.BAO_TEST_BROWSER });
  t.after(() => browser.close());
  const recording = (index: number, parts: unknown[]) => ({
    ...receipt("Life Time Sep–Nov 2026 receipts"),
    run: { ...receipt("").run, name: "Life Time Sep–Nov 2026 receipts", kind: "capture", status: "recording", stepCount: index },
    live: true, latest: { index, status: "passed", parts }, finish: { ...finish, outcome: "recording", steps: index, duration: "7 min 9 s" },
  });
  const page = await mount(browser, {}, true);
  await deliver(page, result(recording(29, ["Read the page ", { cite: "Transaction Details" }])));
  assert.equal(await page.locator("h1").textContent(), "Life Time Sep–Nov 2026 receipts");
  assert.equal(await page.locator("header .status").textContent(), "Recording");
  assert.equal(await page.locator(".browser-caption").textContent(), "Read the page Transaction Details");
  assert.equal(await page.getByText("Step 29 · 7 min 9 s", { exact: true }).count(), 1);
  const body = await page.locator("body").innerText();
  for (const gone of ["Model calls", "run-fixture", "Read-only run viewer", "Reads the same Library", "Browser capture"]) assert.ok(!body.includes(gone), gone);
  for (const name of ["History", "Refresh", "Recent runs"]) assert.equal(await page.getByRole("button", { name, exact: true }).count(), 0, name);

  await page.getByRole("button", { name: "See all 29 steps", exact: true }).focus();
  await page.clock.runFor(2_900);
  assert.equal(await page.evaluate(() => (window as unknown as HostWindow).baoCalls.length), 0);
  await page.clock.runFor(200);
  const first = (await calls(page, 1))[0]!;
  assert.equal(first.params.name, "inspect_run");
  assert.deepEqual((first.params as unknown as { arguments: unknown }).arguments, { run_id: "run-fixture", step_offset: 0 });
  await deliver(page, { jsonrpc: "2.0", id: first.id, result: { _meta: { baoViewer: recording(30, ["Clicked ", { cite: "Download" }, " (button)"]) } } });
  assert.equal(await page.locator(".browser-caption").textContent(), "Clicked Download (button)");
  assert.equal(await page.getByText("Step 30 · 7 min 9 s", { exact: true }).count(), 1);
  assert.equal(await page.getByRole("button", { name: "See all 30 steps", exact: true }).evaluate((node) => node === document.activeElement), true, "a live redraw keeps focus as the count changes");

  await page.clock.runFor(3_000);
  const failed = (await calls(page, 2))[1]!;
  await deliver(page, { jsonrpc: "2.0", id: failed.id, error: { message: "Bao did not answer." } });
  assert.equal(await page.getByRole("alert").textContent(), "Bao did not answer.");
  assert.match(await page.locator("#error .muted").textContent() || "", /^Bao tries again in a few seconds\./);
  assert.equal(await page.locator(".browser-caption").textContent(), "Clicked Download (button)");

  await page.clock.runFor(3_000);
  const ended = (await calls(page, 3))[2]!;
  await deliver(page, { jsonrpc: "2.0", id: ended.id, result: { _meta: { baoViewer: {
    ...recording(59, ["Took a screenshot"]), run: { ...recording(59, []).run, status: "passed" }, live: false,
    reason: "Saved three receipt PDFs.", finish: { ...finish, steps: 59, duration: "8 min 54 s", done: ["September receipt", "October receipt", "November receipt"] },
  } } } });
  assert.equal(await page.getByRole("alert").textContent(), "");
  assert.equal(await page.locator("header .status").textContent(), "Passed");
  assert.equal(await page.locator(".browser-caption").textContent(), "Passed: Saved three receipt PDFs");
  assert.deepEqual(await page.locator(".browser-done li").allTextContents(), ["September receipt", "October receipt", "November receipt"]);
  await page.clock.runFor(30_000);
  assert.equal(await page.evaluate(() => (window as unknown as HostWindow).baoCalls.length), 3, "a finished run is not read again");
  await page.close();

  const closing = await mount(browser, {}, true);
  await deliver(closing, result(recording(3, ["Went to ", { cite: "Example" }])));
  await deliver(closing, { jsonrpc: "2.0", id: "teardown-1", method: "ui/resource-teardown", params: {} });
  await closing.clock.runFor(30_000);
  assert.equal(await closing.evaluate(() => (window as unknown as HostWindow).baoCalls.length), 0, "a card the host took down stops reading");
});

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6S8AAAAASUVORK5CYII=";
const stepRow = (index: number) => ({
  id: `command-${index}`, index, label: "click", status: "passed", picturesAllowed: true, command: "click",
  parts: ["Clicked ", { cite: `Item ${index}` }], atMs: index * 1000, url: `https://shop.test/${index}`, picture: { stepId: `command-${index}`, phase: "after" },
});
/** Rows from one step number to another, in that order. */
const stepRows = (from: number, to: number) => Array.from({ length: Math.abs(to - from) + 1 }, (_, i) => stepRow(from < to ? from + i : from - i));
function shopRun(total: number, steps: unknown[] = [], live = true) {
  const base = receipt("Weekly groceries");
  return {
    ...base, run: { ...base.run, kind: "capture", status: live ? "recording" : "passed", stepCount: total },
    live, latest: { index: total, status: "passed", parts: [`Clicked Item ${total}`] }, finish: { ...finish, outcome: live ? "recording" : "passed", steps: total }, steps,
  };
}
type ArgCall = Call & { params: { arguments?: Record<string, unknown> } };
/** The first call from the given index on with this tool name and these arguments. */
async function findCall(page: Page, name: string, args: Record<string, unknown> = {}, from = 0): Promise<ArgCall> {
  const handle = await page.waitForFunction(({ name, args, from }) => (window as unknown as { baoCalls: ArgCall[] }).baoCalls.slice(from).find((call) => call.params.name === name &&
    Object.entries(args).every(([key, value]) => JSON.stringify(call.params.arguments?.[key]) === JSON.stringify(value))) ?? false, { name, args, from });
  return await handle.jsonValue() as ArgCall;
}
const callCount = (page: Page) => page.evaluate(() => (window as unknown as HostWindow).baoCalls.length);
const answer = (page: Page, call: Call, view: unknown) => deliver(page, { jsonrpc: "2.0", id: call.id, result: { _meta: { baoViewer: view } } });
const metas = (page: Page) => page.locator(".step-row .step-meta").allTextContents();

test("See all N steps opens the steps newest first with the newest selected, loads older steps as the list scrolls, and switches to oldest first", async (t) => {
  pinTestBrowser();
  const browser = await testChromium.launch({ headless: true, executablePath: process.env.BAO_TEST_BROWSER });
  t.after(() => browser.close());
  const page = await mount(browser, {});
  await deliver(page, result(shopRun(25, [], false)));
  assert.equal(await page.getByRole("button", { name: "Inspect receipt", exact: true }).count(), 0);
  await page.getByRole("button", { name: "See all 25 steps", exact: true }).click();
  const newest = await findCall(page, "inspect_run", { run_id: "run-fixture", step_order: "newest", step_offset: 0 });
  await answer(page, newest, shopRun(25, stepRows(25, 6), false));
  assert.deepEqual((await metas(page)).slice(0, 3), ["Step 25 · click · 0:25", "Step 24 · click · 0:24", "Step 23 · click · 0:23"]);
  assert.equal(await page.locator(".step-row[aria-current=true] .step-meta").textContent(), "Step 25 · click · 0:25", "the newest step is selected on open");
  assert.equal(await page.locator(".steps-detail .browser-caption").textContent(), "Clicked Item 25");
  assert.equal(await page.locator(".steps-detail .browser-url").textContent(), "https://shop.test/25");
  assert.equal(await page.getByText("Showing 20 of 25", { exact: true }).count(), 1);
  const steps = page.getByRole("region", { name: "Steps", exact: true });
  assert.equal(await steps.evaluate((node) => node.getBoundingClientRect().height), 480, "a host with no full screen shows the list in a 480 px box");
  assert.equal(await page.getByRole("button", { name: "Close steps", exact: true }).count(), 1);

  const thumbnails = await findCall(page, "open_step_thumbnails");
  assert.deepEqual(thumbnails.params.arguments?.step_ids, stepRows(25, 6).map((row) => row.id), "one read brings the page's thumbnails");
  await deliver(page, { jsonrpc: "2.0", id: thumbnails.id, result: { _meta: { baoThumbnails: { runId: "run-fixture", thumbnails: [{ stepId: "command-25", mimeType: "image/png", data: PNG }] } } } });
  assert.equal(await page.locator(".step-row").first().locator("img.step-thumb").count(), 1);
  const picture = await findCall(page, "open_browser_picture", { step_id: "command-25", phase: "after" });
  await deliver(page, { jsonrpc: "2.0", id: picture.id, result: { _meta: { baoPictures: { runId: "run-fixture", stepId: "command-25", pictures: [{ phase: "after", mimeType: "image/png", data: PNG }] } } } });
  await page.getByAltText("After click: Clicked Item 25").waitFor();

  await page.locator(".step-row").nth(2).click();
  assert.equal(await page.locator(".steps-detail .browser-caption").textContent(), "Clicked Item 23");
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.locator(".step-row[aria-current=true] .step-meta").textContent(), "Step 22 · click · 0:22", "arrow keys move the selection");
  assert.equal(await page.locator(".step-row[aria-current=true]").evaluate((node) => node === document.activeElement), true);
  await findCall(page, "open_browser_picture", { step_id: "command-22" });

  let before = await callCount(page);
  await page.locator(".steps-items").evaluate((node) => { node.scrollTop = node.scrollHeight; });
  const failedPage = await findCall(page, "inspect_run", { step_order: "newest", step_offset: 20 }, before);
  await deliver(page, { jsonrpc: "2.0", id: failedPage.id, error: { message: "Page read failed" } });
  assert.equal(await page.getByRole("alert").textContent(), "Page read failed");
  assert.equal(await page.getByText("Loading steps…", { exact: true }).count(), 0);
  assert.equal(await page.getByText("Showing 20 of 25", { exact: true }).count(), 1, "the loaded rows stay");
  before = await callCount(page);
  await page.waitForTimeout(300);
  const pageReads = () => page.evaluate((from) => (window as unknown as HostWindow).baoCalls.slice(from).filter((call) => call.params.name === "inspect_run").length, before);
  assert.equal(await pageReads(), 0, "a failed page is not read again by itself");
  await page.getByRole("button", { name: "Load older steps", exact: true }).click();
  const older = await findCall(page, "inspect_run", { step_order: "newest", step_offset: 20 }, before);
  await answer(page, older, shopRun(25, stepRows(5, 1), false));
  assert.equal(await page.getByText("Showing 25 of 25", { exact: true }).count(), 1);
  assert.equal((await metas(page)).at(-1), "Step 1 · click · 0:01");
  assert.equal(await page.getByRole("button", { name: "Load older steps", exact: true }).count(), 0);

  await page.getByRole("button", { name: "Oldest first", exact: true }).click();
  const oldest = await findCall(page, "inspect_run", { step_order: "oldest", step_offset: 0 });
  await answer(page, oldest, shopRun(25, stepRows(1, 20), false));
  assert.deepEqual((await metas(page)).slice(0, 2), ["Step 1 · click · 0:01", "Step 2 · click · 0:02"]);
  assert.equal(await page.locator(".step-row[aria-current=true] .step-meta").textContent(), "Step 1 · click · 0:01");
  assert.equal(await page.getByRole("button", { name: "Oldest first", exact: true }).getAttribute("aria-pressed"), "true");

  await page.getByRole("button", { name: "Close steps", exact: true }).click();
  assert.equal(await steps.count(), 0);
  assert.equal(await page.getByRole("button", { name: "See all 25 steps", exact: true }).count(), 1);
});

test("while the run records, new steps join the top of the list, or wait behind a line when the list is scrolled", async (t) => {
  pinTestBrowser();
  const browser = await testChromium.launch({ headless: true, executablePath: process.env.BAO_TEST_BROWSER });
  t.after(() => browser.close());
  const page = await mount(browser, {}, true);
  await deliver(page, result(shopRun(25)));
  await page.getByRole("button", { name: "See all 25 steps", exact: true }).click();
  await answer(page, await findCall(page, "inspect_run", { step_order: "newest" }), shopRun(25, stepRows(25, 6)));

  let from = await callCount(page);
  await page.clock.runFor(3_100);
  await answer(page, await findCall(page, "inspect_run", { step_order: "newest", step_offset: 0 }, from), shopRun(27, stepRows(27, 8)));
  assert.deepEqual((await metas(page)).slice(0, 3), ["Step 27 · click · 0:27", "Step 26 · click · 0:26", "Step 25 · click · 0:25"], "new steps join the top");
  assert.equal(await page.locator(".step-row[aria-current=true] .step-meta").textContent(), "Step 27 · click · 0:27", "the selection follows the newest step");

  const list = page.locator(".steps-items");
  await page.locator(".step-row").nth(1).focus();
  await list.evaluate((node) => { node.scrollTop = 200; });
  const shown = await metas(page);
  const thumbs = await findCall(page, "open_step_thumbnails");
  await deliver(page, { jsonrpc: "2.0", id: thumbs.id, result: { _meta: { baoThumbnails: { runId: "run-fixture", thumbnails: [{ stepId: "command-27", mimeType: "image/png", data: PNG }] } } } });
  assert.equal(await list.evaluate((node) => node.scrollTop), 200, "a redraw keeps the focused row's place without scrolling to it");
  from = await callCount(page);
  await page.clock.runFor(3_100);
  await answer(page, await findCall(page, "inspect_run", { step_order: "newest", step_offset: 0 }, from), shopRun(30, stepRows(30, 11)));
  assert.deepEqual(await metas(page), shown, "the rows do not move while the person reads lower down");
  assert.equal(await list.evaluate((node) => node.scrollTop), 200);
  assert.equal(await page.getByText("30 steps", { exact: true }).count(), 1);

  from = await callCount(page);
  await page.getByRole("button", { name: "↑ 3 new steps", exact: true }).click();
  await answer(page, await findCall(page, "inspect_run", { step_order: "newest", step_offset: 0 }, from), shopRun(30, stepRows(30, 11)));
  assert.equal((await metas(page))[0], "Step 30 · click · 0:30");
  assert.equal(await list.evaluate((node) => node.scrollTop), 0);
  assert.equal(await page.getByRole("button", { name: "↑ 3 new steps", exact: true }).count(), 0);

  from = await callCount(page);
  await page.clock.runFor(3_100);
  await answer(page, await findCall(page, "inspect_run", { step_order: "newest", step_offset: 0 }, from), shopRun(30, stepRows(30, 11), false));
  assert.equal(await page.locator(".steps-bar .status").textContent(), "Passed");
  const ended = await page.evaluate(() => (window as unknown as HostWindow).baoCalls.filter((call) => call.params.name === "inspect_run").length);
  await page.clock.runFor(30_000);
  assert.equal(await page.evaluate(() => (window as unknown as HostWindow).baoCalls.filter((call) => call.params.name === "inspect_run").length), ended, "a finished run is not read again");
  await page.close();

  const replaced = await mount(browser, {}, true);
  await deliver(replaced, result(shopRun(5)));
  await replaced.clock.runFor(3_100);
  const live = await findCall(replaced, "inspect_run");
  await deliver(replaced, result({ ...receipt("Another run"), live: false }));
  await answer(replaced, live, shopRun(6));
  await replaced.clock.runFor(30_000);
  assert.equal(await callCount(replaced), 1, "a run the chat replaced is not read again");
  assert.equal(await replaced.locator("h1").textContent(), "Another run");
  await replaced.close();
});

test("a live run card shows the newest step's picture, reads it again only when the step changes, and leads with the owner's ask during a wait", async (t) => {
  pinTestBrowser();
  const browser = await testChromium.launch({ headless: true, executablePath: process.env.BAO_TEST_BROWSER });
  t.after(() => browser.close());
  type Args = { run_id?: string; step_id?: string; phase?: string };
  const recording = (index: number, caption: string, picture: { stepId: string; phase: string } | null, ask: string[] | null = null) => ({
    ...receipt("Add NYT restaurants to a Google Maps list"),
    run: { ...receipt("").run, name: "Add NYT restaurants to a Google Maps list", kind: "capture", status: ask ? "needs_human" : "recording", stepCount: index },
    live: true, latest: { index, status: "passed", parts: [caption], picture }, ask,
    handoff: ask ? { status: "needs_human", ask: "Bao is waiting for you to sign in or clear the check in its browser window.", reason: "owner_signin" } : null,
    finish: { ...finish, outcome: "recording", steps: index, duration: "1 min 20 s" },
  });
  const pictureReply = (id: number, stepId: string, data: string) => ({ jsonrpc: "2.0", id, result: { _meta: { baoPictures: {
    runId: "run-fixture", stepId, pictures: [{ phase: "after", mimeType: "image/png", data }] } } } });
  const named = async (page: Page, name: string) => (await page.evaluate(() => (window as unknown as HostWindow).baoCalls)).filter((call) => call.params.name === name);
  const argsOf = (call: Call) => (call.params as unknown as { arguments: Args }).arguments;
  const shown = (page: Page) => page.locator(".run-picture img").getAttribute("src");
  const page = await mount(browser, {}, true);

  await deliver(page, result(recording(23, "Clicked Ambassadors Clubhouse (cell)", { stepId: "command-23", phase: "after" })));
  const first = (await calls(page, 1))[0]!;
  assert.equal(first.params.name, "open_browser_picture");
  assert.deepEqual(argsOf(first), { run_id: "run-fixture", step_id: "command-23", phase: "after" });
  await deliver(page, pictureReply(first.id, "command-23", "AAAA"));
  assert.equal(await shown(page), "data:image/png;base64,AAAA");
  assert.equal(await page.locator(".browser-caption").textContent(), "Clicked Ambassadors Clubhouse (cell)");
  assert.equal(await page.getByText("Step 23 · 1 min 20 s", { exact: true }).count(), 1);

  await page.clock.runFor(3_100);
  const same = (await named(page, "inspect_run"))[0]!;
  await deliver(page, { jsonrpc: "2.0", id: same.id, result: { _meta: { baoViewer: recording(23, "Clicked Ambassadors Clubhouse (cell)", { stepId: "command-23", phase: "after" }) } } });
  assert.equal((await named(page, "open_browser_picture")).length, 1, "the same step's picture is not read again");

  await page.clock.runFor(3_100);
  const next = (await named(page, "inspect_run"))[1]!;
  await deliver(page, { jsonrpc: "2.0", id: next.id, result: { _meta: { baoViewer: recording(24, "Typed a note", { stepId: "command-24", phase: "after" }) } } });
  const second = (await named(page, "open_browser_picture"))[1]!;
  assert.deepEqual(argsOf(second), { run_id: "run-fixture", step_id: "command-24", phase: "after" });
  assert.equal(await page.locator(".browser-caption").textContent(), "Typed a note");
  assert.equal(await shown(page), "data:image/png;base64,AAAA", "the last picture stays until the new one arrives");
  await deliver(page, pictureReply(second.id, "command-24", "BBBB"));
  assert.equal(await shown(page), "data:image/png;base64,BBBB");

  await page.clock.runFor(3_100);
  const wait = (await named(page, "inspect_run"))[2]!;
  await deliver(page, { jsonrpc: "2.0", id: wait.id, result: { _meta: { baoViewer: recording(25, "Opened Google Maps", { stepId: "command-24", phase: "after" }, ["Your turn: sign in to google.com in Bao's Chrome window"]) } } });
  assert.equal(await page.locator("header .status").textContent(), "Waiting for you");
  assert.equal(await page.locator(".browser-caption").textContent(), "Your turn: sign in to google.com in Bao's Chrome window", "the ask is the main line");
  assert.equal(await page.getByText("Needs you in Bao", { exact: true }).count(), 0, "the ask is not said twice");
  assert.equal(await shown(page), "data:image/png;base64,BBBB", "a wait keeps the last picture");
  assert.equal((await named(page, "open_browser_picture")).length, 2);
  await page.close();
});

test("start_task's result in a host that drops _meta draws the live run card for its run, not a step card", async (t) => {
  pinTestBrowser();
  const browser = await testChromium.launch({ headless: true, executablePath: process.env.BAO_TEST_BROWSER });
  t.after(() => browser.close());
  const page = await mount(browser, {}, true);
  await deliver(page, { jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: { url: "https://www.google.com/maps", task: "Add NYT restaurants to a Google Maps list" } } });
  assert.equal(await page.locator("#root").textContent(), "Bao is opening the page…");
  await deliver(page, { jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { content: [
    { type: "text", text: "Went to \"Google Maps\"." }, { type: "text", text: "✓ Google Maps\n  https://www.google.com/maps" },
    { type: "text", text: JSON.stringify({ run_id: "run-fixture", card: "run" }) },
  ] } });
  const read = (await calls(page, 1))[0]!;
  assert.equal(read.params.name, "inspect_run");
  assert.deepEqual((read.params as unknown as { arguments: unknown }).arguments, { run_id: "run-fixture" });
  const live = {
    ...receipt("Add NYT restaurants to a Google Maps list"),
    run: { ...receipt("").run, name: "Add NYT restaurants to a Google Maps list", kind: "capture", status: "recording", stepCount: 1 },
    live: true, latest: { index: 1, status: "passed", parts: ["Went to ", { cite: "Google Maps" }], picture: null }, ask: null, finish: { ...finish, outcome: "recording", steps: 1, duration: "3 s" },
  };
  await deliver(page, { jsonrpc: "2.0", id: read.id, result: { _meta: { baoViewer: live } } });
  assert.equal(await page.locator("h1").textContent(), "Add NYT restaurants to a Google Maps list");
  assert.equal(await page.locator("header .status").textContent(), "Recording");
  assert.equal(await page.locator(".browser-caption").textContent(), "Went to Google Maps");
  await page.clock.runFor(3_100);
  const next = (await calls(page, 2))[1]!;
  assert.equal(next.params.name, "inspect_run", "the card follows the run by itself");
  const names = (await page.evaluate(() => (window as unknown as HostWindow).baoCalls)).map((call) => call.params.name);
  assert.ok(!names.includes("open_browser_card"), "no step card");
  await page.close();
});

test("a host whose connection to Bao closed gets a card that says to reload the app, not the SDK's Not connected", async (t) => {
  pinTestBrowser();
  const browser = await testChromium.launch({ headless: true, executablePath: process.env.BAO_TEST_BROWSER });
  t.after(() => browser.close());
  const lost = "This chat app lost its connection to Bao.";
  const reload = "This happens after Bao updates. Reload the chat app (in Claude, View > Reload), then try again. A new chat does not help.";
  // Claude Desktop answers a card's call with the MCP SDK's "Not connected" after Bao's update stop ends the server it reads through.
  const notConnected = { message: "Not connected" };

  const opening = await mount(browser, {});
  await deliver(opening, { jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { content: [{ type: "text", text: JSON.stringify({ run_id: "run-fixture", card: "run" }) }] } });
  await deliver(opening, { jsonrpc: "2.0", id: (await calls(opening, 1))[0]!.id, error: notConnected });
  await opening.getByRole("alert").filter({ hasText: lost }).waitFor();
  assert.equal(await opening.getByRole("alert").textContent(), lost);
  assert.equal(await opening.locator("#error .muted").textContent(), reload);
  assert.equal(await opening.locator("#root").textContent(), "Could not load this card.");
  await opening.close();

  const history = await mount(browser, {});
  await deliver(history, result(listed("Earlier run")));
  await history.getByRole("button", { name: "Refresh", exact: true }).click();
  await deliver(history, { jsonrpc: "2.0", id: (await calls(history, 1))[0]!.id, error: notConnected });
  await history.getByRole("alert").filter({ hasText: lost }).waitFor();
  assert.equal(await history.locator("#error .muted").textContent(), reload);
  assert.equal(await history.locator("h1").textContent(), "Run history", "the card keeps what it showed");
  await history.close();
});

test("more new steps than one page keep the person's selected step and leave no step out", async (t) => {
  pinTestBrowser();
  const browser = await testChromium.launch({ headless: true, executablePath: process.env.BAO_TEST_BROWSER });
  t.after(() => browser.close());
  const page = await mount(browser, {}, true);
  await deliver(page, result(shopRun(25)));
  await page.getByRole("button", { name: "See all 25 steps", exact: true }).click();
  await answer(page, await findCall(page, "inspect_run", { step_order: "newest" }), shopRun(25, stepRows(25, 6)));
  await page.locator(".step-row").nth(1).click();
  assert.equal(await page.locator(".steps-detail .browser-caption").textContent(), "Clicked Item 24");

  const from = await callCount(page);
  await page.clock.runFor(3_100);
  await answer(page, await findCall(page, "inspect_run", { step_order: "newest", step_offset: 0 }, from), shopRun(50, stepRows(50, 31)));
  await answer(page, await findCall(page, "inspect_run", { step_order: "newest", step_offset: 20 }, from), shopRun(50, stepRows(30, 11)));
  await page.waitForFunction(() => document.querySelectorAll(".step-row").length === 45);
  const shown = await metas(page);
  assert.deepEqual(shown.map((meta) => Number(/Step (\d+)/.exec(meta)![1])), Array.from({ length: 45 }, (_, i) => 50 - i), "steps 50 to 6 with none missing");
  assert.equal(await page.locator(".step-row[aria-current=true] .step-meta").textContent(), "Step 24 · click · 0:24", "the person's pick stays selected");
  assert.equal(await page.locator(".steps-detail .browser-caption").textContent(), "Clicked Item 24");
  await page.close();
});
