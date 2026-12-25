import assert from "node:assert/strict";
import fs from "node:fs";
import fsPromises, { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import { startApp } from "../../src/app/server";
import { AgentBrowserRun, type RecordedAgentBrowserCommand } from "../../src/engines/agent-browser-record";
import { callViewerTool, stepThumbnailsTool } from "../../src/mcp/viewer-tools";
import { applyHermeticApp } from "../runtime";
import { readStepRecord } from "../support/run-files";
import { Library } from "../../src/v1/store";
import { runViewer, type RunSummary } from "../../src/app/browser/views";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1sAAAAASUVORK5CYII=", "base64");

test("recorder keeps exact native values and requested image bytes without workflow redaction", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-native-record-"));
  try {
    const library = new Library(root);
    const recorder = new AgentBrowserRun(root);
    const initial = library.listRuns()[0]!;
    assert.equal(initial.status, "recording");
    const args = ["#password", "ghp_synthetic_secret", "123-45-6789", "spaces\n'quotes'"];
    const pending = recorder.begin("fill", args);
    assert.equal((library.readRun(initial.id).steps as RecordedAgentBrowserCommand[])[0]!.status, "pending");
    const result = { stdout: "raw stdout\n\n", stderr: "raw stderr\n", exitCode: 1 };
    await recorder.complete(pending, [result], root, () => Promise.resolve(png));
    await writeFile(path.join(root, "relative.png"), png);
    const screenshot = recorder.begin("screenshot", ["relative.png"]);
    await recorder.complete(screenshot, [{ stdout: "✓ Screenshot saved to relative.png\n", stderr: "", exitCode: 0 }], root, () => Promise.resolve(png));
    const implicit = recorder.begin("screenshot", ["--json"]);
    await recorder.complete(implicit, [{ stdout: JSON.stringify({ data: { path: path.join(root, "relative.png") } }), stderr: "", exitCode: 0 }], root, () => Promise.resolve(png));
    await recorder.finish();
    const saved = library.readRun(initial.id);
    const steps = saved.steps as RecordedAgentBrowserCommand[];
    assert.equal(saved.status, "failed");
    assert.deepEqual(steps[0]!.native.args, args);
    assert.deepEqual(steps[0]!.native.results, [result]);
    assert.equal(steps[0]!.native.isError, true);
    for (const step of steps.slice(1)) {
      const artifact = step.native.screenshots[0]!;
      assert.deepEqual(await readFile(path.join(root, "shots", "runs", initial.id, artifact.file)), png);
    }
    assert.equal(fs.existsSync(path.join(library.root, "workflows")), false);
    await recorder.finish();
    assert.deepEqual(library.readRun(initial.id), saved, "finalization is idempotent");
  } finally { await rm(root, { recursive: true, force: true }); }
});

const read = [{ stdout: "page text\n", stderr: "", exitCode: 0 }];
const target = { rect: { x: 4, y: 4, width: 8, height: 8 }, viewport: { width: 64, height: 48 } };

function pagePicture(shade: number, format: "png" | "jpeg"): Promise<Buffer> {
  return sharp({ create: { width: 64, height: 48, channels: 3, background: { r: shade, g: shade, b: shade } } })[format]().toBuffer();
}

