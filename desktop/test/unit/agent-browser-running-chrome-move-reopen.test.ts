import assert from "node:assert/strict";
import test from "node:test";
import { pinTestBrowser } from "../../src/chrome/launch";
import { scaledMs } from "../runtime";
import { replyOf } from "../support/command-reply";
import { NO_WALL, baoClosed, harness, navigateBao, savedSteps } from "../support/running-chrome-move";

pinTestBrowser();

test("a URL wall reopens the page before the wall, not the latest open, and the line names the wall's host", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  await navigateBao(h.baoDir, "/article", `${h.site}/restaurant`);
  assert.equal((await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }))).results[0]!.stdout, NO_WALL);
  const wall = `http://localhost:${new URL(h.site).port}/login`;
  await navigateBao(h.baoDir, "/restaurant", wall);

  const { results: [result] } = await replyOf(h.proxy.execute("click", ["@e5"], { runId: h.proxy.activeRunId }));
  assert.equal(result!.stdout, `\u2713 Article\n  ${h.site}/restaurant\n`, "Running Chrome opens the restaurant page, not the latest open and not the sign-in URL");
  const step = savedSteps(h.home).at(-1)!;
  assert.deepEqual(step.native.args, [`${h.site}/restaurant`]);
  assert.ok(step.summary!.text.startsWith("Bao's own browser hit a sign-in page on localhost; continued in your running Chrome"), step.summary!.text);
  const sentence = step.summary!.text.slice(0, step.summary!.text.indexOf("Take a fresh snapshot"));
  assert.ok(!sentence.includes("127.0.0.1"), step.summary!.text);
  assert.ok(await baoClosed(h.baoDir));
});

test("a later wait on a dialog an earlier wait_for_owner started does not call it a sign-in page", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "refused");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/times`], { browser: "bao" }))).results[0]!.exitCode, 0);
  assert.equal((JSON.parse((await replyOf(h.proxy.execute("wait_for_owner", ["300"], { runId: h.proxy.activeRunId }))).results[0]!.stdout) as { outcome: string }).outcome, "waiting");
  h.allow();
  const { results: [moved] } = await replyOf(h.proxy.execute("wait_for_owner", ["300"], { runId: h.proxy.activeRunId }));
  assert.equal(moved!.stdout, `\u2713 The Best Pizza in New York City - The New York Times\n  ${h.site}/times\n`);
  const step = savedSteps(h.home).at(-1)!;
  assert.ok(step.summary!.text.startsWith("Bao's own browser hit a step that needs the owner on 127.0.0.1; continued in your running Chrome"), step.summary!.text);
  assert.ok(!step.summary!.text.includes("a sign-in page"), step.summary!.text);
  assert.ok(!step.summary!.text.includes("a sign-in or verification prompt"), step.summary!.text);
  assert.ok(await baoClosed(h.baoDir));
});

test("a title-only human check reopens its own URL", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  await navigateBao(h.baoDir, "/article", `${h.site}/restaurant`);
  assert.equal((await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }))).results[0]!.stdout, NO_WALL);
  const moment = `http://localhost:${new URL(h.site).port}/moment`;
  await navigateBao(h.baoDir, "/restaurant", moment);
  const { results: [check] } = await replyOf(h.proxy.execute("click", ["@e5"], { runId: h.proxy.activeRunId }));
  const checkReply = JSON.parse(check!.stdout) as { outcome: string; instruction: string };
  assert.equal(checkReply.outcome, "halted", "the check page is still a wall in Running Chrome, so the owner clears it there");
  assert.match(checkReply.instruction, /clear the check on localhost/);
  const checkStep = savedSteps(h.home).at(-1)!;
  assert.deepEqual(checkStep.native.args, [moment], "Running Chrome opens the check page, not the restaurant page");
  assert.ok(checkStep.summary!.text.startsWith("Bao's own browser hit a human check on localhost"), checkStep.summary!.text);
  assert.ok(await baoClosed(h.baoDir));
});

