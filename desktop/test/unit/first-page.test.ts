import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { readDevToolsActivePort } from "../../src/cdp-live/endpoint";
import { launchOwnedChromeEndpoint, pinTestBrowser } from "../../src/launch";
import { testChromium } from "../../src/test-browser";
import { firstPage } from "../support/first-page";
import { scaledMs } from "../runtime";

test("an observer that connects before Chrome opens its first tab gets that tab", { timeout: scaledMs(30000) }, async (t) => {
  pinTestBrowser();
  const home = await mkdtemp(path.join(tmpdir(), "bao-first-page-"));
  let chrome: Awaited<ReturnType<typeof launchOwnedChromeEndpoint>> | undefined;
  let observer: Awaited<ReturnType<typeof testChromium.connectOverCDP>> | undefined;
  t.after(async () => {
    try { await observer?.close(); }
    finally {
      try { await chrome?.close(); }
      finally { await rm(home, { recursive: true, force: true }); }
    }
  });
  // --no-startup-window holds back the first tab, as a slow CI runner does.
  chrome = await launchOwnedChromeEndpoint({ userDataDir: path.join(home, "profile"), childHome: path.join(home, "user"), headless: true, args: ["--no-startup-window"] });
  const endpoint = await readDevToolsActivePort(chrome.portFile);
  observer = await testChromium.connectOverCDP(`http://127.0.0.1:${endpoint.port}`);
  const context = observer.contexts()[0]!;
  assert.equal(context.pages().length, 0);

  const page = firstPage(context);
  const { targetId } = await (await observer.newBrowserCDPSession()).send("Target.createTarget", { url: "about:blank" });
  const opened = await page;
  assert.equal((await (await context.newCDPSession(opened)).send("Target.getTargetInfo")).targetInfo.targetId, targetId);
});
