import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { launchAccountChrome, launchOwnedChrome, needsLinuxNoSandbox, pinTestBrowser } from "../../src/chrome/launch";
import { launchTestBrowser, launchTestContext } from "../../src/chrome/test-browser.js";
import { TEST_MEDIA_ARGS } from "../../src/chrome/test-media-args.js";
import { scaledMs } from "../runtime";
import { holds, until } from "../support/wait";

const headless = process.env.BAO_MEDIA_HEADED !== "1";
const root = mkdtempSync(path.join(tmpdir(), "bao-test-media-"));
const server = createServer((_req, res) => {
  res.setHeader("content-type", "text/html");
  res.end("<!doctype html><title>Test media isolation</title><h1>Test media isolation</h1>");
});
let origin: string;

before(async () => {
  pinTestBrowser();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  origin = `http://127.0.0.1:${address.port}`;
});
after(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  rmSync(root, { recursive: true, force: true });
});

async function assertMediaFlags(browser: Browser, legacyScreenshot = false): Promise<void> {
  const session = await browser.newBrowserCDPSession();
  try {
    const { processInfo } = await session.send("SystemInfo.getProcessInfo");
    const main = processInfo.find((entry) => entry.type === "browser");
    assert.ok(main);
    const command = execFileSync("ps", ["-p", String(main.id), "-o", "command="], { encoding: "utf8" });
    for (const flag of TEST_MEDIA_ARGS) assert.ok(command.split(/\s+/).includes(flag), `missing ${flag}`);
    assert.equal(command.includes("--use-fake-ui-for-media-stream"), false);
    if (legacyScreenshot) assert.equal(command.includes("CDPScreenshotNewSurface"), false);
    console.log(`media launch ${new Date().toISOString()} ${JSON.stringify(processInfo)} flags=${TEST_MEDIA_ARGS.join(" ")}`);
  } finally {
    await session.detach();
  }
}

async function processCommands(browser: Browser): Promise<string> {
  const session = await browser.newBrowserCDPSession();
  try {
    const { processInfo } = await session.send("SystemInfo.getProcessInfo");
    return execFileSync("ps", ["-ww", "-p", processInfo.map((entry) => entry.id).join(), "-o", "command="], { encoding: "utf8" });
  } finally { await session.detach(); }
}

async function assertDeniedRequests(page: Page): Promise<void> {
  console.log(`media requests start ${new Date().toISOString()} ${page.url()}`);
  const result = await page.evaluate(async () => {
    const permissions = await Promise.all(["camera", "microphone"].map(async (name) => {
      const status = await navigator.permissions.query({ name: name as PermissionName });
      return { name, state: status.state };
    }));
    const outcomes = [];
    for (const constraints of [{ audio: true }, { video: true }, { audio: true, video: true }]) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        for (const track of stream.getTracks()) track.stop();
        outcomes.push("unexpected stream");
      } catch (error) {
        outcomes.push((error as DOMException).name);
      }
    }
    const devices = (await navigator.mediaDevices.enumerateDevices()).map((device) => ({ kind: device.kind, label: device.label }));
    return { permissions, outcomes, devices };
  });
  assert.deepEqual(result.outcomes, ["NotAllowedError", "NotAllowedError", "NotAllowedError"]);
  assert.ok(result.devices.every((device) => device.label === ""));
  console.log(`media denied ${new Date().toISOString()} ${page.url()} ${JSON.stringify(result)}`);
}

async function assertContextMedia(context: BrowserContext, legacyScreenshot = false): Promise<void> {
  const browser = context.browser();
  assert.ok(browser);
  await assertMediaFlags(browser, legacyScreenshot);
  const page = context.pages()[0] ?? await context.newPage();
  await page.goto(origin);
  await assertDeniedRequests(page);
  const other = await context.newPage();
  await other.goto(origin.replace("127.0.0.1", "localhost"));
  await assertDeniedRequests(other);
}

