import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { startApp } from "../../src/app/server";
import { launchOwnedChrome } from "../../src/launch";
import { getRun } from "../../src/mcp/catalog";
import type { RecordedAgentBrowserCommand } from "../../src/engines/agent-browser-record";
import { Library, type StoredRun } from "../../src/v1/store";
import { scaledMs } from "../runtime";

const command: RecordedAgentBrowserCommand = {
  id: "command-1", label: 'click "@e7"', caption: { text: "Click Milk" }, status: "passed", startedAt: 1, endedAt: 2,
  target: { rect: { x: 10, y: 20, width: 30, height: 40 }, viewport: { width: 800, height: 600 } },
  native: { command: "click", args: ["@e7"], results: [{ stdout: "Clicked Milk\n", stderr: "native detail", exitCode: 0 }], isError: false, screenshots: [] },
};
const capture: StoredRun = {
  schema: "bao.run/v4",
  id: "run-capture", kind: "capture", workflowId: "agent-browser", status: "recording", at: 1, heals: [], steps: [command],
};

for (const [status, outcome] of [
  ["recording", "recording"], ["passed", "ok"], ["failed", "failed"],
  ["needs_human", "needs_human"], ["paused", "needs_human"],
] as const) {
  test(`get_run preserves ${status} capture outcome and lists its step`, () => {
    const root = mkdtempSync(path.join(tmpdir(), "bao-capture-status-"));
    try {
      const library = new Library(root);
      library.saveRun({ ...capture, status });
      const result = getRun(library, capture.id);
      assert.equal(result.outcome, outcome);
      assert.equal(result.status, status);
      assert.equal(result.run_id, capture.id);
      assert.equal(result.link, `bao://receipt/${capture.id}`);
      assert.deepEqual(result.steps, [{ number: 1, id: command.id, action: "Click Milk", command: "click", args: ["@e7"], status: command.status, durationMs: 1 }]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

test("get_run preserves failed capture command errors and stop reason", () => {
  const root = mkdtempSync(path.join(tmpdir(), "bao-capture-failed-"));
  try {
    const library = new Library(root);
    const failed = { ...command, status: "failed", reason: "Target moved", native: { ...command.native, isError: true, error: "Target moved", results: [{ stdout: "", stderr: "Target moved", exitCode: 1 }] } };
    library.saveRun({ ...capture, status: "failed", steps: [failed] });
    const result = getRun(library, capture.id);
    assert.equal(result.outcome, "failed");
    assert.equal(result.reason, "Target moved");
    assert.deepEqual(result.stops, [{ stepId: command.id, outcome: "failed", reason: "Target moved" }]);
    assert.deepEqual(result.steps, [{ number: 1, id: failed.id, action: "Click Milk", command: "click", args: ["@e7"], status: "failed", durationMs: 1, error: "Target moved" }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const kind of ["capture", "replay"] as const) {
  for (const status of ["new-state", "", "toString"]) {
    for (const enveloped of [false, true]) {
      test(`get_run returns unknown for ${kind} status ${JSON.stringify(status)}, envelope=${enveloped}`, () => {
        const root = mkdtempSync(path.join(tmpdir(), "bao-capture-unknown-"));
        try {
          const library = new Library(root);
          library.saveRun({ ...capture, kind, status: enveloped ? "passed" : status,
            ...(enveloped ? { envelope: { status } } : {}),
            steps: [{ ...command, status: "failed", reason: "Target moved" }],
          });
          const result = getRun(library, capture.id);
          assert.equal(result.outcome, "unknown");
          assert.equal(result.status, status);
          assert.deepEqual(result.stops, [{ stepId: command.id, outcome: "unknown", reason: "Target moved" }]);
        } finally { rmSync(root, { recursive: true, force: true }); }
      });
    }
  }
}

test("get_run lists steps 50 a page with their address, time, error and output tokens, and leaves out native output", () => {
  const root = mkdtempSync(path.join(tmpdir(), "bao-capture-pages-"));
  try {
    const library = new Library(root);
    const steps = Array.from({ length: 120 }, (_, index): RecordedAgentBrowserCommand => ({
      ...command, id: `command-${index + 1}`, startedAt: 1000 + index * 100, endedAt: 1050 + index * 100, outputTokens: 10,
      summary: { parts: [`Read the page ${index + 1}`], text: `Read the page ${index + 1}`, page: { url: `https://maps.example/${index + 1}`, title: "Maps" } },
      native: { ...command.native, command: "snapshot", args: ["-i"], results: [{ stdout: "x".repeat(5000), stderr: "", exitCode: 0 }] },
    }));
    steps[60] = { ...steps[60]!, status: "failed", reason: "Native command failed.", native: { ...steps[60]!.native, isError: true, results: [{ stdout: "", stderr: "✗ Element not found\n", exitCode: 1 }] } };
    delete steps[119]!.outputTokens;
    library.saveRun({ ...capture, status: "passed", at: 1000, steps });
    const first = getRun(library, capture.id);
    assert.equal(first.steps.length, 50);
    assert.equal(first.nextStepOffset, 50);
    assert.deepEqual(first.steps[0], { number: 1, id: "command-1", action: "Read the page 1", command: "snapshot", args: ["-i"], url: "https://maps.example/1", status: "passed", durationMs: 50, outputTokens: 10 });
    assert.deepEqual(first.totals, { durationMs: 11_950, steps: 120, outputTokens: 1190 }, "time runs from the start to the last step's end; a step with no count adds none");
    const second = getRun(library, capture.id, 50);
    const row = (second.steps as Record<string, unknown>[])[10];
    assert.equal(row?.number, 61);
    assert.equal(row?.error, "✗ Element not found", "a failed step names the native error");
    assert.equal(second.nextStepOffset, 100);
    const last = getRun(library, capture.id, 100);
    assert.deepEqual((last.steps as Record<string, unknown>[]).map((step) => step.number), Array.from({ length: 20 }, (_, index) => 101 + index));
    assert.equal(last.nextStepOffset, null);
    assert.equal(JSON.stringify(first).includes("xxxxx"), false, "native output stays in the receipt, not in get_run");
    assert.equal(first.nativeOutputNote, `get_run leaves out native output. For it, open bao://receipt/${capture.id}.`);
    assert.deepEqual(library.readRun(capture.id).steps, steps);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("bao open receipt routes to the exact existing Runs receipt without a workflow", { timeout: scaledMs(30_000) }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "bao-open-receipt-"));
  const home = path.join(root, "user");
  mkdirSync(home);
  const app = await startApp({ home: path.join(root, "library"), port: 0 });
  let browser: Awaited<ReturnType<typeof launchOwnedChrome>> | undefined;
  try {
    browser = await launchOwnedChrome({ userDataDir: path.join(root, "chrome"), headless: true });
    app.library.saveRun({ ...capture, status: "passed" });
    app.library.saveRun({ ...capture, id: "run-newer", status: "failed", at: 2 });
    const page = await browser.newPage();
    await page.setViewportSize({ width: 1200, height: 800 });
    page.setDefaultTimeout(5000);
    await page.goto(`http://127.0.0.1:${app.port}`);
    const cli = path.resolve(__dirname, "../../src/app/cli.js");
    const opened = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [cli, "open", `bao://receipt/${capture.id}`, "--home", app.library.root], {
        env: { ...process.env, HOME: home, BAO_HOME: app.library.root }, timeout: scaledMs(10_000),
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
      child.once("error", reject);
      child.once("close", (status) => resolve({ status, stdout, stderr }));
    });
    assert.equal(opened.status, 0, opened.stderr + opened.stdout);
    assert.deepEqual(JSON.parse(opened.stdout), { ok: true, opened: { kind: "receipt", id: capture.id, link: `bao://receipt/${capture.id}`, request: 1 } });
    await page.waitForSelector(`.run-row[data-open-run="${capture.id}"][aria-current="true"]`);
    await page.waitForSelector("#run-receipt");
    const state = await (await fetch(`http://127.0.0.1:${app.port}/api/state`)).json() as { opened: { kind: string; id: string } };
    assert.equal(state.opened.kind, "receipt");
    assert.equal(state.opened.id, capture.id);
    await page.locator('[data-place="settings"]').click();
    await page.waitForSelector('[data-place="settings"][aria-current="page"]');
    const reopened = await fetch(`http://127.0.0.1:${app.port}/api/open`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ link: `bao://receipt/${capture.id}` }),
    });
    assert.equal(reopened.status, 200);
    await page.waitForSelector(`.run-row[data-open-run="${capture.id}"][aria-current="true"]`);
    await page.waitForSelector("#run-receipt");
    const missing = await fetch(`http://127.0.0.1:${app.port}/api/open`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ link: "bao://receipt/absent" }),
    });
    assert.equal(missing.status, 404);
  } finally {
    await browser?.close();
    await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});
