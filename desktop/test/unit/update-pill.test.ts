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
    assert.equal(state.update, null, "a test server runs outside a Bao.app, so it offers no update");
    const refused = await fetch(`${url}/api/update`, { method: "POST" });
    assert.equal(refused.status, 409);
    assert.deepEqual(await refused.json(), { error: "No update is ready." });

    const page = await browser.newPage();
    page.setDefaultTimeout(8_000);
    let update: unknown = null;
    let answer: { status: number; json: unknown } | "unreachable" = { status: 200, json: { ok: true } };
    const posts: string[] = [];
    const dialogs: string[] = [];
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.message());
      void dialog.dismiss();
    });
    await page.route("**/api/state", (route) => route.fulfill({ json: { ...state, update } }));
    await page.route("**/api/update", (route) => {
      posts.push(route.request().method());
      if (answer === "unreachable") return route.abort();
      // The server starts the swap and reports it in its state, as Updater.install does.
      if (answer.status === 200) update = { version: "0.3.8", phase: "installing" };
      return route.fulfill(answer);
    });
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector("#attention-label")?.textContent === "Nothing running");
    assert.equal(await page.locator("#update-app").count(), 0, "no update, no pill");

    update = { version: "0.3.8", phase: "ready" };
    const pill = page.locator("#rail #update-app");
    await pill.waitFor();
    assert.equal(await pill.innerText(), "Update");
    assert.equal(await pill.getAttribute("title"), "Bao 0.3.8 is ready. Bao restarts to install it.");
    const rects = await page.evaluate(() => {
      const rect = (node: Element | Range | null) => {
        const r = node?.getBoundingClientRect();
        return r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom } : null;
      };
      const words = (selector: string) => {
        const range = document.createRange();
        range.selectNodeContents(document.querySelector(selector)!);
        return rect(range);
      };
      return { pill: rect(document.querySelector("#update-app")), name: words("#rail .rail-foot strong"), status: words("#attention-label"), rail: rect(document.querySelector("#rail")) };
    });
    const { pill: box, name, status, rail } = rects;
    assert.ok(box && name && status && rail, "the pill and footer are on screen");
    assert.ok(box.left >= name.right && box.right <= rail.right, "the pill sits right of Bao, inside the sidebar");
    assert.ok(Math.abs((box.top + box.bottom) / 2 - (name.top + name.bottom) / 2) <= 1, "the pill is centered on the Bao line");
    assert.ok(box.bottom <= status.top + 1, "the status line runs below the pill, not under it");

    const note = page.locator("#rail #update-note[role=status]");
    assert.equal(await note.innerText(), "", "no note before a click");
    answer = { status: 409, json: { error: "Finish or stop the run first. Updating restarts Bao." } };
    await pill.click();
    await page.waitForFunction(() => document.querySelector("#update-note")?.textContent === "Finish or stop the run first. Updating restarts Bao.");
    assert.equal(await pill.innerText(), "Update", "a refused click leaves the pill ready for another try");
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
