import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pageWall } from "../../src/cdp-live/page-wall";
import { AgentBrowserRun } from "../../src/engines/agent-browser-record";
import { pinTestBrowser } from "../../src/chrome/launch";
import { Library, type BrowserPick } from "../../src/v1/store";
import { boundSessions } from "../support/chrome-profiles";
import { scaledMs } from "../runtime";
import { until } from "../support/wait";
import { replyOf } from "../support/command-reply";
import { ACCOUNT, MOVED, NO_WALL, OWNER_CHROME, SIGN_IN_FORM, TIMES_ARTICLE, TIMES_CHECK, baoClosed, harness, savedRoutes, savedSteps } from "../support/running-chrome-move";

pinTestBrowser();

test("an in-page wall is a sign-in dialog or main heading beside a password field, a code field, or a send-a-code control", () => {
  assert.equal(pageWall(TIMES_CHECK), true, "the Times account check");
  assert.equal(pageWall(SIGN_IN_FORM), true, "a plain sign-in form");
  assert.equal(pageWall(`- dialog "Verify it's you"\n  - StaticText "Enter the verification code we sent"\n  - textbox "Enter code" [ref=e1]\n`), true, "a code field in a dialog");
  for (const snapshot of [TIMES_ARTICLE, ACCOUNT, NO_WALL, "",
    `- dialog "Newsletter"\n  - StaticText "Sign up for our newsletter"\n  - textbox "Email" [ref=e1]\n`,
    `- dialog "Sign in"\n  - button "Continue with Google" [ref=e1]\n- textbox "Password" [ref=e2]\n`,
  ]) assert.equal(pageWall(snapshot), false, snapshot);
});