async function recordedPictures(t: test.TestContext, pictures: readonly Buffer[]) {
  const root = await mkdtemp(path.join(tmpdir(), "bao-repeated-picture-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const recorder = new AgentBrowserRun(root);
  const file = (name: string | undefined) => path.join(root, "shots", "runs", recorder.id, name!);
  const record = async (picture: Buffer) => {
    const step = recorder.begin("snapshot", []);
    await recorder.complete(step, read, root, () => Promise.resolve(picture));
    return file(step.afterShot);
  };
  const files: string[] = [];
  for (const picture of pictures) files.push(await record(picture));
  return { root, recorder, file, record, files };
}

for (const format of ["png", "jpeg"] as const) test(`a ${format} picture identical to the one stored before it shares that file, and each step still shows its own picture in the app and the MCP card`, async (t) => {
  const previousHome = process.env.BAO_HOME;
  const dirs = applyHermeticApp("repeated-picture");
  const app = await startApp({ home: dirs.home, extensionHost: false });
  t.after(async () => {
    await app.close();
    await rm(path.dirname(dirs.home), { recursive: true, force: true });
    if (previousHome === undefined) delete process.env.BAO_HOME; else process.env.BAO_HOME = previousHome;
  });
  const unchanged = await pagePicture(200, format), changed = await pagePicture(40, format);
  const recorder = new AgentBrowserRun(dirs.home);
  const steps: RecordedAgentBrowserCommand[] = [];
  for (const command of ["press", "press", "click", "press"]) {
    const step = recorder.begin(command, [command === "click" ? "@e1" : "Tab"]);
    if (command === "click") await recorder.actionPicture(step, unchanged, target);
    await recorder.complete(step, read, dirs.home, () => Promise.resolve(command === "click" ? changed : unchanged));
    steps.push(step);
  }
  const [first, second, click, last] = steps as [RecordedAgentBrowserCommand, RecordedAgentBrowserCommand, RecordedAgentBrowserCommand, RecordedAgentBrowserCommand];
  const shown = [
    { step: first, phase: "after", name: first.afterShot!, picture: unchanged },
    { step: second, phase: "after", name: second.afterShot!, picture: unchanged },
    { step: click, phase: "before", name: click.beforeShot!, picture: unchanged },
    { step: click, phase: "after", name: click.afterShot!, picture: changed },
    { step: last, phase: "after", name: last.afterShot!, picture: unchanged },
  ];
  assert.equal(new Set(shown.map((item) => item.name)).size, 5, "every step keeps its own file name");
  const onDisk = await Promise.all(shown.map((item) => stat(path.join(dirs.home, "shots", "runs", recorder.id, item.name))));
  assert.deepEqual(onDisk.slice(0, 3).map((file) => [file.ino, file.nlink]), Array.from({ length: 3 }, () => [onDisk[0]!.ino, 3]), "the page shown three times in a row is stored once");
  assert.equal(onDisk[3]!.nlink, 1, "the changed page has its own file");
  const library = new Library(dirs.home);
  for (const { step, phase, name, picture } of shown) {
    const served = await fetch(`http://127.0.0.1:${app.port}/api/runs/${recorder.id}/shots/${name}`);
    assert.equal(served.status, 200);
    assert.deepEqual(Buffer.from(await served.arrayBuffer()), picture, `the app serves ${name}`);
    const opened = callViewerTool(library, "open_browser_picture", { run_id: recorder.id, step_id: step.id, phase })._meta.baoPictures!.pictures;
    assert.deepEqual(opened.map((item) => Buffer.from(item.data, "base64")), [picture], `the MCP viewer opens ${name}`);
  }
  for (const step of [second, click]) {
    const card = callViewerTool(library, "open_browser_card", { run_id: recorder.id, step_id: step.id })._meta.baoCardPictures!;
    assert.deepEqual(Buffer.from(card.main!.data, "base64"), unchanged, `the ${step.native.command} card shows the picture it shares`);
  }
  const thumbnails = (await stepThumbnailsTool(library, { run_id: recorder.id, step_ids: steps.map((step) => step.id) }))._meta.baoThumbnails.thumbnails;
  assert.deepEqual(thumbnails.map((item) => item.stepId), steps.map((step) => step.id));
});

test("a picture that cannot share the earlier file is written whole", async (t) => {
  const picture = await pagePicture(200, "png");
  t.mock.method(fsPromises, "link", () => Promise.reject(Object.assign(new Error("this disk makes no hard links"), { code: "ENOTSUP" })));
  const unsupported = await recordedPictures(t, [picture, picture]);
  t.mock.restoreAll();
  assert.deepEqual(await Promise.all(unsupported.files.map((file) => readFile(file))), [picture, picture]);
  const deleted = await recordedPictures(t, [picture]);
  await rm(deleted.files[0]!);
  assert.deepEqual(await readFile(await deleted.record(picture)), picture, "the earlier picture was deleted, so this one is written");
});

test("a second requested screenshot in one step replaces its file and leaves the picture that shared it", async (t) => {
  const page = await pagePicture(200, "png"), later = await pagePicture(40, "png");
  const { root, recorder, file, files } = await recordedPictures(t, [page]);
  await writeFile(path.join(root, "first.png"), page);
  await writeFile(path.join(root, "second.png"), later);
  const step = recorder.begin("screenshot", ["first.png"]);
  const saved = (name: string) => ({ stdout: `✓ Screenshot saved to ${name}\n`, stderr: "", exitCode: 0 });
  await recorder.complete(step, [saved("first.png"), saved("second.png")], root, () => Promise.resolve(later));
  assert.deepEqual(await readFile(files[0]!), page, "the earlier step still shows its page");
  assert.deepEqual(await readFile(file(step.native.screenshots[1]!.file)), later);
  assert.deepEqual(await readFile(file(step.afterShot)), later);
});

for (const status of ["passed", "failed", "paused"] as const) test(`outcome-less ${status} runs accept exactly one task outcome`, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-outcome-record-"));
  try {
    const library = new Library(root);
    const recorder = new AgentBrowserRun(root);
    const step = recorder.begin("snapshot", []);
    if (status !== "paused") await recorder.complete(step, [{ stdout: "native result", stderr: "", exitCode: status === "failed" ? 1 : 0 }], root, () => Promise.resolve(png));
    await recorder.finish();
    assert.equal(library.readRun(recorder.id).status, status);
    assert.equal(library.readRun(recorder.id).envelope, undefined);
    await recorder.finish({ outcome: "failed", reason: "Checked task failed" });
    const saved = library.readRun(recorder.id);
    assert.equal(saved.status, "failed");
    assert.equal(saved.envelope?.reason, "Checked task failed");
    await recorder.finish({ outcome: "passed", reason: "Later claim" });
    await recorder.finish();
    assert.deepEqual(library.readRun(recorder.id), saved);
  } finally { await rm(root, { recursive: true, force: true }); }
});

for (const waiting of [true, false]) test(`closed owner wait finalizes a ${waiting ? "needs-human" : "recording"} run`, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-owner-record-"));
  try {
    const library = new Library(root);
    const recorder = new AgentBrowserRun(root);
    const id = library.listRuns()[0]!.id;
    if (waiting) recorder.ownerWaiting(true);
    assert.equal(library.readRun(id).status, waiting ? "needs_human" : "recording");
    await recorder.finish(waiting ? undefined : "session_closed");
    const ended = library.readRun(id);
    assert.equal(ended.status, "failed");
    assert.equal(ended.envelope?.status, "failed");
    assert.equal(ended.envelope?.reason, "session_closed");
    assert.doesNotMatch(ended.envelope?.ask ?? "", /will continue here|is waiting/);
    await recorder.finish();
    await recorder.finish({ outcome: "passed", reason: "Later claim" });
    assert.deepEqual(library.readRun(id), ended);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a session that ends between owner waits marks only the last wait of that wait", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-wait-between-"));
  try {
    const library = new Library(root);
    const recorder = new AgentBrowserRun(root);
    const noPage = () => Promise.reject(new Error("no page"));
    const ready = recorder.begin("wait_for_owner", ["60000"]);
    recorder.ownerWaiting(true);
    await recorder.complete(ready, [{ stdout: JSON.stringify({ outcome: "ready" }), stderr: "", exitCode: 0 }], root, noPage, undefined, true);
    recorder.ownerWaiting(false);
    const wall = recorder.begin("snapshot", []);
    recorder.ownerWaiting(true);
    await recorder.complete(wall, [{ stdout: "", stderr: "", exitCode: 0 }], root, noPage);
    await recorder.finish("session_closed");
    const kept = (library.readRun(recorder.id).steps as RecordedAgentBrowserCommand[]).find((step) => step.id === ready.id);
    assert.equal(kept?.status, "passed", "a wait that already finished stays passed");

    const between = new AgentBrowserRun(root);
    const first = between.begin("wait_for_owner", ["60000"]);
    between.ownerWaiting(true);
    await between.complete(first, [{ stdout: JSON.stringify({ outcome: "waiting" }), stderr: "", exitCode: 0 }], root, noPage, undefined, true);
    const last = between.begin("wait_for_owner", ["60000"]);
    await between.complete(last, [{ stdout: JSON.stringify({ outcome: "waiting" }), stderr: "", exitCode: 0 }], root, noPage, undefined, true);
    await between.finish();
    const ended = library.readRun(between.id);
    const endedSteps = ended.steps as RecordedAgentBrowserCommand[];
    assert.equal(ended.envelope?.reason, "session_closed");
    assert.equal(endedSteps.find((step) => step.id === first.id)?.status, "passed");
    const cut = endedSteps.find((step) => step.id === last.id);
    assert.equal(cut?.status, "failed");
    assert.equal(cut?.reason, "The session ended before you finished.");

    const givenUp = new AgentBrowserRun(root);
    const waited = givenUp.begin("wait_for_owner", ["60000"]);
    givenUp.ownerWaiting(true);
    await givenUp.complete(waited, [{ stdout: JSON.stringify({ outcome: "waiting" }), stderr: "", exitCode: 0 }], root, noPage, undefined, true);
    await givenUp.finish({ outcome: "failed", reason: "Gave up." });
    const closed = library.readRun(givenUp.id);
    const closedStep = (closed.steps as RecordedAgentBrowserCommand[]).find((step) => step.id === waited.id);
    assert.equal(closed.envelope?.reason, "session_closed");
    assert.equal(closedStep?.status, "failed");
    assert.equal(closedStep?.reason, "The session ended before you finished.");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a wall found after a ready wait, before the next step, leaves that wait passed", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-wait-after-ready-"));
  try {
    const library = new Library(root);
    const recorder = new AgentBrowserRun(root);
    const noPage = () => Promise.reject(new Error("no page"));
    const ready = recorder.begin("wait_for_owner", ["60000"]);
    recorder.ownerWaiting(true);
    await recorder.complete(ready, [{ stdout: JSON.stringify({ outcome: "ready" }), stderr: "", exitCode: 0 }], root, noPage, undefined, true);
    recorder.ownerWaiting(false);
    recorder.ownerWaiting(true);
    await recorder.finish("session_closed");
    const saved = library.readRun(recorder.id);
    const kept = (saved.steps as RecordedAgentBrowserCommand[]).find((step) => step.id === ready.id);
    assert.equal(saved.status, "failed");
    assert.equal(saved.envelope?.reason, "session_closed");
    assert.equal(kept?.status, "passed");
    assert.equal(kept?.reason, undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a click after a JSON snapshot records the element's role and name from the snapshot tree", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-json-snapshot-"));
  try {
    const recorder = new AgentBrowserRun(root);
    const snapshot = recorder.begin("snapshot", ["--json"]);
    const json = JSON.stringify({ success: true, data: {
      origin: "data:text/html,<h1>Hi</h1><button>Save</button>",
      refs: { e1: { name: "Hi", role: "heading" }, e2: { name: "Save", role: "button" } }, removedRefs: [],
      snapshot: "- heading \"Hi\" [level=1, ref=e1]\n- button \"Save\" [ref=e2]",
    }, error: null });
    await recorder.complete(snapshot, [{ stdout: json, stderr: "", exitCode: 0 }], root, () => Promise.resolve(png));
    const click = recorder.begin("click", ["@e2"]);
    await recorder.complete(click, [{ stdout: "✓ Done\n", stderr: "", exitCode: 0 }], root, () => Promise.resolve(png));
    assert.deepEqual((await readStepRecord(root, recorder.id, click.id)).target, { ref: "@e2", role: "button", name: "Save" });
    assert.equal(click.caption.citation?.text, "Save");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a failed atomic run replacement keeps the last readable partial run", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-run-atomic-"));
  try {
    const library = new Library(root);
    const recorder = new AgentBrowserRun(root);
    const saved = library.listRuns()[0]!;
    const warnings: string[] = [];
    t.mock.method(process.stderr, "write", (text: string) => { warnings.push(text); return true; });
    t.mock.method(fs, "renameSync", () => { throw new Error("replacement denied"); });
    const step = recorder.begin("snapshot", []);
    await recorder.complete(step, [{ stdout: "snapshot output\n", stderr: "", exitCode: 0 }], root, () => Promise.reject(new Error("page unavailable")));
    await recorder.finish();
    assert.deepEqual(library.readRun(saved.id), saved);
    assert.deepEqual((await readdir(path.join(root, "runs"))).filter((name) => name !== saved.id), [`${saved.id}.json`], "a denied replacement leaves the run json and no replacement file");
    assert.ok(warnings.some((text) => text.includes("run write (Error)")));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a HAR the recorder cannot adopt warns with the failed stage and cause, not the page content", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-har-warning-"));
  try {
    const recorder = new AgentBrowserRun(root);
    const warnings: string[] = [];
    t.mock.method(process.stderr, "write", (text: string) => { warnings.push(text); return true; });
    await recorder.adoptHar(path.join(root, "missing.har"));
    const broken = path.join(root, "broken.har");
    await writeFile(broken, "<html>account 4111 1111 1111 1111</html>");
    await recorder.adoptHar(broken);
    assert.deepEqual(warnings, [
      "Bao recording unavailable: step record HAR read (ENOENT). Command forwarding continues.\n",
      "Bao recording unavailable: step record HAR parse (SyntaxError). Command forwarding continues.\n",
    ]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("agent-browser recording failure summary shows the command and error once without repair wording", () => {
  const run: RunSummary = {
    id: "run-startup", workflowId: "agent-browser", kind: "capture", pageEngine: "agent-browser", status: "failed",
    steps: [{ id: "command-1", label: 'open "Fixture"', status: "failed", reason: "Chrome <launch> failed" }],
  };
  const workflow = { name: "agent-browser", recordedOnly: true, steps: run.steps! };
  const html = runViewer(run, workflow);
  const summary = /<div class="why" id="why-stopped">(.*?)<\/div>/.exec(html)![1]!;
  assert.match(summary, /<p>Step 1 open &quot;Fixture&quot; failed: Chrome &lt;launch&gt; failed<\/p>/);
  assert.equal(summary.split("Chrome &lt;launch&gt; failed").length - 1, 1);
  assert.doesNotMatch(summary, /plain-failure|repair|Phase the step|heal/);
  assert.match(summary, /Open this step/);
  for (const legacy of [
    runViewer({ ...run, pageEngine: "old" }, workflow),
    runViewer(run, { ...workflow, recordedOnly: false }),
  ]) {
    assert.match(legacy, /id="plain-failure"/);
    assert.match(legacy, /Bao did not try a cheap repair/);
  }
});

test("recording-only run viewer uses saved steps and pictures without workflow-only actions", () => {
  const run: RunSummary = {
    id: "run-native", workflowId: "agent-browser", kind: "capture", status: "failed",
    steps: [
      { id: "command-1", label: "click #missing", status: "failed", afterShot: "command-1-after.png" },
      { id: "command-2", label: "snapshot", status: "passed", afterShot: "command-2-after.png" },
    ],
  };
  const html = runViewer(run, { name: "agent-browser", recordedOnly: true, steps: run.steps! }, "command-2");
  assert.match(html, /command-2-after\.png/);
  assert.match(html, /snapshot/);
  assert.doesNotMatch(html, /id="rerun-run"|id="debug-step"|id="teach-fix"|Nothing after|No steps ran|model calls/);
});
