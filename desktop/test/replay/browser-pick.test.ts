import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { connect as netConnect, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { startApp } from "../../src/app/server";
import { ChromeFolderDenied } from "../../src/chrome-access";
import { holdDir } from "../../src/cdp-live/chrome-hold";
import { readDevToolsActivePort } from "../../src/cdp-live/endpoint";
import { clientFrame, connectCdp, serverFrame, ServerFrameDecoder, type CdpSocket } from "../../src/cdp-live/socket";
import { ChromeProfileQuestion } from "../../src/engines/browser-pick";
import { launchOwnedChromeEndpoint, pidsForDataDir, pinTestBrowser } from "../../src/launch";
import { openWorkflowBrowser, settingsProfileQuestion } from "../../src/engines/workflow-browser";
import { chromeProfiles, type ProfileNames } from "../support/chrome-profiles";
import { testWorkflow } from "../support/workflow";
import { scaledMs } from "../runtime";

async function chromeRoot(t: TestContext, profiles: ProfileNames, beforeDelete?: { run?: () => Promise<void> }): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "bao-pick-"));
  t.after(async () => {
    try { await beforeDelete?.run?.(); }
    finally {
      await chmod(root, 0o700).catch(() => undefined);
      await rm(root, { recursive: true, force: true });
    }
  });
  return chromeProfiles(root, profiles);
}

test("a saved workflow on a Chrome copy or Running Chrome uses the named or Settings profile, and with several and neither asks", async (t) => {
  const root = await chromeRoot(t, { Default: { name: "Alex" }, "Profile 2": { name: "Work" } });
  for (const browser of ["copy", "current"] as const) {
    const question = await openWorkflowBrowser({ browser, home: root, site: "about:blank", sourceRoot: root }).then(() => undefined, (error: unknown) => error);
    assert.ok(question instanceof ChromeProfileQuestion);
    assert.deepEqual(question.profiles.map((profile) => profile.directory), ["Default", "Profile 2"]);
    assert.match(String(settingsProfileQuestion(question)),
      new RegExp(`^Error: Chrome has 2 profiles in ${root}, so Bao opened nothing\\. .* Pick one in Bao Settings under Technical details, Page engine, Chrome profile, then run the workflow again\\.$`));
    await assert.rejects(openWorkflowBrowser({ browser, home: root, site: "about:blank", sourceRoot: root, directory: "Profile 9" }), /Pick it again in Bao Settings\.$/);
    await assert.rejects(openWorkflowBrowser({ browser, home: root, site: "about:blank", sourceRoot: root, directory: "Profile 2", profile: "Profile 9" }),
      /^Error: Chrome has no profile "Profile 9" in .+\. Choose one of: "Default" \(Alex\); "Profile 2" \(Work\)\.$/);
  }
});

test("an app replay that fails while choosing a profile names the route the owner picked", async (t) => {
  pinTestBrowser();
  const root = await chromeRoot(t, { Default: { name: "Alex" }, "Profile 2": { name: "Work" } });
  const home = await mkdtemp(path.join(tmpdir(), "bao-app-miss-"));
  const app = await startApp({ home, chromeProfilesRoot: root, baoProfile: path.join(home, "chrome-profile"), extensionHost: false });
  t.after(async () => {
    await app.close();
    await rm(home, { recursive: true, force: true });
  });
  app.library.updateSettings({ chromeProfile: "Profile 9" });
  app.library.save(testWorkflow({ id: "hello", startUrl: "about:blank", steps: [] }));
  const response = await fetch(`http://127.0.0.1:${app.port}/api/replay`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "hello", browser: "copy", args: {} }),
  });
  const body = await response.json() as { error?: string };
  assert.equal(response.status, 500);
  assert.match(body.error ?? "", /^Browser: Chrome copy, picked in the Bao app, did not open\. Chrome app: .+ Profile: "Profile 9" in .+\./);
  assert.match(body.error ?? "", /Pick it again in Bao Settings/);
  assert.doesNotMatch(body.error ?? "", /named by the agent/);
});