test("idle throwaway Chrome baseline does not use page media APIs", { timeout: scaledMs(60_000) }, async () => {
  const browser = await launchTestBrowser({ headless, executablePath: pinTestBrowser() });
  try {
    await assertMediaFlags(browser, true);
    console.log(`idle media baseline start ${new Date().toISOString()}`);
    await holds("idle Chrome runs no audio or video capture service", async () => !/--utility-sub-type=(audio|video_capture)\./.test(await processCommands(browser)), 2000);
    console.log(`idle media baseline end ${new Date().toISOString()}`);
  } finally { await browser.close(); }
});

test("throwaway Playwright browser rejects media in implicit and explicit contexts", { timeout: scaledMs(60_000) }, async () => {
  const browser = await launchTestBrowser({ headless, executablePath: pinTestBrowser(), args: ["--lang=en-US"] });
  try {
    await assertMediaFlags(browser, true);
    const page = await browser.newPage();
    await page.goto(origin);
    await assertDeniedRequests(page);
    const context = await browser.newContext();
    await assertContextMedia(context);
    await context.close();
  } finally { await browser.close(); }
});

for (const kind of ["extension", "owned", "account"] as const) {
  test(`${kind} test browser rejects camera and microphone`, { timeout: scaledMs(60_000) }, async () => {
    const profile = path.join(root, kind);
    const context = kind === "extension" ? await launchTestContext(profile, { headless, executablePath: pinTestBrowser() })
      : kind === "account" ? await launchAccountChrome({ userDataDir: profile, headless })
      : await launchOwnedChrome({ userDataDir: profile, headless });
    try { await assertContextMedia(context, kind === "extension"); }
    finally { await context.close(); }
  });
}

test("manually spawned fixture Chrome rejects media", { timeout: scaledMs(60_000) }, async () => {
  const profile = path.join(root, "spawned");
  const child = spawn(pinTestBrowser(), [
    `--user-data-dir=${profile}`, "--remote-debugging-port=0", "--no-first-run", "--no-default-browser-check",
    "--use-mock-keychain", "--password-store=basic", ...TEST_MEDIA_ARGS,
    ...(needsLinuxNoSandbox() ? ["--no-sandbox", "--disable-dev-shm-usage"] : []),
    ...(headless ? ["--headless=new"] : []), "about:blank",
  ], { stdio: "ignore" });
  try {
    const file = path.join(profile, "DevToolsActivePort");
    const port = await until("test Chrome to write its port file", () => {
      if (child.exitCode != null || child.signalCode != null) throw new Error("test Chrome exited before its port file");
      return existsSync(file) && /^(\d+)\n/.exec(readFileSync(file, "utf8"))?.[1];
    }, 15_000);
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    try { await assertContextMedia(browser.contexts()[0]!); }
    finally { await browser.close(); }
  } finally {
    child.kill("SIGTERM");
    await new Promise<void>((resolve) => child.exitCode != null || child.signalCode != null ? resolve() : child.once("exit", () => resolve()));
  }
});

test("public CreepJS and sannysoft media probes still load with denial", { skip: process.env.BAO_MEDIA_PUBLIC !== "1", timeout: scaledMs(150_000) }, async () => {
  const browser = await launchTestBrowser({ headless, executablePath: pinTestBrowser() });
  try {
    await assertMediaFlags(browser, true);
    const page = await browser.newPage();
    for (const [url, wait, title] of [
      ["https://abrahamjuliot.github.io/creepjs/", 40_000, /CreepJS/],
      ["https://bot.sannysoft.com/", 12_000, /Antibot/],
    ] as const) {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: scaledMs(45_000) });
      await page.waitForTimeout(wait);
      assert.match(await page.title(), title);
      const text = await page.locator("body").innerText();
      assert.match(text, /permissions/i);
      assert.match(text, /devices|media/i);
      console.log(`public media probe ${new Date().toISOString()} ${page.url()} title=${await page.title()} text=${text.slice(0, 500)}`);
      await assertDeniedRequests(page);
    }
  } finally { await browser.close(); }
});
