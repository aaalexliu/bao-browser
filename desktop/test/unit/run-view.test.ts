import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import Ajv from "ajv";
import { inspectRunView, listRunViews, openBrowserPicture, VIEW_RECORD_BYTES } from "../../src/mcp/run-view";
import { callViewerTool, VIEWER_TOOLS } from "../../src/mcp/viewer-tools";
import { shotFile } from "../../src/v1/shots";
import { Library, type StoredRun } from "../../src/v1/store";

function fixture(t: test.TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "bao-run-view-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const library = new Library(path.join(root, "library"));
  const reason = "The report needs review: private-value";
  const run: StoredRun = {
    schema: "bao.run/v4",
    id: "run-fixture", workflowId: "fixture", task: "Preview report", at: 1_700_000_001_000, videoStartedAt: 1_700_000_000_000, status: "paused",
    steps: [{ id: "preview", status: "paused", caption: { text: "Preview report" }, startedAt: 1_700_000_000_000, endedAt: 1_700_000_000_100, reason, readBack: "private-value", snapshot: { ax: "raw snapshot" } }],
    receipts: [{ kind: "read-back", ts: 1, runId: "run-fixture", workflowId: "fixture", stepId: "preview", source: "text", expected: "private-value", actual: "private-value", pass: true }],
    failure: { stepId: "preview", reason },
    envelope: { status: "needs_human", step: "preview", reason, ask: "Review private-value", deadline: "2030-01-01", resume_token: "resume-fixture" },
    heals: [],
  };
  library.saveRun(run);
  const shots = path.join(library.root, "shots", "runs", run.id);
  mkdirSync(shots, { recursive: true });
  const png = Buffer.alloc(32);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png);
  for (const phase of ["before", "after"]) writeFileSync(path.join(shots, `preview-${phase}.png`), png);
  return { root, library, run, shots, png, reason };
}

function assertEvidence(library: Library, run: StoredRun, reason: string): void {
  const detail = inspectRunView(library, { run_id: run.id });
  assert.equal(detail.reason, reason);
  assert.equal(detail.steps[0]?.reason, reason);
  assert.equal(detail.steps[0]?.result, "Read back text: expected private-value, saw private-value. matches.");
  assert.equal(detail.steps[0]?.picturesAllowed, true);
  assert.equal(detail.handoff?.ask, "Review private-value");
  assert.equal(detail.handoff?.reason, reason);
  assert.equal(detail.steps[0]?.durationMs, 100);
  assert.equal(openBrowserPicture(library, { run_id: run.id, step_id: "preview", phase: "after" }).pictures.length, 1);
  const reply = callViewerTool(library, "inspect_run", { run_id: run.id });
  assert.deepEqual(reply._meta.baoViewer, detail);
  assert.deepEqual(JSON.parse(reply.content[0]!.text), JSON.parse(JSON.stringify(detail)));
}

test("history and receipt read Library data without inventing model counts", (t) => {
  const { library, run, reason } = fixture(t);
  assertEvidence(library, run, reason);
  assert.equal(listRunViews(library, {}).runs[0]?.name, "Preview report");
  assert.equal(inspectRunView(library, { run_id: run.id }).run.modelCalls, null);
  library.saveRun({ ...run, modelCalls: 0 });
  assert.equal(inspectRunView(library, { run_id: run.id }).run.modelCalls, 0);
  library.saveRun({ ...run, modelCalls: -1 });
  assert.equal(listRunViews(library, {}).runs[0]?.modelCalls, null);
});

