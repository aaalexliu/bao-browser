import assert from "node:assert/strict";
import test from "node:test";
import { runKind, runsList, runViewer, videoBar } from "../../src/app/views";
import { circuitOpen, consecutiveHeals } from "../../src/v1/triage";

const recording = { id: "recording", kind: "capture" as const, workflowId: "wf", status: "passed", at: 100, heals: [], steps: [] };

test("recordings do not trip replay circuits or clear heal streaks", () => {
  assert.equal(circuitOpen([{ ...recording, status: "failed" }], 100, { limit: 1 }), false);
  assert.equal(consecutiveHeals([
    recording,
    { workflowId: "wf", at: 50, heals: [{ failedStep: { id: "s0" } }] },
  ], "s0"), 1);
});

test("Library shows capture end status and keeps untimed truncated video visible", () => {
  assert.equal(runKind(recording), "passed");
  const list = runsList([recording], []);
  assert.match(list, />Recorded as passed<\/span>/);
  assert.doesNotMatch(list, /class="run-state passed"/);
  assert.doesNotMatch(list, /model calls/);
  const viewer = runViewer(recording, { name: "Recorded task", steps: [] });
  assert.match(viewer, /Recorded task recorded/);
  assert.doesNotMatch(viewer, /id="model-calls"/);
  const missingVideo = runViewer({ ...recording, traceUnavailable: "video unavailable: encoder <failed>" }, { name: "Recorded task", steps: [] });
  assert.match(missingVideo, /video unavailable: encoder &lt;failed&gt;/);
  const html = videoBar({ ...recording, video: "recording.webm", videoStartedAt: 100, videoTruncated: true }, []);
  assert.match(html, /<video id="run-video"/);
  assert.match(html, /Video truncated at the capture limit/);
});
