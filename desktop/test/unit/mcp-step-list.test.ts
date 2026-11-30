import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import { AgentBrowserRun } from "../../src/engines/agent-browser-record";
import { inspectMcpRunView } from "../../src/mcp/run-view";
import { stepThumbnailsTool } from "../../src/mcp/viewer-tools";
import { Library } from "../../src/v1/store";

const target = { rect: { x: 20, y: 60, width: 40, height: 20 }, viewport: { width: 1600, height: 900 } };
const clicked = [{ stdout: "✓ Done\n", stderr: "", exitCode: 0 }];
const read = [{ stdout: '- heading "Your cart" [ref=e1]\n', stderr: "", exitCode: 0 }];

/** A page picture the size a Retina capture makes, with detail sharp cannot shrink to nothing. */
async function pagePicture(): Promise<Buffer> {
  const width = 1600, height = 900;
  const raw = Buffer.alloc(width * height * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 7919) % 251;
  return sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 85 }).toBuffer();
}

/** A run of 25 steps: odd steps click with a boxed before picture, even steps read the page. Step 25 has no picture. */
async function run25(t: test.TestContext) {
  const home = await mkdtemp(path.join(tmpdir(), "bao-step-list-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const picture = await pagePicture();
  const recording = new AgentBrowserRun(home);
  for (let n = 1; n <= 25; n++) {
    const click = n % 2 === 1;
    const step = recording.begin(click ? "click" : "snapshot", click ? ["@e1"] : ["-i"]);
    if (click && n < 25) await recording.actionPicture(step, picture, target);
    await recording.complete(step, click ? clicked : read, home, async () => n < 25 ? picture : Buffer.alloc(0), undefined, false, { page: { url: `https://shop.test/${n}`, title: "Shop" } });
  }
  return { library: new Library(home), runId: recording.id, picture };
}

test("inspect_run pages a run's steps newest first, each with its sentence, time, address and the picture its card shows", async (t) => {
  const { library, runId } = await run25(t);
  const newest = inspectMcpRunView(library, { run_id: runId, step_order: "newest" });
  assert.deepEqual(newest.steps.map((step) => step.index), [25, 24, 23, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6]);
  assert.equal(newest.nextStepOffset, 20);
  const older = inspectMcpRunView(library, { run_id: runId, step_order: "newest", step_offset: 20 });
  assert.deepEqual(older.steps.map((step) => step.index), [5, 4, 3, 2, 1]);
  assert.equal(older.nextStepOffset, null);
  assert.deepEqual(inspectMcpRunView(library, { run_id: runId }).steps.map((step) => step.index), Array.from({ length: 20 }, (_, i) => i + 1), "oldest first stays the default");
  assert.throws(() => inspectMcpRunView(library, { run_id: runId, step_order: "sideways" }), /Invalid step order/);

  const click = older.steps.find((step) => step.index === 3)!;
  assert.equal(click.command, "click");
  assert.deepEqual(click.picture, { stepId: "command-3", phase: "before", target }, "a click shows its boxed before picture, as its card does");
  assert.ok(click.parts?.length, "the step carries its sentence");
  assert.equal(typeof click.atMs, "number");
  assert.ok(click.atMs! >= 0);
  assert.equal(click.url, "https://shop.test/3");
  const snapshot = older.steps.find((step) => step.index === 2)!;
  assert.equal(snapshot.command, "snapshot");
  assert.deepEqual(snapshot.picture, { stepId: "command-2", phase: "after" }, "a read shows the page after it");
  assert.equal(newest.steps[0]!.picture, null, "a step with no picture has none");
});

test("step thumbnails are small JPEGs of the pictures the list shows, one call for a page of steps", async (t) => {
  const { library, runId, picture } = await run25(t);
  const ids = Array.from({ length: 20 }, (_, i) => `command-${25 - i}`);
  const reply = await stepThumbnailsTool(library, { run_id: runId, step_ids: ids });
  const thumbnails = reply._meta.baoThumbnails.thumbnails;
  assert.deepEqual(thumbnails.map((item) => item.stepId), ids.slice(1), "command-25 has no picture, so no thumbnail");
  assert.doesNotMatch(JSON.stringify(reply.content), /base64|image\/jpeg/, "thumbnails stay out of the model-visible text");
  for (const item of thumbnails) {
    const bytes = Buffer.from(item.data, "base64");
    const meta = await sharp(bytes).metadata();
    assert.equal(item.mimeType, "image/jpeg");
    assert.equal(meta.format, "jpeg");
    assert.equal(meta.width, 192);
    assert.ok(bytes.length < 20_000 && bytes.length * 10 < picture.length, `a ${bytes.length}-byte thumbnail of a ${picture.length}-byte picture`);
  }
  await assert.rejects(stepThumbnailsTool(library, { run_id: runId, step_ids: [...ids, "command-5"] }), /Invalid step ids/);
  await assert.rejects(stepThumbnailsTool(library, { run_id: runId, step_ids: ["../outside"] }), /Invalid viewer id/);
});