test("viewer text preserves slash separators, web paths, and local paths", (t) => {
  const { library, run } = fixture(t);
  for (const value of ["Invoice / March", "/orders/1042", "Home / Orders / 1042", "ENOENT open '/Users/O'Brien/secret.txt'", "C:\\Users\\Owner Name\\report.csv", "https://example.test/export-/report.csv"]) {
    library.saveRun({ ...run, task: value, receipts: [], steps: [{ id: "preview", status: "failed", caption: { text: value }, reason: value, readBack: value }], failure: { reason: value }, envelope: { status: "failed", reason: value, ask: value } });
    const detail = inspectRunView(library, { run_id: run.id });
    assert.equal(detail.run.name, value);
    assert.equal(detail.steps[0]?.label, value);
    assert.equal(detail.steps[0]?.reason, value);
    assert.equal(detail.steps[0]?.result, value);
    assert.equal(detail.reason, value);
    assert.equal(detail.handoff?.ask, value);
    assert.equal(listRunViews(library, {}).runs[0]?.name, value);
  }
});

test("receipt projects every read-back with its outcome or uses the recorded step read-back", (t) => {
  const { library, run } = fixture(t);
  library.saveRun({ ...run, receipts: [
    { stepId: "preview", source: "text", expected: "Ready", actual: "Ready", pass: true },
    { stepId: "preview", source: "text", expected: "Done", actual: "Pending", pass: false },
    { stepId: "other", source: "text", expected: "Unrelated", actual: "Unrelated", pass: true },
  ] });
  assert.equal(inspectRunView(library, { run_id: run.id }).steps[0]?.result, "Read back text: expected Ready, saw Ready. matches.\nRead back text: expected Done, saw Pending. does not match.");
  library.saveRun({ ...run, receipts: [] });
  assert.equal(inspectRunView(library, { run_id: run.id }).steps[0]?.result, "private-value");
});

test("failure and stopped-step reasons remain available without an envelope or workflow", (t) => {
  const { library, run, reason } = fixture(t);
  for (const source of ["failure", "step"]) {
    library.saveRun({ ...run, workflowId: "missing", envelope: undefined, failure: source === "failure" ? { reason } : undefined,
      steps: [{ id: "unknown", status: "failed", reason: source === "step" ? reason : undefined }] });
    assert.equal(inspectRunView(library, { run_id: run.id }).reason, reason);
  }
});

test("capture runs open recorded pictures without a saved workflow", (t) => {
  const { library, run, shots, png } = fixture(t);
  writeFileSync(path.join(shots, "0-after.png"), png);
  library.saveRun({ ...run, task: undefined, kind: "capture", workflowId: "agent-browser", receipts: [], steps: [{ id: "command-1", status: "passed", reason: "Filled the field", afterShot: "0-after.png", native: { command: "fill", args: ["@e1", "value"], results: [{ stdout: "Done" }] } }] });
  const detail = inspectRunView(library, { run_id: run.id });
  assert.equal(detail.run.name, "Browser task", "a capture with no task, done list or workflow");
  assert.equal(detail.run.modelCalls, null);
  assert.equal(detail.steps[0]?.label, "fill");
  assert.equal(detail.steps[0]?.reason, "Filled the field");
  assert.equal(detail.steps[0]?.picturesAllowed, true);
  assert.deepEqual(detail.steps[0]?.picture, { stepId: "command-1", phase: "after" });
});

test("history and run steps page independently with bounded text", (t) => {
  const { library, run } = fixture(t);
  const steps = Array.from({ length: 43 }, (_, index) => ({ id: `step-${index}`, status: "passed", caption: { text: "x".repeat(1000) }, reason: "y".repeat(10_000) }));
  library.saveRun({ ...run, steps });
  for (let index = 0; index < 11; index++) library.saveRun({ ...run, id: `run-page-${index}` });
  let next: number | null = 0;
  const ids: string[] = [];
  while (next !== null) {
    const page = listRunViews(library, { offset: next });
    assert.ok(page.runs.length <= 5);
    ids.push(...page.runs.map((item) => item.id)); next = page.nextOffset;
  }
  assert.equal(new Set(ids).size, 12);
  const detail = inspectRunView(library, { run_id: run.id });
  assert.equal(detail.steps.length, 20);
  assert.equal(detail.steps[0]?.label?.length, 160);
  assert.equal(detail.steps[0]?.reason?.length, 500);
  assert.equal(detail.nextStepOffset, 20);
  const last = inspectRunView(library, { run_id: run.id, step_offset: 40 });
  assert.equal(last.steps.length, 3);
  assert.equal(last.nextStepOffset, null);
});

