import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import * as currentChrome from "../../src/cdp-live/current-chrome";
import { readDevToolsActivePort } from "../../src/cdp-live/endpoint";
import { shareConnection } from "../../src/cdp-live/shared-connection";
import { connectCdp, type CdpSocket } from "../../src/cdp-live/socket";
import * as profileCopy from "../../src/engines/chrome-profile-copy";
import { startApp } from "../../src/app/server";
import { launchOwnedChromeEndpoint, pinTestBrowser } from "../../src/launch";
import type { WorkflowStep } from "../../src/v1/schema";
import { targetFor, testWorkflow } from "../support/workflow";
import { chromeProfiles } from "../support/chrome-profiles";
import { scaledMs } from "../runtime";

pinTestBrowser();
// Replay takes page pictures, and Linux Chromium never answers Page.captureScreenshot for a background tab. The current route is Mac-only.
const replaySkip = process.platform !== "darwin" && "replay pictures of a background tab hang on Linux Chromium";

const TASK = `<!doctype html><title>Task</title><input id=q aria-label=Name><button id=b>Save</button><p id=out>not clicked</p>
<script>let frames=0;(function f(){frames++;requestAnimationFrame(f)})();b.onclick=()=>{out.textContent='clicked, typed: '+q.value};</script>`;

const target = (id: string, role: string) => targetFor({ surface: "dom", role, id, path: [] });
const FILL: WorkflowStep = { id: "fill", index: 0, action: "type", caption: { text: "Fill name" }, heal: "never", text: { literal: "Ada" }, target: target("q", "textbox"), timeoutMs: 5000 };
const SAVE: WorkflowStep = { id: "save", index: 0, action: "click", caption: { text: "Save" }, heal: "never", target: target("b", "button"),
  check: { kind: "text", match: "clicked, typed: Ada", timeoutMs: 5000 }, timeoutMs: 5000 };
const HOLD: WorkflowStep = { id: "apply", index: 0, action: "handoff", reason: "owner-press", caption: { text: "Confirm before Save" }, target: target("b", "button"),
  check: { kind: "text", match: "never", timeoutMs: 1000 }, timeoutMs: 1000 };

async function evaluate<T>(cdp: CdpSocket, targetId: string, expression: string): Promise<T> {
  const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
  try {
    const { result } = await cdp.send<{ result: { value: T } }>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, sessionId);
    return result.value;
  } finally { await cdp.send("Target.detachFromTarget", { sessionId }); }
}

// Opens the owner's tab and records its blur and visibility changes once the page, not the initial about:blank, is loaded.
async function openOwnerTab(probe: CdpSocket, url: string) {
  const { targetId: owner } = await probe.send<{ targetId: string }>("Target.createTarget", { url });
  while (await evaluate(probe, owner, "document.readyState === 'complete' && location.href") !== url) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(await evaluate(probe, owner, `window.ownerEvents = [];
    document.addEventListener('visibilitychange', () => ownerEvents.push(document.visibilityState));
    addEventListener('blur', () => ownerEvents.push('blur')); document.visibilityState`), "visible");
  const ownerState = () => evaluate<{ visibility: string; events: string[] }>(probe, owner, "({ visibility: document.visibilityState, events: window.ownerEvents })");
  return { owner, ownerState };
}

test("app Replay on the owner's Chrome works in a background tab and shows it only when it holds for the owner", { skip: replaySkip, timeout: scaledMs(180_000) }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-current-app-replay-"));
  const server = createServer((request, response) => {
    response.setHeader("content-type", "text/html");
    response.end(request.url === "/task" ? TASK : "<!doctype html><title>Owner</title><h1>Owner tab</h1>");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await chromeProfiles(path.join(root, "chrome"));
  const chrome = await launchOwnedChromeEndpoint({ userDataDir: path.join(root, "chrome"), headless: true, args: ["--no-startup-window"] });
  const endpoint = await readDevToolsActivePort(chrome.portFile);
  const probe = await connectCdp(endpoint.port, endpoint.browserPath);
  t.mock.method(profileCopy, "chromeProfilesRoot", () => root);
  t.mock.method(currentChrome, "openCurrentChrome", async () => {
    const cdp = await connectCdp(endpoint.port, endpoint.browserPath);
    const shared = await shareConnection(cdp);
    return { pid: 7, executable: pinTestBrowser(), root: path.join(root, "chrome"), endpoint: shared.endpoint, cdp, closed: cdp.disconnected,
      isClosed: () => !cdp.isOpen, detach: () => { shared.close(); cdp.close(); } };
  });
  const app = await startApp({ home: path.join(root, "home"), port: 0, extensionHost: false, chromeProfilesRoot: path.join(root, "chrome") });
  const url = (route: string) => `http://127.0.0.1:${app.port}${route}`;
  const replay = (id: string) => fetch(url("/api/replay"), { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, browser: "current", args: {} }), signal: t.signal }).then(response => response.json() as Promise<{ status: string }>);
  const workflow = (steps: WorkflowStep[]): string => {
    const id = `app-replay-${steps.length}`;
    app.library.save(testWorkflow({ id, name: "Background app replay", startUrl: `${base}/task`, steps }));
    return id;
  };
  let held: Promise<{ status: string }> | undefined;
  try {
    const { ownerState } = await openOwnerTab(probe, `${base}/owner`);

    assert.equal((await replay(workflow([FILL, SAVE]))).status, "passed");
    assert.deepEqual(await ownerState(), { visibility: "visible", events: [] }, "the owner's tab never left the front");

    held = replay(workflow([FILL, SAVE, HOLD]));
    while ((await ownerState()).visibility !== "hidden" && !t.signal.aborted) await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal((await ownerState()).visibility, "hidden", "a held app Replay brings its tab to the front for the owner");
  } finally {
    const state = await fetch(url("/api/state")).then(response => response.json() as Promise<{ activeRun?: { id: string } }>).catch(() => undefined);
    if (state?.activeRun) await fetch(url("/api/replay/cancel"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ runId: state.activeRun.id }) });
    await held?.catch(() => undefined);
    await app.close();
    probe.close();
    await chrome.close();
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});
