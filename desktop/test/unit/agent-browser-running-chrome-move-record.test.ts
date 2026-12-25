import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { readStepRecord } from "../support/run-files";
import type { RecordedAgentBrowserCommand } from "../../src/engines/agent-browser-record";
import { pinTestBrowser } from "../../src/chrome/launch";
import { Library } from "../../src/v1/store";
import { boundSessions } from "../support/chrome-profiles";
import { scaledMs } from "../runtime";
import { replyOf } from "../support/command-reply";
import { consoleTexts, harness, navigateBao, pageRead, savedSteps } from "../support/running-chrome-move";

pinTestBrowser();

test("an open of a sign-in wall records the running Chrome timeout and still returns the halted fallback", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  await h.failOwnerOpen("navigation timed out");
  const { results: [result] } = await replyOf(h.proxy.execute("open", [`${h.site}/gate`], { browser: "bao" }));
  const reply = JSON.parse(result!.stdout) as { outcome: string; instruction: string };
  assert.equal(result!.exitCode, 0);
  assert.equal(reply.outcome, "halted");
  assert.match(reply.instruction, /owner's running Chrome/);
  await h.proxy.close();
  const run = new Library(h.home).listRuns()[0]!;
  const open = (run.steps as RecordedAgentBrowserCommand[])[0]!;
  assert.equal(open.id, "command-1");
  assert.equal(open.native.command, "open");
  assert.equal(open.status, "failed");
  assert.match(open.reason ?? "", /navigation timed out/);
  assert.match((await readStepRecord(h.home, run.id, open.id)).error ?? "", /navigation timed out/);
  assert.notEqual(run.status, "passed");
});

test("a later open of a bound site records the running Chrome timeout and still returns Bao's open", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  boundSessions(path.join(h.sourceRoot, "Default"), ["http://127.0.0.1 3f9a"]);
  await h.failOwnerOpen("navigation timed out");
  const { results: [opened, tabs] } = await replyOf(h.proxy.execute("open", [`${h.site}/plain`], { runId: h.proxy.activeRunId }));
  assert.equal(opened!.exitCode, 0);
  assert.equal(tabs!.exitCode, 0);
  await h.proxy.close();
  const run = new Library(h.home).listRuns()[0]!;
  const opens = (run.steps as RecordedAgentBrowserCommand[]).filter((step) => step.native.command === "open");
  assert.equal(opens.length, 2);
  assert.equal(opens[1]!.status, "failed");
  assert.equal(opens[1]!.native.args[0], `${h.site}/plain`);
  assert.match(opens[1]!.reason ?? "", /navigation timed out/);
  assert.match((await readStepRecord(h.home, run.id, opens[1]!.id)).error ?? "", /navigation timed out/);
  assert.notEqual(run.status, "passed");
});

test("a pending open still records the running Chrome timeout when move cleanup throws", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  await h.failOwnerOpen("navigation timed out");
  await h.breakOwnerDaemonPid();
  await assert.rejects(replyOf(h.proxy.execute("open", [`${h.site}/gate`], { browser: "bao" })), /EISDIR/);
  await h.proxy.close();
  const run = new Library(h.home).listRuns()[0]!;
  const open = (run.steps as RecordedAgentBrowserCommand[]).find((step) => step.id === "command-1")!;
  assert.equal(open.native.command, "open");
  assert.equal(open.status, "failed");
  assert.match(open.reason ?? "", /EISDIR/);
  assert.ok(open.native.results.some((result) => /navigation timed out/.test(result.stderr)));
  assert.match((await readStepRecord(h.home, run.id, open.id)).error ?? "", /EISDIR/);
  assert.notEqual(run.status, "passed");
});

test("a route move whose native open times out leaves a failed open and the run is not passed", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  await navigateBao(h.baoDir, "/article", `${h.site}/login`);
  await h.failOwnerOpen("navigation timed out");
  const { results: [result] } = await replyOf(h.proxy.execute("click", ["@e5"], { runId: h.proxy.activeRunId }));
  const reply = JSON.parse(result!.stdout) as { outcome: string; instruction: string };
  assert.equal(reply.outcome, "halted", "the agent still sees the move fallback, not the native timeout");
  assert.match(reply.instruction, /owner's running Chrome/);
  await h.proxy.close();
  const run = new Library(h.home).listRuns()[0]!;
  const open = (run.steps as RecordedAgentBrowserCommand[]).find((step) => step.status === "failed" && step.native.command === "open");
  assert.equal(open?.status, "failed");
  assert.match(open?.reason ?? "", /navigation timed out/);
  assert.match((await readStepRecord(h.home, run.id, open.id)).error ?? "", /navigation timed out/);
  assert.notEqual(run.status, "passed");
});

