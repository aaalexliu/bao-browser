import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";
import { emptyLogin, loginsScreen, type SavedSite } from "../../src/app/browser/logins-view";
import { startApp } from "../../src/app/server";
import { launchOwnedChrome } from "../../src/chrome/launch";
import { encryptCookieValue, MAC_ITERATIONS, plaintextForCookie } from "../../src/cookies/crypto";
import { findCookieDb, withCookieDb } from "../../src/cookies/read";
import { scaledMs } from "../runtime";
import { tempDir, writeCookieDb, writeLocalState } from "./login-import-fixture";

const OWNER_KEY = "test-password-not-a-keychain-secret";

function launchWithDefaultFolderCookieKey(userDataDir: string): ReturnType<typeof launchOwnedChrome> {
  return launchOwnedChrome({ userDataDir, headless: true, args: ["--disable-features=KeychainKeyProviderUserDataDirProtection"] });
}

test("Logins says which saved sites need a new import after Chrome 159 drops the sign-ins an older Chrome saved", { timeout: scaledMs(120_000), skip: process.platform !== "darwin" }, async () => {
  const site = createServer((req, res) => {
    if (req.url === "/" && !req.headers.host?.startsWith("guest.") && !req.headers.cookie?.includes("sid=")) return void res.writeHead(302, { location: "/login" }).end();
    res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>site</title><p>Welcome back</p>");
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const { port } = site.address() as AddressInfo;
  const origin = (name: string) => `http://${name}.localhost:${port}`;
  const home = tempDir("bao-chrome-update-");
  const owner = path.join(home, "owner-chrome");
  const profile = path.join(home, "chrome-profile");
  mkdirSync(profile);

  const before = await launchWithDefaultFolderCookieKey(profile);
  try {
    await before.addCookies(["first", "second", "guest"].map((name) => ({ name: "sid", value: "old", url: origin(name), expires: Date.UTC(2100, 0, 1) / 1000 })));
  } finally { await before.close(); }
  const savedPrefixes = () => withCookieDb(findCookieDb(path.join(profile, "Default"))!.file, (db) =>
    db.prepare("SELECT CAST(substr(encrypted_value, 1, 3) AS TEXT) AS prefix FROM cookies").all().map((row) => row.prefix));
  assert.deepEqual(savedPrefixes(), ["v10", "v10", "v10"], "the fixture saves its cookies with the key Chrome used before 159");
  writeFileSync(path.join(home, "login-sites.json"), JSON.stringify({
    sites: ["first", "second", "guest", "no-cookies"].map((name) => ({ origin: origin(name), signedIn: true, lastProbeAt: Date.UTC(2026, 10, 1) })),
  }));

  writeLocalState(owner, [{ directory: "Default", name: "Ada Lovelace", email: "ada@example.com" }]);
  writeCookieDb(path.join(owner, "Default", "Cookies"), 24, [
    { host: "second.localhost", name: "sid", encrypted: encryptCookieValue(plaintextForCookie("second.localhost", "new", true), OWNER_KEY, MAC_ITERATIONS, "v10") },
  ]);
  const signInHeadless = process.env.BAO_SIGNIN_HEADLESS;
  process.env.BAO_SIGNIN_HEADLESS = "1";
  const app = await startApp({ home, chromeUserData: owner, extensionHost: false, loginKeys: { platform: "darwin", secret: OWNER_KEY } });
  const call = async (method: string, route: string, body?: object): Promise<unknown> => {
    const res = await fetch(`http://127.0.0.1:${app.port}${route}`, { method, ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) });
    assert.equal(res.status, 200, await res.clone().text());
    return res.json();
  };
  const shown = async () => {
    const { sites } = await call("GET", "/api/login-sites") as { sites: SavedSite[] };
    const rows = loginsScreen({ ...emptyLogin(), saved: sites }).split('data-saved-origin="').slice(1);
    return Object.fromEntries(rows.map((row): [string, string] => [/^http:\/\/([\w-]+)\./.exec(row)![1]!, /<span class="status \w+">([^<]+)</.exec(row)![1]!]));
  };
  try {
    assert.deepEqual(await shown(), { first: "Live", second: "Live", guest: "Live", "no-cookies": "Live" });

    await call("POST", "/api/login-sites/recheck", { origin: origin("first") });
    assert.deepEqual(savedPrefixes(), [], "Chrome 159 deletes every site's cookies, though Bao opened only the first");
    assert.deepEqual(await shown(), { first: "Needs a new import", second: "Needs a new import", guest: "Needs a new import", "no-cookies": "Live" });

    await call("POST", "/api/login-import", { site: origin("second"), consent: true, profile: "Default" });
    assert.deepEqual(await shown(), { first: "Needs a new import", second: "Live", guest: "Needs a new import", "no-cookies": "Live" });

    await call("POST", "/api/login-sites/recheck", { origin: origin("first") });
    assert.deepEqual(await shown(), { first: "Needs a new import", second: "Live", guest: "Needs a new import", "no-cookies": "Live" });
    await call("POST", "/api/login-sites/recheck", { origin: origin("second") });
    assert.deepEqual(await shown(), { first: "Needs a new import", second: "Live", guest: "Needs a new import", "no-cookies": "Live" });

    await call("POST", "/api/login-sites/recheck", { origin: origin("guest") });
    assert.equal((await shown()).guest, "Needs a new import", "a page that guests see too does not prove a sign-in");
    await call("POST", "/api/login-import/sign-in", { site: origin("guest"), consent: true });
    await call("POST", "/api/login-sites/recheck", { origin: origin("guest") });
    assert.equal((await shown()).guest, "Live", "a Re-check after the owner signed in by hand clears the mark");
    await call("PUT", "/api/login-sites", { origin: origin("first"), probeUrl: `${origin("first")}/login`, signedInText: "Welcome back" });
    await call("POST", "/api/login-sites/recheck", { origin: origin("first") });
    assert.equal((await shown()).first, "Live", "a Re-check that finds the site's own signed-in text clears the mark");
  } finally {
    if (signInHeadless === undefined) delete process.env.BAO_SIGNIN_HEADLESS;
    else process.env.BAO_SIGNIN_HEADLESS = signInHeadless;
    await app.close();
    site.closeAllConnections();
    site.close();
    rmSync(home, { recursive: true, force: true });
  }
});
