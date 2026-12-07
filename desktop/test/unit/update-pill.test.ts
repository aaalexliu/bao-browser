import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { startApp } from "../../src/app/server";
import { testChromium } from "../../src/test-browser";
import { scaledMs } from "../runtime";

test("the footer shows Update only for a checked release, a refusal shows as a note under it, and a click asks the server to install it", { timeout: scaledMs(60_000) }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-update-pill-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  const app = await startApp({ home, extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  try {
    const url = `http://127.0.0.1:${app.port}`;
    const state = await (await fetch(`${url}/api/state`)).json() as Record<string, unknown>;
    assert.deepEqual(state.update, { version: null, off: "no-app" }, "a test server runs outside a Bao.app, so it offers no update");
    const refused = await fetch(`${url}/api/update`, { method: "POST" });
    assert.equal(refused.status, 409);
    assert.deepEqual(await refused.json(), { error: "No update is ready." });

    const page = await browser.newPage();
    page.setDefaultTimeout(8_000);
    let ready: unknown = null;
    let answer: { status: number; json: unknown } | "unreachable" = { status: 200, json: { ok: true } };
    const posts: string[] = [];
    const dialogs: string[] = [];
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.message());
      void dialog.dismiss();
    });
    await page.route("**/api/state", (route) => route.fulfill({ json: { ...state, update: { version: "0.3.7", off: null, checking: null, last: null, ready } } }));
    await page.route("**/api/update", (route) => {
      posts.push(route.request().method());
      if (answer === "unreachable") return route.abort();
      // The server starts the swap and reports it in its state, as Updater.install does.
      if (answer.status === 200) ready = { version: "0.3.8", phase: "installing" };
      return route.fulfill(answer);
    });
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector("#attention-label")?.textContent === "Nothing running");
    assert.equal(await page.locator("#update-app").count(), 0, "no update, no pill");

    ready = { version: "0.3.8", phase: "ready" };
    const pill = page.locator("#rail #update-app");
    await pill.waitFor();
    assert.equal(await pill.innerText(), "Update");
    assert.equal(await pill.getAttribute("title"), "Bao 0.3.8 is ready. Bao restarts to install it.");
    const rects = await page.evaluate(() => {
      const rect = (node: Element | null) => {
        const r = node?.getBoundingClientRect();
        return r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom } : null;
      };
      return {
        pill: rect(document.querySelector("#update-app")),
        arrow: rect(document.querySelector("#update-app svg")),
        navIcon: rect(document.querySelector("#rail nav button svg")),
        footer: rect(document.querySelector("#rail .rail-foot-row")),
        rail: rect(document.querySelector("#rail")),
      };
    });
    const { pill: box, arrow, navIcon, footer, rail } = rects;
    assert.ok(box && arrow && navIcon && footer && rail, "the pill and footer are on screen");
    assert.ok(box.bottom <= footer.top && footer.top - box.bottom <= 12, "the pill sits just above the footer, in the sidebar's bottom left corner");
    assert.ok(box.left >= rail.left && box.right <= (rail.left + rail.right) / 2, "the pill keeps to the sidebar's left half");
    assert.ok(Math.abs(arrow.left - navIcon.left) <= 1, "the pill's arrow lines up with the Runs and Settings icons");
    assert.ok(box.bottom - box.top >= 24, "the pill is a 24px target");

    const note = page.locator("#rail #update-note[role=status]");
    assert.equal(await note.innerText(), "", "no note before a click");
    answer = { status: 409, json: { error: "Finish or stop the run first. Updating restarts Bao." } };
    await pill.click();
    await page.waitForFunction(() => document.querySelector("#update-note")?.textContent === "Finish or stop the run first. Updating restarts Bao.");
    assert.equal(await pill.innerText(), "Update", "a refused click leaves the pill ready for another try");
    const between = await page.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      return box("#update-note").top >= box("#update-app").bottom && box("#update-note").bottom <= box("#rail .rail-foot-row").top;
    });
    assert.ok(between, "the note sits under the pill, above the footer");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "update-app", "focus stays on the pill");

    answer = "unreachable";
    await pill.click();
    await page.waitForFunction(() => document.querySelector("#update-note")?.textContent === "Bao could not start the update. Try again.");

    answer = { status: 200, json: { ok: true } };
    await pill.click();
    await page.waitForFunction(() => document.querySelector("#update-app")?.textContent === "Updating…");
    assert.equal(await note.innerText(), "", "the note clears once the update starts");
    assert.equal(await pill.getAttribute("aria-disabled"), "true");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "update-app", "focus stays on the pill while it updates");
    await pill.click({ force: true }); // Playwright will not click an aria-disabled button on its own
    await page.waitForTimeout(300); // room for a POST that should not come
    assert.deepEqual(posts, ["POST", "POST", "POST"], "a click while updating sends nothing");
    assert.deepEqual(dialogs, [], "no click opens a dialog");

    await page.reload();
    await page.waitForFunction(() => document.querySelector("#update-app")?.textContent === "Updating…");
    assert.equal(await pill.getAttribute("aria-disabled"), "true");
  } finally {
    await browser.close();
    await app.close();
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});
