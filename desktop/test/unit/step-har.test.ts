import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { assignEntries, stepWait, type HarEntry, type HarLog, type StepNetworkRecord } from "../../src/recording/step-har";
import { StepRecords } from "../../src/recording/step-records";
import { readStepRecord, runHarPath } from "../support/run-files";
import { stepWhy } from "../../src/engines/agent-browser-record";

const refuse = (operation: string, error: unknown): never => { throw new Error(operation, { cause: error }); };

async function harFile(home: string, name: string, har: HarLog): Promise<string> {
  const file = path.join(home, name);
  await writeFile(file, JSON.stringify(har));
  return file;
}

test("why keeps one sentence and drops a blank", () => {
  assert.equal(stepWhy("  Open the statement.  "), "Open the statement.");
  assert.equal(stepWhy("a  b\nc"), "a b c");
  assert.equal(stepWhy("x".repeat(600))?.length, 500);
  assert.equal(stepWhy("   "), undefined);
  assert.equal(stepWhy(12), undefined);
  assert.equal(stepWhy(undefined), undefined);
});

test("wait names the command or the owner", () => {
  assert.deepEqual(stepWait("click", 1000, 1250), { for: "click", ms: 250 });
  assert.deepEqual(stepWait("wait_for_owner", 0, 40), { for: "owner", ms: 40 });
  assert.deepEqual(stepWait("open", 5, 1), { for: "open", ms: 0 });
});

test("entries follow the step that had already started", () => {
  const steps = [
    { id: "command-1", startedAt: Date.parse("2026-11-14T00:00:00.000Z") },
    { id: "command-2", startedAt: Date.parse("2026-11-14T00:00:02.000Z") },
  ];
  const entries = [
    { startedDateTime: "2026-11-14T00:00:00.100Z", url: "during-1" },
    { startedDateTime: "2026-11-13T23:59:59.000Z", url: "before" },
    { startedDateTime: "2026-11-14T00:00:03.000Z", url: "during-2" },
    { startedDateTime: "not-a-time", url: "undated" },
  ];
  const assigned = assignEntries(entries, steps);
  assert.deepEqual(assigned.get("command-1")?.map((entry) => entry.url), ["during-1", "before"]);
  assert.deepEqual(assigned.get("command-2")?.map((entry) => entry.url), ["during-2"]);
  assert.equal([...assigned.values()].some((group) => group.some((entry) => entry.url === "undated")), false);
});

test("run.har lowercases each resource type for DevTools, keeps the rest, and concatenates a second file", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-step-har-"));
  try {
    const records = new StepRecords(home, "run-1", refuse);
    const creator = { name: "agent-browser", version: "0.41.2" };
    const har = (name: string, entries: HarEntry[]) => harFile(home, name, { log: { version: "1.2", creator, entries } });
    const stored = async () => (JSON.parse((await readFile(runHarPath(home, "run-1"))).toString("utf8")) as HarLog).log;
    const entry = { startedDateTime: "2026-11-14T00:00:00.000Z", url: "a", _resourceType: "Fetch", _custom: { kept: true }, response: { status: 200 } };
    await records.adoptHar(await har("one.har", [entry, { url: "x", _resourceType: "XHR" }]), []);
    assert.deepEqual((await stored()).creator, creator);
    assert.deepEqual((await stored()).entries, [{ ...entry, _resourceType: "fetch" }, { url: "x", _resourceType: "xhr" }]);
    await records.adoptHar(await har("two.har", [{ url: "b", _resourceType: "Document" }]), []);
    assert.equal((await stored()).creator.name, "agent-browser");
    assert.deepEqual((await stored()).entries.map((item) => [item.url, item._resourceType]), [["a", "fetch"], ["x", "xhr"], ["b", "document"]]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("a failed step keeps its error, why, and wait", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-step-record-"));
  const record: StepNetworkRecord = {
    schema: "bao.step-record/v1",
    id: "command-2",
    command: "click",
    args: ["@e1"],
    why: "Save the form.",
    status: "failed",
    error: "native error",
    startedAt: "2026-11-14T00:00:00.000Z",
    endedAt: "2026-11-14T00:00:01.250Z",
    waits: [{ for: "click", ms: 1250 }],
    network: { entries: [{ startedDateTime: "2026-11-14T00:00:00.500Z", request: { method: "POST", url: "http://127.0.0.1/upload" } }] },
  };
  try {
    const step = { ...record, startedAt: Date.parse(record.startedAt), endedAt: Date.parse(record.endedAt!) };
    const records = new StepRecords(home, "run-1", refuse);
    await records.adoptHar(await harFile(home, "one.har", { log: { version: "1.2", creator: { name: "agent-browser", version: "0.41.2" }, entries: record.network.entries } }), [step]);
    await records.save(step);
    assert.deepEqual(await readStepRecord(home, "run-1", "command-2"), record);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("fifty step records and one HAR stay small", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-step-size-"));
  const body = JSON.stringify({ statement: "x".repeat(800) });
  const entries: HarEntry[] = Array.from({ length: 50 }, (_, index) => ({
    startedDateTime: new Date(Date.parse("2026-11-14T00:00:00.000Z") + index * 1000).toISOString(),
    request: { method: "GET", url: `http://127.0.0.1/api/${index}` },
    response: { status: 200, content: { mimeType: "application/json", text: body } },
  }));
  const file = await harFile(home, "all.har", { log: { version: "1.2", creator: { name: "agent-browser", version: "0.41.2" }, entries } });
  const raw = await readFile(file);
  const steps = entries.map((entry, index) => {
    const at = Date.parse(entry.startedDateTime!);
    return { id: `command-${index + 1}`, command: "click", args: [`@e${index}`], status: "passed" as const, startedAt: at, endedAt: at + 12 };
  });
  const started = performance.now();
  try {
    const records = new StepRecords(home, "run-50", refuse);
    await records.adoptHar(file, steps);
    for (const step of steps) await records.save(step);
    const elapsed = performance.now() - started;
    const harBytes = (await readFile(runHarPath(home, "run-50"))).length;
    const stepBytes = (await readFile(path.join(home, "runs", "run-50", "steps", "command-1.json.gz"))).length;
    console.log(JSON.stringify({ steps: 50, writeMs: Math.round(elapsed), perStepMs: Math.round(elapsed / 50), harBytes, oneStepGzipBytes: stepBytes }));
    assert.equal(harBytes, raw.length);
    assert.ok(stepBytes < raw.length);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