test("a saved workflow runs in Bao's profile with Chrome's folder refused, and a Chrome copy or Running Chrome stops", { timeout: scaledMs(60_000) }, async (t) => {
  const root = await chromeRoot(t, { Default: { name: "Alex" }, "Profile 2": { name: "Work" } });
  const home = await mkdtemp(path.join(tmpdir(), "bao-pick-home-"));
  pinTestBrowser();
  await chmod(root, 0o000);
  try {
    for (const browser of ["copy", "current"] as const) {
      await assert.rejects(openWorkflowBrowser({ browser, home, site: "about:blank", sourceRoot: root }), ChromeFolderDenied);
    }
    const session = await openWorkflowBrowser({ browser: "bao", home, site: "about:blank", sourceRoot: root });
    try {
      assert.equal(session.kind, "owned");
      const report = session.kind === "owned" ? await session.importLogin?.("https://example.test/", true) : undefined;
      assert.match(report?.error ?? "", new RegExp(`^macOS blocked the app that started Bao from reading Chrome's data \\(EACCES on ${root}\\)\\.`));
    } finally { await session.close(); }
  } finally {
    await chmod(root, 0o700);
    await rm(home, { recursive: true, force: true });
  }
});

async function pageProfile(cdp: CdpSocket, targetId: string): Promise<string> {
  const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
  try {
    await cdp.send("Page.navigate", { url: "chrome://version" }, sessionId);
    for (let tries = 0; tries < 100; tries++) {
      const { result } = await cdp.send<{ result: { value?: string } }>("Runtime.evaluate",
        { expression: "document.getElementById('profile_path')?.textContent || ''", returnByValue: true }, sessionId);
      if (result.value) return result.value;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error("chrome://version never named the profile");
  } finally { await cdp.send("Target.detachFromTarget", { sessionId }).catch(() => undefined); }
}

async function stopHold(dir: string): Promise<void> {
  try {
    const record = JSON.parse(await readFile(path.join(dir, "hold.json"), "utf8")) as { holderPid?: number };
    if (record.holderPid && record.holderPid !== process.pid) process.kill(record.holderPid, "SIGTERM");
  } catch { /* the hold already ended */ }
}

function failedVersionReply(text: string): string | undefined {
  let message: { id?: unknown; method?: unknown; params?: { url?: unknown } };
  try { message = JSON.parse(text) as typeof message; }
  catch { return undefined; }
  if (message.method !== "Target.createTarget" || typeof message.params?.url !== "string" || !message.params.url.startsWith("chrome://version")) return undefined;
  if (typeof message.id !== "number") return undefined;
  return JSON.stringify({ id: message.id, error: { code: -32000, message: "chrome://version failed" } });
}

function approvalGate(upstreamPort: number, browserPath: string, failVersion = false): Promise<{ port: number; accepted: () => number; close: () => void }> {
  let accepted = 0;
  const hanging = new Set<Socket>();
  const upstreams = new Set<Socket>();
  const server = createServer((_request, response) => { response.writeHead(404).end(); });
  server.on("upgrade", (request: IncomingMessage, socket: Socket, head: Buffer) => {
    const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    if (accepted !== 0 || pathname !== browserPath) {
      hanging.add(socket);
      socket.on("close", () => hanging.delete(socket));
      return;
    }
    accepted += 1;
    const upstream = netConnect(upstreamPort, "127.0.0.1");
    upstreams.add(upstream);
    const stop = () => { socket.destroy(); upstream.destroy(); upstreams.delete(upstream); };
    socket.on("error", stop);
    upstream.on("error", stop);
    upstream.on("connect", () => {
      const lines = [`GET ${request.url ?? browserPath} HTTP/1.1`];
      for (const [key, value] of Object.entries(request.headers)) {
        if (value === undefined) continue;
        for (const item of Array.isArray(value) ? value : [value]) lines.push(`${key}: ${item}`);
      }
      upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (!failVersion) {
        if (head.length) upstream.write(head);
        socket.pipe(upstream);
        upstream.pipe(socket);
        return;
      }
      const decoder = new ServerFrameDecoder();
      const take = (chunk: Buffer) => {
        for (const frame of decoder.push(chunk)) {
          const reply = frame.opcode === 1 && frame.text ? failedVersionReply(frame.text) : undefined;
          if (reply) {
            socket.write(serverFrame(1, Buffer.from(reply)));
            continue;
          }
          upstream.write(clientFrame(frame.opcode, frame.payload ?? Buffer.alloc(0)));
        }
      };
      if (head.length) take(head);
      socket.on("data", take);
      upstream.pipe(socket);
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address() as AddressInfo;
      resolve({
        port: address.port,
        accepted: () => accepted,
        close: () => {
          server.close();
          for (const socket of hanging) socket.destroy();
          for (const socket of upstreams) socket.destroy();
        },
      });
    });
  });
}

async function listeningFixture(t: TestContext, args: string[], failVersion = false): Promise<{ root: string; keeper: CdpSocket; homes: string[]; reported: string; accepted: () => number }> {
  pinTestBrowser();
  const beforeDelete: { run?: () => Promise<void> } = {};
  const root = await chromeRoot(t, { Default: { name: "Alex" }, "Profile 1": { name: "Work" } }, beforeDelete);
  const held = holdDir(root);
  const previousFixture = process.env.BAO_CHROME_HOLD_FIXTURE;
  const homes = [await mkdtemp(path.join(tmpdir(), "bao-denied-workflow-")), await mkdtemp(path.join(tmpdir(), "bao-denied-agent-"))];
  let chrome: Awaited<ReturnType<typeof launchOwnedChromeEndpoint>> | undefined;
  let keeper: CdpSocket | undefined;
  let gate: Awaited<ReturnType<typeof approvalGate>> | undefined;
  let pid: number | undefined;
  beforeDelete.run = async () => {
    if (previousFixture === undefined) delete process.env.BAO_CHROME_HOLD_FIXTURE;
    else process.env.BAO_CHROME_HOLD_FIXTURE = previousFixture;
    await chmod(root, 0o700).catch(() => undefined);
    await stopHold(held);
    keeper?.close();
    const closed = chrome?.close();
    if (closed) await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 3000))]);
    if (pid) { try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ } }
    await closed?.catch(() => undefined);
    gate?.close();
    await rm(held, { recursive: true, force: true });
    for (const home of homes) await rm(home, { recursive: true, force: true });
  };
  chrome = await launchOwnedChromeEndpoint({ userDataDir: root, headless: true, args: [...args, "--no-startup-window"] });
  const endpoint = await readDevToolsActivePort(chrome.portFile);
  keeper = await connectCdp(endpoint.port, endpoint.browserPath);
  const keeperTab = await keeper.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", background: true });
  const reported = await pageProfile(keeper, keeperTab.targetId);
  pid = chrome.pid ?? pidsForDataDir(root)[0];
  if (!pid) throw new Error("fixture Chrome has no pid");
  gate = await approvalGate(endpoint.port, endpoint.browserPath, failVersion);
  process.env.BAO_CHROME_HOLD_FIXTURE = JSON.stringify({
    port: gate.port, browserPath: endpoint.browserPath, chromePid: pid, executable: pinTestBrowser(),
  });
  return { root, keeper, homes, reported, accepted: gate.accepted };
}

