import assert from "node:assert/strict";
import { mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { McpClient } from "../support/mcp-client";
import { Library, type StoredRun } from "../../src/v1/store";

function step(index: number, url: string) {
  return {
    id: `command-${index + 1}`, label: "snapshot", caption: { text: "Read the page" }, status: "passed", startedAt: 1000 + index * 10, endedAt: 1005 + index * 10, outputTokens: 7,
    summary: { parts: ["Read the page"], text: `Read the page ${index + 1}`, page: { url, title: "Page" } },
    native: { command: "snapshot", args: ["-i"], results: [{ stdout: "- button \"Add\" [ref=e1]", stderr: "", exitCode: 0 }], isError: false, screenshots: [] },
  };
}

function run(id: string, task: string, url: string, prompts: string[] | undefined, steps: number, mtime: number): (library: Library) => void {
  return (library) => {
    const stored: StoredRun = { schema: "bao.run/v4", id, kind: "capture", workflowId: "agent-browser", status: "passed", at: 1000, heals: [], task,
      ...(prompts ? { prompts } : {}), steps: Array.from({ length: steps }, (_, index) => step(index, url)) };
    library.saveRun(stored);
    utimesSync(path.join(library.root, "runs", `${id}.json`), mtime, mtime);
  };
}

test("list_runs finds past runs by task name, the user's words, or a site host, and get_run reads one page by page", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "bao-past-runs-"));
  const library = new Library(home);
  run("run-maps-old", "Add NYT Where to Eat NYC restaurants to Google Maps list", "https://www.google.com/maps/@40.7,-73.9,13z", ["Put the restaurants from the NYT Where to Eat list on my Maps"], 120, 100)(library);
  run("run-maps-new", "Save restaurants to a Maps list", "https://www.google.com/maps/place/Lungi", undefined, 3, 200)(library);
  run("run-bank", "Download the October statement", "https://secure.chase.com/statements", ["get my october chase statement"], 4, 300)(library);
  const client = McpClient.start({ ...process.env, HOME: home, BAO_HOME: home });
  try {
    await client.handshake();
    const find = async (query?: string) => JSON.parse((await client.call("list_runs", query === undefined ? {} : { query })).text) as { runs: { id: string; hosts: string[] }[] };
    const ids = async (query?: string) => (await find(query)).runs.map((item) => item.id);
    assert.deepEqual(await ids(), ["run-bank", "run-maps-new", "run-maps-old"], "no query lists every run, newest first");
    assert.deepEqual(await ids("google maps"), ["run-maps-new", "run-maps-old"], "a word may match the task name or a host: google is in www.google.com");
    assert.deepEqual(await ids("nyc restaurants"), ["run-maps-old"], "every word must appear: the newer Maps run never says nyc");
    assert.deepEqual(await ids("WHERE TO EAT"), ["run-maps-old"], "the user's own words on the run match, ignoring case");
    assert.deepEqual(await ids("www.google.com"), ["run-maps-new", "run-maps-old"], "a site host the run was on matches");
    assert.deepEqual(await ids("october chase"), ["run-bank"]);
    assert.deepEqual(await ids("doordash"), []);
    assert.deepEqual((await find("statement")).runs[0]?.hosts, ["secure.chase.com"]);

    const read = async (offset?: number) => JSON.parse((await client.call("get_run", { run_id: "run-maps-old", ...(offset === undefined ? {} : { step_offset: offset }) })).text) as {
      task: string; prompts: string[]; totals: unknown; steps: { number: number; url?: string; outputTokens?: number }[]; nextStepOffset: number | null;
    };
    const first = await read();
    assert.equal(first.task, "Add NYT Where to Eat NYC restaurants to Google Maps list");
    assert.deepEqual(first.prompts, ["Put the restaurants from the NYT Where to Eat list on my Maps"]);
    assert.deepEqual(first.totals, { durationMs: 1195, steps: 120, outputTokens: 840 });
    assert.deepEqual([first.steps.length, first.steps[0]?.number, first.nextStepOffset], [50, 1, 50]);
    assert.equal(first.steps[0]?.url, "https://www.google.com/maps/@40.7,-73.9,13z");
    const third = await read(100);
    assert.deepEqual([third.steps.length, third.steps[0]?.number, third.nextStepOffset], [20, 101, null]);
    const bad = await client.call("get_run", { run_id: "run-maps-old", step_offset: -1 });
    assert.equal(bad.isError, true);
    assert.match(bad.text, /step_offset must be a whole number from 0/);
  } finally {
    await client.close();
    rmSync(home, { recursive: true, force: true });
  }
});
