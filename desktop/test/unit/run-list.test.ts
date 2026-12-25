import assert from "node:assert/strict";
import fs, { mkdtempSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { Route } from "playwright";
import { startApp } from "../../src/app/server";
import { testChromium } from "../../src/chrome/test-browser";
import { RUN_SCHEMA_ID } from "../../src/v1/schema";
import { Library, type ListedRun, type StoredRun } from "../../src/v1/store";
import { scaledMs } from "../runtime";

const NOON = Date.UTC(2026, 10, 6, 12);
const STEP_OUTPUT = '- link "Statements" [ref=e7]\n'.repeat(400);
const OPEN_BANK = recordedStep(1, "open", ["https://bank.test/"]);
const FAILED_FILL = { ...recordedStep(2, "fill", ["@e3", "typed by the agent"]), status: "failed", reason: "The Statements link is gone." };

function recordedStep(n: number, command: string, args: string[]) {
  return {
    id: `s${n}`, label: `${command} step`, caption: { text: "Opened bank.test" }, status: "passed",
    startedAt: NOON + n * 1000, endedAt: NOON + n * 1000 + 800, afterShot: `s${n}-after.jpg`,
    summary: { url: "https://bank.test/accounts", title: "Accounts" },
    native: { command, args, results: [{ stdout: STEP_OUTPUT, stderr: "", exitCode: 0 }], isError: false, screenshots: [] },
  };
}

function session(id: string, status: string, steps: unknown[]): Omit<StoredRun, "schema"> {
  return { id, kind: "capture", pageEngine: "agent-browser", workflowId: "agent-browser", status, at: NOON, steps };
}

function tempLibrary(t: TestContext): Library {
  const home = mkdtempSync(path.join(tmpdir(), "bao-run-list-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return new Library(home);
}

async function appOnTempHome(t: TestContext) {
  const home = mkdtempSync(path.join(tmpdir(), "bao-run-list-app-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  const app = await startApp({ home, port: 0, extensionHost: false, chromeProfilesRoot: path.join(home, "profiles") });
  t.after(async () => {
    await app.close();
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
  });
  return app;
}

function runFileReads(t: TestContext, library: Library): () => number {
  const read = t.mock.method(fs, "readFileSync");
  let counted = 0;
  return () => {
    const calls = read.mock.calls.slice(counted);
    counted = read.mock.calls.length;
    return calls.filter(({ arguments: [file] }) => typeof file === "string" && path.dirname(file) === path.join(library.root, "runs")).length;
  };
}

test("a run file replaced by one of the same size and modified time is listed with its new content", (t) => {
  const library = tempLibrary(t);
  const file = path.join(library.root, "runs", "swapped.json");
  const written = new Date(NOON);
  library.saveRun(session("swapped", "passed", []));
  utimesSync(file, written, written);
  assert.equal(library.runList()[0]?.status, "passed");

  const before = statSync(file);
  const replacement = `${file}.replacement`;
  writeFileSync(replacement, readFileSync(file, "utf8").replace('"passed"', '"failed"'));
  utimesSync(replacement, written, written);
  renameSync(replacement, file);
  const after = statSync(file);
  assert.deepEqual([after.size, after.mtimeMs], [before.size, before.mtimeMs]);
  assert.equal(library.runList()[0]?.status, "failed");
});

test("a deleted run leaves the list and a broken file joins it once it is a run", (t) => {
  const library = tempLibrary(t);
  const listedIds = () => library.runList().map((run) => run.id).sort();
  library.saveRun(session("kept", "passed", []));
  library.saveRun(session("deleted", "passed", []));
  writeFileSync(path.join(library.root, "runs", "mended.json"), "{broken");
  assert.deepEqual(listedIds(), ["deleted", "kept"]);
  assert.deepEqual(listedIds(), ["deleted", "kept"]);

  rmSync(path.join(library.root, "runs", "deleted.json"));
  library.saveRun(session("mended", "passed", []));
  assert.deepEqual(listedIds(), ["kept", "mended"]);
});

async function polledRuns(port: number): Promise<ListedRun[]> {
  const state = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json() as { runs: ListedRun[] };
  return state.runs;
}

test("a poll of an unchanged Library reads no run file, and a saved change reads that one file", async (t) => {
  const app = await appOnTempHome(t);
  for (const id of ["first", "second", "third"]) app.library.saveRun(session(id, "recording", [OPEN_BANK]));
  const readSinceLastCount = runFileReads(t, app.library);
  const listed = await polledRuns(app.port);
  assert.equal(readSinceLastCount(), 3);
  assert.deepEqual(await polledRuns(app.port), listed);
  assert.equal(readSinceLastCount(), 0);

  app.library.saveRun(session("second", "failed", [OPEN_BANK, FAILED_FILL]));
  const changed = (await polledRuns(app.port)).find((run) => run.id === "second");
  assert.equal(readSinceLastCount(), 1);
  assert.equal(changed?.status, "failed");
  assert.deepEqual(changed?.steps.map((step) => step.status), ["passed", "failed"]);
});

test("the state the window polls holds only what the Runs list draws, whatever else a run stores", async (t) => {
  const app = await appOnTempHome(t);
  writeFileSync(path.join(app.library.root, "runs", "heavy.json"), JSON.stringify({
    ...session("heavy", "failed", [OPEN_BANK, FAILED_FILL]),
    schema: RUN_SCHEMA_ID,
    task: "Download the statements",
    prompts: ["Download the statements"],
    done: ["Opened the bank"],
    trail: [{ kind: "handoff", text: STEP_OUTPUT }],
    outputs: { page: STEP_OUTPUT },
    fieldALaterBaoAdds: STEP_OUTPUT,
    envelope: { status: "failed", run_id: "heavy", step: "s2", reason: "The Statements link is gone.", ask: "Sign in again", deadline: null, resume_token: "token" },
  }));
  assert.deepEqual(await polledRuns(app.port), [{
    id: "heavy", kind: "capture", workflowId: "agent-browser", task: "Download the statements", status: "failed", at: NOON,
    envelope: { status: "failed", reason: "The Statements link is gone.", ask: "Sign in again", deadline: null },
    steps: [
      { status: "passed", startedAt: NOON + 1000, endedAt: NOON + 1800, native: { command: "open", args: ["https://bank.test/"] } },
      { status: "failed", reason: "The Statements link is gone.", startedAt: NOON + 2000, endedAt: NOON + 2800, native: { command: "fill" } },
    ],
  }]);
});

test("the Runs list shows a recording run's new status and steps after one poll", { timeout: scaledMs(60_000) }, async (t) => {
  const app = await appOnTempHome(t);
  app.library.updateSettings({ welcomeTour: "finished" });
  app.library.saveRun(session("live", "recording", [OPEN_BANK]));
  const browser = await testChromium.launch({ executablePath: process.env.BAO_TEST_BROWSER, headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${app.port}`);
    const row = page.locator('#runs [data-open-run="live"]').first();
    await row.filter({ hasText: "Recording" }).waitFor();

    let holdFirst: (poll: Route) => void = () => undefined;
    const firstHeldPoll = new Promise<Route>((resolve) => { holdFirst = resolve; });
    await page.route("**/api/state", (poll) => holdFirst(poll));
    const onlyPollLetThrough = await firstHeldPoll;
    app.library.saveRun(session("live", "passed", [OPEN_BANK, FAILED_FILL]));
    await onlyPollLetThrough.continue();

    await row.filter({ hasText: "1 failed" }).waitFor();
    assert.match(await row.innerText(), /bank\.test[\s\S]*Recorded as passed[\s\S]*1 failed[\s\S]*2 s/);
  } finally {
    await browser.close();
  }
});
