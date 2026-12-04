import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { startApp } from "../../src/app/server";
import { shellPlaces, shellScreen, shellScreens, type Screen } from "../../src/app/browser/shell-navigation";
import { commandItems, rail, shellList, type ShellState } from "../../src/app/browser/views";
import { testChromium } from "../../src/test-browser";
import { scaledMs } from "../runtime";

const routes = [
  ["runs", "runs"], ["live", "runs"], ["settings", "settings"], ["logins", "settings"],
] as const;

test("two places keep all four screens and the run detail route reachable", () => {
  assert.deepEqual(shellPlaces.map((place) => place.label), ["Runs", "Settings"]);
  assert.equal(Object.keys(shellScreens).length, 4);
  for (const [screen, place] of routes) {
    assert.equal(shellScreens[screen].place, place);
    assert.match(rail({}, screen), new RegExp(`data-place="${place}"[^>]*aria-current="page"`));
    assert.doesNotMatch(rail({}, screen), /data-place="workflows"/);
    if (place === "runs") assert.doesNotMatch(shellList(screen, {}), /aria-label="Runs screens"/);
    else assert.match(shellList(screen, {}), new RegExp(`data-screen="${screen}"[^>]*aria-current="page"`));
    assert.ok(commandItems().some((item) => item.screen === screen));
  }
  assert.equal(shellScreen("run"), "runs");
});

