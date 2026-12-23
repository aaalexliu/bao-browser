import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { appVersion } from "../../src/app/host/bundle";
import { startApp } from "../../src/app/server";
import { testChromium } from "../../src/test-browser";
import { macTrust, startUpdater, SWAP_SCRIPT, type Trust, type Updater, type UpdaterOptions, type UpdateStatus } from "../../src/app/host/update";
import { openRunningChrome } from "../../src/extension/running-chrome";
import { pinTestBrowser } from "../../src/launch";
import { ownerChrome, stripWhen } from "../support/owner-chrome";
import { applyHermeticApp, scaledMs } from "../runtime";

const mac = process.platform === "darwin";
const needsDitto = mac ? false : "release zips are unpacked with ditto";

function fakeApp(dir: string, version: string, id = "dev.bao.desktop"): string {
  const app = path.join(dir, "Bao.app");
  mkdirSync(path.join(app, "Contents", "MacOS"), { recursive: true });
  writeFileSync(path.join(app, "Contents", "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>bao</string>
<key>CFBundleIdentifier</key><string>${id}</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
</dict></plist>
`);
  writeFileSync(path.join(app, "Contents", "MacOS", "bao"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  return app;
}

interface Setup {
  root: string;
  app: string;
  feed: string;
  downloads: string;
}

/** An installed Bao.app at installed, and a release.json for release whose zip holds a Bao.app at zipped (default: release). */
function setup(installed: string, release: string, opts: { zipped?: string; id?: string; sha256?: string } = {}): Setup {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "bao-update-")));
  const apps = path.join(root, "Applications");
  mkdirSync(apps);
  const s = { root, app: fakeApp(apps, installed), feed: path.join(root, "release", "release.json"), downloads: path.join(root, "downloads") };
  publish(s, release, opts);
  return s;
}

/** Points the feed at a new release. */
function publish(s: Setup, release: string, opts: { zipped?: string; id?: string; sha256?: string } = {}): void {
  const build = mkdtempSync(path.join(s.root, "build-"));
  const zip = path.join(path.dirname(s.feed), `Bao-${release}-darwin-arm64.zip`);
  mkdirSync(path.dirname(zip), { recursive: true });
  let size = 0;
  let sha256 = "0".repeat(64);
  if (mac) {
    fakeApp(build, opts.zipped ?? release, opts.id);
    assert.equal(spawnSync("/usr/bin/ditto", ["-c", "-k", "--keepParent", path.join(build, "Bao.app"), zip]).status, 0);
    const bytes = readFileSync(zip);
    size = bytes.length;
    sha256 = createHash("sha256").update(bytes).digest("hex");
  }
  writeFileSync(s.feed, JSON.stringify({ version: release, platforms: { "darwin-arm64": { url: path.basename(zip), size, sha256: opts.sha256 ?? sha256 } } }));
}

/** Trust for a test: the running app and the download each pass or fail the release signature and notarization. */
function trust(app: string, running: boolean, download = { signed: true, notarized: true }): Trust & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    releaseSigned(bundle) {
      asked.push(bundle);
      return Promise.resolve(bundle === app ? running : download.signed);
    },
    notarized() {
      return Promise.resolve(download.notarized);
    },
  };
}

/** The release the Update pill offers, or null. */
async function ready(u: Updater) {
  const status = await u.status();
  return status.off === null ? status.ready : null;
}

function updater(s: Setup, extra: Partial<UpdaterOptions>) {
  const lines: string[] = [];
  const u = startUpdater({ app: s.app, feed: s.feed, downloads: s.downloads, appPid: process.pid, log: (line) => lines.push(line), ...extra });
  return { u, lines };
}

test("a dev-signed Bao offers no update, even when a newer release exists", async (t) => {
  const s = setup("0.3.6", "0.3.9");
  t.after(() => rmSync(s.root, { recursive: true, force: true }));
  const { u } = updater(s, { trust: trust(s.app, false) });
  t.after(() => u.close());
  await u.check();
  assert.deepEqual(await u.status(), { version: "0.3.6", off: "unsigned" }, "Settings says this build gets no in-app updates");
  assert.equal(existsSync(s.downloads), false, "nothing is downloaded");
});

test("a release Bao offers no update when the newest release is the same version or older", async (t) => {
  for (const release of ["0.3.6", "0.3.5", "0.2.9"]) {
    const s = setup("0.3.6", release);
    t.after(() => rmSync(s.root, { recursive: true, force: true }));
    const { u } = updater(s, { trust: trust(s.app, true), now: () => 1_000 });
    t.after(() => u.close());
    assert.deepEqual(await u.status(), { version: "0.3.6", off: null, checking: null, last: null, ready: null }, "not checked yet");
    await u.check();
    assert.deepEqual(await u.status(), { version: "0.3.6", off: null, checking: null, last: { at: 1_000, error: null }, ready: null }, `release ${release}: up to date`);
    assert.equal(existsSync(s.downloads), false, `release ${release} is not downloaded`);
  }
});

test("Bao removes an unpacked update left beside the app when it starts", (t) => {
  const s = setup("0.3.6", "0.3.6");
  t.after(() => rmSync(s.root, { recursive: true, force: true }));
  mkdirSync(path.join(path.dirname(s.app), ".bao-update-left", "Bao.app"), { recursive: true });
  const { u } = updater(s, { trust: trust(s.app, true) });
  t.after(() => u.close());
  assert.deepEqual(readdirSync(path.dirname(s.app)), ["Bao.app"]);
});

// macOS runs a quarantined copy, and an app opened from a downloaded disk image, from a read-only AppTranslocation
// folder whose listing fails (ERANGE on macOS 27). A folder this user can neither list nor write stands in for it.
test("a release Bao starts from a folder it cannot list or write, and offers no update", async (t) => {
  const s = setup("0.3.6", "0.3.9");
  const folder = path.dirname(s.app);
  chmodSync(folder, 0o111);
  t.after(() => {
    chmodSync(folder, 0o755);
    rmSync(s.root, { recursive: true, force: true });
  });
  const { u } = updater(s, { trust: trust(s.app, true) });
  t.after(() => u.close());
  await u.check();
  assert.equal(await ready(u), null);
  assert.equal(existsSync(s.downloads), false, "nothing is downloaded");
});

test("a release Bao offers a newer release once its download passes every check", { skip: needsDitto }, async (t) => {
  const s = setup("0.3.6", "0.3.10");
  t.after(() => rmSync(s.root, { recursive: true, force: true }));
  const { u } = updater(s, { trust: trust(s.app, true) });
  t.after(() => u.close());
  await u.check();
  assert.deepEqual(await ready(u), { version: "0.3.10", phase: "ready" });
  assert.deepEqual(readdirSync(s.downloads), ["Bao-0.3.10-darwin-arm64.zip"]);
});

// Node's timers do not count time the Mac sleeps, so after a wake the four-hour timer can be hours late.
test("the window coming to the front shows the pill for a new release, and checks again only after five minutes", { skip: needsDitto, timeout: scaledMs(60_000) }, async (t) => {
  const s = setup("0.3.6", "0.3.10");
  const previous = { home: process.env.HOME, feed: process.env.BAO_UPDATE_RELEASE };
  process.env.HOME = s.root;
  process.env.BAO_UPDATE_RELEASE = s.feed;
  let clock = Date.now();
  const app = await startApp({
    home: path.join(s.root, "bao"),
    extensionHost: false,
    chromeProfilesRoot: path.join(s.root, "profiles"),
    update: { app: s.app, downloads: s.downloads, trust: trust(s.app, true), appPid: process.pid, log: () => undefined, now: () => clock },
  });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  t.after(async () => {
    await browser.close();
    await app.close();
    for (const [name, value] of [["HOME", previous.home], ["BAO_UPDATE_RELEASE", previous.feed]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    rmSync(s.root, { recursive: true, force: true });
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(scaledMs(8_000));
  const pill = page.locator("#rail #update-app");
  const ready = (version: string) => page.waitForFunction(
    (title) => document.querySelector("#update-app")?.getAttribute("title") === title,
    `Bao ${version} is ready. Bao restarts to install it.`,
  );
  /** Fires event on the page as the window would, and returns whether the server started a check. */
  const front = async (event: "focus" | "visibilitychange") => {
    const answer = page.waitForResponse((res) => new URL(res.url()).pathname === "/api/update/check");
    await page.evaluate((name) => (name === "focus" ? window : document).dispatchEvent(new Event(name)), event);
    return ((await (await answer).json()) as { started: boolean }).started;
  };

  await page.goto(`http://127.0.0.1:${app.port}`);
  await page.waitForFunction(() => document.querySelector("#attention-label")?.textContent === "Nothing running");
  assert.equal(await pill.count(), 0, "no pill before any check");

  assert.equal(await front("focus"), true, "the first focus starts a check, ten seconds before the launch check");
  await ready("0.3.10");

  publish(s, "0.3.11");
  clock += 5 * 60 * 1000 - 1;
  assert.equal(await front("focus"), false, "a focus within five minutes starts no check");

  clock += 1;
  assert.equal(await front("visibilitychange"), true, "the page becoming visible five minutes later checks again");
  await ready("0.3.11");
  assert.deepEqual(readdirSync(s.downloads), ["Bao-0.3.11-darwin-arm64.zip"]);
});

test("a download that fails a check is never offered", { skip: needsDitto }, async (t) => {
  const cases: { name: string; s: Setup; download?: { signed: boolean; notarized: boolean } }[] = [
    { name: "wrong SHA-256", s: setup("0.3.6", "0.3.7", { sha256: "f".repeat(64) }) },
    { name: "not signed by the team", s: setup("0.3.6", "0.3.7"), download: { signed: false, notarized: true } },
    { name: "not notarized", s: setup("0.3.6", "0.3.7"), download: { signed: true, notarized: false } },
    { name: "another version inside", s: setup("0.3.6", "0.3.7", { zipped: "0.3.8" }) },
    { name: "another app inside", s: setup("0.3.6", "0.3.7", { id: "dev.bao.other" }) },
  ];
  for (const { name, s, download } of cases) {
    t.after(() => rmSync(s.root, { recursive: true, force: true }));
    const { u, lines } = updater(s, { trust: trust(s.app, true, download) });
    t.after(() => u.close());
    await u.check();
    assert.equal(await ready(u), null, name);
    assert.equal(lines.length, 1, `${name}: one line says why`);
    assert.equal((await u.status() as UpdateStatus & { off: null }).last?.error, lines[0], `${name}: Settings shows the same reason`);
    assert.deepEqual(readdirSync(path.dirname(s.app)), ["Bao.app"], `${name}: no unpacked copy is left beside the app`);
    assert.equal(u.install().ok, false, name);
    assert.equal(appVersion(s.app), "0.3.6", name);
  }
});

// A check skips a release it rejected, so without this the owner could not get past a bad download short of restarting Bao.
test("a manual check retries a release that an earlier check rejected", { skip: needsDitto, timeout: scaledMs(60_000) }, async (t) => {
  const s = setup("0.3.6", "0.3.7");
  const previous = { home: process.env.HOME, feed: process.env.BAO_UPDATE_RELEASE };
  process.env.HOME = s.root;
  process.env.BAO_UPDATE_RELEASE = s.feed;
  let clock = Date.now();
  const download = { signed: true, notarized: false };
  const lines: string[] = [];
  const app = await startApp({
    home: path.join(s.root, "bao"),
    extensionHost: false,
    chromeProfilesRoot: path.join(s.root, "profiles"),
    update: { app: s.app, downloads: s.downloads, trust: trust(s.app, true, download), appPid: process.pid, log: (line) => lines.push(line), now: () => clock },
  });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  t.after(async () => {
    await browser.close();
    await app.close();
    for (const [name, value] of [["HOME", previous.home], ["BAO_UPDATE_RELEASE", previous.feed]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    rmSync(s.root, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${app.port}`;
  const page = await browser.newPage();
  page.setDefaultTimeout(scaledMs(8_000));
  await page.goto(url);
  await page.waitForFunction(() => document.querySelector("#attention-label")?.textContent === "Nothing running");
  // The window's first check of this run finds 0.3.7 and rejects it: Gatekeeper refuses the download.
  assert.deepEqual(await (await fetch(`${url}/api/update/check`, { method: "POST" })).json(), { started: true });
  const deadline = Date.now() + scaledMs(20_000);
  while (!lines.includes("the download of Bao 0.3.7 is not notarized")) {
    assert.ok(Date.now() < deadline, "the first check rejects 0.3.7");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(await page.locator("#update-app").count(), 0, "a rejected release shows no pill");

  // Whatever made the download fail is fixed, and the five minutes between window checks have passed.
  download.notarized = true;
  clock += 5 * 60 * 1000;
  const asked = await fetch(`${url}/api/update/check`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ manual: true }) });
  assert.equal(asked.status, 200);
  await page.waitForFunction(
    (title) => document.querySelector("#update-app")?.getAttribute("title") === title,
    "Bao 0.3.7 is ready. Bao restarts to install it.",
  );
});

test("a check that cannot reach the release feed says which host it could not reach", async (t) => {
  const s = setup("0.3.6", "0.3.6");
  t.after(() => rmSync(s.root, { recursive: true, force: true }));
  // A port that was just free and now has no listener.
  const closed = createServer();
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const { port } = closed.address() as AddressInfo;
  await new Promise((resolve) => closed.close(resolve));
  const { u } = updater(s, { trust: trust(s.app, true), feed: `http://127.0.0.1:${port}/release.json` });
  t.after(() => u.close());
  await u.check();
  const status = await u.status() as UpdateStatus & { off: null };
  assert.equal(status.last?.error, `Bao could not reach 127.0.0.1:${port}: ECONNREFUSED`);
  assert.equal(status.ready, null);
});

/** A Bao server for s's app with checks, and a page on its Settings. Undoes it all when t ends. */
async function settingsPage(t: TestContext, s: Setup, checks: Trust) {
  const previous = { home: process.env.HOME, feed: process.env.BAO_UPDATE_RELEASE };
  process.env.HOME = s.root;
  process.env.BAO_UPDATE_RELEASE = s.feed;
  const app = await startApp({
    home: path.join(s.root, "bao"),
    extensionHost: false,
    chromeProfilesRoot: path.join(s.root, "profiles"),
    update: { app: s.app, downloads: s.downloads, trust: checks, appPid: process.pid, log: () => undefined },
  });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  t.after(async () => {
    await browser.close();
    await app.close();
    for (const [name, value] of [["HOME", previous.home], ["BAO_UPDATE_RELEASE", previous.feed]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    rmSync(s.root, { recursive: true, force: true });
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(scaledMs(8_000));
  await page.goto(`http://127.0.0.1:${app.port}`);
  await page.locator('#rail [data-place="settings"]').click();
  await page.locator("#set-updates").waitFor();
  const result = (text: string) => page.waitForFunction((want) => document.querySelector("#update-result")?.textContent === want, text);
  return { page, result };
}

test("Settings says a build without the release signature gets no in-app updates, with no button", async (t) => {
  const s = setup("0.3.6", "0.3.9");
  const { page, result } = await settingsPage(t, s, trust(s.app, false));
  await result("This build is not a signed Bao release, so it gets no in-app updates.");
  assert.equal(await page.locator("#update-version").innerText(), "Bao 0.3.6");
  assert.equal(await page.locator("#set-updates + .settings-group button").count(), 0);
  assert.equal(await page.locator('[data-settings-jump="updates"] .settings-subtitle').innerText(), "Bao 0.3.6, no in-app updates");
});

test("Check for updates in Settings says Bao is up to date and when it checked", async (t) => {
  const s = setup("0.3.6", "0.3.6");
  const { page, result } = await settingsPage(t, s, trust(s.app, true));
  await result("Bao has not checked for updates yet.");
  await page.locator("#check-updates").click();
  await page.waitForFunction(() => /^Bao is up to date\. Checked at \d{1,2}:\d{2}\s?[AP]M\.$/.test(document.querySelector("#update-result")?.textContent || ""));
  assert.equal(await page.locator('[data-settings-jump="updates"] .settings-subtitle').innerText(), "Bao 0.3.6, up to date");
});

test("Check for updates in Settings shows why a download failed, and a second click retries it until Update shows", { skip: needsDitto, timeout: scaledMs(60_000) }, async (t) => {
  const s = setup("0.3.6", "0.3.7");
  const download = { signed: true, notarized: false };
  let hold: Promise<void> | undefined;
  const checks = trust(s.app, true, download);
  const { page, result } = await settingsPage(t, s, { ...checks, async notarized(bundle) {
    await hold;
    return checks.notarized(bundle);
  } });
  const button = page.locator("#check-updates");
  await button.click();
  await page.waitForFunction(() => /^The last check failed at .+: the download of Bao 0\.3\.7 is not notarized\.$/.test(document.querySelector("#update-result")?.textContent || ""));
  assert.equal(await page.locator("#settings-update").count(), 0, "no Update for a rejected download");

  // Whatever failed the download is fixed. The second check holds at Gatekeeper, so the page shows the download.
  download.notarized = true;
  let release!: () => void;
  hold = new Promise((resolve) => { release = resolve; });
  await button.click();
  await result("Downloading Bao 0.3.7…");
  assert.equal(await button.getAttribute("aria-disabled"), "true");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "check-updates", "focus stays on the button while it checks");
  release();
  const readyAt = /^Bao 0\.3\.7 is ready\. Bao restarts to install it\. Checked at \d{1,2}:\d{2}\s?[AP]M\.$/;
  await page.waitForFunction((pattern) => new RegExp(pattern).test(document.querySelector("#update-result")?.textContent || ""), readyAt.source);
  assert.equal(await page.locator("#settings-update").innerText(), "Update");
  assert.equal(await button.getAttribute("aria-disabled"), null);
  assert.equal(await page.locator("#rail #update-app").count(), 1, "the sidebar pill offers the same release");

  // A later check that fails keeps the ready release and its Update, and says why that check failed.
  writeFileSync(s.feed, "not json");
  await button.click();
  await page.waitForFunction(() => /^Bao 0\.3\.7 is ready\. Bao restarts to install it\. The last check failed at \d{1,2}:\d{2}\s?[AP]M: .*JSON.*\.$/.test(document.querySelector("#update-result")?.textContent || ""));
  assert.equal(await page.locator("#settings-update").innerText(), "Update");

  // Update asks the server to install, as the pill does. A real install would quit this test, so the server refuses here.
  await page.route("**/api/update", (route) => route.fulfill({ status: 409, json: { error: "Finish or stop the run first. Updating restarts Bao." } }));
  await page.locator("#settings-update").click();
  await page.waitForFunction(() => document.querySelector("#settings-feedback")?.textContent === "Finish or stop the run first. Updating restarts Bao.");
});

test("Update waits for Bao to quit, swaps the app, and opens the new one", { skip: needsDitto, timeout: scaledMs(30_000) }, async (t) => {
  const s = setup("0.3.6", "0.3.7");
  t.after(() => rmSync(s.root, { recursive: true, force: true }));
  const window = spawn("/bin/sleep", ["60"], { stdio: "ignore" });
  const opened = path.join(s.root, "opened");
  const opener = path.join(s.root, "open");
  writeFileSync(opener, `#!/bin/sh\nprintf '%s' "$1" > '${opened}'\n`, { mode: 0o755 });
  let quit = 0;
  const { u } = updater(s, { trust: trust(s.app, true), appPid: window.pid, opener, quit: () => { quit += 1; window.kill(); } });
  t.after(() => u.close());
  await u.check();
  assert.deepEqual(u.install(), { ok: true });
  assert.deepEqual(await ready(u), { version: "0.3.7", phase: "installing" });
  const deadline = Date.now() + scaledMs(20_000);
  while (!existsSync(opened) || readdirSync(path.dirname(s.app)).length > 1) {
    assert.ok(Date.now() < deadline, "the swap finishes");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(quit, 1);
  assert.equal(readFileSync(opened, "utf8"), s.app);
  assert.equal(appVersion(s.app), "0.3.7");
  assert.deepEqual(readdirSync(path.dirname(s.app)), ["Bao.app"], "the old app and the stage are gone");
});

// A full disk or a lock on the folder can fail both the move in and the move back. The stage then holds the only old app.
test("the swap keeps the old app in the stage and opens nothing when the new app and the old one both fail to move into place", (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "bao-update-swap-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stage = path.join(root, "Applications", ".bao-update-stage");
  const bin = path.join(root, "bin");
  for (const dir of [stage, bin]) mkdirSync(dir, { recursive: true });
  const app = fakeApp(path.dirname(stage), "0.3.6");
  fakeApp(stage, "0.3.7");
  // An mv whose first call, the old app into the stage, works and whose later calls fail.
  const calls = path.join(root, "mv-calls");
  writeFileSync(path.join(bin, "mv"), `#!/bin/sh\necho >> '${calls}'\n[ "$(wc -l < '${calls}')" -eq 1 ] && exec /bin/mv "$@"\nexit 1\n`, { mode: 0o755 });
  const opened = path.join(root, "opened");
  const opener = path.join(root, "open");
  writeFileSync(opener, `#!/bin/sh\nprintf '%s' "$1" > '${opened}'\n`, { mode: 0o755 });
  const quit = spawnSync("/usr/bin/true").pid;

  const swap = spawnSync("/bin/sh", ["-c", SWAP_SCRIPT, "bao-update", String(quit), app, stage, opener], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });

  assert.notEqual(swap.status, 0, "the swap exits nonzero");
  assert.equal(appVersion(path.join(stage, "previous-Bao.app")), "0.3.6", "the old app is still in the stage");
  assert.equal(existsSync(opened), false, "nothing is opened");
});

test("a check still running when Update is clicked leaves the chosen update alone", { skip: needsDitto, timeout: scaledMs(30_000) }, async (t) => {
  const s = setup("0.3.6", "0.3.7");
  t.after(() => rmSync(s.root, { recursive: true, force: true }));
  const window = spawn("/bin/sleep", ["60"], { stdio: "ignore" });
  const opened = path.join(s.root, "opened");
  const opener = path.join(s.root, "open");
  writeFileSync(opener, `#!/bin/sh\nprintf '%s' "$1" > '${opened}'\n`, { mode: 0o755 });
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let reached!: () => void;
  const checking = new Promise<void>((resolve) => { reached = resolve; });
  let hold = false;
  const checks = trust(s.app, true);
  const { u } = updater(s, {
    appPid: window.pid,
    opener,
    quit: () => window.kill(),
    trust: { ...checks, async notarized() {
      if (hold) {
        reached();
        await held;
      }
      return true;
    } },
  });
  t.after(() => u.close());
  await u.check();
  assert.deepEqual(await ready(u), { version: "0.3.7", phase: "ready" });
  publish(s, "0.3.8");
  hold = true;
  const second = u.check();
  await checking;
  assert.deepEqual((await u.status() as UpdateStatus & { off: null }).checking, { downloading: "0.3.8" }, "Settings shows the download");
  assert.deepEqual(u.install(), { ok: true });
  release();
  await second;
  assert.deepEqual(await ready(u), { version: "0.3.7", phase: "installing" });
  const deadline = Date.now() + scaledMs(20_000);
  while (!existsSync(opened) || readdirSync(path.dirname(s.app)).length > 1) {
    assert.ok(Date.now() < deadline, "the swap finishes");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(appVersion(s.app), "0.3.7");
});

test("Update refuses while work would be cut off, says why, and leaves the app alone", { skip: needsDitto }, async (t) => {
  const s = setup("0.3.6", "0.3.7");
  t.after(() => rmSync(s.root, { recursive: true, force: true }));
  let quit = 0;
  const { u } = updater(s, { trust: trust(s.app, true), busy: () => "Finish the work first.", quit: () => { quit += 1; } });
  t.after(() => u.close());
  await u.check();
  assert.deepEqual(u.install(), { ok: false, error: "Finish the work first." });
  assert.deepEqual(await ready(u), { version: "0.3.7", phase: "ready" });
  assert.equal(quit, 0);
  assert.equal(appVersion(s.app), "0.3.6");
});

/** startApp's updater for s: a release Bao under a stand-in window that exits when Update quits it. */
function appUpdate(t: TestContext, s: Setup) {
  const window = spawn("/bin/sleep", ["60"], { stdio: "ignore" });
  t.after(() => window.kill());
  const opened = path.join(s.root, "opened");
  const opener = path.join(s.root, "open");
  writeFileSync(opener, `#!/bin/sh\nprintf '%s' "$1" > '${opened}'\n`, { mode: 0o755 });
  let quits = 0;
  return {
    options: { app: s.app, feed: s.feed, downloads: s.downloads, trust: trust(s.app, true), appPid: window.pid, opener,
      quit: () => { quits += 1; window.kill(); }, log: () => undefined } satisfies UpdaterOptions,
    quits: () => quits,
    /** Resolves once the new app is in place and opened. */
    async swapped() {
      const deadline = Date.now() + scaledMs(20_000);
      while (!existsSync(opened) || readdirSync(path.dirname(s.app)).length > 1) {
        assert.ok(Date.now() < deadline, "the swap finishes");
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    },
  };
}

async function call(port: number, method: string, route: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`http://127.0.0.1:${port}${route}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? null : JSON.stringify(body) });
  return { status: res.status, body: await res.json() as Record<string, unknown> };
}

/** Waits for the server's first update check, ten seconds after it starts, to offer version. */
async function offered(port: number, version: string): Promise<void> {
  const deadline = Date.now() + scaledMs(30_000);
  const pill = async () => ((await call(port, "GET", "/api/state")).body.update as UpdateStatus & { off: null }).ready;
  while (await pill() === null) {
    assert.ok(Date.now() < deadline, "the app offers the update");
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.deepEqual(await pill(), { version, phase: "ready" });
}

const SIGN_IN_REFUSAL = { status: 409, body: { error: "Finish or cancel the sign-in import first. Updating restarts Bao." } };
const RUN_REFUSAL = { status: 409, body: { error: "Finish or stop the run first. Updating restarts Bao." } };

test("the app refuses Update while a sign-in import runs, and updates once it ends", { skip: needsDitto, timeout: scaledMs(60_000) }, async (t) => {
  const s = setup("0.3.6", "0.3.7");
  t.after(() => rmSync(s.root, { recursive: true, force: true }));
  const update = appUpdate(t, s);
  const dirs = applyHermeticApp("update-sign-in");
  let reached!: () => void;
  const asked = new Promise<void>((resolve) => { reached = resolve; });
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const app = await startApp({ home: dirs.home, chromeUserData: dirs.chromeUserData, loginPlatform: "darwin", update: update.options,
    // The keychain prompt of a Login sites import: it waits on the owner.
    loginKeys: async () => {
      reached();
      await held;
      return { platform: "darwin", secretError: "prompt-missed" };
    } });
  t.after(() => app.close());
  await offered(app.port, "0.3.7");

  // `bao import-login` waits for the owner to press Import or Cancel in the window.
  const started = await call(app.port, "POST", "/api/import-login", { from: "chrome", domain: "example.test" });
  assert.equal(started.body.phase, "confirm");
  assert.deepEqual(await call(app.port, "POST", "/api/update"), SIGN_IN_REFUSAL);
  assert.equal((await call(app.port, "POST", "/api/import-login/answer", { id: started.body.id, accept: false })).body.phase, "cancelled");

  // An import from Settings > Login sites.
  const importing = call(app.port, "POST", "/api/login-import", { site: "https://example.test/", consent: true, profile: "Default" });
  await asked;
  assert.deepEqual(await call(app.port, "POST", "/api/update"), SIGN_IN_REFUSAL);
  release();
  await importing;

  assert.equal(update.quits(), 0, "a refusal never quits Bao");
  assert.deepEqual(await call(app.port, "POST", "/api/update"), { status: 200, body: { ok: true } });
  await update.swapped();
  assert.equal(update.quits(), 1);
  assert.equal(appVersion(s.app), "0.3.7");
});

test("the app refuses Update while an agent run drives Running Chrome through it, and updates once the run lets go", { skip: needsDitto, timeout: scaledMs(90_000) }, async (t) => {
  pinTestBrowser();
  const s = setup("0.3.6", "0.3.7");
  t.after(() => rmSync(s.root, { recursive: true, force: true }));
  const update = appUpdate(t, s);
  const chrome = await ownerChrome(t, { "/task": "<!doctype html><title>Task</title>" }, { update: update.options });
  await offered(chrome.app.port, "0.3.7");

  const running = await openRunningChrome({ home: chrome.home });
  t.after(() => running.detach());
  await running.cdp.send("Target.createTarget", { url: `${chrome.base}/task` });
  await stripWhen(chrome, (strip) => strip.groups.length === 1);
  assert.deepEqual(await call(chrome.app.port, "POST", "/api/update"), RUN_REFUSAL);
  running.detach();
  // The app hands the run's tabs to the owner once its last connection closes.
  await stripWhen(chrome, (strip) => strip.groups.length === 0);

  assert.equal(update.quits(), 0, "a refusal never quits Bao");
  assert.deepEqual(await call(chrome.app.port, "POST", "/api/update"), { status: 200, body: { ok: true } });
  await update.swapped();
  assert.equal(update.quits(), 1);
});

test("an ad-hoc signed app fails the release signature", { skip: mac ? false : "codesign is macOS only" }, async (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "bao-update-sign-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = fakeApp(root, "0.3.6");
  assert.equal(spawnSync("/usr/bin/codesign", ["--force", "--sign", "-", app]).status, 0);
  assert.equal(await macTrust.releaseSigned(app, false), false);
  assert.equal(await macTrust.notarized(app), false);
});
