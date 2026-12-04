import assert from "node:assert/strict";
import test from "node:test";
import { consolePane, identityTable, networkPane, runViewer, snapshotPane, type RunSummary } from "../../src/app/browser/views";
import { filmstripSpans, idleSkippedMs } from "../../src/v1/filmstrip";

test("the filmstrip drops idle gaps and sizes frames by the step", () => {
  const spans = filmstripSpans([
    { id: "a", startedAt: 0, endedAt: 400 },
    { id: "b", startedAt: 900, endedAt: 1100 },
    { id: "c", startedAt: 8000, endedAt: 8600 },
  ]);
  assert.deepEqual(spans.map((span) => span.flex), [400, 200, 600]);
  assert.deepEqual(spans.map((span) => span.skippedMs), [0, 0, 6900]);
  assert.equal(idleSkippedMs([
    { id: "a", startedAt: 0, endedAt: 100 },
    { id: "b", startedAt: 5000, endedAt: 5100 },
  ]), 4900);
});

test("the agent-browser viewer omits inspectors only for recorded-only runs in every run state", () => {
  for (const status of ["passed", "failed", "recording"] as const) {
    const run: RunSummary = {
      id: "native", workflowId: "agent-browser", pageEngine: "agent-browser", kind: "capture", status,
      steps: [{ id: "command-1", caption: { text: "snapshot" }, status: status === "recording" ? "pending" : status, afterShot: "command-1-after.png" }],
    };
    for (const recordedOnly of [true, false]) {
      const html = runViewer(run, { name: "agent-browser", recordedOnly, steps: run.steps! });
      if (recordedOnly) {
        assert.doesNotMatch(html, />Identity<|id="identity-table"|id="snapshot-inspector"|id="dom-snapshot"|id="ax-snapshot"/);
      } else {
        assert.match(html, /<h3 class="section">Identity<\/h3>/);
        assert.match(html, /id="identity-table">No identity scores for this step\./);
        assert.match(html, /id="dom-snapshot">No DOM snapshot for this step\./);
        assert.match(html, /id="ax-snapshot">No accessibility snapshot for this step\./);
      }
      assert.match(html, /id="step-list"/);
      assert.doesNotMatch(html, /class="split with-failure"/);
      assert.match(html, /command-1-after\.png/);
      if (status === "passed") assert.match(html, /<p>agent-browser recorded<\/p>/);
      if (status === "failed" && recordedOnly) assert.match(html, /<p>Step 1 snapshot failed\.<\/p>/);
    }
  }
});

test("the agent-browser viewer describes recording before any terminal step result", () => {
  for (const steps of [[], [{ id: "command-1", status: "pending" as const }], [{ id: "command-1", status: "passed" as const }]]) {
    const html = runViewer({
      id: "native", workflowId: "agent-browser", pageEngine: "agent-browser", kind: "capture", status: "recording", steps,
    }, { name: "agent-browser", recordedOnly: true, steps });
    assert.match(html, /id="run-status"><strong>recording<\/strong>/);
    assert.match(html, /id="why-stopped"><p>agent-browser recording<\/p>/);
    assert.doesNotMatch(html, /agent-browser recorded/);
  }
});

test("an active agent-browser recording keeps failed and paused command headlines", () => {
  for (const status of ["failed", "paused"] as const) {
    for (const recordedOnly of [true, false]) {
      const steps = [{ id: "command-1", caption: { text: "snapshot" }, status, reason: "Native command failed." }];
      const html = runViewer({
        id: "native", workflowId: "agent-browser", pageEngine: "agent-browser", kind: "capture", status: "recording", steps,
      }, { name: "agent-browser", recordedOnly, steps });
      assert.match(html, /id="run-status"><strong>recording<\/strong>/);
      assert.match(html, /id="why-stopped"><p>[^<]*Native command failed\./);
      assert.doesNotMatch(html, /<p>agent-browser recording<\/p>/);
      assert.doesNotMatch(html, /id="failure-panel"|class="split with-failure"/);
    }
  }
});