test("native narrow headers reserve one clearance and keep controls clickable", { timeout: scaledMs(60_000) }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-native-shell-layout-"));
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  const app = await startApp({ home, extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  try {
    app.library.saveRun({ id: "native-wait", workflowId: "agent-browser", status: "paused", at: 1, steps: [], heals: [] });
    const page = await browser.newPage();
    page.setDefaultTimeout(8_000);
    for (const native of [false, true]) {
      for (const width of [720, 1060, 1061]) {
        await page.setViewportSize({ width, height: 820 });
        await page.goto(`http://127.0.0.1:${app.port}`);
        await page.locator("#run-receipt").waitFor();
        await page.evaluate((enabled) => {
          if (enabled) document.documentElement.dataset.baoNative = "true";
          else delete document.documentElement.dataset.baoNative;
        }, native);
        for (const screen of ["runs", "settings"] as const) {
          if (screen !== "runs") {
            if (width <= 1060) await page.locator("#sidebar-toggle:visible").click();
            await page.locator(`#rail [data-screen=${screen}]`).click();
          }
          const geometry = await page.locator("#screen-list").evaluate((list) => {
            const header = list.querySelector(".pane-bar")!;
            const rect = header.getBoundingClientRect();
            const controls = [...header.children].filter((node) => getComputedStyle(node).display !== "none");
            return {
              top: rect.top, height: rect.height,
              bodyTop: list.querySelector("#runs, nav")!.getBoundingClientRect().top,
              contained: controls.every((node) => { const box = node.getBoundingClientRect(); return box.top >= rect.top && box.bottom <= rect.bottom; }),
            };
          });
          assert.deepEqual(geometry, { top: native && width <= 1060 ? 52 : 0, height: 52, bodyTop: native && width <= 1060 ? 104 : 52, contained: true }, `${screen} ${width}px native=${native}`);
          for (const button of await page.locator("#screen-list > .pane-bar button, #screen-list > nav button").all()) {
            if (await button.isVisible()) await button.click({ trial: true });
          }
        }
      }
    }
  } finally {
    await browser.close(); await app.close();
    if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
    await rm(home, { recursive: true, force: true });
  }
});

test("the running app keeps navigation, details, keyboard focus and narrow layouts working", { timeout: scaledMs(60_000) }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-shell-nav-"));
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  const app = await startApp({ home, extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  const name = "Read the local fixture";
  app.library.saveRun({ id: "run-shell", workflowId: "agent-browser", kind: "capture", task: name, status: "passed", at: 1, steps: [], heals: [] });
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, reducedMotion: "reduce" });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const url = `http://127.0.0.1:${app.port}`;
  const accessibilityIssues: string[] = [];
  const headings: Record<string, string> = { runs: name, live: "Live session", logins: "Logins" };
  async function checkTitle(expected: string): Promise<void> {
    const title = await page.title();
    if (title !== expected) accessibilityIssues.push(`Expected title "${expected}", got "${title}"`);
  }
  async function scrollContent(): Promise<void> {
    await page.locator("#main").evaluate((element) => { element.style.minHeight = "2000px"; });
    await page.locator("#content").evaluate((element) => { element.scrollTop = 300; });
    assert.ok(await page.locator("#content").evaluate((element) => element.scrollTop) > 0);
  }
  async function checkDetailFocus(detail: string): Promise<void> {
    if (!await page.locator("#main").evaluate((element) => element === document.activeElement)) {
      accessibilityIssues.push(`${detail} did not focus #main`);
    }
    if (await page.locator("#content").evaluate((element) => element.scrollTop) !== 0) {
      accessibilityIssues.push(`${detail} did not reset #content scroll`);
    }
  }
  async function navigate(screen: Screen, place: string): Promise<void> {
    const primary = page.locator(`#rail [data-place="${place}"]`);
    await primary.waitFor({ state: "attached" });
    if (!await primary.isVisible()) await page.getByRole("button", { name: "Show sidebar", exact: true }).click();
    await primary.click();
    if (screen === "logins") await page.locator('#settings [data-screen="logins"]').click();
    else if (screen === "live") {
      await page.keyboard.press("ControlOrMeta+k");
      await page.locator("#palette-input").fill("Live");
      await page.locator('#palette-list [data-command="live"]').click();
    }
    assert.equal(await page.locator("#main").evaluate((element) => element === document.activeElement), true, `${screen} at ${page.viewportSize()?.width}px focused ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 200))}`);
  }
  try {
    await page.goto(url);
    await page.waitForSelector("#runs");
    await checkTitle("Bao");
    assert.equal(await page.locator("#rail nav button").count(), 2);
    for (const width of [1200, 720, 320]) {
      await page.setViewportSize({ width, height: 800 });
      const listBounds = await page.locator("#screen-list").boundingBox();
      assert.equal(listBounds?.x, width === 1200 ? 212 : 0);
      assert.equal(listBounds?.width, width === 1200 ? 340 : width === 720 ? 296 : 320);
      for (const [screen, place] of routes) {
        await navigate(screen, place);
        if (screen === "settings") await page.locator("#set-perm").waitFor();
        else await page.waitForFunction((text) => document.querySelector("#main h2")?.textContent?.startsWith(text), headings[screen]);
        await checkTitle("Bao");
        assert.equal(await page.locator("#screen-list [aria-current=page]").count(), place === "runs" || screen === "settings" ? 0 : 1);
        if (screen === "settings") {
          assert.equal(await page.locator('#screen-list [data-settings-jump="perm"]').getAttribute("aria-current"), "true");
          assert.equal(await page.locator("#screen-list [aria-current]").count(), 1);
        } else if (place !== "runs") {
          assert.equal(await page.locator(`#screen-list [data-screen="${screen}"]`).getAttribute("aria-current"), "page");
        }
        const bounds = await page.locator("#content").evaluate((element) => ({ width: element.clientWidth, scroll: element.scrollWidth }));
        assert.ok(bounds.scroll <= bounds.width + 1, `${screen} at ${width}px overflows: ${JSON.stringify(bounds)}`);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      }
    }
    await page.setViewportSize({ width: 1200, height: 800 });
    for (const [theme, linkColor, surfaceColor] of [
      ["light", "rgb(29, 29, 31)", "rgb(255, 255, 255)"],
      ["dark", "rgb(242, 242, 247)", "rgb(30, 30, 30)"],
    ] as const) {
      await page.evaluate((value) => localStorage.setItem("bao-theme", value), theme);
      await page.reload();
      await navigate("live", "runs");
      assert.equal(await page.locator("#runs [data-open-run=run-shell]").evaluate((element) => getComputedStyle(element).color), linkColor);
      assert.equal(await page.locator("#content").evaluate((element) => getComputedStyle(element).backgroundColor), surfaceColor);
      assert.equal(await page.locator("#rail").evaluate((element) => getComputedStyle(element).paddingTop), "52px");
    }
    await page.evaluate(() => localStorage.setItem("bao-theme", "light"));
    await page.reload();
    await navigate("runs", "runs");
    await page.locator('[data-open-run="run-shell"]').first().click();
    await page.locator("#run-receipt").waitFor();
    await navigate("live", "runs");
    await page.locator("[data-open-run=run-shell]").first().focus();
    await scrollContent();
    await page.keyboard.press("Enter");
    await page.waitForSelector("#run-receipt");
    await checkTitle("Bao");
    await checkDetailFocus("Run detail");
    assert.deepEqual(accessibilityIssues, []);
    assert.equal(await page.locator("#rail [data-place=runs]").getAttribute("aria-current"), "page");
    await page.setViewportSize({ width: 720, height: 800 });
    await page.getByRole("button", { name: "Show sidebar", exact: true }).focus();
    await page.keyboard.press("Enter");
    assert.equal(await page.locator("#sidebar-dialog").evaluate((element) => (element as HTMLDialogElement).open), true);
    assert.equal(await page.locator("#rail").evaluate((element) => getComputedStyle(element).paddingTop), "52px");
    await page.getByRole("button", { name: "Close sidebar", exact: true }).click();
    await page.waitForFunction(() => document.activeElement?.id === "sidebar-toggle");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.activeElement?.id === "sidebar-toggle");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Settings", exact: true }).focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.activeElement?.id === "main");
    assert.equal(await page.locator("#screen-list > .pane-bar").evaluate((element) => getComputedStyle(element).paddingInlineStart), "16px");
    await page.goto(`${url}/?screen=live`);
    await page.waitForSelector("#live-session");
    assert.equal(await page.locator('#screen-list > nav[aria-label="Runs screens"]').count(), 0);
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.route("**/api/login-sites", (route) => route.fulfill({ json: { sites: [{ origin: "https://saved.example", probeUrl: "https://saved.example/account" }] } }));
    async function command(label: string): Promise<void> {
      await page.keyboard.press("ControlOrMeta+k");
      await page.locator("#palette-input").fill(label);
      await page.locator(`#palette-list [data-command="${label.toLowerCase()}"]`).click();
    }
    await command("Logins");
    await page.getByText("https://saved.example", { exact: true }).waitFor();
    const profiles = page.waitForRequest("**/api/chrome-profiles");
    await command("Settings");
    await profiles;
    await page.route("**/api/state", async (route) => {
      const response = await route.fetch();
      const current = await response.json() as ShellState;
      await route.fulfill({ json: { ...current, helper: { label: "helper available", platform: "darwin", accessibility: false } } });
    });
    await page.goto(url);
    await page.locator("#runs").waitFor();
    assert.equal(await page.locator("#onboarding, #perm-dot").count(), 0);
    await page.unroute("**/api/state");
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await app.close();
    if (oldHome === undefined) delete process.env.HOME;
    else process.env.HOME = oldHome;
    await rm(home, { recursive: true, force: true });
  }
});