test("a sign-in title on the same host reopens its own URL", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  await navigateBao(h.baoDir, "/article", `${h.site}/restaurant`);
  assert.equal((await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }))).results[0]!.stdout, NO_WALL);
  const story = `${h.site}/story`;
  await navigateBao(h.baoDir, "/restaurant", story);
  const { results: [titleMove] } = await replyOf(h.proxy.execute("click", ["@e5"], { runId: h.proxy.activeRunId }));
  const titleReply = JSON.parse(titleMove!.stdout) as { outcome: string; instruction: string };
  assert.equal(titleReply.outcome, "halted", "a Sign in title is still a wall on that URL");
  assert.match(titleReply.instruction, /sign in to 127\.0\.0\.1/);
  const titleStep = savedSteps(h.home).at(-1)!;
  assert.deepEqual(titleStep.native.args, [story], "Running Chrome opens that URL, not the page before it");
  assert.ok(titleStep.summary!.text.startsWith("Bao's own browser hit a sign-in page on 127.0.0.1"), titleStep.summary!.text);
  assert.ok(await baoClosed(h.baoDir));
});

test("an open that lands on a same-host sign-in title reopens that open, not the page before it", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  const story = `http://localhost:${new URL(h.site).port}/story`;
  const { results: [opened] } = await replyOf(h.proxy.execute("open", [story], { runId: h.proxy.activeRunId }));
  const reply = JSON.parse(opened!.stdout) as { outcome: string; instruction: string };
  assert.equal(reply.outcome, "halted", "the sign-in title is still a wall on the page the open asked for");
  assert.match(reply.instruction, /sign in to localhost/);
  const step = savedSteps(h.home).at(-1)!;
  assert.deepEqual(step.native.args, [story], "Running Chrome opens the page this open asked for, not the earlier site");
  assert.ok(step.summary!.text.startsWith("Bao's own browser hit a sign-in page on localhost"), step.summary!.text);
  assert.ok(await baoClosed(h.baoDir));
});

test("a sign-in title on another host reopens the page the agent was on", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  await navigateBao(h.baoDir, "/article", `${h.site}/restaurant`);
  assert.equal((await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }))).results[0]!.stdout, NO_WALL);
  const authorize = `http://localhost:${new URL(h.site).port}/authorize`;
  await navigateBao(h.baoDir, "/restaurant", authorize);
  const { results: [moved] } = await replyOf(h.proxy.execute("click", ["@e5"], { runId: h.proxy.activeRunId }));
  assert.equal(moved!.stdout, `✓ Article
  ${h.site}/restaurant
`, "not the authorize URL");
  const step = savedSteps(h.home).at(-1)!;
  assert.deepEqual(step.native.args, [`${h.site}/restaurant`], "Running Chrome opens the page the agent was on");
  assert.ok(!JSON.stringify(step.native.args).includes("localhost"), JSON.stringify(step.native.args));
  assert.ok(step.summary!.text.startsWith("Bao's own browser hit a sign-in page on localhost"), step.summary!.text);
  assert.ok(await baoClosed(h.baoDir));
});

test("wait_for_owner that reads a fresh sign-in URL reopens the page before it, not the sign-in URL", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  await navigateBao(h.baoDir, "/article", `${h.site}/restaurant`);
  assert.equal((await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }))).results[0]!.stdout, NO_WALL);
  const login = `http://localhost:${new URL(h.site).port}/login`;
  await navigateBao(h.baoDir, "/restaurant", login);
  const { results: [moved] } = await replyOf(h.proxy.execute("wait_for_owner", ["1000"], { runId: h.proxy.activeRunId }));
  assert.equal(moved!.stdout, `\u2713 Article\n  ${h.site}/restaurant\n`, "not the sign-in URL");
  const text = savedSteps(h.home).at(-1)!.summary!.text;
  assert.ok(text.startsWith("Bao's own browser hit a sign-in page on localhost"), text);
  assert.ok(!text.includes("a step that needs the owner"), text);
  assert.ok(await baoClosed(h.baoDir));
});

test("a blank page does not become the page Running Chrome opens", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  await navigateBao(h.baoDir, "/article", "about:blank");
  assert.equal((await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }))).results[0]!.exitCode, 0);
  await navigateBao(h.baoDir, "about:blank", `${h.site}/login`);
  const { results: [result] } = await replyOf(h.proxy.execute("click", ["@e5"], { runId: h.proxy.activeRunId }));
  assert.equal(result!.stdout, `\u2713 Article\n  ${h.site}/article\n`, "the page before the blank popup, not about:blank and not the sign-in URL");
  assert.ok(!result!.stdout.includes("about:blank"));
  assert.ok(await baoClosed(h.baoDir));
});
