import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import * as currentChrome from "../../src/cdp-live/current-chrome";
import { readDevToolsActivePort } from "../../src/cdp-live/endpoint";
import { shareConnection } from "../../src/cdp-live/shared-connection";
import { connectCdp, type CdpSocket } from "../../src/cdp-live/socket";
import { AgentBrowserProxy } from "../../src/engines/agent-browser-proxy";
import type { RecordedAgentBrowserCommand } from "../../src/engines/agent-browser-record";
import * as profileCopy from "../../src/profiles/chrome-profile-copy";
import { Library } from "../../src/v1/store";
import { launchOwnedChromeEndpoint, pinTestBrowser } from "../../src/launch";
import { chromeProfiles } from "../support/chrome-profiles";
import { snapshotRefs } from "../helpers/driver";
import { scaledMs } from "../runtime";
import { replyOf } from "../support/command-reply";

pinTestBrowser();

const binary = process.env.AGENT_BROWSER_PROXY_BINARY;

const TASK = `<!doctype html><title>Task</title><input id=q aria-label=Name><button id=b>Save</button><p id=out>not clicked</p>
<script>let frames=0;(function f(){frames++;requestAnimationFrame(f)})();b.onclick=()=>{out.textContent='clicked, typed: '+q.value};</script>`;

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