test("viewer validates record IDs and page offsets before deriving paths", (t) => {
  const { library, run } = fixture(t);
  for (const id of ["", ".", "../run-fixture", "/tmp/run", "x/y", "x\\y", "..", "x..y", "x\u0000y", "a".repeat(129), 123, null]) {
    assert.throws(() => inspectRunView(library, { run_id: id }), /Invalid viewer id/);
    assert.throws(() => openBrowserPicture(library, { run_id: run.id, step_id: id, phase: "after" }), /Invalid viewer id/);
  }
  for (const offset of [-1, 0.5, "1", Infinity, 1_000_001, null]) {
    assert.throws(() => listRunViews(library, { offset }), /Invalid viewer page/);
    assert.throws(() => inspectRunView(library, { run_id: run.id, step_offset: offset }), /Invalid viewer page/);
  }
});

test("stored dotted and other supported Library IDs work across history, tools, and pictures", (t) => {
  const { library, run, shots, png } = fixture(t);
  const ajv = new Ajv();
  const inspectSchema = ajv.compile(VIEWER_TOOLS.find((tool) => tool.name === "inspect_run")!.inputSchema);
  const pictureSchema = ajv.compile(VIEWER_TOOLS.find((tool) => tool.name === "open_browser_picture")!.inputSchema);
  for (const id of ["wf-my.flow", "saved report", "%2e%2e"]) {
    const stepId = `${id}-step.1`;
    library.saveRun({ ...run, workflowId: id, steps: [{ id: stepId, status: "passed", caption: { text: "Preview report" } }] });
    writeFileSync(path.join(shots, shotFile(stepId, "after")), png);
    assert.equal(inspectSchema({ run_id: run.id }), true);
    assert.equal(pictureSchema({ run_id: run.id, step_id: stepId, phase: "after" }), true);
    assert.ok(listRunViews(library, {}).runs.some((item) => item.workflowId === id && item.name === "Preview report"));
    const detail = inspectRunView(library, { run_id: run.id });
    assert.equal(detail.steps[0]?.label, "Preview report");
    assert.equal(openBrowserPicture(library, { run_id: run.id, step_id: stepId, phase: "after" }).pictures.length, 1);
  }
});

test("oversized run records are skipped without ending history pagination", (t) => {
  const { library, run } = fixture(t);
  truncateSync(path.join(library.root, "runs", `${run.id}.json`), VIEW_RECORD_BYTES + 1);
  assert.throws(() => inspectRunView(library, { run_id: run.id }), /too large/);
  assert.equal(listRunViews(library, {}).skipped, 1);
});

test("linked run and image reads stay invalid", (t) => {
  const { root, library, run, shots, png, reason } = fixture(t);
  const outside = path.join(root, "outside.json"); writeFileSync(outside, JSON.stringify(run));
  const runFile = path.join(library.root, "runs", `${run.id}.json`); rmSync(runFile); symlinkSync(outside, runFile);
  assert.throws(() => inspectRunView(library, { run_id: run.id }), /links/);
  assert.equal(listRunViews(library, {}).runs.length, 0);
  rmSync(runFile); library.saveRun(run);
  assertEvidence(library, run, reason);
  const image = path.join(root, "outside.png"); writeFileSync(image, png);
  for (const phase of ["before", "after"]) { const file = path.join(shots, `preview-${phase}.png`); rmSync(file); symlinkSync(image, file); }
  assert.deepEqual(openBrowserPicture(library, { run_id: run.id, step_id: "preview", phase: "before" }).pictures, []);
  rmSync(shots, { recursive: true }); symlinkSync(root, shots);
  assert.deepEqual(openBrowserPicture(library, { run_id: run.id, step_id: "preview", phase: "before" }).pictures, []);
});
