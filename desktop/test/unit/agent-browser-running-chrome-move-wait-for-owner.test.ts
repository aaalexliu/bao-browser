import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { readDevToolsActivePort } from "../../src/cdp/endpoint";
import { connectCdp } from "../../src/cdp/socket";
import type { RecordedAgentBrowserCommand } from "../../src/engines/agent-browser-record";
import { pidsForDataDir, pinTestBrowser } from "../../src/chrome/launch";
import { Library } from "../../src/v1/store";
import { scaledMs, testTimeScale } from "../runtime";
import { holds } from "../support/wait";
import { replyOf } from "../support/command-reply";
import { NO_WALL, PNG_B64, REFUSED, SIGN_IN_FORM, TIMES_ARTICLE, TIMES_CHECK, baoClosed, harness, navigateBao, savedSteps, waitWhileMoveIsSlow } from "../support/running-chrome-move";

pinTestBrowser();

test("wait_for_owner on a Bao profile moves to the owner's running Chrome before it waits", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/times`], { browser: "bao" }))).results[0]!.exitCode, 0);
  const reply2 = await replyOf(h.proxy.execute("wait_for_owner", ["1000"], { runId: h.proxy.activeRunId }));
  const [moved] = reply2.results;
  assert.equal(moved!.stdout, `✓ The Best Pizza in New York City - The New York Times\n  ${h.site}/times\n`);
  assert.ok(reply2.evidence!.step.summary!.text.startsWith(`Bao's own browser hit a step that needs the owner on 127.0.0.1; continued in your running Chrome (Chrome profile "Default", Owner) over remote debugging. Take a fresh snapshot before acting.`));
  assert.match(reply2.pick[0]!, /^Browser: Running Chrome over remote debugging, fallback after a sign-in wall\./);
  assert.equal((await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }))).results[0]!.stdout, TIMES_ARTICLE);
  assert.ok(await baoClosed(h.baoDir));
  let ended = false;
  const wait = replyOf(h.proxy.execute("wait_for_owner", ["2000"], { runId: h.proxy.activeRunId })).finally(() => { ended = true; });
  const wellInsideTheUnscaledWait = 1500 / testTimeScale();
  await holds("a wait in Running Chrome is a real wait", () => !ended, wellInsideTheUnscaledWait);
  const { results: [waiting] } = await wait;
  const reply = JSON.parse(waiting!.stdout) as { outcome: string; instruction: string };
  assert.equal(reply.outcome, "recording");
  assert.match(reply.instruction, /The wait is over and the run is recording/);
  assert.equal(h.attaches(), 1);
});

