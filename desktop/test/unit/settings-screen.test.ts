import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { closeSync, constants, openSync, writeSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { startApp } from "../../src/app/server";
import { MacOsHelper } from "../../src/proxy/os-macos";
import { testChromium } from "../../src/test-browser";
import { scaledMs } from "../runtime";

type StateFixture = Record<string, unknown>;

async function eventually(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(check(), "saved setting did not reach the Library");
}

test("main-pane navigation shows a focus ring only for keyboard input", { timeout: scaledMs(60_000) }, async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-settings-focus-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  t.mock.method(MacOsHelper.prototype, "exec", () => Promise.resolve({ ok: false, accessibility: false }));
  const app = await startApp({ home, extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  try {
    const page = await browser.newPage();
    const url = `http://127.0.0.1:${app.port}`;
    app.library.saveRun({ id: "focus-run", workflowId: "focus-fixture", status: "passed", at: 1, steps: [] });
    app.library.saveRun({ id: "default-run", workflowId: "focus-fixture", status: "passed", at: 2, steps: [] });
    let runFailure = "";
    await page.route("**/api/runs/focus-run**", async (route) => {
      const receipt = new URL(route.request().url()).pathname.endsWith("/receipt");
      if (runFailure === (receipt ? "receipt" : "run")) await route.fulfill({ status: 503, json: { error: "Fixture unavailable" } });
      else await route.continue();
    });
    async function checkMain(keyboard: boolean): Promise<void> {
      await page.waitForFunction(() => document.activeElement?.id === "main");
      assert.equal(await page.locator("#main").evaluate((node) => getComputedStyle(node).outlineStyle), keyboard ? "solid" : "none");
    }
    for (const theme of ["light", "dark"]) {
      await page.goto(url);
      await page.evaluate((value) => localStorage.setItem("bao-theme", value), theme);
      await page.reload();
      const settings = page.locator('#rail [data-place="settings"]');
      await settings.evaluate((button) => (button as HTMLButtonElement).click());
      await page.locator("#settings").waitFor();
      assert.equal(await page.locator("#main").evaluate((node) => getComputedStyle(node).outlineStyle), "none", `${theme}: programmatic opening has no focus box`);
      await page.reload();
      await settings.click();
      await page.locator("#settings").waitFor();
      assert.equal(await page.locator("#main").evaluate((node) => getComputedStyle(node).outlineStyle), "none", `${theme}: pointer opening has no focus box`);
      for (const key of ["Escape", "Enter", "Space", "Shift", "Meta", "Control", "Alt", "CapsLock", "Meta+Tab", "Meta+c", "Meta+h", "Meta+Shift+4", "Control+c", "Alt+c", "a"]) {
        await page.keyboard.press(key);
        await checkMain(false);
      }
      for (const key of ["Alt+Tab", "Shift+Alt+Tab"]) {
        await settings.click();
        await settings.evaluate((button, backwards) => {
          const start = backwards ? document.querySelector<HTMLElement>("#rail .rail-foot") : button.previousElementSibling as HTMLElement;
          start!.focus();
        }, key.startsWith("Shift"));
        await page.keyboard.press(key);
        await settings.focus();
        await page.keyboard.press("Enter");
        await checkMain(true);
      }
      await page.keyboard.press("Shift+Tab");
      assert.equal(await page.evaluate(() => document.activeElement?.matches(":focus-visible")), true);
      await settings.click();
      await page.keyboard.press("ArrowDown");
      await checkMain(true);
      await page.reload();
      await page.keyboard.press("Tab");
      await settings.focus();
      await page.keyboard.press("Enter");
      await page.locator("#settings").waitFor();
      assert.equal(await page.evaluate(() => document.activeElement?.id), "main");
      assert.equal(await page.locator("#main").evaluate((node) => node.matches(":focus-visible") && getComputedStyle(node).outlineStyle === "solid"), true, `${theme}: keyboard opening keeps a visible focus ring`);
      await page.keyboard.press("Tab");
      const tabbed = await page.evaluate(() => {
        const first = document.querySelector("#settings")?.querySelector("button, a[href], input, select, textarea");
        return { first: first !== null && document.activeElement === first, ring: document.activeElement?.matches(":focus-visible"), element: document.activeElement?.outerHTML.slice(0, 120) };
      });
      assert.deepEqual({ first: tabbed.first, ring: tabbed.ring }, { first: true, ring: true }, `${theme}: Tab from the pane reaches the first setting with a ring; focus was on ${tabbed.element}`);
      await page.keyboard.press("Meta+k");
      await page.locator("#palette-input").fill("Settings");
      await page.keyboard.press("Enter");
      assert.equal(await page.locator("#main").evaluate((node) => document.activeElement === node && getComputedStyle(node).outlineStyle === "solid"), true);
      await page.keyboard.press("Meta+k");
      await page.locator("#palette-input").fill("Settings");
      await page.locator('#palette-list [data-command="settings"]').click();
      assert.equal(await page.locator("#main").evaluate((node) => getComputedStyle(node).outlineStyle), "none");
      await page.setViewportSize({ width: 720, height: 860 });
      await page.locator("#sidebar-toggle").click();
      await settings.click();
      await page.waitForFunction(() => !(document.querySelector("#sidebar-dialog") as HTMLDialogElement).open);
      assert.equal(await page.locator("#main").evaluate((node) => getComputedStyle(node).outlineStyle), "none");
      await page.keyboard.press("Tab");
      await page.locator("#sidebar-toggle").focus();
      await page.keyboard.press("Enter");
      await settings.focus();
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.activeElement?.id === "main");
      assert.equal(await page.locator("#main").evaluate((node) => node.matches(":focus-visible") && getComputedStyle(node).outlineStyle === "solid"), true);
      await page.setViewportSize({ width: 1280, height: 860 });
      for (const keyboard of [false, true]) {
        await page.goto(`${url}/?screen=runs`);
        const receipt = page.locator('[data-open-run="focus-run"]').first();
        if (keyboard) { await page.keyboard.press("Tab"); await receipt.focus(); await page.keyboard.press("Enter"); }
        else await receipt.click();
        await page.locator("#run-receipt").waitFor();
        await checkMain(keyboard);
        for (const failure of ["run", "receipt"]) {
          runFailure = failure;
          await page.goto(`${url}/?screen=runs`);
          await page.locator('[data-open-run="focus-run"]').first().click();
          const retry = page.locator("#retry-run");
          await retry.waitFor();
          await page.waitForResponse("**/api/state");
          await page.waitForRequest("**/api/state");
          await retry.waitFor();
          runFailure = "";
          if (keyboard) { await page.keyboard.press("Tab"); await retry.focus(); await page.keyboard.press("Enter"); }
          else await retry.click();
          await page.locator("#run-receipt").waitFor();
          await checkMain(keyboard);
        }
        await settings.click();
      }
    }
  } finally {
    for (const page of browser.contexts().flatMap((context) => context.pages())) await page.unrouteAll({ behavior: "wait" });
    await browser.close();
    await app.close();
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});

/** A Settings button, named by its text and by text in its row. */
interface SettingsButton { label: string; row: string }

/** Tabs to `target` in Settings, then changes the login list, which rebuilds Settings, and checks the focus ring stays on `target`. */
async function loginRefreshKeepsFocus(t: TestContext, target: SettingsButton): Promise<void> {
  const home = await mkdtemp(path.join(tmpdir(), "bao-settings-focus-refresh-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  t.mock.method(MacOsHelper.prototype, "exec", () => Promise.resolve({ ok: false, accessibility: false }));
  // A Mac with no agents, so the Agents rows hold no Connect button.
  const agents = { app: path.join(home, "Bao.app"), probe: { home, env: { HOME: home, PATH: "" }, pathDirs: [], appDirs: [] } };
  const app = await startApp({ home, extensionHost: false, chromeProfilesRoot: path.join(home, "profiles"), agents });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  let releaseLogins = (): void => {};
  let releaseHost = (): void => {};
  const loginsHeld = new Promise<void>((resolve) => { releaseLogins = resolve; });
  const hostHeld = new Promise<void>((resolve) => { releaseHost = resolve; });
  const site = {
    origin: "https://example.test",
    probeUrl: "https://example.test/account",
    signedInSelector: "",
    signedInText: "",
    botCookies: "skip",
    origins: [],
    signedIn: false,
  };
  try {
    const page = await browser.newPage();
    let loginBody: { sites: typeof site[] } | undefined;
    await page.route("**/api/login-sites", async (route) => {
      await loginsHeld;
      if (loginBody) await route.fulfill({ json: loginBody });
      else await route.continue();
    });
    await page.route("**/api/chrome-profiles", async (route) => {
      await hostHeld;
      await route.continue();
    });
    const readRing = () => page.evaluate(({ label, row }) => {
      const node = [...document.querySelectorAll<HTMLElement>("#settings button")]
        .find((button) => button.textContent === label && button.closest(".settings-row")?.textContent?.includes(row));
      return {
        focused: node !== undefined && document.activeElement === node,
        ring: node?.matches(":focus-visible") === true,
        element: document.activeElement?.outerHTML.slice(0, 120) ?? "",
      };
    }, target);
    /** Opens Settings and tabs to `target`. Returns the Settings pane as it was first drawn. */
    async function openByKeyboard() {
      await page.keyboard.press("Tab");
      const settings = page.locator('#rail [data-place="settings"]');
      await settings.focus();
      await page.keyboard.press("Enter");
      await page.locator("#settings").waitFor();
      const pane = await page.locator("#settings").elementHandle();
      assert.equal(await page.evaluate(() => document.activeElement?.id), "main");
      await page.keyboard.press("Tab");
      const tabbed = await page.evaluate(() => {
        const first = document.querySelector("#settings")?.querySelector("button, a[href], input, select, textarea");
        return { first: first !== null && document.activeElement === first, ring: document.activeElement?.matches(":focus-visible"), element: document.activeElement?.outerHTML.slice(0, 120) };
      });
      assert.deepEqual({ first: tabbed.first, ring: tabbed.ring }, { first: true, ring: true }, `Tab reached the first setting; focus was on ${tabbed.element}`);
      // No agents were found, so only Mac permission controls come before Import.
      for (let presses = 0; presses < 5 && !(await readRing()).focused; presses++) await page.keyboard.press("Tab");
      const ring = await readRing();
      assert.deepEqual(
        { focused: ring.focused, ring: ring.ring },
        { focused: true, ring: true },
        `Tab reached ${target.label}; focus was on ${ring.element}`,
      );
      return pane;
    }
    const agentsRead = page.waitForResponse("**/api/agents");
    await page.goto(`http://127.0.0.1:${app.port}`);
    await agentsRead;
    const pane = await openByKeyboard();
    const hostDone = page.waitForResponse("**/api/chrome-profiles");
    releaseHost();
    await hostDone;
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
    // The client sends its next state poll only after it has drawn the last one.
    await page.waitForResponse("**/api/state");
    await page.waitForRequest("**/api/state");
    assert.equal(await pane?.evaluate((node) => node.isConnected), true, "an unchanged host load or state poll rebuilt Settings");
    loginBody = { sites: [site] };
    const loginsDone = page.waitForResponse("**/api/login-sites");
    releaseLogins();
    await loginsDone;
    await page.waitForFunction(() => document.body.textContent?.includes("example.test"));
    const ring = await readRing();
    assert.deepEqual(
      { focused: ring.focused, ring: ring.ring },
      { focused: true, ring: true },
      `a login-list refresh kept the keyboard ring on ${target.label}; focus was on ${ring.element}`,
    );
    await pane?.dispose();
  } finally {
    releaseLogins();
    releaseHost();
    for (const page of browser.contexts().flatMap((context) => context.pages())) await page.unrouteAll({ behavior: "wait" });
    await browser.close();
    await app.close();
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
}

test("a settings load keeps the keyboard focus ring on Import a login", { timeout: scaledMs(60_000) }, async (t) => {
  await loginRefreshKeepsFocus(t, { label: "Import a login…", row: "Bring in one site's login" });
});

// Only a Mac shows the Mac permissions "Set up" buttons.
test("a settings load keeps the keyboard focus ring on Mac permissions Set up", { timeout: scaledMs(60_000), skip: process.platform !== "darwin" }, async (t) => {
  await loginRefreshKeepsFocus(t, { label: "Set up", row: "Device Control and Data Access" });
});

test("grouped Settings saves live controls, preserves secondary settings, opens Logins", { timeout: scaledMs(60_000) }, async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-settings-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  t.mock.method(MacOsHelper.prototype, "exec", () => Promise.resolve({ ok: true, accessibility: false }));
  const app = await startApp({ home: path.join(home, "library"), extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  try {
    const site = { origin: "https://example.test", probeUrl: "https://example.test/account", signedInSelector: "", signedInText: "", botCookies: "skip", origins: [], signedIn: false };
    await writeFile(path.join(home, "library", "login-sites.json"), JSON.stringify({ sites: [site] }));
    for (const directory of ["Default", "Profile 1"]) await mkdir(path.join(home, "profiles", directory), { recursive: true });
    await writeFile(path.join(home, "profiles", "Local State"), JSON.stringify({ profile: { info_cache: {} } }));
    const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const settingsWrites: unknown[] = [];
    page.on("request", (request) => {
      if (request.method() === "PUT" && new URL(request.url()).pathname === "/api/settings") settingsWrites.push(request.postDataJSON() as unknown);
    });
    await page.goto(`http://127.0.0.1:${app.port}`);
    await page.locator('#rail [data-place="settings"]').click();
    await page.locator("#set-perm").waitFor();
    assert.deepEqual(await page.locator(".settings-heading").allTextContents(), ["Mac permissions", "Agents", "Logins", "Updates", "Welcome tour"]);
    assert.equal(await page.locator("#replay-switch, #heal-auto, #ai-source, #act-minutes, #promote-after").count(), 0);
    assert.equal(await page.locator("#save-settings").count(), 0);
    assert.equal(await page.locator("#remote-permission").count(), 0);
    assert.equal(await page.locator("[data-site-trust]").count(), 0);
    await page.locator("#settings-advanced > summary").click();
    await page.locator('[data-settings-jump="logins"]').click();
    assert.equal(await page.evaluate(() => document.activeElement?.id), "set-logins");
    assert.equal(await page.locator("#page-engine, #chrome-profile-extensions, #circuit-limit").count(), 0);
    await page.locator("#chrome-profile").selectOption("Profile 1");
    await page.locator("#keep-agent-browser-open").check();
    assert.equal(await page.locator("#chrome-profile").inputValue(), "Profile 1");
    assert.equal(await page.locator("#keep-agent-browser-open").isChecked(), true);
    await page.locator("#save-chrome-profile").click();
    await eventually(() => app.library.settings().chromeProfile === "Profile 1");
    await page.waitForFunction(() => document.getElementById("chrome-profile-feedback")?.textContent === "Profile choice saved. It applies to the next agent session.");
    assert.equal(await page.locator("#keep-agent-browser-open").isChecked(), true, "a profile save keeps the unsaved window draft");
    await page.locator("#save-agent-browser-lifetime").click();
    await eventually(() => app.library.settings().keepAgentBrowserOpen === true);
    await page.waitForFunction(() => document.getElementById("agent-browser-lifetime-feedback")?.textContent === "Window choice saved.");
    assert.equal(await page.locator("#settings-advanced").evaluate((el) => (el as HTMLDetailsElement).open), true);
    await page.locator("#keep-agent-browser-open").uncheck();
    await page.locator("#save-agent-browser-lifetime").click();
    await eventually(() => app.library.settings().keepAgentBrowserOpen === false);
    assert.equal(app.library.settings().chromeProfile, "Profile 1");
    assert.deepEqual(settingsWrites, [{ chromeProfile: "Profile 1" }, { keepAgentBrowserOpen: true }, { keepAgentBrowserOpen: false }]);
    await page.locator("#theme").selectOption("dark");
    await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
    for (const width of [1280, 720, 390, 320]) {
      await page.setViewportSize({ width, height: 820 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `page overflows at ${width}`);
      assert.ok(await page.locator("#content").evaluate((el) => el.scrollWidth <= el.clientWidth), `Settings overflows at ${width}`);
    }
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.evaluate(() => { document.documentElement.dataset.baoNative = "true"; });
    for (const width of [1200, 1060, 720]) {
      await page.setViewportSize({ width, height: 820 });
      const fits = await page.locator("#screen-list > .pane-bar").evaluate((bar) => {
        const bounds = bar.getBoundingClientRect();
        return [...bar.querySelectorAll("h1, p")].every((el) => {
          const text = el.getBoundingClientRect();
          return text.top >= bounds.top && text.bottom <= bounds.bottom;
        });
      });
      assert.equal(fits, true, `native Settings header spills at ${width}px`);
    }
    await page.evaluate(() => { delete document.documentElement.dataset.baoNative; });
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.locator('#rail [data-place="runs"]').click();
    await page.locator('#rail [data-place="settings"]').click();
    await page.locator("#set-perm").waitFor();
    assert.equal(await page.locator('[data-settings-jump="perm"]').getAttribute("aria-current"), "true");
    assert.equal(await page.locator("#settings-feedback").innerText(), "");
    page.once("dialog", (dialog) => dialog.dismiss());
    await page.locator('#settings [data-remove]').click();
    assert.equal(await page.locator('#settings [data-remove]').count(), 1);
    await page.locator('#settings [data-screen="logins"]').click();
    await page.locator("#login-site").waitFor();
    page.once("dialog", (dialog) => dialog.accept());
    await page.locator('[data-remove]').click();
    await page.waitForFunction(() => (document.getElementById("saved-logins")?.textContent || "").includes("No sites yet"));
    assert.deepEqual(errors, []);
  } finally {
    for (const page of browser.contexts().flatMap((context) => context.pages())) await page.unrouteAll({ behavior: "wait" });
    await browser.close();
    await app.close();
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});

test("the first Settings visit keeps the saved Chrome profile", { timeout: scaledMs(60_000) }, async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-settings-profile-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  t.mock.method(MacOsHelper.prototype, "exec", () => Promise.resolve({ ok: true, accessibility: false }));
  const app = await startApp({ home: path.join(home, "library"), extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  let release: (() => void) | undefined;
  const released = new Promise<void>((resolve) => { release = resolve; });
  try {
    for (const directory of ["Default", "Profile 2"]) await mkdir(path.join(home, "profiles", directory), { recursive: true });
    await writeFile(path.join(home, "profiles", "Local State"), JSON.stringify({ profile: { info_cache: {
      Default: { name: "Fixture Default" }, "Profile 2": { name: "Fixture Two", user_name: "two@example.test" },
    } } }));
    app.library.updateSettings({ chromeProfile: "Profile 2" });
    const page = await browser.newPage();
    await page.route("**/api/chrome-profiles", async (route) => {
      const response = await route.fetch();
      await released;
      await route.fulfill({ response });
    });
    await page.goto(`http://127.0.0.1:${app.port}`);
    await page.locator('#rail [data-place="settings"]').click();
    await page.locator("#settings-advanced > summary").click();
    assert.equal(await page.locator("#chrome-profile option").count(), 1);
    release?.();
    await page.waitForFunction(() => document.querySelector<HTMLOptionElement>('#chrome-profile option[value="Profile 2"]')?.defaultSelected);
    assert.equal(await page.locator("#chrome-profile").inputValue(), "Profile 2");
    const [response] = await Promise.all([
      page.waitForResponse((item) => item.request().method() === "PUT" && new URL(item.url()).pathname === "/api/settings"),
      page.locator("#save-chrome-profile").click(),
    ]);
    assert.equal(response.ok(), true);
    assert.equal((response.request().postDataJSON() as Record<string, unknown>).chromeProfile, "Profile 2");
    assert.equal(app.library.settings().chromeProfile, "Profile 2");
    await page.waitForFunction(() => document.getElementById("chrome-profile-feedback")?.textContent === "Profile choice saved. It applies to the next agent session.");
    assert.equal(await page.locator("#chrome-profile").inputValue(), "Profile 2");
  } finally {
    release?.();
    for (const page of browser.contexts().flatMap((context) => context.pages())) await page.unrouteAll({ behavior: "wait" });
    await browser.close();
    await app.close();
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});

test("closing the app does not wait for a Chrome profiles read that never finishes", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-settings-close-"));
  const profiles = path.join(home, "profiles");
  await mkdir(profiles);
  const state = path.join(profiles, "Local State");
  execFileSync("mkfifo", [state]);
  const app = await startApp({ home: path.join(home, "library"), extensionHost: false, chromeProfilesRoot: profiles });
  const pending = fetch(`http://127.0.0.1:${app.port}/api/chrome-profiles`).then((res) => res.status, () => 0);
  let writer = -1;
  try {
    for (let i = 0; i < 50 && writer < 0; i++) {
      try { writer = openSync(state, constants.O_WRONLY | constants.O_NONBLOCK); }
      catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENXIO") throw err;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
    assert.ok(writer >= 0, "the profiles read never started");
    const closed = await Promise.race([
      app.close().then(() => "closed"),
      new Promise((resolve) => setTimeout(() => resolve("hung"), 2_000)),
    ]);
    assert.equal(closed, "closed");
  } finally {
    if (writer >= 0) {
      writeSync(writer, "{}");
      closeSync(writer);
    }
    await pending;
    await rm(home, { recursive: true, force: true });
  }
});

test("pending CLI imports and the Logins profile picker keep separate handlers", { timeout: scaledMs(60_000) }, async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-settings-import-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  t.mock.method(MacOsHelper.prototype, "exec", () => Promise.resolve({ ok: true, accessibility: false }));
  const app = await startApp({ home: path.join(home, "library"), extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  try {
    const page = await browser.newPage();
    const profiles = [{ directory: "Default", name: "First profile" }, { directory: "Profile 1", name: "Second profile" }];
    let pendingId: string | null = null;
    const answers: unknown[] = [];
    await page.route("**/api/state", async (route) => {
      const response = await route.fetch();
      const state = await response.json() as StateFixture;
      await route.fulfill({ response, json: { ...state, pendingImport: pendingId ? { id: pendingId, phase: "pick", domain: "example.test", profiles } : null } });
    });
    await page.route("**/api/import-login/answer", async (route) => {
      answers.push(route.request().postDataJSON());
      pendingId = null;
      await route.fulfill({ json: {} });
    });
    await page.route("**/api/login-import/preview", async (route) => {
      await route.fulfill({ json: {
        site: "https://example.test", host: "example.test", botCookies: "skip", preferred: "Default", chromeFound: true, keychainNote: null,
        profiles: profiles.map((profile) => ({ ...profile, email: "", avatarDataUrl: null, avatarColor: null, matching: 1, expired: 0, botManager: 0, willImport: 1, localStorageItems: 0, indexedDbOrigins: 0, cookieDb: "network" })),
      } });
    });
    for (const screen of ["settings", "logins"]) {
      pendingId = `cli-${screen}`;
      await page.goto(`http://127.0.0.1:${app.port}`);
      await page.locator('#rail [data-place="settings"]').click();
      if (screen === "logins") {
        await page.locator('#settings [data-screen="logins"]').click();
        await page.locator("#login-site").fill("https://example.test");
        await page.locator("#show-profiles").click();
        await page.locator('#main [data-import-profile="Profile 1"]').click();
        assert.equal(await page.locator('#main [data-import-profile="Profile 1"]').getAttribute("aria-pressed"), "true");
        assert.equal(answers.length, 1);
        assert.match(await page.locator("#import-selected").innerText(), /Second profile/);
      }
      await page.locator('#act #import-pick [data-import-profile="Profile 1"]').click();
      await page.waitForFunction(() => !document.getElementById("import-pick"));
      assert.deepEqual(answers.at(-1), { id: `cli-${screen}`, accept: true, profile: "Profile 1" });
    }
    assert.equal(answers.length, 2);
  } finally {
    for (const page of browser.contexts().flatMap((context) => context.pages())) await page.unrouteAll({ behavior: "wait" });
    await browser.close();
    await app.close();
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});
