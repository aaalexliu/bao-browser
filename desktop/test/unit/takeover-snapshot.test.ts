import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { OWNER_IN_CONTROL } from "../../../shared/takeover-overlay";
import { readDevToolsActivePort } from "../../src/cdp/endpoint";
import { connectCdp, type CdpSocket } from "../../src/cdp/socket";
import { baoAgentProfileDir } from "../../src/profiles/bao-profile";
import { closeRetainedChrome } from "../../src/chrome/launch";
import type { RecordedAgentBrowserCommand } from "../../src/engines/agent-browser-record";
import { Library } from "../../src/v1/store";
import { McpClient } from "../support/mcp-client";
import { holds, inTime, until } from "../support/wait";
import { laneChildEnv, scaledMs } from "../runtime";

const binary = process.env.AGENT_BROWSER_PROXY_BINARY;

function overlayButton(cdp: CdpSocket, sessionId: string, name: string): Promise<{ x: number; y: number }> {
  return until(`the overlay to show its ${name} button`, async () => {
    const { nodes } = await cdp.send<{ nodes: { nodeId: number; nodeName: string; attributes?: string[] }[] }>("DOM.getFlattenedDocument", { depth: -1, pierce: true }, sessionId);
    const button = nodes.find((node) => node.nodeName === "BUTTON" && (node.attributes ?? []).some((value) => value.split(" ").includes(name)));
    const box = button && await cdp.send<{ model: { content: number[] } }>("DOM.getBoxModel", { nodeId: button.nodeId }, sessionId).catch(() => undefined);
    if (!box) return undefined;
    const [left, top, , , right, bottom] = box.model.content;
    return { x: (left! + right!) / 2, y: (top! + bottom!) / 2 };
  });
}

async function press(cdp: CdpSocket, sessionId: string, point: { x: number; y: number }): Promise<void> {
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 }, sessionId);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 }, sessionId);
}

async function orderPage(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), "bao-takeover-snapshot-"));
  const source = path.join(root, "source");
  const home = path.join(root, "library");
  await mkdir(path.join(source, "Default"), { recursive: true });
  await writeFile(path.join(source, "Local State"), JSON.stringify({ profile: { info_cache: { Default: { name: "Synthetic" } } } }));
  await writeFile(path.join(source, "Default", "Preferences"), "{}");
  const server = createServer((_request, response) => {
    response.setHeader("Content-Type", "text/html");
    response.end("<!doctype html><title>Corner Bakery - Order 4471</title><h1>Order 4471</h1><button>Confirm order</button>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const site = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const env = { ...laneChildEnv("hermetic", process.env), HOME: root, BAO_HOME: home, BAO_AGENT_BROWSER: binary, BAO_AGENT_BROWSER_PROFILE_ROOT: source };
  const client = McpClient.start(env);
  let owner: CdpSocket | undefined;
  let run: string | undefined;
  t.after(async () => {
    owner?.close();
    await client.close();
    await closeRetainedChrome(baoAgentProfileDir(home));
    server.close();
    await rm(root, { recursive: true, force: true });
    t.diagnostic(`bao mcp stderr: ${client.stderr.join("").slice(-2000)}`);
  });
  const command = async (name: string, args: string[] = []) => {
    const result = await client.call("agent_browser", { command: name, args, ...(name === "open" ? { browser: "bao", task: "Confirm the order" } : {}), ...(run ? { run_id: run } : {}) });
    const named = result.structuredContent?.run_id;
    run = (typeof named === "string" ? named : /^Run (\S+)/m.exec(result.text)?.[1]) ?? run;
    assert.equal(result.isError, false, result.text);
    return result;
  };
  await client.handshake();
  await command("open", [site]);
  const ownerTab = async () => {
    const endpoint = await readDevToolsActivePort(path.join(baoAgentProfileDir(home), "DevToolsActivePort"));
    const cdp = owner = await connectCdp(endpoint.port, endpoint.browserPath);
    const { targetInfos } = await cdp.send<{ targetInfos: { targetId: string; type: string; url: string }[] }>("Target.getTargets");
    const tab = targetInfos.find((target) => target.type === "page" && target.url === site);
    assert.ok(tab, "the agent's tab shows the order page");
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId: tab.targetId, flatten: true });
    await cdp.send("DOM.enable", {}, sessionId);
    return {
      take: () => press(cdp, sessionId, { x: 400, y: 400 }),
      goTo: (page: string) => cdp.send("Page.navigate", { url: `${site}${page}` }, sessionId),
      done: async () => press(cdp, sessionId, await overlayButton(cdp, sessionId, "done")),
    };
  };
  const saved = () => new Library(home).readRun(run!);
  return { command, ownerTab, saved };
}

test("after the owner takes the tab and clicks Done, the agent's snapshot still leaves out Bao's overlay", { skip: !binary, timeout: scaledMs(90_000) }, async (t) => {
  const { command, ownerTab, saved } = await orderPage(t);
  const overlayLines = (text: string) => text.split("\n").filter((line) => /Disconnect|StaticText "Bao"|You're in control/.test(line));
  assert.deepEqual(overlayLines((await command("snapshot")).text), [], "the overlay is out of the first snapshot");

  const owner = await ownerTab();
  await owner.take();
  const waited = command("wait_for_owner", ["20000"]);
  await until("the run to wait for the owner", () => saved().status === "needs_human");
  await owner.done();
  const handedBack = await inTime("the wait after Done", waited, 5000);
  assert.equal(handedBack.structuredContent?.outcome, "recording", handedBack.text);

  const after = await command("snapshot");
  assert.match(after.text, /Confirm order/);
  assert.deepEqual(overlayLines(after.text), [], "the overlay stays out of the snapshot after Done");
  await command("close");
});

test("a wait_for_owner in real Chrome outlasts the page the owner opens, and ends at once for a Done before it", { skip: !binary, timeout: scaledMs(90_000) }, async (t) => {
  const { command, ownerTab, saved } = await orderPage(t);
  const owner = await ownerTab();
  const handoffs = () => (saved().steps as RecordedAgentBrowserCommand[]).filter((step) => step.native.command === "handoff").length;

  await owner.take();
  let ended = false;
  const waited = command("wait_for_owner", ["60000"]).finally(() => { ended = true; });
  await until("the run to wait for the owner", () => saved().status === "needs_human");
  await owner.goTo("orders");
  await holds("the wait goes on while the owner has the tab", () => !ended, 2500);
  await owner.done();
  const handedBack = await inTime("the wait after Done", waited, 5000);
  assert.equal(handedBack.structuredContent?.outcome, "recording", handedBack.text);
  await until("the run to note the first hand-back", () => handoffs() === 1);

  await owner.take();
  await until("a snapshot to say the owner has the tab", async () => (await command("snapshot")).text.includes(OWNER_IN_CONTROL));
  await owner.done();
  await until("the run to note the second hand-back", () => handoffs() === 2);
  const late = await inTime("the wait called after Done", command("wait_for_owner", ["60000"]), 5000);
  assert.equal(late.structuredContent?.outcome, "recording", late.text);
  await command("close");
});
