import assert from "node:assert/strict";
import test from "node:test";
import { attentionCount, commandItems, consolePane, htmlEsc, importErrorCard, plainFailure, rail, runsList, type RunSummary, runViewer, stopHeadline } from "../../src/app/browser/views";
import { importErrorView } from "../../src/app/browser/import-error";
import { liveSessionView } from "../../src/app/browser/live-view";
import { emptyLogin, loginsScreen } from "../../src/app/browser/logins-view";
import { ownerStopMessage, ownerStopText } from "../../src/v1/stop-copy";
import { testChromium } from "../../src/test-browser.js";

const stopCodes = [
  "login_wall", "experian_commit", "stop_before_confirm", "bot_wall", "stop-path", "new_target", "credential_field", "focus_moved",
  "stale_ref", "unknown_ref", "denied", "key_not_allowed", "ref_required", "direction_not_allowed", "not_a_field", "not_a_live_control",
  "busy", "not_open", "credentials", "scheme", "blocked-path", "signed-out", "captcha", "cancelled", "approve", "paused", "timeout", "timed-out",
  "below-threshold", "no-candidates", "tie", "5xx", "unknown", "future_stop_code",
  "The final unfreeze button is on screen. Start a new session with allowCommit: true.",
];

test("every stop code stays out of every owner renderer without changing the records", async () => {
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  try {
    const page = await browser.newPage();
    for (const code of stopCodes) {
      const run: RunSummary = {
        id: "run", workflowId: "wf", status: "needs_human", at: 1,
        steps: [{ id: "step", label: "Review credit", status: "paused", phase: "action", reason: code }],
        failure: { stepId: "step", phase: "action", reason: code },
        envelope: { status: "needs_human", reason: code, ask: code },
        pageClasses: [{ stepId: "step", class: "changed", reason: code, line: code, evidence: [{ source: "text", detail: code }] }],
        trail: [{ kind: "handoff", text: code }],
      };
      const session = {
        id: "session", intent: "Read credit", status: "needs_human" as const, host: "credit.test", updatedAt: 1,
        note: code, steps: [{ name: code, status: "needs_human", ms: 1 }],
        audit: [{ action: "click", label: code, path: "/member", isTrusted: true, ms: 1, at: 1, shot: "", via: "cdp" as const }],
      };
      const workflow = { name: "Read credit", steps: [{ id: "step", label: "Review credit" }] };
      const original = JSON.stringify({ run, session });
      const login = { ...emptyLogin(), report: { imported: 0, signedIn: false, headline: "Sign in needed", skippedBot: 0, skippedExpired: 0, rejected: [{ name: "Session", host: "credit.test", reason: code }], failed: [{ name: "Session", host: "credit.test", reason: code }], message: "Continue in Chrome.", offerSignIn: false, signInUrl: "", keychain: null, probed: false, localStorageItems: 0, indexedDbOrigins: 0 } };
      const renderers = {
        live: liveSessionView(session),
        run: runViewer(run, workflow),
        replay: runViewer({ ...run, envelope: { ...run.envelope!, ask: undefined } }, workflow),
        stopped: runViewer({ ...run, envelope: { ...run.envelope!, status: "stopped" } }, workflow),
        timeout: runViewer({ ...run, envelope: { ...run.envelope!, status: "timed-out" } }, workflow),
        runs: runsList([run]),
        trace: consolePane([{ text: code }]),
        headline: htmlEsc(stopHeadline({ stepNumber: 1, label: "Read credit", reason: code })),
        failure: htmlEsc(plainFailure({ phase: "action", reason: code })),
        login: loginsScreen(login),
      };
      await page.setContent(Object.entries(renderers).map(([name, html]) => `<article data-screen-case="${name}">${html}</article>`).join(""));
      for (const name of Object.keys(renderers)) {
        const text = await page.locator(`[data-screen-case="${name}"]`).innerText();
        assert.ok(text.trim(), `${code}: ${name} must render`);
        if (code === "timeout") {
          assert.doesNotMatch(text, /(?:stopped:|because|^)\s*timeout\b/m);
          const raw = await page.locator(`[data-screen-case="${name}"] *`).evaluateAll((nodes) => nodes.some((node) => node.childElementCount === 0 && node.textContent?.trim() === "timeout"));
          assert.equal(raw, false, `${name} must not show the timeout code as a reason`);
        } else assert.equal(text.includes(code), false, `${code}: ${name}: ${text}`);
        assert.doesNotMatch(text, /allowCommit|--allow-commit/);
        if (name === "runs") assert.match(text, /needs you/i);
      }
      assert.equal(JSON.stringify({ run, session }), original, "rendering must retain the protocol tokens");
      assert.equal(run.steps![0]!.reason, code);
      assert.equal(run.failure!.reason, code);
    }
  } finally { await browser.close(); }
});