test("when the owner's running Chrome does not attach, the wait stays in Bao's window with the fallback calls, and every wait_for_owner tries again", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "refused");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/times`], { browser: "bao" }))).results[0]!.exitCode, 0);
  const reply2 = await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }));
  assert.equal(reply2.results[0]!.stdout, TIMES_CHECK, "the snapshot of Bao's window stands");
  const raised = h.order().findIndex((item) => item === "Target.activateTarget" || item === "Browser.setWindowBounds");
  assert.ok(h.order().indexOf("attach") < raised, "the raise follows the failed open, and does not come first");
  const raises = h.order().filter((item) => item === "Target.activateTarget" || item === "Browser.setWindowBounds").length;
  assert.ok(raises > 0, "a declined move raises once");
  assert.deepEqual(reply2.pick, ['Browser: Bao profile, Chrome profile "Default".', REFUSED]);
  const fallback = `To take it, call agent_browser with {"command":"close","run_id":"${h.proxy.activeRunId}"}, then with {"command":"open","args":["${h.site}/times"],"browser":"current","profile":"Default"}.`;
  const reply3 = await replyOf(h.proxy.execute("wait_for_owner", ["300"], { runId: h.proxy.activeRunId }));
  const [waiting] = reply3.results;
  const reply = JSON.parse(waiting!.stdout) as { outcome: string; instruction: string };
  assert.equal(reply.outcome, "waiting");
  assert.match(reply.instruction, /in this Bao window/);
  assert.ok(reply.instruction.includes(fallback), reply.instruction);
  assert.deepEqual(reply3.pick, ['Browser: Bao profile, Chrome profile "Default".', REFUSED.replace("a sign-in or verification prompt", "a step that needs the owner")]);
  assert.equal(h.attaches(), 2, "the explicit wait tried the owner's running Chrome again");
  assert.equal(h.order().filter((item) => item === "Target.activateTarget" || item === "Browser.setWindowBounds").length, raises, "a second command does not raise again");
  assert.equal(pidsForDataDir(h.baoDir).length > 0, true, "Bao's window stays open for the owner");

  const { results: [halted] } = await replyOf(h.proxy.execute("click", ["@e1"], { runId: h.proxy.activeRunId }));
  assert.equal((JSON.parse(halted!.stdout) as { outcome: string }).outcome, "halted");
  assert.ok((JSON.parse(halted!.stdout) as { instruction: string }).instruction.includes(fallback));
  assert.equal(h.attaches(), 2, "only an explicit wait_for_owner tries again");

  h.allow();
  const reply4 = await replyOf(h.proxy.execute("wait_for_owner", ["300"], { runId: h.proxy.activeRunId }));
  const [moved] = reply4.results;
  assert.equal(moved!.stdout, `✓ The Best Pizza in New York City - The New York Times\n  ${h.site}/times\n`);
  assert.equal(h.attaches(), 3);
  assert.match(reply4.pick[0]!, /^Browser: Running Chrome over remote debugging, fallback after a sign-in wall\./);
  assert.equal((await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }))).results[0]!.stdout, TIMES_ARTICLE);
  assert.ok(await baoClosed(h.baoDir));
});

test("a command that meets a sign-in page between commands does not run; Bao records the open it ran in the owner's Chrome", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  assert.equal((await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }))).results[0]!.stdout, NO_WALL);
  await navigateBao(h.baoDir, "/article", `${h.site}/login`);

  const { results: [result] } = await replyOf(h.proxy.execute("click", ["@e5"], { runId: h.proxy.activeRunId }));
  assert.equal(result!.stdout, `✓ Article\n  ${h.site}/article\n`, "the open in the owner's Chrome, not a click");
  assert.ok(!(await h.calls()).some((call) => call.command === "click"), "the click never ran");
  const step = savedSteps(h.home).at(-1)!;
  assert.deepEqual({ command: step.native.command, args: step.native.args }, { command: "open", args: [`${h.site}/article`] });
  assert.ok(step.summary!.text.startsWith("Bao's own browser hit a sign-in page on 127.0.0.1; continued in your running Chrome"), step.summary!.text);
  assert.doesNotMatch(step.summary!.text, /Clicked/);
  assert.equal(h.raises().length, 0, "the move closes Bao's window without selecting it or cycling the Dock");
  assert.ok(await baoClosed(h.baoDir));
});

test("a press that lands on a sign-in page keeps its own output, and the next command moves", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  const { results: [pressed] } = await replyOf(h.proxy.execute("press", ["Enter"], { runId: h.proxy.activeRunId }));
  assert.equal(pressed!.stdout, "press native output\n", "the press result is the press, not the later open and not a halted reply");
  assert.equal(h.attaches(), 0, "the press only notes the wall");
  assert.equal(h.raises().length, 0, "a wall noted after the press is not raised in that command");
  const pressStep = savedSteps(h.home).at(-1)!;
  assert.equal(pressStep.native.command, "press");
  assert.equal(pressStep.native.results[0]?.stdout, "press native output\n");
  assert.equal(pressStep.summary!.text.includes("running Chrome"), false);
  const { results: [next] } = await replyOf(h.proxy.execute("click", ["@e5"], { runId: h.proxy.activeRunId }));
  assert.equal(next!.stdout, `\u2713 Article\n  ${h.site}/article\n`, "the next command moves; it does not click");
  assert.equal(h.attaches(), 1);
  assert.equal((await h.calls()).some((call) => call.command === "click"), false);
  const steps = savedSteps(h.home);
  assert.equal(steps.at(-2)!.native.command, "press");
  assert.equal(steps.at(-2)!.native.results[0]?.stdout, "press native output\n");
  assert.equal(steps.at(-1)!.native.command, "open");
  assert.ok(await baoClosed(h.baoDir));
});

test("a transient first page read on wait_for_owner still moves a normal page and records the open", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  h.missNextRead();
  const { results: [moved] } = await replyOf(h.proxy.execute("wait_for_owner", ["5000"], { runId: h.proxy.activeRunId }));
  assert.equal(h.metadataMisses(), 1, "the first page-metadata read failed");
  assert.equal(moved!.stdout, `\u2713 Article\n  ${h.site}/article\n`);
  assert.equal(savedSteps(h.home).at(-1)!.native.command, "open", "a recovered move is an open step, not wait_for_owner");
  assert.equal(h.attaches(), 1, "a normal page still tries Running Chrome");
  assert.equal(h.raises().length, 0, "a successful move does not raise Bao");
  assert.ok(await baoClosed(h.baoDir));
});

test("a recovered page still leaves time to see the owner leave after a slow refused move", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "refused");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  h.missNextRead();
  const { results: [ready] } = await waitWhileMoveIsSlow(h, () => navigateBao(h.baoDir, "/article", `${h.site}/account`));
  assert.equal(h.attaches(), 1);
  assert.equal(h.metadataMisses(), 1, "the first page-metadata read failed");
  assert.equal((JSON.parse(ready!.stdout) as { outcome: string }).outcome, "ready", "the refused move still left time to see the owner leave");
  const step = savedSteps(h.home).at(-1)!;
  assert.equal(step.native.command, "wait_for_owner", "a declined recovered move is not recorded as open");
  assert.ok((step.endedAt ?? 0) - step.startedAt >= 750, "the recorded wait includes the time spent watching the page");
});

test("a screenshot that lands on a sign-in page keeps its file after the move", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  const { results: [shot] } = await replyOf(h.proxy.execute("screenshot", [], { runId: h.proxy.activeRunId }));
  assert.match(shot!.stdout, /Screenshot saved to shot\.png/);
  assert.equal(h.attaches(), 0, "the screenshot only notes the wall");
  assert.equal(h.raises().length, 0, "a wall noted after the screenshot is not raised in that command");
  const { results: [next] } = await replyOf(h.proxy.execute("click", ["@e5"], { runId: h.proxy.activeRunId }));
  assert.equal(next!.stdout, `\u2713 Article\n  ${h.site}/article\n`, "the next command moves");
  const run = new Library(h.home).listRuns()[0]!;
  const step = (run.steps as RecordedAgentBrowserCommand[]).find((item) => item.native.command === "screenshot")!;
  assert.equal(step.afterShot, undefined, "an owner wait takes no new page picture");
  assert.equal(step.afterShotError, "Owner input is private; no page screenshot or snapshot was taken.");
  const artifact = step.native.screenshots[0]!;
  assert.deepEqual(await readFile(path.join(h.home, "shots", "runs", run.id, artifact.file)), Buffer.from(PNG_B64, "base64"));
  assert.ok(await baoClosed(h.baoDir));
});

test("an owner who reaches the account page during the raise ends the wait", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "refused");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  const endpoint = await readDevToolsActivePort(path.join(h.baoDir, "DevToolsActivePort"));
  const cdp = await connectCdp(endpoint.port, endpoint.browserPath);
  try {
    const tab = (await cdp.send<{ targetInfos: { targetId: string; type: string; url: string }[] }>("Target.getTargets")).targetInfos
      .find((target) => target.type === "page" && target.url.endsWith("/article"))!;
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId: tab.targetId, flatten: true });
    await cdp.send("Runtime.evaluate", { expression: `document.getElementById('snapshot').textContent = ${JSON.stringify(SIGN_IN_FORM)}`, returnByValue: true }, sessionId);
    await cdp.send("Target.detachFromTarget", { sessionId });
  } finally { cdp.close(); }
  h.duringRaise(() => navigateBao(h.baoDir, "/article", `${h.site}/account`));
  const { results: [shot] } = await replyOf(h.proxy.execute("snapshot", [], { visual: true, runId: h.proxy.activeRunId }));
  assert.equal(shot!.stdout, SIGN_IN_FORM, "the declined in-page move keeps the snapshot stdout");
  assert.ok(h.raises().length > 0, "the declined move still raises once");
  const { results: [done] } = await replyOf(h.proxy.execute("wait_for_owner", ["5000"], { runId: h.proxy.activeRunId }));
  assert.equal((JSON.parse(done!.stdout) as { outcome: string }).outcome, "ready", "the page the owner reached during the raise is not the wall");
});

test("an owner wait does not measure a new heading with a native box read", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "refused");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  assert.equal((await replyOf(h.proxy.execute("snapshot", [], { visual: true, runId: h.proxy.activeRunId }))).results[0]!.stdout, NO_WALL);
  const endpoint = await readDevToolsActivePort(path.join(h.baoDir, "DevToolsActivePort"));
  const cdp = await connectCdp(endpoint.port, endpoint.browserPath);
  try {
    const tab = (await cdp.send<{ targetInfos: { targetId: string; type: string; url: string }[] }>("Target.getTargets")).targetInfos
      .find((target) => target.type === "page" && target.url.endsWith("/article"))!;
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId: tab.targetId, flatten: true });
    await cdp.send("Runtime.evaluate", { expression: `document.getElementById('snapshot').textContent = ${JSON.stringify(SIGN_IN_FORM)}`, returnByValue: true }, sessionId);
    await cdp.send("Target.detachFromTarget", { sessionId });
  } finally { cdp.close(); }
  const before = await h.calls();
  const { results: [shot] } = await replyOf(h.proxy.execute("snapshot", [], { visual: true, runId: h.proxy.activeRunId }));
  assert.equal(shot!.stdout, SIGN_IN_FORM, "the declined in-page move keeps the snapshot stdout");
  assert.equal((await h.calls()).slice(before.length).some((call) => call.command === "get"), false, "an owner wait does not run get box");
  assert.ok(h.raises().length > 0, "the declined move still raises once");
});

test("a command whose move lands on a sign-in page in the owner's Chrome halts there, and the run keeps the move on its step", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/trap`], { browser: "bao" }))).results[0]!.exitCode, 0);
  assert.equal(h.attaches(), 0, "the page has no wall in Bao's own browser");
  await navigateBao(h.baoDir, "/trap", `${h.site}/login`);

  const reply = await replyOf(h.proxy.execute("click", ["@e5"], { runId: h.proxy.activeRunId }));
  const [result] = reply.results;
  assert.equal((JSON.parse(result!.stdout) as { outcome: string }).outcome, "halted");
  assert.equal(h.attaches(), 1);
  assert.ok(!(await h.calls()).some((call) => call.command === "click"), "the click never ran");
  const steps = savedSteps(h.home);
  const step = steps.at(-1)!;
  assert.deepEqual({ command: step.native.command, args: step.native.args }, { command: "open", args: [`${h.site}/trap`] });
  assert.ok(step.summary!.text.startsWith(`Bao's own browser hit a sign-in page on 127.0.0.1; continued in your running Chrome (Chrome profile "Default", Owner) over remote debugging. Take a fresh snapshot before acting. Went to `), step.summary!.text);
  const click = steps.find((item) => item.native.command === "click");
  assert.match(click?.summary?.text ?? "", /Your turn: sign in/, click?.summary?.text);
  assert.ok(!steps[0]!.summary!.text.includes("running Chrome"), "the first open ran in Bao's own browser");
  assert.match(reply.pick[0]!, /^Browser: Running Chrome over remote debugging, fallback after a sign-in wall\./);
  assert.ok(await baoClosed(h.baoDir));
});

