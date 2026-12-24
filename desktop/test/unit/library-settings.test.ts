import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { startApp } from "../../src/app/server";
import { testChromium } from "../../src/chrome/test-browser";
import { Library } from "../../src/v1/store";
import { scaledMs } from "../runtime";

test("a Library with no settings.json reads empty settings and saves the first one", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-settings-"));
  try {
    const library = new Library(root);
    assert.deepEqual(library.settings(), {});
    library.updateSettings({ keepAgentBrowserOpen: true });
    assert.deepEqual(new Library(root).settings(), { keepAgentBrowserOpen: true });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an unreadable settings.json fails with its path and a save leaves it as it was", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-settings-"));
  const file = path.join(root, "settings.json");
  const bad = '{ "runningChromeExtension": true, }\n';
  try {
    const library = new Library(root);
    await writeFile(file, bad);
    assert.throws(() => library.settings(), (error: Error) => error.message.includes(file));
    assert.throws(() => library.updateSettings({ welcomeTour: "finished" }), (error: Error) => error.message.includes(file));
    assert.equal(await readFile(file, "utf8"), bad);
    await writeFile(file, "null");
    assert.throws(() => library.settings(), (error: Error) => error.message.includes(file) && error.message.includes("not a JSON object"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the Bao window names an unreadable settings.json instead of saying Bao is not running", { timeout: scaledMs(60_000) }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-settings-window-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  const app = await startApp({ home, extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  const file = path.join(app.library.root, "settings.json");
  try {
    await writeFile(file, "{ not json");
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${app.port}`);
    await page.locator("#connection-error").waitFor();
    const card = await page.locator("#connection-error").innerText();
    assert.match(card, /settings\.json/);
    assert.doesNotMatch(card, /Check that Bao is running/);
  } finally {
    await browser.close(); await app.close();
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});