test("a run keeps every route it used, with the step that route started at", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-routes-"));
  const profile = { root: "/chrome", directory: "Default", name: "Alex", email: "", why: "named by the agent" as const };
  const bao: BrowserPick = { route: "bao", why: "named by the agent", chrome: "fixture", userDataDir: "/bao", profile };
  const current: BrowserPick = { route: "current", why: "fallback after a sign-in wall", chrome: "fixture", userDataDir: "/chrome", profile: { ...profile, why: "the only profile" } };
  try {
    const recording = new AgentBrowserRun(home);
    recording.pickBrowser(bao);
    const open = recording.begin("open", ["https://example.test"]);
    open.status = "passed";
    recording.pickBrowser(current);
    const run = new Library(home).readRun(recording.id);
    assert.equal(run.browser && run.browser.route !== "extension" ? run.browser.userDataDir : undefined, "/chrome");
    assert.deepEqual(savedRoutes(home), [
      { fromStep: 1, route: "bao", why: "named by the agent", userDataDir: "/bao", profile: "Default" },
      { fromStep: 2, route: "current", why: "fallback after a sign-in wall", userDataDir: "/chrome", profile: "Default" },
    ]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

for (const { wall, page, before, after } of [
  { wall: "the Times account check", page: "/times", before: /Email me a one-time code/, after: TIMES_ARTICLE },
  { wall: "a plain sign-in form", page: "/account", before: /textbox "Password"/, after: ACCOUNT },
]) test(`a Bao profile whose snapshot shows ${wall} continues in the owner's running Chrome on the same profile`, { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  const reply = await replyOf(h.proxy.execute("open", [`${h.site}${page}`], { browser: "bao" }));
  const [opened] = reply.results;
  assert.equal(opened!.exitCode, 0, opened!.stderr);
  assert.match(reply.pick[0]!, /^Browser: Bao profile, named by the agent\./);
  assert.equal(h.attaches(), 0, "an open whose URL and title look normal stays in Bao's profile");
  const baoPort = (await h.calls()).find((call) => call.command === "open")!.port;

  const reply2 = await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }));
  const [snapshot] = reply2.results;
  assert.equal(snapshot!.stdout, after, `the snapshot is the owner's Chrome tab, past the wall: ${reply2.pick.join(" | ")}`);
  assert.equal(h.raises().length, 0, "a successful move does not select or Dock-raise Bao's window");
  assert.doesNotMatch(snapshot!.stdout, before);
  assert.ok(reply2.evidence!.step.summary!.text.startsWith(`${MOVED} Read the page`), reply2.evidence!.step.summary!.text);
  assert.ok(savedSteps(h.home).at(-1)!.summary!.text.startsWith(MOVED), "the run keeps the move on the step where it happened");
  assert.ok(!savedSteps(h.home)[0]!.summary!.text.includes("running Chrome"), "the open before it ran in Bao's own browser");
  assert.deepEqual(reply2.pick, [
    `Browser: Running Chrome over remote debugging, fallback after a sign-in wall. Chrome app: /Applications/Google Chrome.app/Contents/MacOS/Google Chrome. User data: ${h.sourceRoot}. `
      + `Profile: "Default" (Owner) in ${h.sourceRoot}, the only profile. Bao's task tab opened in a background window.`,
  ]);
  await assert.rejects(replyOf(h.proxy.execute("open", [`${h.site}${page}`], { browser: "bao", runId: h.proxy.activeRunId })), /close the current session before choosing a different browser/);
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}${page}`], { browser: "current", runId: h.proxy.activeRunId }))).results[0]!.exitCode, 0);
  assert.equal(h.attaches(), 1);
  assert.ok(await baoClosed(h.baoDir), "Bao closes its own window");

  const reply3 = await replyOf(h.proxy.execute("click", ["@e2"], { runId: h.proxy.activeRunId }));
  const [clicked] = reply3.results;
  assert.equal(clicked!.stdout, "click native output\n");
  assert.deepEqual(reply3.pick, ['Browser: Running Chrome over remote debugging, Chrome profile "Default".']);
  const calls = await h.calls();
  const moved = calls.findIndex((call) => call.port !== baoPort);
  assert.ok(moved > 0);
  assert.deepEqual(calls.slice(moved).map((call) => call.port), calls.slice(moved).map(() => String(h.endpoint.port)), "every later command acts in the owner's Chrome");
  const pageCalls = calls.slice(moved).filter((call) => call.command !== "network");
  assert.equal(pageCalls[0]?.command, "open", "Bao opens the page in its task tab first");
  assert.ok(pageCalls.slice(1).every((call) => call.url === `${h.site}${page}`), "on the same page, in Bao's task tab");

  const runs = new Library(h.home).listRuns();
  assert.equal(runs.length, 1, "the session and its run continue");
  assert.equal(runs[0]!.status, "recording");
  assert.deepEqual(runs[0]!.browser && { route: runs[0]!.browser.route, why: runs[0]!.browser.why }, { route: "current", why: "fallback after a sign-in wall" });
  assert.deepEqual(savedRoutes(h.home), [
    { fromStep: 1, route: "bao", why: "named by the agent", userDataDir: h.baoDir, profile: "Default" },
    { fromStep: 3, route: "current", why: "fallback after a sign-in wall", userDataDir: h.sourceRoot, profile: "Default" },
  ]);

  assert.ok((await h.proxy.finishTask({ outcome: "passed", reason: "fixture" }, h.proxy.activeRunId)).runId);
  const left = await until("Bao's task tab to close", async () => {
    const open = (await h.pages()).map((target) => target.targetId).sort();
    return open.length === h.ownerTabs.length ? open : undefined;
  }, 3000);
  assert.deepEqual(left, h.ownerTabs, "only Bao's task tab closes; the owner's tabs stay");
});

test("an open that lands on a sign-in URL in a Bao profile continues in the owner's running Chrome", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  const reply = await replyOf(h.proxy.execute("open", [`${h.site}/gate`], { browser: "bao" }));
  const [opened, tabs] = reply.results;
  assert.equal(opened!.stdout, `✓ Article\n  ${h.site}/gate\n`, "the requested page, opened in the owner's Chrome");
  assert.equal(tabs!.stdout, "→ [t1] (Bao task tab) Article\n");
  assert.ok(savedSteps(h.home)[0]!.summary!.text.startsWith(`Bao's own browser hit a sign-in page on 127.0.0.1; continued in your running Chrome (Chrome profile "Default", Owner) over remote debugging. Take a fresh snapshot before acting. Went to `));
  assert.equal(h.raises().length, 0, "a successful move does not select or Dock-raise Bao's window");
  assert.match(reply.pick[0]!, /^Browser: Running Chrome over remote debugging, fallback after a sign-in wall\./);
  assert.equal(new Library(h.home).listRuns()[0]!.status, "recording", "the owner wait in Bao's window ended with the move");
  assert.deepEqual(savedRoutes(h.home), [
    { fromStep: 1, route: "bao", why: "named by the agent", userDataDir: h.baoDir, profile: "Default" },
    { fromStep: 1, route: "current", why: "fallback after a sign-in wall", userDataDir: h.sourceRoot, profile: "Default" },
  ]);
  assert.ok(await baoClosed(h.baoDir));
});

test("a page with no wall stays in Bao's profile", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  const reply = await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }));
  assert.equal(reply.results[0]!.stdout, NO_WALL);
  assert.deepEqual(reply.pick, ['Browser: Bao profile, Chrome profile "Default".']);
  assert.equal(h.attaches(), 0);
  assert.deepEqual((await h.pages()).map((target) => target.targetId).sort(), h.ownerTabs, "Bao opened nothing in the owner's Chrome");
});

test("an open that names no browser runs in the owner's running Chrome, and Bao starts no Chrome of its own", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  const reply = await replyOf(h.proxy.execute("open", [`${h.site}/article`]));
  const [opened] = reply.results;
  assert.equal(opened!.stdout, `✓ Article\n  ${h.site}/article\n`);
  assert.deepEqual(reply.pick, [`Browser: Running Chrome over remote debugging, the default. Chrome app: ${OWNER_CHROME}. User data: ${h.sourceRoot}. `
    + `Profile: "Default" (Owner) in ${h.sourceRoot}, the only profile. Bao's task tab opened in a background window.`]);
  assert.deepEqual(h.launched(), [], "no Bao profile and no sign-in import");
});

