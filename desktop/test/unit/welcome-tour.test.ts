import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { Page } from "playwright";
import { startApp } from "../../src/app/server";
import { testChromium } from "../../src/chrome/test-browser";
import { until } from "../support/wait";
import { scaledMs } from "../runtime";

async function openApp(t: TestContext, name: string): Promise<{ root: string; app: Awaited<ReturnType<typeof startApp>>; page: Page; url: string }> {
  const root = await mkdtemp(path.join(tmpdir(), name));
  const saved = { HOME: process.env.HOME, BAO_RESPONSIBLE_EXE: process.env.BAO_RESPONSIBLE_EXE };
  process.env.HOME = root;
  const agents = { app: path.join(root, "Bao.app"), probe: { home: root, env: { HOME: root, PATH: "" }, pathDirs: [], appDirs: [] } };
  const app = await startApp({ home: path.join(root, "library"), port: 0, extensionHost: false, chromeProfilesRoot: path.join(root, "profiles"), agents });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  t.after(async () => {
    await browser.close();
    await app.close();
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    await rm(root, { recursive: true, force: true });
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, reducedMotion: "reduce", permissions: ["clipboard-read", "clipboard-write"] });
  return { root, app, page, url: `http://127.0.0.1:${app.port}` };
}

const orangeButtons = (page: Page) => page.locator("#welcome-tour button").evaluateAll((buttons) => {
  const probe = document.createElement("i");
  document.querySelector(".tour-card")!.append(probe);
  probe.style.background = "var(--accent-fill)";
  const orange = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return buttons.filter((button) => getComputedStyle(button).backgroundColor === orange).map((button) => button.textContent);
});

const tourTitle = (page: Page) => page.locator("#welcome-tour h2").innerText();

test("first open shows the welcome tour in place of Runs; Skip saves that and the next open goes straight to Runs", { timeout: scaledMs(60_000) }, async (t) => {
  const { app, page, url } = await openApp(t, "bao-tour-skip-");
  await page.goto(url);
  await page.locator("#welcome-tour").waitFor();
  assert.equal(await tourTitle(page), "Welcome to Bao");
  assert.equal(await page.locator("#runs-welcome").count(), 0);
  assert.equal(await page.locator('#welcome-tour [data-tour="next"]').innerText(), "Get started");
  await page.locator('#welcome-tour [data-tour="next"]').click();
  assert.equal(await tourTitle(page), "How Bao works");
  await page.locator('#welcome-tour [data-tour="skip"]').click();
  await page.locator("#runs-welcome").waitFor();
  assert.equal(await page.locator("#welcome-tour").count(), 0);
  await until("Skip to be saved", () => app.library.settings().welcomeTour === "skipped", 10_000);
  const waiting = page.locator("#runs-welcome");
  assert.match(await waiting.innerText(), /Waiting for your first run\s+Copy this prompt and paste it in your agent\. Its receipt shows up here\.\s+Use Bao to open example\.com and tell me the page title\.\s+Copy$/);
  await page.setViewportSize({ width: 1200, height: 800 });
  assert.equal(await waiting.locator("code").evaluate((code) => {
    const lines = document.createRange();
    lines.selectNodeContents(code);
    return lines.getClientRects().length;
  }), 1, "the sample prompt fits on one line in the size Bao's window opens at");
  await waiting.getByRole("button", { name: "Copy", exact: true }).click();
  await waiting.getByText("Copied. Paste it in your agent.").waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "Use Bao to open example.com and tell me the page title.");
  assert.equal(await waiting.getByRole("button", { name: "Copy again" }).evaluate((button) => button === document.activeElement), true);

  await page.reload();
  await page.locator("#runs-welcome").waitFor();
  assert.equal(await page.locator("#welcome-tour").count(), 0);
});

test("a redraw leaves the waiting card alone: the selected prompt, the Copied note and the focus stay", { timeout: scaledMs(60_000) }, async (t) => {
  const { app, page, url } = await openApp(t, "bao-tour-redraw-");
  await page.goto(url);
  await page.locator("#welcome-tour").waitFor();
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/state", async (route) => {
    await held;
    await route.continue();
  });
  const drawnAfter = async (change: () => void) => {
    change();
    for (let poll = 0; poll < 3; poll++) await page.waitForRequest("**/api/state");
  };
  await page.locator('#welcome-tour [data-tour="skip"]').click();
  const waiting = page.locator("#runs-welcome");
  await waiting.waitFor();
  await until("Skip to be saved", () => app.library.settings().welcomeTour === "skipped", 10_000);
  await waiting.locator("code").evaluate((code) => getSelection()!.selectAllChildren(code));
  await drawnAfter(release);
  assert.equal(await page.evaluate(() => getSelection()!.getRangeAt(0).getClientRects().length), 1, "the selected prompt is still on the page");
  assert.equal(await page.evaluate(() => getSelection()!.toString()), "Use Bao to open example.com and tell me the page title.");

  await waiting.getByRole("button", { name: "Copy", exact: true }).click();
  await waiting.getByText("Copied. Paste it in your agent.").waitFor();
  await drawnAfter(() => app.library.updateSettings({ keepAgentBrowserOpen: true }));
  assert.equal(await waiting.getByRole("status").innerText(), "Copied. Paste it in your agent.");
  assert.equal(await waiting.getByRole("button", { name: "Copy again" }).evaluate((button) => button === document.activeElement), true);
});

