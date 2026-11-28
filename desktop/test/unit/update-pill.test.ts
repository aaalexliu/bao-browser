import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { startApp } from "../../src/app/server";
import { testChromium } from "../../src/test-browser";
import { scaledMs } from "../runtime";

test("the footer shows Update only for a checked release, and a click asks the server to install it", { timeout: scaledMs(60_000) }, async () => {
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
    let answer: { status: number; json: unknown } = { status: 200, json: { ok: true } };
    const posts: string[] = [];
    await page.route("**/api/state", (route) => route.fulfill({ json: { ...state, update } }));
    await page.route("**/api/update", (route) => {
      posts.push(route.request().method());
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
    const box = await pill.boundingBox();
    const foot = await page.locator("#rail .rail-foot").boundingBox();
    const rail = await page.locator("#rail").boundingBox();
    assert.ok(box && foot && rail, "the pill and footer are on screen");
    assert.ok(box.x >= foot.x + foot.width && box.x + box.width <= rail.x + rail.width, "the pill sits right of the footer, inside the sidebar");
    const middle = box.y + box.height / 2;
    assert.ok(middle > foot.y && middle < foot.y + foot.height, "the pill sits on the footer's row");

    answer = { status: 409, json: { error: "Finish or stop the run first. Updating restarts Bao." } };
    const dialog = page.waitForEvent("dialog");
    await pill.click();
    const shown = await dialog;
    assert.equal(shown.message(), "Finish or stop the run first. Updating restarts Bao.");
    await shown.dismiss();
    await page.waitForFunction(() => {
      const button = document.querySelector<HTMLButtonElement>("#update-app");
      return button?.textContent === "Update" && !button.disabled;
    });

    answer = { status: 200, json: { ok: true } };
    await pill.click();
    await page.waitForFunction(() => document.querySelector<HTMLButtonElement>("#update-app")?.disabled === true);
    assert.equal(await pill.innerText(), "Updating…");
    assert.deepEqual(posts, ["POST", "POST"]);

    update = { version: "0.3.8", phase: "installing" };
    await page.reload();
    await page.waitForFunction(() => document.querySelector<HTMLButtonElement>("#update-app")?.disabled === true);
    assert.equal(await pill.innerText(), "Updating…");
  } finally {
    await browser.close();
    await app.close();
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});