test("agent-browser failure columns follow the selected step's rendered panel", () => {
  for (const phaseSource of ["step", "failure"] as const) {
    for (const recordedOnly of [true, false]) {
      const steps: NonNullable<RunSummary["steps"]> = [
        { id: "command-1", caption: { text: "open" }, status: "failed", ...(phaseSource === "step" ? { phase: "action" as const } : {}) },
        { id: "command-2", caption: { text: "snapshot" }, status: "passed" },
        { id: "command-3", caption: { text: "click" }, status: "failed", reason: "Native command failed." },
        { id: "command-4", caption: { text: "wait" }, status: "paused", phase: "action" },
      ];
      const run: RunSummary = {
        id: "native", workflowId: "agent-browser", pageEngine: "agent-browser", kind: "capture", status: "failed", steps,
        ...(phaseSource === "failure" ? { failure: { stepId: "command-1", index: 0, phase: "action" as const, reason: "Navigation failed." } } : {}),
      };
      for (const selectedId of [undefined, "command-1", "command-2", "command-3", "command-4"]) {
        const html = runViewer(run, { name: "agent-browser", recordedOnly, steps }, selectedId);
        if (!selectedId || selectedId === "command-1") {
          assert.match(html, /class="split with-failure"/);
          assert.match(html, /id="failure-panel" data-phase="action"/);
        } else {
          assert.doesNotMatch(html, /class="split with-failure"|id="failure-panel"/);
        }
      }
    }
  }
});

test("other engines keep their viewer inspectors and capture summary", () => {
  for (const pageEngine of [undefined, "old"] as const) {
    const html = runViewer({
      id: "legacy", workflowId: "wf", pageEngine, kind: "capture", status: "recording",
      steps: [{ id: "step-1", status: "passed" }],
    }, { name: "Legacy", recordedOnly: true, steps: [] });
    assert.match(html, /<h3 class="section">Identity<\/h3>/);
    assert.match(html, /id="identity-table">No identity scores for this step\./);
    assert.match(html, /id="snapshot-inspector"/);
    assert.match(html, /id="dom-snapshot">No DOM snapshot for this step\./);
    assert.match(html, /id="ax-snapshot">No accessibility snapshot for this step\./);
    assert.match(html, /id="why-stopped"><p>Legacy recorded<\/p>/);
  }
});

test("the run viewer links a failure to its step and shows the snapshot", () => {
  const html = runViewer({
    id: "run-14",
    workflowId: "wf",
    status: "failed",
    modelCalls: 0,
    steps: [
      { id: "a", status: "passed", startedAt: 0, endedAt: 200 },
      {
        id: "c",
        status: "failed",
        phase: "find",
        reason: "tie",
        startedAt: 5000,
        endedAt: 5400,
        triage: "blocker",
        snapshot: { dom: [{ role: "button", name: "Upload file", testId: "file-submit" }], ax: "- button \"Upload file\"" },
      },
    ],
    console: [{ stepId: "c", type: "info", text: "bao fixture ready" }],
    network: [{ stepId: "c", method: "GET", url: "http://127.0.0.1/fixture", status: 200 }],
    failure: { stepId: "c", index: 1, phase: "find", reason: "tie" },
  }, { name: "upload note", steps: [{ id: "c", label: "click Upload" }] }, "c");
  assert.match(html, /id="open-failed-step"[^>]*data-select-step="c"/);
  assert.match(html, /class="split with-failure"/);
  assert.match(html, /id="idle-note"/);
  assert.match(html, /data-skipped="4800"/);
  assert.match(html, /testId=file-submit/);
  assert.match(html, /Upload file/);
  assert.match(consolePane([{ stepId: "c", type: "info", text: "bao fixture ready" }], "c"), /bao fixture ready/);
  assert.match(networkPane([{ stepId: "open", method: "GET", url: "http://127.0.0.1/fixture", status: 200 }], "c"), /page load/);
  assert.match(snapshotPane(undefined, undefined), /No DOM snapshot/);
  const scores = identityTable({
    accepted: false,
    lead: 10,
    candidates: [{ label: "Upload file", score: 80, attrs: [{ attr: "name", recorded: "Upload", live: "Upload file", matched: false, points: 12 }] }],
  });
  assert.match(scores, />80</);
  assert.match(scores, /12/);
});
