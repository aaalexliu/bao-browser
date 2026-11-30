import { testWorkflow } from "../support/workflow";
// A human step returns an envelope and does not block. Resume continues the same
// page. Confirm is never pressed by resume. The fixture is 127.0.0.1 only.

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { Capture } from "../../src/app/capture";
import { runViewer } from "../../src/app/views";
import { formatClock } from "../../src/v1/time";
import { replay, type Driver } from "../../src/v1/replay";
import type { WorkflowV2 } from "../../src/v1/schema";

const ZONE = /(?:AM|PM)\s+(?:[A-Z]{2,5}|GMT[+-]?\d{0,2}|UTC)/;
const ISO_Z = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

test("a yielded confirm does not shoot or press, and resume applies nothing", async () => {
  const clicks: string[] = [];
  let shots = 0;
  const capture = new Capture();
  capture.start();
  const driver = fakeDriver(clicks, ["Waiting to apply"], () => { shots += 1; }, capture);
  const shotDir = mkdtempSync(path.join(tmpdir(), "bao-shots-"));
  const paused = await replay(confirmWorkflow("http://127.0.0.1/fixture"), {}, driver, {
    yieldHuman: true,
    shotDir,
  });
  assert.equal(paused.status, "paused");
  assert.equal(paused.pausedKind, "confirm");
  assert.equal(clicks.length, 0);
  assert.equal(shots, 0);
  assert.equal(capture.push({ kind: "act", op: "click" }), false);
  assert.match(paused.ask?.instruction || "", /Press Apply/);
  assert.match(paused.trail.find((event) => event.phase === "start")?.text || "", /Handoff started/);
  assert.match(paused.trail.find((event) => event.phase === "start")?.text || "", ZONE);
  const resumed = await replay(confirmWorkflow("http://127.0.0.1/fixture"), {}, driver, {
    yieldHuman: true,
    humanReady: true,
    fromStepId: "apply",
    trail: paused.trail,
    shotDir,
  });
  assert.equal(resumed.status, "paused");
  assert.equal(resumed.pausedKind, "confirm");
  assert.equal(clicks.length, 0);
  assert.equal(resumed.trail.some((event) => event.phase === "end"), false);
});

test("explicit resume completes a recorded confirm without a postcondition", async () => {
  const workflow = confirmWorkflow("http://127.0.0.1/fixture");
  if ("check" in workflow.steps[0]!) delete workflow.steps[0]!.check;
  const clicks: string[] = [];
  const driver = fakeDriver(clicks, [], () => {}, new Capture());
  const first = await replay(workflow, {}, driver, { yieldHuman: true });
  assert.equal(first.status, "paused");
  const resumed = await replay(workflow, {}, driver, { yieldHuman: true, humanReady: true, trail: first.trail });
  assert.equal(resumed.status, "passed");
  assert.deepEqual(clicks, []);
  assert.ok(resumed.trail.some((event) => event.kind === "human-confirm"));
  workflow.steps.push({ ...workflow.steps[0]!, id: "second-confirm", index: 1 });
  const next = await replay(workflow, {}, driver, { yieldHuman: true, humanReady: true });
  assert.equal(next.status, "paused");
  assert.equal(next.pausedStepId, "second-confirm");
  const completed = await replay(workflow, {}, driver, { yieldHuman: true, humanReady: true, fromStepId: "second-confirm" });
  assert.equal(completed.status, "passed");
  assert.deepEqual(clicks, []);
});

test("handoff lines stay on the trail while UI events are paused", () => {
  const capture = new Capture();
  capture.start();
  capture.pause();
  assert.equal(capture.push({ kind: "act", op: "click" }), false);
  const started = `Handoff started ${formatClock(Date.now())}`;
  const ended = `Handoff ended ${formatClock(Date.now())}`;
  capture.handoff(started);
  capture.handoff(ended);
  assert.equal(capture.events.length, 2);
  assert.match(capture.events[0]?.afterText || "", ZONE);
  assert.match(capture.events[1]?.afterText || "", /Handoff ended/);
  assert.equal(ISO_Z.test(started), false);
});

test("the run viewer shows the sign-in envelope and the handoff clock", () => {
  const deadline = formatClock(Date.now() + 60_000);
  const html = runViewer({
    id: "run-sign",
    workflowId: "fixture-signin",
    status: "paused",
    modelCalls: 0,
    steps: [{ id: "signin", status: "paused", reason: "sign in" }],
    envelope: {
      status: "needs_signin",
      run_id: "run-sign",
      step: "signin",
      reason: "Sign in to 127.0.0.1 in the Bao window",
      ask: "Sign in to 127.0.0.1 in the Bao window",
      deadline,
      resume_token: "r_abc",
    },
    trail: [{ kind: "handoff", phase: "start", text: `Handoff started ${deadline}` }],
  }, { name: "Fixture sign-in", steps: [{ id: "signin", label: "Sign in" }] });
  assert.match(html, /id="run-envelope"/);
  assert.match(html, /data-status="needs_signin"/);
  assert.match(html, /id="envelope-ask"/);
  assert.match(html, /Sign in to the fixture in the Bao window/);
  assert.equal(html.includes("127.0.0.1"), false);
  assert.match(html, /id="envelope-token"/);
  assert.match(html, /id="handoff-trail"/);
  assert.match(html, ZONE);
  assert.equal(ISO_Z.test(html), false);
});

function confirmWorkflow(startUrl: string, id = "confirm-apply"): WorkflowV2 {
  return testWorkflow({
    schema: "bao.workflow/v4",
    id,
    name: "Confirm apply",
    startUrl,
    createdAt: 1,
    inputs: [],
    steps: [{
      id: "apply",
      index: 0,
      timeoutMs: 1000,
      caption: { text: "Confirm before Apply" },
      action: "handoff",
      reason: "owner-press",
      target: {
        locators: [
          { kind: "role", role: "button", name: "Apply" },
          { kind: "text", value: "Apply" },
          { kind: "testid", value: "apply" },
          { kind: "css", value: "[data-testid=\"apply\"]" },
        ],
        hint: { role: "button", surface: "dom" },
      },
      check: { kind: "text", match: "Applied", timeoutMs: 1000 },
    }],
  });
}

function fakeDriver(clicks: string[], texts: string[], shot: () => void, capture: Capture): Driver {
  return {
    tree: async () => ({
      nodes: [{ surface: "dom", role: "button", testId: "apply", text: "Apply", path: [] }],
      url: "http://127.0.0.1/fixture",
      texts,
      values: [],
    }),
    snapshot: async () => ({ dom: [] }),
    click: async (node) => { clicks.push(node.testId || node.text || ""); },
    fill: async () => {},
    key: async () => {},
    upload: async () => {},
    drop: async () => {},
    digits: async () => {},
    check: async () => {},
    notify: async () => {},
    sleep: async () => {},
    shot: async () => { shot(); return undefined; },
    showAsk() {},
    showConfirm() {},
    pauseCapture() { capture.pause(); },
    resumeCapture() { capture.resume(); },
  };
}