test("the Permissions rows follow the grants with no click, Allow opens that grant's guide, and Continue unlocks once the required grant is on", { timeout: scaledMs(60_000) }, async (t) => {
  const { root, page, url } = await openApp(t, "bao-tour-grants-");
  const bao = path.join(root, "Bao.app", "Contents", "MacOS", "bao");
  const argsFile = path.join(root, "permission-args");
  await mkdir(path.dirname(bao), { recursive: true });
  await writeFile(bao, `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(argsFile)}\n`);
  await chmod(bao, 0o755);
  process.env.BAO_RESPONSIBLE_EXE = bao;
  const grants = { accessibility: false, chrome: "denied" as "denied" | "allowed" };
  await page.route("**/api/state", async (route) => {
    const response = await route.fetch();
    const state = await response.json() as Record<string, unknown>;
    await route.fulfill({ response, json: {
      ...state,
      helper: { label: "helper available", platform: "darwin", accessibility: grants.accessibility, screenCapture: false, capabilities: [] },
      chromeAccess: { state: grants.chrome, root: "/Users/owner/Library/Application Support/Google/Chrome", message: "", app: "Bao", certSigned: true },
    } });
  });
  await page.goto(url);
  await page.locator("#welcome-tour").waitFor();
  await page.locator('#welcome-tour [data-tour="next"]').click();
  await page.locator('#welcome-tour [data-tour="next"]').click();
  assert.equal(await tourTitle(page), "Allow Bao to use your Chrome");
  assert.equal(await page.locator(".tour-dots").getAttribute("aria-label"), "Page 3 of 5");
  const access = page.locator('.tour-row[data-grant="accessibility"]');
  const chrome = page.locator('.tour-row[data-grant="chrome"]');
  const next = page.locator('#welcome-tour [data-tour="next"]');
  assert.match(await access.innerText(), /Device Control and Data Access\s+Required/);
  assert.match(await chrome.innerText(), /Google Chrome's data\s+Optional/);
  assert.equal(await next.innerText(), "Continue");
  assert.equal(await next.isDisabled(), true);
  assert.equal(await page.locator("#tour-locked").innerText(), "Allow Device Control and Data Access to continue.");
  assert.equal(await page.locator('#welcome-tour [data-tour="skip"]').isVisible(), true);

  assert.deepEqual(await orangeButtons(page), ["Allow"]);
  const paint = (button: Element) => { const css = getComputedStyle(button); return [css.backgroundColor, css.opacity]; };
  assert.deepEqual(await next.evaluate(paint), await chrome.getByRole("button", { name: "Allow" }).evaluate(paint), "a locked Continue has the plain button's fill");

  const allow = (await access.getByRole("button", { name: "Allow" }).boundingBox())!;
  await access.getByRole("button", { name: "Allow" }).click();
  await access.getByRole("button", { name: "Open Settings" }).waitFor();
  assert.equal(await access.locator("p").innerText(), "Turn on Bao in System Settings, then come back here.");
  assert.match(await chrome.locator("p").innerText(), /^Finds your Chrome profiles/);
  assert.deepEqual(await orangeButtons(page), []);
  await until("the guide to open", async () => (await readFile(argsFile, "utf8").catch(() => "")).includes(`--permissions --guide --dock accessibility --from ${[allow.x, allow.y, allow.width, allow.height].join(",")}`), 10_000);

  grants.accessibility = true;
  await access.getByText("✓ Allowed").waitFor({ timeout: scaledMs(10_000) });
  assert.equal(await next.isDisabled(), false);
  assert.match(await access.locator("p").innerText(), /^Ticks Chrome's remote-debugging box/);
  assert.deepEqual(await orangeButtons(page), ["Continue"]);
  await chrome.getByRole("button", { name: "Allow" }).click();
  await chrome.getByText("Under Bao, turn on Google Chrome in System Settings, then come back here.").waitFor();
  assert.deepEqual(await orangeButtons(page), ["Continue"]);
  grants.chrome = "allowed";
  await chrome.getByText("✓ Allowed").waitFor({ timeout: scaledMs(10_000) });

  await next.click();
  assert.equal(await tourTitle(page), "Connect your agent");
  assert.equal(await next.innerText(), "Continue");
  await next.click();
  assert.equal(await tourTitle(page), "Try your own workflow");
});

test("the tour ends on Try your own workflow: Copy puts the sample prompt on the clipboard, your own task copies worded for your agent, and Done opens Runs", { timeout: scaledMs(60_000) }, async (t) => {
  const { app, page, url } = await openApp(t, "bao-tour-try-");
  await page.route("**/api/state", async (route) => {
    const response = await route.fetch();
    const state = await response.json() as Record<string, unknown>;
    await route.fulfill({ response, json: { ...state, helper: { label: "helper available", platform: "darwin", accessibility: true, screenCapture: false, capabilities: [] } } });
  });
  await page.goto(url);
  await page.locator("#welcome-tour").waitFor();
  const next = page.locator('#welcome-tour [data-tour="next"]');
  for (let i = 0; i < 4; i++) await next.click();
  assert.equal(await tourTitle(page), "Try your own workflow");
  assert.equal(await page.locator(".tour-dots").getAttribute("aria-label"), "Page 5 of 5");
  assert.equal(await next.innerText(), "Done");
  assert.deepEqual(await page.locator("#welcome-tour .tour-steps b").allInnerTexts(), ['Say "use Bao"', "You stay signed in", "Check the receipt"]);
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  const shown = page.getByRole("status").filter({ visible: true });
  const span = async (locator: ReturnType<Page["locator"]>) => {
    const box = (await locator.boundingBox())!;
    return { top: box.y, bottom: box.y + box.height };
  };
  const sampleBox = page.locator("#tour-sample");
  const ownLabel = page.getByText("Or write your own", { exact: true });
  const ownBox = page.getByLabel("Or write your own");

  await page.getByRole("button", { name: "Copy", exact: true }).click();
  await shown.getByText("Copied. Paste it in your agent.").waitFor();
  assert.equal(await clipboard(), "Use Bao to open example.com and tell me the page title.");
  assert.equal(await shown.count(), 1);
  const sampleNote = await span(shown);
  assert.ok(sampleNote.top >= (await span(sampleBox)).bottom, "the note is under the sample box");
  assert.ok(sampleNote.bottom <= (await span(ownLabel)).top, "the note is above Or write your own");

  const copyTask = page.getByRole("button", { name: "Copy for your agent" });
  await copyTask.click();
  assert.deepEqual(await shown.allInnerTexts(), ["Write a task first."], "only the box you copied from has a note");
  assert.ok((await span(shown)).top >= (await span(ownBox)).bottom, "the note is under your own box");
  assert.equal(await page.getByLabel("Or write your own").evaluate((field) => field === document.activeElement), true);
  assert.equal(await clipboard(), "Use Bao to open example.com and tell me the page title.", "an empty task copies nothing");

  await page.getByLabel("Or write your own").fill("Check my order status on amazon.com");
  await page.route("**/api/state", async (route) => {
    const response = await route.fetch();
    const state = await response.json() as Record<string, unknown>;
    await route.fulfill({ response, json: { ...state, helper: { label: "helper available", platform: "darwin", accessibility: true, screenCapture: true, capabilities: [] } } });
  });
  await page.waitForResponse("**/api/state");
  await page.waitForTimeout(200);
  assert.equal(await page.getByLabel("Or write your own").inputValue(), "Check my order status on amazon.com");
  await copyTask.click();
  await shown.getByText("Copied. Paste it in your agent.").waitFor();
  assert.equal(await clipboard(), "Use Bao to check my order status on amazon.com.");
  assert.equal(await shown.count(), 1);
  assert.ok((await span(shown)).top >= (await span(ownBox)).bottom, "the note is under your own box");
  await page.getByLabel("Or write your own").fill("use Bao to find my last Uber receipt!");
  await copyTask.click();
  await until("the prompt on the clipboard", async () => await clipboard() === "Use Bao to find my last Uber receipt!", 10_000);

  await next.click();
  await page.locator("#runs-welcome").waitFor();
  assert.equal(await page.locator("#welcome-tour").count(), 0);
  await until("Done to be saved", () => app.library.settings().welcomeTour === "finished", 10_000);
  await page.reload();
  const waiting = page.locator("#runs-welcome");
  await waiting.waitFor();
  assert.equal(await page.locator("#welcome-tour").count(), 0);
  assert.match(await waiting.innerText(), /Waiting for your first run\s+Paste the prompt in your agent\. Its receipt shows up here\.\s+Use Bao to find my last Uber receipt!\s+Copy again/, "Runs shows the prompt copied last, after a reload too");
  await page.evaluate(() => navigator.clipboard.writeText("something else"));
  await waiting.getByRole("button", { name: "Copy again" }).click();
  await until("the prompt on the clipboard", async () => await clipboard() === "Use Bao to find my last Uber receipt!", 10_000);

  app.library.saveRun({ id: "first-run", workflowId: "agent-browser", status: "passed", at: 1, steps: [] });
  await page.locator("#run-receipt").waitFor({ timeout: scaledMs(10_000) });
  assert.equal(await waiting.count(), 0);
});

test("Settings > Show the welcome tour opens it again after it was finished", { timeout: scaledMs(60_000) }, async (t) => {
  const { app, page, url } = await openApp(t, "bao-tour-again-");
  app.library.updateSettings({ welcomeTour: "finished" });
  await page.goto(url);
  await page.locator("#runs-welcome").waitFor();
  assert.equal(await page.locator("#welcome-tour").count(), 0);
  await page.locator('#rail [data-place="settings"]').click();
  assert.match(await page.locator('[data-settings-jump="tour"]').innerText(), /Finished/);
  await page.getByRole("button", { name: "Show the welcome tour" }).click();
  await page.locator("#welcome-tour").waitFor();
  assert.equal(await tourTitle(page), "Welcome to Bao");
  await page.waitForResponse("**/api/state");
  await page.waitForTimeout(200);
  assert.equal(await page.locator("#tour-title").evaluate((title) => title === document.activeElement), true);
  await page.locator('#welcome-tour [data-tour="next"]').click();
  await page.waitForResponse("**/api/state");
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "How Bao works");
});

test("a sign-in import waiting for the owner stays in view above the tour", { timeout: scaledMs(60_000) }, async (t) => {
  const { page, url } = await openApp(t, "bao-tour-import-");
  await page.route("**/api/state", async (route) => {
    const response = await route.fetch();
    const state = await response.json() as Record<string, unknown>;
    await route.fulfill({ response, json: { ...state, pendingImport: { id: "tour-import", phase: "confirm", domain: "example.test", message: "Import the fixture sign-in." } } });
  });
  await page.goto(url);
  await page.locator("#welcome-tour").waitFor();
  assert.equal(await page.locator("#act-bar").isVisible(), true);
  assert.match(await page.locator("#act-bar").innerText(), /import example\.test/);
});

test("the tour has no sidebar, and its buttons and dots stay in one place on every page, in the size Bao's window takes for it", { timeout: scaledMs(60_000) }, async (t) => {
  const { page, url } = await openApp(t, "bao-tour-place-");
  await page.setViewportSize({ width: 720, height: 700 });
  await page.route("**/api/state", async (route) => {
    const response = await route.fetch();
    const state = await response.json() as Record<string, unknown>;
    await route.fulfill({ response, json: { ...state, helper: { label: "helper available", platform: "darwin", accessibility: true, screenCapture: false, capabilities: [] } } });
  });
  await page.addInitScript(() => {
    const views: string[] = [];
    Object.assign(window, { views, webkit: { messageHandlers: { baoView: { postMessage: (view: string) => views.push(view) } } } });
  });
  await page.goto(url);
  await page.locator("#welcome-tour").waitFor();
  assert.equal(await page.locator("#rail").isVisible(), false);
  const place = async (selector: string) => {
    const box = (await page.locator(`#welcome-tour ${selector}`).boundingBox())!;
    return [box.x, box.y, box.width, box.height].map(Math.round).join(" ");
  };
  const places: string[] = [];
  const back = new Set<string>();
  for (let i = 1; i <= 5; i++) {
    assert.equal(await page.locator(".tour-dots").getAttribute("aria-label"), `Page ${i} of 5`);
    assert.equal(await page.locator(".tour-body").evaluate((body) => body.scrollHeight <= body.clientHeight), true, `page ${i} fits with no scrolling`);
    places.push([await place('[data-tour="next"]'), await place('[data-tour="skip"]'), await place(".tour-dots")].join(" | "));
    if (i > 1) back.add(await place('[data-tour="back"]'));
    if (i < 5) await page.locator('#welcome-tour [data-tour="next"]').click();
  }
  assert.equal(back.size, 1, [...back].join("\n"));
  assert.equal(new Set(places).size, 1, places.join("\n"));
  await page.getByRole("button", { name: "Copy", exact: true }).click();
  await page.getByText("Copied. Paste it in your agent.").waitFor();
  assert.equal(await page.locator(".tour-body").evaluate((body) => body.scrollHeight <= body.clientHeight), true, "the Copied note fits too");

  await page.locator('#welcome-tour [data-tour="skip"]').click();
  await page.locator("#runs-welcome").waitFor();
  await page.setViewportSize({ width: 1280, height: 860 });
  assert.equal(await page.locator("#rail").isVisible(), true);
  assert.deepEqual(await page.evaluate(() => (window as unknown as { views: string[] }).views), ["tour", "app"], "the page tells Bao's window when the tour starts and ends");
});
