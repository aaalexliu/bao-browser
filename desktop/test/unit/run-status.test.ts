import assert from "node:assert/strict";
import test from "node:test";
import { runKind, runsList, statusLabel, type RunSummary } from "../../src/app/browser/views";

function run(status: string): RunSummary {
  return { id: "run", workflowId: "wf", status };
}

test("the run viewer and the Runs list share one status word", () => {
  assert.equal(statusLabel(runKind(run("failed"))), "failed");
  assert.equal(statusLabel(runKind(run("timed-out"))), "stopped, timed out");
  assert.equal(statusLabel(runKind(run("timeout"))), "stopped, timed out");
  assert.equal(statusLabel(runKind(run("needs_human"))), "needs you");
  assert.equal(statusLabel(runKind(run("paused"))), "needs you");
  assert.equal(statusLabel(runKind(run("waiting-for-sign-in"))), "waiting for sign-in");
  assert.equal(statusLabel(runKind(run("needs_signin"))), "waiting for sign-in");
});

test("a sign-in wait reads Waiting for sign-in with the pause glyph in Needs you and in history", () => {
  const now = Date.UTC(2026, 10, 6, 12);
  const html = runsList([{ ...run("waiting-for-sign-in"), at: now }], "", now);
  const states = [...html.matchAll(/<span class="run-state ([^"]+)">([^<]+)<\/span>/g)].map((match) => [match[1], match[2]]);
  assert.deepEqual(states, [["paused", "Waiting for sign-in"], ["waiting-for-sign-in", "Waiting for sign-in"]]);
  const glyphs = [...html.matchAll(/<span class="run-glyph [^"]+" aria-hidden="true">(<svg.*?<\/svg>)<\/span>/g)].map((match) => match[1]);
  assert.equal(glyphs.length, 2);
  assert.equal(glyphs[1], glyphs[0]);
});
