import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { startApp } from "../../src/app/server";
import type { PublicImportResult } from "../../src/login-import/types";
import { MacOsHelper } from "../../src/proxy/os-macos";
import { testChromium } from "../../src/chrome/test-browser";
import { until } from "../support/wait";
import { scaledMs } from "../runtime";

test("Logins shows Show profiles, Import and Re-check answers that arrive after a state poll", { timeout: scaledMs(60_000) }, async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-logins-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  t.mock.method(MacOsHelper.prototype, "exec", () => Promise.resolve({ ok: true, accessibility: false }));
  const app = await startApp({ home: path.join(home, "library"), extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  app.library.updateSettings({ welcomeTour: "finished" });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(scaledMs(30_000));
    let statePolls = 0;
    page.on("request", (request) => { if (new URL(request.url()).pathname === "/api/state") statePolls += 1; });
    async function afterAPollRedraws(): Promise<void> {
      const polled = statePolls;
      await until("two more state polls", () => statePolls >= polled + 2);
    }
    const profile = { directory: "Default", name: "First profile", email: "", avatarDataUrl: null, avatarColor: null, matching: 1, expired: 0, botManager: 0, willImport: 1, localStorageItems: 0, indexedDbOrigins: 0, cookieDb: "network" };
    const report: PublicImportResult = {
      imported: 1, signedIn: true, headline: "Imported 1. Signed in: yes.", skippedBot: 0, skippedExpired: 0, rejected: [], failed: [],
      message: "", offerSignIn: false, signInUrl: "", keychain: null, probed: true, localStorageItems: 0, indexedDbOrigins: 0,
    };
    await page.route("**/api/login-sites", (route) => route.fulfill({ json: { sites: [{ origin: "https://example.test", probeUrl: "https://example.test/account" }] } }));
    await page.route("**/api/login-import/preview", async (route) => {
      await afterAPollRedraws();
      await route.fulfill({ json: { site: "https://example.test", host: "example.test", botCookies: "skip", preferred: "Default", chromeFound: true, keychainNote: null, profiles: [profile] } });
    });
    await page.route("**/api/login-import", async (route) => {
      await afterAPollRedraws();
      await route.fulfill({ json: report });
    });
    await page.route("**/api/login-sites/recheck", async (route) => {
      await afterAPollRedraws();
      await route.fulfill({ status: 502, json: { error: "The fixture probe failed" } });
    });
    await page.goto(`http://127.0.0.1:${app.port}`);
    await page.locator('#rail [data-place="settings"]').click();
    await page.locator('#settings [data-screen="logins"]').click();
    await page.locator("#login-site").fill("https://example.test");
    await page.locator("#show-profiles").click();
    await page.locator('#main [data-import-profile="Default"]').waitFor();
    await page.locator("#import-selected").click();
    await page.locator("#login-result").getByText("Imported 1. Signed in: yes.").waitFor();
    const recheck = page.locator("#main [data-recheck]");
    await recheck.click();
    await page.locator("#main").getByText("The fixture probe failed").waitFor();
    await page.waitForFunction(() => document.querySelector("#main [data-recheck]")?.textContent === "Re-check");
  } finally {
    for (const page of browser.contexts().flatMap((context) => context.pages())) await page.unrouteAll({ behavior: "wait" });
    await browser.close();
    await app.close();
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});

test("Decline, Sign in once, Remove, and the import card's Import and Cancel each do their one thing", { timeout: scaledMs(60_000) }, async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-logins-buttons-"));
  t.mock.method(MacOsHelper.prototype, "exec", () => Promise.resolve({ ok: true, accessibility: false }));
  const app = await startApp({ home: path.join(home, "library"), extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  app.library.updateSettings({ welcomeTour: "finished" });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(scaledMs(30_000));
    const sent: unknown[] = [];
    let pendingImport: unknown = null;
    await page.route("**/api/state", async (route) => {
      const response = await route.fetch();
      await route.fulfill({ json: { ...await response.json() as object, pendingImport } });
    });
    await page.route("**/api/import-login/answer", async (route) => {
      sent.push(route.request().postDataJSON());
      pendingImport = null;
      await route.fulfill({ json: {} });
    });
    await page.route("**/api/login-sites", async (route) => {
      if (route.request().method() === "DELETE") sent.push(route.request().postDataJSON());
      await route.fulfill({ json: { sites: [{ origin: "https://example.test", probeUrl: "https://example.test/account", needsImport: sent.length > 0 }] } });
    });
    const profile = { directory: "Default", name: "First profile", email: "", avatarDataUrl: null, avatarColor: null, matching: 1, expired: 0, botManager: 0, willImport: 1, localStorageItems: 0, indexedDbOrigins: 0 };
    await page.route("**/api/login-import/preview", (route) => route.fulfill({ json: { site: "https://example.test", host: "example.test", botCookies: "skip", preferred: "Default", chromeFound: true, keychainNote: null, profiles: [profile] } }));
    await page.route("**/api/login-import", (route) => route.fulfill({ json: { imported: 0, signedIn: false, headline: "Not signed in.", rejected: [], failed: [], message: "", offerSignIn: true, signInUrl: "https://example.test/login", keychain: null } }));
    await page.route("**/api/login-import/sign-in", async (route) => {
      sent.push(route.request().postDataJSON());
      await route.fulfill({ json: {} });
    });
    page.on("dialog", (dialog) => void dialog.accept());
    await page.goto(`http://127.0.0.1:${app.port}`);
    await page.locator('#rail [data-place="settings"]').click();
    await page.locator('#settings [data-screen="logins"]').click();
    await page.locator("#login-site").fill("https://example.test");

    await page.getByRole("button", { name: "Import this site's login from my Chrome" }).click();
    await page.getByRole("button", { name: "Decline" }).click();
    await page.locator("#act-bar").waitFor({ state: "detached" });
    assert.deepEqual(sent, [], "Decline sends nothing");

    await page.getByRole("button", { name: "Import this site's login from my Chrome" }).click();
    await page.getByRole("button", { name: "Import from First profile" }).click();
    await page.getByRole("button", { name: "Sign in once in Bao's window" }).click();
    await until("the sign-in request", () => sent.length === 1);
    await page.locator("#saved-logins").getByText("Needs a new import").waitFor();
    await page.getByRole("button", { name: "Remove…" }).click();
    await until("the remove request", () => sent.length === 2);

    for (const button of ["Import", "Cancel"]) {
      const asked = sent.length;
      pendingImport = { id: `ask-${button}`, domain: "card.test", phase: "confirm", message: "" };
      await page.locator("#import-confirm").getByRole("button", { name: button, exact: true }).click();
      await until(`the answer to ${button}`, () => sent.length === asked + 1);
      await page.locator("#import-confirm").waitFor({ state: "detached" });
    }
    assert.deepEqual(sent, [
      { site: "https://example.test/login", consent: true, probeUrl: "https://example.test/login" },
      { origin: "https://example.test" },
      { id: "ask-Import", accept: true },
      { id: "ask-Cancel", accept: false },
    ]);
  } finally {
    for (const page of browser.contexts().flatMap((context) => context.pages())) await page.unrouteAll({ behavior: "wait" });
    await browser.close();
    await app.close();
    await rm(home, { recursive: true, force: true });
  }
});