test("a slow failed move on wait_for_owner still leaves time to see the owner clear the wall in Bao's window", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "refused");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/times`], { browser: "bao" }))).results[0]!.exitCode, 0);
  assert.equal((await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }))).results[0]!.stdout, TIMES_CHECK);
  assert.equal((JSON.parse((await replyOf(h.proxy.execute("wait_for_owner", ["300"], { runId: h.proxy.activeRunId }))).results[0]!.stdout) as { outcome: string }).outcome, "waiting");
  await navigateBao(h.baoDir, "/times", `${h.site}/article`);
  const { results: [ready] } = await waitWhileMoveIsSlow(h);
  assert.equal((JSON.parse(ready!.stdout) as { outcome: string }).outcome, "ready", "the retry took longer than the timeout, yet Bao still read the page");
  assert.equal(h.attaches(), 3);
});

test("a sign-in the owner finishes during a slow failed move still ends the wait_for_owner that started before it", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "refused");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  assert.equal(h.attaches(), 0);
  const { results: [ready] } = await waitWhileMoveIsSlow(h, () => navigateBao(h.baoDir, "/article", `${h.site}/account`));
  assert.equal((JSON.parse(ready!.stdout) as { outcome: string }).outcome, "ready", "the page changed after the wait began, during the move");
});
