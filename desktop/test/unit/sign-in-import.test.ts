import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { isDeepStrictEqual } from "node:util";
import type { BrowserContext } from "playwright";
import * as launch from "../../src/chrome/launch";
import { SignInImport, type ImportRefusal, type PublicImport } from "../../src/login-import/sign-in-import";
import * as siteLogin from "../../src/login-import/site-login";
import { SiteStore } from "../../src/login-import/sites";
import { holds, until } from "../support/wait";

function opened(result: PublicImport | ImportRefusal): PublicImport {
  assert.ok("id" in result, JSON.stringify(result));
  return result;
}

function fixture(t: TestContext) {
  const home = mkdtempSync(path.join(tmpdir(), "bao-sign-in-import-"));
  const chrome = path.join(home, "chrome");
  mkdirSync(path.join(chrome, "Default"), { recursive: true });
  writeFileSync(path.join(chrome, "Local State"), JSON.stringify({ profile: { info_cache: { Default: { name: "Personal" } } } }));
  const previous = process.env.BAO_CHROME_USER_DATA;
  process.env.BAO_CHROME_USER_DATA = chrome;

  t.mock.method(siteLogin, "readChromeSafeStoragePassword", () => "test-password-not-a-keychain-secret");
  const reads: string[] = [];
  let finishRead = () => {};
  const readA = new Promise<void>((resolve) => { finishRead = resolve; });
  t.mock.method(siteLogin, "loadChromeSiteCookies", async ({ domain }: { domain: string }) => {
    reads.push(domain);
    if (domain === "a.example") await readA;
    return {
      cookies: [{ name: "sid", value: `${domain}-token`, domain, hostOnly: true, path: "/", secure: true, httpOnly: true }],
      audit: { domain, count: 1, at: 1, profile: "Default" },
    };
  });
  const written: string[] = [];
  const page = {
    isClosed: () => false,
    context: () => ({
      newCDPSession() {
        return Promise.resolve({
          send(_method: string, params: { cookies: { value: string }[] }) { written.push(params.cookies[0]!.value); return Promise.resolve(); },
          async detach() {},
        });
      },
    }),
  };
  t.mock.method(launch, "launchOwnedChrome", () => Promise.resolve(({ pages: () => [page], close: async () => {} }) as unknown as BrowserContext));

  const sites = new SiteStore(path.join(home, "login-sites.json"));
  const imports = new SignInImport({
    home,
    chromeUserData: chrome,
    baoProfile: path.join(home, "bao-profile"),
    settingsDirectory: () => undefined,
    boundSites: () => [],
    sites,
  });
  t.after(async () => {
    await imports.close();
    if (previous === undefined) delete process.env.BAO_CHROME_USER_DATA;
    else process.env.BAO_CHROME_USER_DATA = previous;
    rmSync(home, { recursive: true, force: true });
  });
  return { imports, sites, reads, written, finishRead: () => finishRead(), audit: path.join(home, "audit", "import-login.jsonl") };
}

async function cancelledMidRead(imports: SignInImport, reads: string[]): Promise<PublicImport> {
  const a = opened(imports.request("a.example", undefined));
  opened(imports.answer(a.id, true, undefined));
  await until("the first read to start", () => reads.length === 1);
  assert.equal(imports.view()?.phase, "running");
  assert.equal(opened(imports.answer(a.id, false, undefined)).phase, "cancelled");
  return a;
}

test("an import cancelled mid-read leaves the newer import that replaced it unchanged", async (t) => {
  const { imports, reads, written, finishRead, audit } = fixture(t);
  t.mock.method(Date, "now", () => 1_800_000_000_000);
  const a = await cancelledMidRead(imports, reads);
  const b = opened(imports.request("b.example", undefined));
  assert.notEqual(b.id, a.id);
  const pendingB = imports.view();
  assert.equal(pendingB?.phase, "confirm");

  finishRead();
  await holds("A's late read leaves B as it was", () => isDeepStrictEqual(imports.view(), pendingB), 50);
  assert.deepEqual(written, [], "a cancelled import writes no cookie");
  assert.equal(existsSync(audit), false, "a cancelled import writes no audit line");
  assert.deepEqual(imports.answer(a.id, true, undefined), { status: 404, error: "no import" }, "A's id does not reach B");

  opened(imports.answer(b.id, true, undefined));
  await until("the import to finish", () => imports.view()?.phase === "done");
  assert.equal(imports.view()?.id, b.id);
  assert.equal(imports.view()?.audit?.domain, "b.example");
  assert.deepEqual(written, ["b.example-token"]);
  assert.deepEqual(readFileSync(audit, "utf8").trim().split("\n").map((line) => (JSON.parse(line) as { domain: string }).domain), ["b.example"]);
});

test("an import the owner accepts while a cancelled one still reads runs once that read ends", async (t) => {
  const { imports, sites, reads, written, finishRead } = fixture(t);
  for (const origin of ["https://b.example", "https://account.b.example"]) sites.markDropped(origin);
  await cancelledMidRead(imports, reads);
  const b = opened(imports.request("b.example", undefined));
  opened(imports.answer(b.id, true, undefined));

  finishRead();
  await until("the import to finish", () => imports.view()?.phase === "done");
  assert.equal(imports.view()?.id, b.id);
  assert.equal(imports.view()?.audit?.domain, "b.example");
  assert.deepEqual(reads, ["a.example", "b.example"]);
  assert.deepEqual(written, ["b.example-token"]);
  assert.deepEqual(sites.list().map(({ origin, needsImport }) => ({ origin, needsImport })), [
    { origin: "https://b.example", needsImport: false },
    { origin: "https://account.b.example", needsImport: true },
  ], "a cookie for b.example alone leaves its subdomain needing a new import");
});