test("a default workflow uses the listening profile before it falls back", { timeout: scaledMs(120_000) }, async (t) => {
  const { root, keeper, homes, reported, accepted } = await listeningFixture(t, []);
  const directory = path.basename(reported);
  await chmod(path.join(root, "Local State"), 0o000);
  await chmod(path.join(root, "DevToolsActivePort"), 0o000);
  const before = new Set((await keeper.send<{ targetInfos: { targetId: string }[] }>("Target.getTargets")).targetInfos.map((target) => target.targetId));
  const workflow = await openWorkflowBrowser({ browser: "current", why: "the default", home: homes[0]!, site: "about:blank", sourceRoot: root });
  try {
    assert.equal(workflow.kind, "current");
    if (workflow.kind !== "current" || workflow.pick?.route !== "current") throw new Error("the default workflow fell back before asking the listening Chrome");
    assert.equal(workflow.pick.why, "the default");
    assert.equal(workflow.pick.profile.directory, directory);
    const opened = (await keeper.send<{ targetInfos: { targetId: string; type: string; url: string }[] }>("Target.getTargets")).targetInfos
      .filter((target) => target.type === "page" && !before.has(target.targetId));
    assert.equal(opened.some((target) => target.url.includes("chrome://inspect")), false);
    assert.ok(opened.length >= 1, "the default workflow opened a tab");
    assert.ok((await pageProfile(keeper, opened[0]!.targetId)).endsWith(`${path.sep}${directory}`));
  } finally { await workflow.close(); }
  assert.equal(accepted(), 1, "a second debugging connection was not allowed");
});