test("the palette takes focus from the modal sidebar without a queued close stealing it", { timeout: scaledMs(60_000) }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-shell-palette-"));
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  const app = await startApp({ home, extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  app.library.updateSettings({ welcomeTour: "finished" });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  const page = await browser.newPage({ viewport: { width: 720, height: 800 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto(`http://127.0.0.1:${app.port}`);
    await page.locator("#runs").waitFor();
    await page.evaluate(() => {
      document.querySelector("#sidebar-dialog")!.addEventListener("close", () => {
        document.documentElement.dataset.sidebarCloseFocus = document.activeElement?.id || document.activeElement?.tagName;
      });
    });
    const dialog = page.locator("#sidebar-dialog");
    const input = page.locator("#palette-input");
    const settledPaletteFocus = async () => {
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const focus = await page.evaluate(() => {
        const field = document.querySelector("#palette-input");
        const sidebar = document.querySelector("#sidebar-dialog") as HTMLDialogElement | null;
        return {
          open: sidebar?.open === true,
          focused: field !== null && document.activeElement === field,
          active: document.activeElement?.id || document.activeElement?.tagName || "",
        };
      });
      assert.equal(focus.open, false);
      assert.equal(focus.focused, true, `queued sidebar close left focus on ${focus.active}`);
    };
    const commands = [
      ["Settings", "settings", "#set-perm", "main"],
      ["Logins", "logins", "#login-site", "main"],
      ["Live", "live", "#live-session", "main"],
      ["Toggle appearance", "theme", "#live-session", "BODY"],
    ] as const;
    for (const width of [1060, 720]) {
      await page.setViewportSize({ width, height: 800 });
      for (const [label, id, result, focus] of commands) {
        await page.evaluate(() => { delete document.documentElement.dataset.sidebarCloseFocus; });
        await page.getByRole("button", { name: "Show sidebar", exact: true }).click();
        assert.equal(await dialog.evaluate((element) => (element as HTMLDialogElement).open), true);
        await page.keyboard.press("ControlOrMeta+k");
        await page.waitForFunction(() => document.documentElement.dataset.sidebarCloseFocus === "palette-input");
        await settledPaletteFocus();
        await page.keyboard.type(label);
        assert.equal(await input.inputValue(), label);
        const selected = page.locator("#palette-list button.on");
        assert.equal(await selected.getAttribute("data-command"), id);
        assert.equal(await selected.isVisible(), true);
        const theme = await page.locator("html").getAttribute("data-theme");
        await page.keyboard.press("Enter");
        await page.locator(result).waitFor();
        assert.equal(await page.locator("#palette").isHidden(), true);
        assert.equal(await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName), focus);
        if (id === "theme") assert.notEqual(await page.locator("html").getAttribute("data-theme"), theme);
      }
    }
    for (const [label, , result, focus] of commands) {
      await page.getByRole("button", { name: "Show sidebar", exact: true }).click();
      const theme = await page.locator("html").getAttribute("data-theme");
      await page.evaluate((query) => {
        delete document.documentElement.dataset.sidebarCloseFocus;
        document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true }));
        const input = document.querySelector<HTMLInputElement>("#palette-input")!;
        input.value = query;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      }, label);
      await page.waitForFunction(() => document.documentElement.dataset.sidebarCloseFocus !== undefined);
      await page.locator(result).waitFor();
      assert.equal(await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName), focus);
      assert.equal(await page.locator("html").getAttribute("data-sidebar-close-focus"), focus);
      assert.equal(await dialog.evaluate((element) => (element as HTMLDialogElement).open), false);
      if (label === "Toggle appearance") assert.notEqual(await page.locator("html").getAttribute("data-theme"), theme);
    }
    for (const action of ["close", "escape"] as const) {
      await page.getByRole("button", { name: "Show sidebar", exact: true }).click();
      if (action === "close") await page.getByRole("button", { name: "Close sidebar", exact: true }).click();
      else await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.activeElement?.id === "sidebar-toggle");
    }
    await page.getByRole("button", { name: "Show sidebar", exact: true }).click();
    await page.evaluate(() => {
      delete document.documentElement.dataset.sidebarCloseFocus;
      document.querySelector<HTMLButtonElement>("#sidebar-close")!.click();
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true }));
    });
    await page.waitForFunction(() => document.documentElement.dataset.sidebarCloseFocus === "palette-input");
    await settledPaletteFocus();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Show sidebar", exact: true }).click();
    await page.evaluate(() => {
      document.querySelector<HTMLButtonElement>("#sidebar-close")!.click();
      document.querySelector<HTMLButtonElement>("#sidebar-toggle")!.click();
    });
    await page.waitForFunction(() => document.documentElement.dataset.sidebarCloseFocus === "sidebar-close");
    assert.equal(await dialog.evaluate((element) => (element as HTMLDialogElement).open), true);
    assert.equal(await page.locator("#sidebar-dialog #rail").count(), 1);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.activeElement?.id === "sidebar-toggle");
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.press("ControlOrMeta+k");
    assert.equal(await page.locator("#palette").isHidden(), true);
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#palette").isHidden(), true);
    await page.keyboard.press("ControlOrMeta+k");
    await input.fill("Settings");
    await page.keyboard.press("Enter");
    await page.locator("#set-perm").waitFor();
    await page.keyboard.press("ControlOrMeta+k");
    await page.waitForFunction(() => document.activeElement?.id === "palette-input");
    assert.equal(await input.inputValue(), "");
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await app.close();
    if (oldHome === undefined) delete process.env.HOME;
    else process.env.HOME = oldHome;
    await rm(home, { recursive: true, force: true });
  }
});