test("Running Chrome open returns once the page is usable while an image never finishes, and still waits for an image that does", { skip: !binary, timeout: scaledMs(90_000) }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-current-ready-"));
  const hung: import("node:http").ServerResponse[] = [];
  const server = createServer((request, response) => {
    if (request.url?.startsWith("/hung.png")) { hung.push(response); return; }
    if (request.url === "/slow.png") { setTimeout(() => response.end(), 1500); return; }
    if (request.url === "/broken") { request.socket.destroy(); return; }
    response.setHeader("content-type", "text/html");
    response.end(`<!doctype html><title>News</title><h1>Loading</h1>
      <button id=read onclick="this.textContent='Read'">Read article</button><img src=${request.url === "/slow" ? "/slow.png" : `/hung.png?${request.url}`} alt="">
      <script>addEventListener('DOMContentLoaded', () => document.querySelector('h1').textContent = 'Ready to read')</script>`);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await chromeProfiles(path.join(root, "chrome"));
  // Chrome's built-in extension workers start at their own pace, so this Chrome runs none.
  const chrome = await launchOwnedChromeEndpoint({ userDataDir: path.join(root, "chrome"), headless: true,
    args: ["--no-startup-window", "--disable-component-extensions-with-background-pages"] });
  const endpoint = await readDevToolsActivePort(chrome.portFile);
  const cdp = await connectCdp(endpoint.port, endpoint.browserPath);
  const probe = await connectCdp(endpoint.port, endpoint.browserPath);
  t.mock.method(profileCopy, "chromeProfilesRoot", () => root);
  t.mock.method(currentChrome, "openCurrentChrome", async () => {
    const shared = await shareConnection(cdp);
    return { pid: 7, executable: pinTestBrowser(), root: path.join(root, "chrome"), endpoint: shared.endpoint, cdp, closed: cdp.disconnected,
      isClosed: () => !cdp.isOpen, detach: () => { shared.close(); cdp.close(); } };
  });
  const proxy = new AgentBrowserProxy({ home: path.join(root, "home"), sourceRoot: path.join(root, "chrome"), executable: binary });
  const read = async (url: string, expression: string) => {
    const { targetInfos } = await probe.send<{ targetInfos: { targetId: string; url: string }[] }>("Target.getTargets");
    return evaluate<string>(probe, targetInfos.find(target => target.url === url)!.targetId, expression);
  };
  try {
    // The owner's tab. Bao reads the profile from a hidden chrome://version tab, which Chrome refuses while it has no tab
    // or worker to debug. Bao then opens its task tab through Chrome's command line, a headed launch the guard refuses.
    await probe.send("Target.createTarget", { url: "about:blank" });
    for (const route of ["/first", "/next"]) {
      const { results: [opened] } = await replyOf(proxy.execute("open", [`${base}${route}`], { browser: route === "/first" ? "current" : undefined, runId: proxy.activeRunId }));
      assert.equal(opened!.exitCode, 0, opened!.stderr);
      assert.equal(opened!.stdout, `✓ News\n  ${base}${route}\n`);
      assert.equal(await read(`${base}${route}`, "document.readyState"), "interactive", "the image still loads");
      const { results: [snapshot] } = await replyOf(proxy.execute("snapshot", [], { runId: proxy.activeRunId }));
      assert.match(snapshot!.stdout, /Ready to read/);
      const { results: [clicked] } = await replyOf(proxy.execute("click", ["#read"], { runId: proxy.activeRunId }));
      assert.equal(clicked!.exitCode, 0, clicked!.stderr);
      assert.equal(await read(`${base}${route}`, "document.querySelector('#read').textContent"), "Read");
    }
    assert.equal(hung.length, 2);

    const { results: [slow] } = await replyOf(proxy.execute("open", [`${base}/slow`], { runId: proxy.activeRunId }));
    assert.equal(slow!.exitCode, 0, slow!.stderr);
    assert.equal(await read(`${base}/slow`, "document.readyState"), "complete", "an image that finishes still holds the open until load");

    const { results: [broken] } = await replyOf(proxy.execute("open", [`${base}/broken`], { runId: proxy.activeRunId }));
    assert.notEqual(broken!.exitCode, 0, "a failed navigation still fails the open");
    assert.match(broken!.stderr, /ERR_EMPTY_RESPONSE/);
  } finally {
    await proxy.end();
    probe.close();
    cdp.close();
    await chrome.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test("the owner's Chrome keeps its active tab while the agent works in a background task tab", { skip: !binary, timeout: scaledMs(60_000) }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-current-background-"));
  const server = createServer((request, response) => {
    response.setHeader("content-type", "text/html");
    response.end(request.url === "/task" ? TASK : "<!doctype html><title>Owner</title><h1>Owner tab</h1>");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await chromeProfiles(path.join(root, "chrome"));
  const chrome = await launchOwnedChromeEndpoint({ userDataDir: path.join(root, "chrome"), headless: true, args: ["--no-startup-window"] });
  const endpoint = await readDevToolsActivePort(chrome.portFile);
  const cdp = await connectCdp(endpoint.port, endpoint.browserPath);
  const probe = await connectCdp(endpoint.port, endpoint.browserPath);
  t.mock.method(profileCopy, "chromeProfilesRoot", () => root);
  t.mock.method(currentChrome, "openCurrentChrome", async () => {
    const shared = await shareConnection(cdp);
    return { pid: 7, executable: pinTestBrowser(), root: path.join(root, "chrome"), endpoint: shared.endpoint, cdp, closed: cdp.disconnected,
      isClosed: () => !cdp.isOpen, detach: () => { shared.close(); cdp.close(); } };
  });
  const proxy = new AgentBrowserProxy({ home: path.join(root, "home"), sourceRoot: path.join(root, "chrome"), executable: binary });
  try {
    const { owner, ownerState } = await openOwnerTab(probe, `${base}/owner`);

    const opened = (await replyOf(proxy.execute("open", [`${base}/task`], { browser: "current" }))).results;
    assert.equal(opened[0]!.exitCode, 0, opened[0]!.stderr);
    for (const [command, args] of [["fill", ["#q", "Ada"]], ["click", ["#b"]]] as const) {
      const { results: [result] } = await replyOf(proxy.execute(command, [...args], { runId: proxy.activeRunId }));
      assert.equal(result!.exitCode, 0, result!.stderr);
    }
    const { targetInfos } = await probe.send<{ targetInfos: { targetId: string; url: string }[] }>("Target.getTargets");
    const task = targetInfos.find(target => target.url === `${base}/task`)?.targetId;
    assert.ok(task, "the agent drove a task tab of its own");
    const windowOf = async (targetId: string) => (await probe.send<{ windowId: number }>("Browser.getWindowForTarget", { targetId })).windowId;
    assert.notEqual(await windowOf(task), await windowOf(owner), "the task tab opens in a window of its own, not the owner's");
    assert.deepEqual(await evaluate(probe, task, `new Promise(resolve => { const start = frames; setTimeout(() => resolve({
      text: out.textContent, visibility: document.visibilityState, painting: frames > start }), 300); })`),
    { text: "clicked, typed: Ada", visibility: "visible", painting: true }, "focus emulation keeps the background task tab live");
    assert.deepEqual(await ownerState(), { visibility: "visible", events: [] }, "the owner's tab never left the front");

    assert.equal((await replyOf(proxy.execute("close", [], { runId: proxy.activeRunId }))).results[0]!.exitCode, 0);
    const deadline = Date.now() + scaledMs(2000);
    let pages: string[] = [];
    while (Date.now() < deadline) {
      pages = (await probe.send<{ targetInfos: { targetId: string; type: string }[] }>("Target.getTargets")).targetInfos
        .filter(target => target.type === "page").map(target => target.targetId);
      if (!pages.includes(task)) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.deepEqual(pages, [owner], "only the task tab closes");
    assert.deepEqual(await ownerState(), { visibility: "visible", events: [] });
    const run = new Library(path.join(root, "home")).listRuns()[0]!;
    assert.deepEqual([run.video, run.videoStartedAt], [undefined, undefined], "a Running Chrome run records no tab video");
    const shots = run.steps.map((step) => { const s = step as { native?: { command?: string }; afterShot?: string; afterShotError?: string }; return [s.native?.command, s.afterShot ? true : s.afterShotError]; });
    assert.deepEqual(shots, [["open", true], ["fill", true], ["click", true], ["close", "Session closed; no page remains."]], "each step on the page keeps its picture; close leaves no page");
    assert.deepEqual(await readdir(path.join(root, "home")).then((names) => names.includes("videos")), false);
  } finally {
    await proxy.end();
    probe.close();
    cdp.close();
    await chrome.close();
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("on the owner's Chrome the agent keeps its task tab when the owner opens a tab, and follows a tab its own click opens", { skip: !binary, timeout: scaledMs(60_000) }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-current-tabs-"));
  const server = createServer((request, response) => {
    response.setHeader("content-type", "text/html");
    response.end(request.url === "/task" ? `${TASK}<a id=pop href=/popup target=_blank>Details</a>`
      : request.url === "/popup" ? "<!doctype html><title>Details</title><h1>Popup page</h1>" : "<!doctype html><title>Owner</title><h1>Owner tab</h1>");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await chromeProfiles(path.join(root, "chrome"));
  const chrome = await launchOwnedChromeEndpoint({ userDataDir: path.join(root, "chrome"), headless: true, args: ["--no-startup-window"] });
  const endpoint = await readDevToolsActivePort(chrome.portFile);
  const cdp = await connectCdp(endpoint.port, endpoint.browserPath);
  const probe = await connectCdp(endpoint.port, endpoint.browserPath);
  t.mock.method(profileCopy, "chromeProfilesRoot", () => root);
  t.mock.method(currentChrome, "openCurrentChrome", async () => {
    const shared = await shareConnection(cdp);
    return { pid: 7, executable: pinTestBrowser(), root: path.join(root, "chrome"), endpoint: shared.endpoint, cdp, closed: cdp.disconnected,
      isClosed: () => !cdp.isOpen, detach: () => { shared.close(); cdp.close(); } };
  });
  const proxy = new AgentBrowserProxy({ home: path.join(root, "home"), sourceRoot: path.join(root, "chrome"), executable: binary });
  try {
    await openOwnerTab(probe, `${base}/owner`);
    const opened = (await replyOf(proxy.execute("open", [`${base}/task`], { browser: "current" }))).results;
    assert.equal(opened[0]!.exitCode, 0, opened[0]!.stderr);
    const lines = opened[1]!.stdout.trim().split("\n");
    assert.deepEqual(lines.map(line => line.includes("(Bao task tab)")), lines.map(line => line.includes(`${base}/task`)), opened[1]!.stdout);

    await probe.send("Target.createTarget", { url: `${base}/owner?new` });
    for (const [command, args] of [["fill", ["#q", "Ada"]], ["click", ["#b"]]] as const) {
      const { results: [result] } = await replyOf(proxy.execute(command, [...args], { runId: proxy.activeRunId }));
      assert.equal(result!.exitCode, 0, result!.stderr);
    }
    const { targetInfos } = await probe.send<{ targetInfos: { targetId: string; url: string }[] }>("Target.getTargets");
    const task = targetInfos.find(target => target.url === `${base}/task`)!.targetId;
    assert.equal(await evaluate(probe, task, "out.textContent"), "clicked, typed: Ada", "the tab the owner opened did not take the agent");

    assert.equal((await replyOf(proxy.execute("click", ["#pop"], { runId: proxy.activeRunId }))).results[0]!.exitCode, 0);
    const { results: [read] } = await replyOf(proxy.execute("snapshot", [], { runId: proxy.activeRunId }));
    assert.match(read!.stdout, /Popup page/, "the agent follows the tab its click opened");
  } finally {
    await proxy.end();
    probe.close();
    cdp.close();
    await chrome.close();
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

const STATEMENT_PDF = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";
const FILES = `<!doctype html><title>Statements</title>
<button id=make onclick="const i=document.createElement('input');i.type='file';i.onchange=()=>i.files[0].text().then(t=>fetch('/uploaded?via=button&name='+i.files[0].name,{method:'POST',body:t}));i.click()">Upload Statement</button>
<label id=lab>Attach W-2<input type=file style=display:none onchange="this.files[0].text().then(t=>fetch('/uploaded?via=label&name='+this.files[0].name,{method:'POST',body:t}))"></label>
<a id=attach href=/attachment>Export CSV</a> <a id=newtab href=/statement.pdf target=_blank>October statement</a> <a id=same href=/statement.pdf>View statement</a>`;

test("on the owner's Chrome the agent uploads through an upload button and downloads a file or a PDF Chrome shows, and his own downloads stay his", { skip: !binary, timeout: scaledMs(120_000) }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-current-files-"));
  const uploads: string[] = [];
  const server = createServer((request, response) => {
    if (request.url === "/statement.pdf") { response.setHeader("content-type", "application/pdf"); response.end(STATEMENT_PDF); return; }
    if (request.url === "/attachment") { response.setHeader("content-disposition", "attachment; filename=export.csv"); response.end("a,b\n1,2\n"); return; }
    if (request.url === "/missing") { response.writeHead(404); response.end("missing"); return; }
    if (request.url?.startsWith("/uploaded")) {
      let body = "";
      request.on("data", (chunk: Buffer) => { body += chunk.toString(); });
      request.on("end", () => { uploads.push(`${new URL(request.url!, "http://x").search} ${body}`); response.end("ok"); });
      return;
    }
    response.setHeader("content-type", "text/html");
    response.end(request.url === "/files" ? FILES : "<!doctype html><title>Owner</title><h1>Owner tab</h1>");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const other = createServer((request, response) => {
    if (request.url === "/statement.pdf") { response.setHeader("content-type", "application/pdf"); response.end(STATEMENT_PDF); return; }
    response.writeHead(404); response.end();
  });
  await new Promise<void>(resolve => other.listen(0, "127.0.0.1", resolve));
  const cross = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
  await chromeProfiles(path.join(root, "chrome"));
  const chrome = await launchOwnedChromeEndpoint({ userDataDir: path.join(root, "chrome"), headless: true, args: ["--no-startup-window"] });
  const endpoint = await readDevToolsActivePort(chrome.portFile);
  const cdp = await connectCdp(endpoint.port, endpoint.browserPath);
  const probe = await connectCdp(endpoint.port, endpoint.browserPath);
  t.mock.method(profileCopy, "chromeProfilesRoot", () => root);
  t.mock.method(currentChrome, "openCurrentChrome", async () => {
    const shared = await shareConnection(cdp);
    return { pid: 7, executable: pinTestBrowser(), root: path.join(root, "chrome"), endpoint: shared.endpoint, cdp, closed: cdp.disconnected,
      isClosed: () => !cdp.isOpen, detach: () => { shared.close(); cdp.close(); } };
  });
  const home = path.join(root, "home");
  const proxy = new AgentBrowserProxy({ home, sourceRoot: path.join(root, "chrome"), executable: binary });
  const w2 = path.join(root, "w2.pdf");
  await writeFile(w2, "W-2 bytes");
  const run = async (command: string, args: string[]) => {
    const { results: [result] } = await replyOf(proxy.execute(command, args, { runId: proxy.activeRunId }));
    assert.equal(result!.exitCode, 0, `${command} ${args.join(" ")}: ${result!.stderr}`);
    return result!.stdout;
  };
  try {
    const { owner, ownerState } = await openOwnerTab(probe, `${base}/owner`);
    assert.equal((await replyOf(proxy.execute("open", [`${base}/files`], { browser: "current" }))).results[0]!.exitCode, 0);
    const downloads = path.join(home, "downloads", proxy.activeRunId!);

    assert.match(await run("download", ["#attach", "export.csv"]), /Download saved to .+export\.csv/);
    assert.equal(await readFile(path.join(downloads, "export.csv"), "utf8"), "a,b\n1,2\n");

    const [button] = snapshotRefs(await run("snapshot", ["-i"]), /button "Upload Statement"/);
    assert.ok(button);
    assert.match(await run("upload", [`@${button}`, "export.csv"]), /file chooser the click opened/);
    await run("upload", ["#lab", w2]);
    const until = Date.now() + scaledMs(5000);
    while (uploads.length < 2 && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual(uploads.sort(), ["?via=button&name=export.csv a,b\n1,2\n", "?via=label&name=w2.pdf W-2 bytes"], "the page read both files, and no file panel opened");

    assert.deepEqual(await ownerState(), { visibility: "visible", events: [] }, "a download and both uploads leave the owner's tab in front");
    assert.match(await run("download", ["#newtab", "october.pdf"]), /did not open a tab/);
    assert.equal(await readFile(path.join(downloads, "october.pdf"), "utf8"), STATEMENT_PDF);
    const statementTabs = async () => (await probe.send<{ targetInfos: { type: string; url: string }[] }>("Target.getTargets")).targetInfos
      .filter(target => target.type === "page" && target.url.endsWith("/statement.pdf")).length;
    assert.equal(await statementTabs(), 0, "a link download opens no viewer tab");
    assert.deepEqual(await ownerState(), { visibility: "visible", events: [] }, "a new-tab link download does not switch the owner's tab");

    await evaluate(probe, owner, `(() => { const a = document.createElement('a'); a.href = '/attachment'; document.body.append(a); a.click(); })()`);
    await new Promise(resolve => setTimeout(resolve, 1000));
    assert.deepEqual((await readdir(downloads)).sort(), ["export.csv", "october.pdf"], "the owner's own download did not land in Bao's folder");

    assert.match(await run("download", ["#same", "viewed.pdf"]), /did not open a tab/);
    assert.equal(await readFile(path.join(downloads, "viewed.pdf"), "utf8"), STATEMENT_PDF);
    const stayed = (await probe.send<{ targetInfos: { type: string; url: string; targetId: string }[] }>("Target.getTargets")).targetInfos
      .find(target => target.type === "page" && target.url.endsWith("/files"));
    assert.ok(stayed, "a same-tab link download leaves the agent on its page");
    await evaluate(probe, stayed.targetId, `(() => { const a = document.createElement("a"); a.id = "cross"; a.href = ${JSON.stringify(`${cross}/statement.pdf`)}; a.target = "_blank"; a.textContent = "Cross"; document.body.append(a); })()`);
    assert.match(await run("download", ["#cross", "cross.pdf"]), /background tab/);
    assert.equal(await readFile(path.join(downloads, "cross.pdf"), "utf8"), STATEMENT_PDF);
    assert.deepEqual(await ownerState(), { visibility: "visible", events: [] }, "a cross-origin link opens in a background tab and does not switch the owner's tab");
    await evaluate(probe, stayed.targetId, `(() => {
      for (const [id, href] of [["signed", "/gate"], ["denied", "/missing"]]) {
        const a = document.createElement("a");
        a.id = id; a.href = href; a.textContent = id;
        a.addEventListener("click", (event) => { event.preventDefault(); location.href = "/attachment"; });
        document.body.append(a);
      }
    })()`);
    for (const [selector, name] of [["#signed", "signed.csv"], ["#denied", "denied.csv"]] as const) {
      const saved = await run("download", [selector, name]);
      assert.match(saved, /Download saved/);
      assert.doesNotMatch(saved, /did not open a tab/);
      assert.equal(await readFile(path.join(downloads, name), "utf8"), "a,b\n1,2\n");
    }
    assert.deepEqual(await ownerState(), { visibility: "visible", events: [] }, "a click handler that builds the real file still downloads, and the owner's tab stays visible");
    const stored = new Library(home).listRuns()[0]!;
    const moved = (stored.steps as RecordedAgentBrowserCommand[]).flatMap((step) => step.transfer ? [step.transfer] : []);
    assert.deepEqual(moved.map((item) => [item.command, item.source, "url" in item ? item.url : undefined, item.files.map((file) => file.path)]), [
      ["download", "link", `${base}/attachment`, [path.join(downloads, "export.csv")]],
      ["upload", "file-chooser", undefined, [path.join(downloads, "export.csv")]],
      ["upload", "file-chooser", undefined, [w2]],
      ["download", "link", `${base}/statement.pdf`, [path.join(downloads, "october.pdf")]],
      ["download", "link", `${base}/statement.pdf`, [path.join(downloads, "viewed.pdf")]],
      ["download", "pdf-viewer", `${cross}/statement.pdf`, [path.join(downloads, "cross.pdf")]],
      ["download", "download", `${base}/attachment`, [path.join(downloads, "signed.csv")]],
      ["download", "download", `${base}/attachment`, [path.join(downloads, "denied.csv")]],
    ], "the run says how each file moved");
  } finally {
    await proxy.end();
    probe.close();
    cdp.close();
    await chrome.close();
    server.close();
    other.close();
    await rm(root, { recursive: true, force: true });
  }
});

// Headless Chrome does not join a second profile window to this process. A second browser context on the same
// debugging port is how remote debugging lists another profile's tabs. The same-profile tab is one the owner opened.
test("Running Chrome open returns only Bao's task tab, not every profile's tabs", { skip: !binary, timeout: scaledMs(90_000) }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-open-tab-dump-"));
  const userData = path.join(root, "chrome");
  await chromeProfiles(userData, {
    Default: { name: "Personal" },
    "Profile 1": { name: "Work" },
    "Profile 2": { name: "Other" },
  });
  const server = createServer((request, response) => {
    response.setHeader("content-type", "text/html");
    const url = request.url ?? "/";
    response.end(`<!doctype html><title>${url.startsWith("/task") ? "Task" : "Other"}</title><p>${url}</p>`);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const sameProfileSecret = `${base}/mail?id=personal-gmail-secret`;
  const otherProfileSecret = `${base}/oauth?code=live-oauth-code`;
  const chrome = await launchOwnedChromeEndpoint({
    userDataDir: userData, headless: true, args: ["--profile-directory=Profile 1"],
  });
  const endpoint = await readDevToolsActivePort(chrome.portFile);
  const cdp = await connectCdp(endpoint.port, endpoint.browserPath);
  const probe = await connectCdp(endpoint.port, endpoint.browserPath);
  t.mock.method(profileCopy, "chromeProfilesRoot", () => userData);
  t.mock.method(currentChrome, "openCurrentChrome", async () => {
    const shared = await shareConnection(cdp);
    return { pid: chrome.pid ?? 7, executable: pinTestBrowser(), root: userData, endpoint: shared.endpoint, cdp, closed: cdp.disconnected,
      isClosed: () => !cdp.isOpen, detach: () => { shared.close(); cdp.close(); } };
  });
  const home = path.join(root, "home");
  const proxy = new AgentBrowserProxy({ home, sourceRoot: userData, executable: binary });
  try {
    await probe.send("Target.createTarget", { url: sameProfileSecret });
    const { browserContextId } = await probe.send<{ browserContextId: string }>("Target.createBrowserContext");
    await probe.send("Target.createTarget", { url: otherProfileSecret, browserContextId });
    const { targetInfos } = await probe.send<{ targetInfos: { type: string; url: string }[] }>("Target.getTargets");
    const pages = targetInfos.filter(target => target.type === "page").map(target => target.url);
    assert.ok(pages.includes(sameProfileSecret), pages.join("\n"));
    assert.ok(pages.includes(otherProfileSecret), pages.join("\n"));

    const opened = (await replyOf(proxy.execute("open", [`${base}/task`], { browser: "current", profile: "Profile 1" }))).results;
    assert.equal(opened[0]!.exitCode, 0, opened[0]!.stderr);
    const reply = opened.map(result => `${result.stdout}\n${result.stderr}`).join("\n");
    const tabLines = reply.split("\n").filter(line => /\[[^\]]+\]/.test(line) && line.includes("http"));
    assert.deepEqual(tabLines, tabLines.filter(line => line.includes("(Bao task tab)") && line.includes(`${base}/task`)), reply);
    assert.equal(tabLines.length, 1, reply);
    assert.doesNotMatch(reply, /personal-gmail-secret|live-oauth-code/);

    const listed = (await replyOf(proxy.execute("tab", ["list"], { runId: proxy.activeRunId }))).results;
    const json = (await replyOf(proxy.execute("tab", ["list", "--json"], { runId: proxy.activeRunId }))).results;
    const shown = [listed, json].flat().map(result => `${result.stdout}\n${result.stderr}`).join("\n");
    assert.doesNotMatch(shown, /personal-gmail-secret|live-oauth-code/);
    assert.match(shown, /\(Bao task tab\)/);

    const run = new Library(home).readRun(proxy.activeRunId!);
    const recorded = JSON.stringify(run);
    assert.doesNotMatch(recorded, /personal-gmail-secret|live-oauth-code/);
    assert.match(recorded, /\(Bao task tab\)/);
  } finally {
    await proxy.end();
    probe.close();
    cdp.close();
    await chrome.close();
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});