test("an open whose tab list fails after a route move stays failed, and the run is not passed", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  await h.failTabList();
  const { results: [opened, tabs] } = await replyOf(h.proxy.execute("open", [`${h.site}/gate`], { browser: "bao" }));
  assert.equal(opened!.exitCode, 0);
  assert.equal(tabs!.exitCode, 1);
  const runId = h.proxy.activeRunId!;
  await h.proxy.close();
  const run = new Library(h.home).readRun(runId);
  const open = (run.steps as RecordedAgentBrowserCommand[])[0]!;
  assert.equal(open.status, "failed");
  assert.deepEqual(open.native.results.map((result) => result.exitCode), [0, 1]);
  assert.ok(open.summary!.text.startsWith("Bao's own browser hit a sign-in page on 127.0.0.1; continued in your running Chrome"), open.summary!.text);
  assert.notEqual(open.afterShotError, "Page screenshot unavailable: page closed.");
  assert.equal((await readStepRecord(h.home, run.id, open.id)).status, "failed");
  assert.notEqual(run.status, "passed");
});

test("a route open whose page read fails after the move still ends in the record", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  await navigateBao(h.baoDir, "/article", `${h.site}/login`);
  h.missNextOwnerRead();
  const runId = h.proxy.activeRunId!;
  await assert.rejects(replyOf(h.proxy.execute("click", ["@e5"], { runId })));
  await h.proxy.close();
  const run = new Library(h.home).readRun(runId);
  const route = (run.steps as RecordedAgentBrowserCommand[]).filter((step) => step.native.command === "open").at(-1)!;
  assert.notEqual(route.id, "command-1");
  assert.equal(route.status, "failed");
  const record = await readStepRecord(h.home, run.id, route.id);
  assert.equal(record.status, "failed");
  assert.ok(record.endedAt);
  assert.notEqual(run.status, "passed");
});

test("a route open whose cleanup fails after a failed move still ends failed in the record", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  await navigateBao(h.baoDir, "/article", `${h.site}/login`);
  await h.failOwnerOpen("navigation timed out");
  await h.breakOwnerDaemonPid();
  const runId = h.proxy.activeRunId!;
  await assert.rejects(replyOf(h.proxy.execute("click", ["@e5"], { runId })), /EISDIR/);
  await h.proxy.close();
  const run = new Library(h.home).readRun(runId);
  const route = (run.steps as RecordedAgentBrowserCommand[]).filter((step) => step.native.command === "open").at(-1)!;
  assert.notEqual(route.id, "command-1");
  assert.equal(route.status, "failed");
  assert.match(route.reason ?? "", /navigation timed out/);
  assert.match((await readStepRecord(h.home, run.id, route.id)).error ?? "", /navigation timed out/);
  assert.notEqual(run.status, "passed");
});

test("a route open made during a move keeps its own console, page state and picture", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  await navigateBao(h.baoDir, "/article", `${h.site}/login`);
  const runId = h.proxy.activeRunId!;
  assert.equal((await replyOf(h.proxy.execute("click", ["@e5"], { runId }))).results[0]!.exitCode, 0);
  assert.equal((await replyOf(h.proxy.execute("snapshot", [], { runId }))).results[0]!.exitCode, 0);
  const steps = savedSteps(h.home);
  const route = steps.filter((step) => step.native.command === "open").at(-1)!;
  assert.notEqual(route.id, "command-1");
  const record = await readStepRecord(h.home, runId, route.id);
  assert.equal(record.status, "passed");
  assert.deepEqual(consoleTexts(record), [`opened ${h.site}/article on ${h.endpoint.port}`]);
  assert.equal((await pageRead(h.home, runId, record, "before")).url, "about:blank");
  assert.equal((await pageRead(h.home, runId, record, "after")).url, `${h.site}/article`);
  assert.ok(route.afterShot, route.afterShotError);
  for (const step of steps.filter((item) => item.id !== route.id)) {
    const texts = consoleTexts(await readStepRecord(h.home, runId, step.id));
    assert.ok(!texts.some((text) => text.endsWith(` on ${h.endpoint.port}`)), `${step.id} ${step.native.command}: ${texts.join(" | ")}`);
  }
});