test("owner stop copy retains approved asks and hides technical opt-in instructions", () => {
  assert.equal(ownerStopMessage("login_wall"), "Sign in again in Chrome, then start a new live session.");
  assert.equal(ownerStopMessage("experian_commit"), "The final unfreeze button is on screen. Bao stopped before clicking it.");
  assert.equal(ownerStopMessage("stop_before_confirm"), "Waiting for you to confirm the final step.");
  assert.equal(ownerStopMessage("focus_moved"), "Focus left the field Bao was typing in, so Bao stopped.");
  for (const unknown of ["unrecognized", "FutureHalt", "future.code", "future-stop-code"]) assert.equal(ownerStopMessage(unknown), "Bao stopped. Open Chrome to check the page before continuing.");
  assert.equal(ownerStopMessage("merged into the previous type"), "merged into the previous type");
  assert.equal(ownerStopText("step-44"), "step-44");
  assert.equal(ownerStopText("sign-in"), "sign-in");
  assert.equal(ownerStopText("5xx 503"), "The site is not available. Try again later.");
  for (const code of stopCodes) {
    assert.equal(ownerStopMessage(code, "Sign in to credit.test in Chrome, then run the workflow again."), "Sign in to credit.test in Chrome, then run the workflow again.");
    assert.doesNotMatch(ownerStopMessage(code, "Start a new session with allowCommit: true."), /allowCommit/);
    assert.equal(ownerStopText(`action: ${code}`), ownerStopMessage(code));
  }
  const ask = "The final unfreeze button is on screen. Bao stopped before clicking it.";
  const html = runViewer({ id: "run", workflowId: "wf", status: "needs_human", steps: [{ id: "step", status: "paused", reason: "experian_commit" }], failure: { stepId: "step", reason: "experian_commit" }, envelope: { status: "needs_human", reason: "experian_commit", ask: `${ask} Start a new session with allowCommit: true.` } }, { name: "Read credit", steps: [{ id: "step" }] });
  assert.ok(html.includes(ask));
  assert.doesNotMatch(html, /experian_commit|allowCommit/);
  const useful = "Sign in to credit.test in Chrome, then run the workflow again.";
  assert.ok(stopHeadline({ stepNumber: 1, label: "Read credit", reason: "login_wall", instruction: useful }).includes(useful));
  assert.ok(plainFailure({ reason: "login_wall", instruction: useful }).includes(useful));
});

test("sidebar count covers Needs-you runs and imports", () => {
  const html = rail({
    helper: { label: "helper off" },
    pendingImport: { phase: "confirm", domain: "example.com" },
    runs: [{ id: "r", workflowId: "w", status: "paused" }, { id: "done", workflowId: "w", status: "passed" }],
  });
  assert.match(html, /data-screen="runs"/);
  assert.match(html, /data-place="runs"/);
  assert.match(html, /data-screen="settings"/);
  assert.doesNotMatch(html, /data-place="workflows"|data-screen="library"/);
  assert.match(html, /id="attention" data-count="2"/);
  assert.match(html, /id="attention-label">1 run is waiting for you · Sign-in needs you</);
  assert.doesNotMatch(html, /helper off/);
  assert.equal(attentionCount({ importPhase: "confirm", runs: 1 }), 2);
});

test("import errors render code, cause, and hint from the structured fields", () => {
  const view = importErrorView({
    code: "keychain_denied",
    cause: "You clicked Deny on the Keychain prompt.",
    hint: "Try again and click Allow.",
  });
  const html = importErrorCard(view);
  assert.match(html, /data-error-code="keychain_denied"/);
  assert.match(html, /You clicked Deny on the Keychain prompt/);
  assert.match(html, /Try again and click Allow/);
  assert.equal(html.includes("could not import"), false);
  const mapped = importErrorView("keychain prompt was not approved");
  assert.equal(mapped.code, "keychain_denied");
  assert.match(mapped.cause, /Deny/);
  assert.match(mapped.hint, /Allow/);
  const fallback = importErrorView("import failed");
  assert.equal(fallback.code, "import_failed");
  assert.equal(fallback.cause.includes("could not import"), false);
});

test("run viewer shows the stop, one segment per step, and zero model calls", () => {
  const refused = runViewer({
    id: "run-14",
    workflowId: "wf",
    status: "failed",
    modelCalls: 0,
    steps: [
      { id: "a", status: "passed", startedAt: 1000, endedAt: 1400 },
      { id: "b", status: "passed", startedAt: 1400, endedAt: 2500 },
      { id: "c", status: "failed", startedAt: 2500, endedAt: 3000, reason: "tie" },
      { id: "d", status: "pending" },
    ],
    failure: { stepId: "c", index: 2, intent: "click Upload", reason: "tie" },
  }, {
    name: "upload note",
    steps: [
      { id: "a", label: "open" },
      { id: "b", label: "upload" },
      { id: "c", label: "click Upload" },
      { id: "d", label: "check" },
    ],
  });
  assert.match(refused, /id="why-stopped"/);
  assert.match(refused, /Nothing after step 2 ran/);
  assert.equal(refused.includes("Nothing after step 0"), false);
  assert.match(refused, /Step 3, click Upload/);
  assert.equal((refused.match(/class="seg /g) || []).length, 4);
  assert.match(refused, /data-steps="4"/);
  assert.match(refused, /id="model-calls">0 model calls/);
  assert.match(refused, /id="video-bar"/);
  assert.match(refused, /data-marker="c"/);
  const passed = runViewer({
    id: "run-2",
    workflowId: "wf",
    status: "passed",
    modelCalls: 0,
    steps: [{ id: "a", status: "passed", startedAt: 1, endedAt: 2 }],
  }, { name: "calculator add", steps: [{ id: "a", label: "equals" }] });
  assert.match(passed, /0 model calls/);
  assert.match(passed, /passed/);
});

test("the sidebar has no Mac permission onboarding", () => {
  const side = rail({
    helper: { label: "helper available", platform: "darwin", accessibility: false, screenCapture: false },
  });
  assert.doesNotMatch(side, /Optional Mac permissions not granted/);
  assert.doesNotMatch(side, /perm-dot|needs permission/);
  assert.equal(side.includes('id="onboarding"'), false);
  const quiet = rail({ helper: { label: "helper off", platform: "linux", accessibility: false, screenCapture: false } });
  assert.match(quiet, /Nothing running/);
  assert.equal(quiet.includes("not granted yet"), false);
  assert.equal(quiet.includes("perm-dot"), false);
  assert.deepEqual(commandItems().map((item) => item.label), ["Runs", "Live", "Settings", "Logins", "Toggle appearance"]);
});
