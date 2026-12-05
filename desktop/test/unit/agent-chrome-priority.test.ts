import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { openBaoChromeForProxy } from "../../src/profiles/bao-profile";
import { openCopiedChrome, openCopiedChromeForProxy } from "../../src/profiles/chrome-profile-copy";
import * as launches from "../../src/launch";
import { scaledMs } from "../runtime";

launches.pinTestBrowser();

// ALE-664: macOS runs a renderer with no visible tab at background priority, and a busy Mac starves the agent's background tab.
const KEEP_PRIORITY = "--disable-renderer-backgrounding";

function processes(): { pid: number; ppid: number; pri: number; command: string }[] {
  return execFileSync("ps", ["-axo", "pid=,ppid=,pri=,command="], { encoding: "utf8", maxBuffer: 64 << 20 }).split("\n").flatMap((line) => {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/);
    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), pri: Number(match[3]), command: match[4]! }] : [];
  });
}

async function withSource(run: (sourceRoot: string, home: string, site: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "bao-agent-priority-"));
  const server = createServer((_request, response) => {
    response.setHeader("Content-Type", "text/html");
    response.end("<!doctype html><title>Restored</title><h1>Restored tab</h1>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const site = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const sourceRoot = path.join(root, "source");
    const source = await launches.launchOwnedChrome({ userDataDir: sourceRoot, headless: true });
    await source.pages()[0]!.goto(`${site}/restored`);
    await (await source.newPage()).goto(`${site}/second`);
    await source.close();
    await run(sourceRoot, path.join(root, "home"), site);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(root, { recursive: true, force: true });
  }
}

test("the copy route's Chrome keeps the agent's background tab at normal renderer priority", { timeout: scaledMs(60_000) }, async () => {
  await withSource(async (sourceRoot, home) => {
    const chrome = await openCopiedChromeForProxy({ sourceRoot, directory: "Default", home });
    try {
      const listed = processes();
      const browser = listed.find((row) => row.pid === chrome.pid);
      assert.ok(browser?.command.split(/\s+/).includes(KEEP_PRIORITY), `Chrome started with ${browser?.command}`);
      if (process.platform === "darwin") {
        const { renderers, backgrounded } = await watchRenderers(chrome.pid!);
        assert.ok(renderers >= 2, "the restored tab and the agent's tab have renderers");
        assert.deepEqual(backgrounded, [], "no renderer runs at background priority");
      }
    } finally { await chrome.close(); }
  });
});

test("the Playwright copy route keeps its restored background tab at normal renderer priority", { skip: process.platform !== "darwin", timeout: scaledMs(60_000) }, async () => {
  await withSource(async (sourceRoot, home) => {
    const opened = await openCopiedChrome({ sourceRoot, directory: "Default", home });
    try {
      const profilePids = launches.pidsForDataDir(path.dirname(opened.target.portFile));
      const browser = processes().find((row) => profilePids.includes(row.pid) && !row.command.includes("--type="));
      assert.ok(browser, "the copy's Chrome is running");
      const { renderers, backgrounded } = await watchRenderers(browser.pid);
      assert.ok(renderers >= 2, "both restored tabs have renderers");
      assert.deepEqual(backgrounded, [], "no renderer runs at background priority");
    } finally { await opened.close(); }
  });
});

/** Chrome lowers a hidden renderer's priority shortly after it starts, and macOS then shows it at scheduling priority 4. */
async function watchRenderers(browserPid: number): Promise<{ renderers: number; backgrounded: number[] }> {
  const backgrounded = new Set<number>();
  let renderers = 0;
  for (const deadline = Date.now() + 3000; Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 200))) {
    const rows = processes().filter((row) => row.ppid === browserPid && row.command.includes("--type=renderer"));
    renderers = Math.max(renderers, rows.length);
    for (const row of rows) if (row.pri <= 4) backgrounded.add(row.pid);
  }
  return { renderers, backgrounded: [...backgrounded] };
}

test("the Bao-profile route's Chrome keeps its renderers at normal priority", { timeout: scaledMs(60_000) }, async () => {
  await withSource(async (sourceRoot, home) => {
    const chrome = await openBaoChromeForProxy({ sourceRoot, directory: "Default", home });
    try {
      const command = processes().find((row) => row.pid === chrome.pid)?.command;
      assert.ok(command?.split(/\s+/).includes(KEEP_PRIORITY), `Chrome started with ${command}`);
    } finally { await chrome.close(); }
  });
});