test("when running Chrome cannot be used, a named Bao profile on a bound site says why on its own line", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "refused");
  const why = "Bao could not use your running Chrome: Chrome is not open. Open Google Chrome, then try again.";
  const reply = await replyOf(h.proxy.execute("open", ["https://www.nytimes.com/"], { browser: "bao" }));
  assert.equal(reply.results[0]!.exitCode, 0);
  assert.match(reply.pick[0]!, /^Browser: Bao profile, fallback when running Chrome could not be used\./);
  assert.equal(reply.pick[1], why);
  const saved = new Library(h.home).listRuns()[0]!.browser;
  assert.equal(saved && "unread" in saved ? saved.unread : undefined, undefined);
  assert.deepEqual(h.launched(), ["bao"]);
});

test("when running Chrome cannot be used, a named copy on a bound site says why on its own line", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "refused");
  const reply = await replyOf(h.proxy.execute("open", ["https://www.nytimes.com/"], { browser: "copy" }));
  assert.equal(reply.results[0]!.exitCode, 0);
  assert.match(reply.pick[0]!, /^Browser: Chrome copy, fallback when running Chrome could not be used\./);
  assert.equal(reply.pick[1], "Bao could not use your running Chrome: Chrome is not open. Open Google Chrome, then try again.");
});

test("when running Chrome cannot be used, an open that names no browser runs in Bao's profile without a sign-in import and says why in one line", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "refused");
  const reply = await replyOf(h.proxy.execute("open", [`${h.site}/article`]));
  assert.equal(reply.results[0]!.exitCode, 0);
  assert.equal(reply.pick.length, 1, reply.pick.join(" | "));
  assert.match(reply.pick[0]!, /^Browser: Bao profile, fallback when running Chrome could not be used\. Chrome app: .+\. User data: .+agent-browser-profile\. /);
  assert.ok(reply.pick[0]!.endsWith("Bao imports no sign-ins: Bao could not use your running Chrome: Chrome is not open. Open Google Chrome, then try again."), reply.pick[0]);
  assert.deepEqual(h.launched(), ["bao"], "Bao's own profile, and no import Chrome");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/times`], { runId: h.proxy.activeRunId }))).results[0]!.exitCode, 0);
  assert.deepEqual(h.launched(), ["bao"], "a later open imports nothing either");
});

for (const url of ["https://www.google.com/maps/@40.73,-73.99,14z", "https://www.nytimes.com/2026/11/09/dining/best-pizza.html"]) {
  test(`browser=bao on ${new URL(url).hostname} opens in the owner's running Chrome and imports nothing`, { timeout: scaledMs(60_000) }, async (t) => {
    const h = await harness(t, "works");
    const reply = await replyOf(h.proxy.execute("open", [url], { browser: "bao" }));
    assert.match(reply.pick[0]!, /^Browser: Running Chrome over remote debugging, this site ties its sign-in to your Chrome\. .+ Profile: "Default" \(Owner\)/);
    assert.equal(h.attaches(), 1);
    assert.deepEqual(h.launched(), [], "no Bao profile and no sign-in import");
    assert.equal(new Library(h.home).listRuns()[0]!.browser?.why, "this site ties its sign-in to your Chrome");
  });
}

test("a site in the Chrome profile's device-bound session table opens in running Chrome, even on browser=copy", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  boundSessions(path.join(h.sourceRoot, "Default"), ["http://127.0.0.1 3f9a"]);
  const reply = await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "copy" }));
  assert.equal(reply.results[0]!.stdout, `✓ Article\n  ${h.site}/article\n`);
  assert.match(reply.pick[0]!, /^Browser: Running Chrome over remote debugging, this site ties its sign-in to your Chrome\./);
  assert.deepEqual(h.launched(), []);
});

test("a later open of a site that ties its sign-in to Chrome moves the Bao-profile session there before any import", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  const reply = await replyOf(h.proxy.execute("open", ["https://www.nytimes.com/"], { runId: h.proxy.activeRunId }));
  const line = `Bao did not open www.nytimes.com in its own browser because this site ties its sign-in to your Chrome; continued in your running Chrome (Chrome profile "Default", Owner) over remote debugging. Take a fresh snapshot before acting.`;
  assert.ok(savedSteps(h.home).at(-1)!.summary!.text.startsWith(line), savedSteps(h.home).at(-1)!.summary!.text);
  assert.match(reply.pick[0]!, /^Browser: Running Chrome over remote debugging, this site ties its sign-in to your Chrome\./);
  assert.ok(!(new Library(h.home).listRuns()[0]!.signInImports ?? []).some((report) => report.origin.includes("nytimes")), "no import for the Times");
  assert.deepEqual(h.launched(), ["bao"], "no import Chrome");
  assert.ok(await baoClosed(h.baoDir));
});