test("a route open made during a move waits only for the open, not for its before read", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  await navigateBao(h.baoDir, "/article", `${h.site}/login`);
  const opens = () => savedSteps(h.home).filter((step) => step.native.command === "open").length;
  let opensDuringRead: number | undefined;
  h.duringNextOwnerPageRead(() => { opensDuringRead = opens(); });
  const runId = h.proxy.activeRunId!;
  assert.equal((await replyOf(h.proxy.execute("click", ["@e5"], { runId }))).results[0]!.exitCode, 0);
  const route = savedSteps(h.home).filter((step) => step.native.command === "open").at(-1)!;
  assert.notEqual(route.id, "command-1");
  const record = await readStepRecord(h.home, runId, route.id);
  const before = record.page?.before;
  assert.ok(before && "file" in before, JSON.stringify(before));
  assert.equal(opensDuringRead, 1, "the route open's clock starts only after its before read");
  assert.equal(opens(), 2);
  assert.equal(record.waits.length, 1);
});

test("a failed route open during a move keeps its error, the destination's console and its page state", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  await navigateBao(h.baoDir, "/article", `${h.site}/login`);
  await h.failOwnerOpen("navigation timed out");
  const runId = h.proxy.activeRunId!;
  const { results: [result] } = await replyOf(h.proxy.execute("click", ["@e5"], { runId }));
  assert.equal((JSON.parse(result!.stdout) as { outcome: string }).outcome, "halted");
  await h.proxy.close();
  const route = savedSteps(h.home).filter((step) => step.native.command === "open").at(-1)!;
  assert.notEqual(route.id, "command-1");
  const record = await readStepRecord(h.home, runId, route.id);
  assert.equal(record.status, "failed");
  assert.match(record.error ?? "", /navigation timed out/);
  assert.deepEqual(consoleTexts(record), [`open failed on ${h.endpoint.port}`]);
  assert.equal((await pageRead(h.home, runId, record, "before")).url, "about:blank");
  assert.equal((await pageRead(h.home, runId, record, "after")).url, "about:blank");
});

test("a wait retry keeps the wait and records a passed route open", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  h.missNextRead();
  const why = "Wait for the sign-in to clear.";
  const { results: [moved] } = await replyOf(h.proxy.execute("wait_for_owner", ["5000"], { runId: h.proxy.activeRunId, why }));
  assert.equal(moved!.stdout, `\u2713 Article\n  ${h.site}/article\n`);
  const run = new Library(h.home).listRuns()[0]!;
  const steps = run.steps as RecordedAgentBrowserCommand[];
  const wait = steps.find((step) => step.native.command === "wait_for_owner");
  const route = steps.filter((step) => step.native.command === "open").at(-1)!;
  assert.equal(wait?.why, why);
  assert.notEqual(route.id, wait?.id);
  assert.equal(route.status, "passed");
  assert.equal((await readStepRecord(h.home, run.id, wait.id)).why, why);
  assert.equal((await readStepRecord(h.home, run.id, route.id)).status, "passed");
  assert.ok(route.afterShot, route.afterShotError);
});

test("a snapshot route move that times out keeps the snapshot and a failed open", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/account`], { browser: "bao" }))).results[0]!.exitCode, 0);
  await h.failOwnerOpen("navigation timed out");
  const { results: [shot] } = await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }));
  assert.equal(shot!.exitCode, 0);
  const snapshot = savedSteps(h.home).find((step) => step.native.command === "snapshot");
  assert.equal(snapshot?.native.command, "snapshot");
  await h.proxy.close();
  const run = new Library(h.home).listRuns()[0]!;
  const open = (run.steps as RecordedAgentBrowserCommand[]).find((step) => step.status === "failed" && step.native.command === "open");
  assert.match(open?.reason ?? "", /navigation timed out/);
  assert.equal((await readStepRecord(h.home, run.id, snapshot.id)).command, "snapshot");
  assert.match((await readStepRecord(h.home, run.id, open!.id)).error ?? "", /navigation timed out/);
  assert.notEqual(run.status, "passed");
});

test("a route move that keeps an open keeps the agent's why", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  const why = "Fetch the statement.";
  await replyOf(h.proxy.execute("open", [`${h.site}/gate`], { browser: "bao", why }));
  const run = new Library(h.home).listRuns()[0]!;
  const step = (run.steps as RecordedAgentBrowserCommand[])[0]!;
  assert.equal(step.native.command, "open");
  assert.equal(step.why, why);
  assert.equal((await readStepRecord(h.home, run.id, step.id)).why, why);
});
