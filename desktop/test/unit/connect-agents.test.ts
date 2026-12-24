import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { Page } from "playwright";
import { startApp } from "../../src/app/server";
import { testChromium } from "../../src/chrome/test-browser";
import { scaledMs } from "../runtime";
import { cleanup } from "../support/cleanup";

interface Mac {
  home: string;
  apps: string;
  bin: string;
  launcher: string;
}

async function emptyMac(t: TestContext): Promise<Mac> {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "bao-agents-")));
  cleanup(t).defer(() => rm(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const apps = path.join(root, "Applications");
  const bin = path.join(root, "bin");
  const launcher = path.join(apps, "Bao.app", "Contents", "MacOS", "bao-mcp");
  for (const dir of [home, bin, path.dirname(launcher)]) await mkdir(dir, { recursive: true });
  await writeFile(launcher, "#!/bin/sh\nexit 0\n");
  await chmod(launcher, 0o755);
  return { home, apps, bin, launcher };
}

async function openApp(t: TestContext, mac: Mac): Promise<{ app: Awaited<ReturnType<typeof startApp>>; page: Page }> {
  const saved = process.env.HOME;
  process.env.HOME = mac.home;
  const app = await startApp({
    home: path.join(mac.home, "library"), port: 0, extensionHost: false, chromeProfilesRoot: path.join(mac.home, "profiles"),
    agents: { app: path.join(mac.apps, "Bao.app"), probe: { home: mac.home, env: { HOME: mac.home, PATH: mac.bin }, pathDirs: [mac.bin], appDirs: [mac.apps] } },
  });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  cleanup(t).defer(async () => {
    await browser.close();
    await app.close();
    if (saved === undefined) delete process.env.HOME; else process.env.HOME = saved;
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  await page.route("**/api/state", async (route) => {
    const response = await route.fetch();
    const state = await response.json() as Record<string, unknown>;
    await route.fulfill({ response, json: { ...state, helper: { label: "helper available", platform: "darwin", accessibility: true, screenCapture: false, capabilities: [] } } });
  });
  await page.goto(`http://127.0.0.1:${app.port}`);
  return { app, page };
}

const desktopConfig = (mac: Mac) => path.join(mac.home, "Library", "Application Support", "Claude", "claude_desktop_config.json");

test("the tour's Connect page lists found and missing agents, and Connect writes Claude Desktop's and Codex's config", { timeout: scaledMs(60_000) }, async (t) => {
  const mac = await emptyMac(t);
  await mkdir(path.join(mac.apps, "Claude.app"));
  await writeFile(path.join(mac.bin, "codex"), "#!/bin/sh\nexit 0\n");
  await chmod(path.join(mac.bin, "codex"), 0o755);
  const { page } = await openApp(t, mac);
  const next = page.locator('#welcome-tour [data-tour="next"]');
  await page.locator("#welcome-tour").waitFor();
  for (let i = 0; i < 3; i++) await next.click();
  assert.equal(await page.locator("#welcome-tour h2").innerText(), "Connect your agent");

  const row = (name: string) => page.locator("#tour-agents li", { hasText: name });
  await row("Claude Desktop").waitFor();
  assert.deepEqual(await page.locator("#tour-agents li b").allInnerTexts(), ["Claude Code", "Codex and ChatGPT", "Claude Desktop", "Cursor"]);
  const icons = page.locator("#tour-agents .agent-icon");
  const drawn = await icons.evaluateAll((all) => all.map((icon) => {
    const box = icon.getBoundingClientRect();
    return { logo: icon.querySelector("path")!.getAttribute("d"), size: `${box.width}x${box.height}`, tile: getComputedStyle(icon).backgroundColor };
  }));
  assert.equal(new Set(drawn.map((icon) => icon.logo)).size, 4, "each agent has its own logo");
  assert.deepEqual(drawn.map((icon) => icon.size), ["32x32", "32x32", "32x32", "32x32"]);
  const [claudeCode, codex, claudeDesktop, cursor] = drawn.map((icon) => icon.tile);
  assert.equal(claudeCode, cursor, "agents missing from this Mac share one grey tile");
  assert.equal(new Set([claudeCode, codex, claudeDesktop]).size, 3, "found agents keep their own colours");
  for (const name of ["Claude Code", "Cursor"]) {
    assert.match(await row(name).innerText(), /^Not found on this Mac\.$/m);
    assert.equal(await row(name).getByRole("button").count(), 0);
  }
  for (const name of ["Codex and ChatGPT", "Claude Desktop"]) assert.match(await row(name).innerText(), /Found on this Mac\./);
  assert.equal(await next.isDisabled(), false, "connecting is optional");

  await row("Claude Desktop").getByRole("button", { name: "Connect" }).click();
  await row("Claude Desktop").getByText("✓ Connected").waitFor();
  assert.match(await row("Claude Desktop").innerText(), /Quit and reopen Claude Desktop to use Bao\./);
  assert.deepEqual(JSON.parse(await readFile(desktopConfig(mac), "utf8")), { mcpServers: { bao: { command: mac.launcher, args: [] } } });

  await row("Codex and ChatGPT").getByRole("button", { name: "Connect" }).click();
  await row("Codex and ChatGPT").getByText("✓ Connected").waitFor();
  assert.match(await row("Codex and ChatGPT").innerText(), /Restart Codex or ChatGPT to use Bao\./);
  assert.match(await readFile(path.join(mac.home, ".codex", "config.toml"), "utf8"), new RegExp(`\\[mcp_servers\\.bao\\]\\ncommand = "${mac.launcher}"`));

  await next.click();
  assert.equal(await page.locator('#welcome-tour[data-tour-page="agents"]').count(), 0);
});

test("Settings > Agents shows an agent connected before Bao opened, one set up for another Bao, and a failed Connect says why until it works", { timeout: scaledMs(60_000) }, async (t) => {
  const mac = await emptyMac(t);
  await mkdir(path.dirname(desktopConfig(mac)), { recursive: true });
  await writeFile(desktopConfig(mac), JSON.stringify({ mcpServers: { bao: { command: mac.launcher } } }));
  await mkdir(path.join(mac.home, ".cursor"));
  await writeFile(path.join(mac.home, ".cursor", "mcp.json"), "{ not json");
  await mkdir(path.join(mac.home, ".codex"));
  await writeFile(path.join(mac.home, ".codex", "config.toml"), '[mcp_servers.bao]\ncommand = "/Applications/Old Bao.app/Contents/MacOS/bao-mcp"\n');
  const { app, page } = await openApp(t, mac);
  app.library.updateSettings({ welcomeTour: "finished" });
  await page.reload();
  await page.locator('#rail [data-place="settings"]').click();
  const row = (name: string) => page.locator("#settings .settings-row", { has: page.locator("b", { hasText: name }) });
  await row("Cursor").getByRole("button", { name: "Connect" }).waitFor();
  assert.match(await page.locator('[data-settings-jump="agents"]').innerText(), /Agents\s+1 connected/);

  assert.match(await row("Claude Desktop").innerText(), /Bao is set up here\.\s+✓ Connected/);
  assert.equal(await row("Claude Desktop").getByRole("button").count(), 0);
  assert.match(await row("Claude Code").innerText(), /Not found on this Mac\./);
  assert.match(await row("Codex and ChatGPT").innerText(), /Set up for another copy of Bao\.\s+Connect/);

  await row("Cursor").getByRole("button", { name: "Connect" }).click();
  await row("Cursor").getByText("The config must contain a valid JSON object.", { exact: false }).waitFor();
  assert.equal(await readFile(path.join(mac.home, ".cursor", "mcp.json"), "utf8"), "{ not json");

  await writeFile(path.join(mac.home, ".cursor", "mcp.json"), "{}\n");
  await row("Cursor").getByRole("button", { name: "Connect" }).click();
  await row("Cursor").getByText("✓ Connected").waitFor();
  assert.match(await row("Cursor").innerText(), /Reload Cursor to use Bao\./);
  assert.deepEqual(JSON.parse(await readFile(path.join(mac.home, ".cursor", "mcp.json"), "utf8")), { mcpServers: { bao: { command: mac.launcher, args: [] } } });
  assert.match(await page.locator('[data-settings-jump="agents"]').innerText(), /Agents\s+2 connected/);
});

test("Bao's window finds an agent on the login shell's PATH, which Finder does not pass to apps", { timeout: scaledMs(30_000) }, async (t) => {
  const mac = await emptyMac(t);
  await writeFile(path.join(mac.bin, "claude"), "#!/bin/sh\nexit 0\n");
  await chmod(path.join(mac.bin, "claude"), 0o755);
  const shell = path.join(mac.home, "login-shell");
  await writeFile(shell, `#!/bin/sh\nPATH="${mac.bin}:$PATH"\nexec /bin/sh -c "$2"\n`);
  await chmod(shell, 0o755);
  const saved = { HOME: process.env.HOME, PATH: process.env.PATH, SHELL: process.env.SHELL };
  Object.assign(process.env, { HOME: mac.home, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", SHELL: shell });
  const app = await startApp({ home: path.join(mac.home, "library"), port: 0, extensionHost: false, chromeProfilesRoot: path.join(mac.home, "profiles") });
  cleanup(t).defer(async () => {
    await app.close();
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  });
  const { agents } = await (await fetch(`http://127.0.0.1:${app.port}/api/agents`)).json() as { agents: { id: string; state: string; blocked: string }[] };
  assert.deepEqual(agents.find((agent) => agent.id === "claude-code"), { id: "claude-code", state: "found", blocked: "", restart: "", error: "" });
});
