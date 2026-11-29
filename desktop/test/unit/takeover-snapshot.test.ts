import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { readDevToolsActivePort } from "../../src/cdp-live/endpoint";
import { connectCdp, type CdpSocket } from "../../src/cdp-live/socket";
import { baoAgentProfileDir } from "../../src/engines/bao-profile";
import { closeRetainedChrome } from "../../src/launch";
import { McpClient } from "../../src/eval/mcp-client";
import { laneChildEnv, scaledMs } from "../runtime";

const binary = process.env.AGENT_BROWSER_PROXY_BINARY;

/** The center of the overlay button with this class, once it has a box. The overlay's shadow root is closed, so only DOM.* with pierce reaches it. */
async function overlayButton(cdp: CdpSocket, sessionId: string, name: string): Promise<{ x: number; y: number }> {
  const deadline = Date.now() + scaledMs(10_000);
  while (Date.now() < deadline) {
    const { nodes } = await cdp.send<{ nodes: { nodeId: number; nodeName: string; attributes?: string[] }[] }>("DOM.getFlattenedDocument", { depth: -1, pierce: true }, sessionId);
    const button = nodes.find((node) => node.nodeName === "BUTTON" && (node.attributes ?? []).some((value) => value.split(" ").includes(name)));
    const box = button && await cdp.send<{ model: { content: number[] } }>("DOM.getBoxModel", { nodeId: button.nodeId }, sessionId).catch(() => undefined);
    if (box) {
      const [left, top, , , right, bottom] = box.model.content;
      return { x: (left! + right!) / 2, y: (top! + bottom!) / 2 };
    }
    await delay(100);
  }
  throw new Error(`the overlay showed no ${name} button`);
}

async function press(cdp: CdpSocket, sessionId: string, point: { x: number; y: number }): Promise<void> {
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 }, sessionId);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 }, sessionId);
}

test("after the owner takes the tab and clicks Done, the agent's snapshot still leaves out Bao's overlay", { skip: !binary, timeout: scaledMs(90_000) }, async (t) => {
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
  const command = async (name: string, args: string[] = []) => {
    const result = await client.call("agent_browser", { command: name, args, ...(name === "open" ? { browser: "bao", task: "Confirm the order" } : {}), ...(run ? { run_id: run } : {}) });
    const named = result.structuredContent?.run_id;
    run = (typeof named === "string" ? named : /^Run (\S+)/m.exec(result.text)?.[1]) ?? run;
    assert.equal(result.isError, false, result.text);
    return result;
  };
  const overlayLines = (text: string) => text.split("\n").filter((line) => /Disconnect|StaticText "Bao"|You're in control/.test(line));
  try {
    await client.handshake();
    await command("open", [site]);
    assert.deepEqual(overlayLines((await command("snapshot")).text), [], "the overlay is out of the first snapshot");

    const endpoint = await readDevToolsActivePort(path.join(baoAgentProfileDir(home), "DevToolsActivePort"));
    owner = await connectCdp(endpoint.port, endpoint.browserPath);
    const { targetInfos } = await owner.send<{ targetInfos: { targetId: string; type: string; url: string }[] }>("Target.getTargets");
    const tab = targetInfos.find((target) => target.type === "page" && target.url === site);
    assert.ok(tab, "the agent's tab shows the order page");
    const { sessionId } = await owner.send<{ sessionId: string }>("Target.attachToTarget", { targetId: tab.targetId, flatten: true });
    await owner.send("DOM.enable", {}, sessionId);

    // The owner clicks the page to take the tab, the agent waits, and the owner clicks Done on the pill.
    await press(owner, sessionId, { x: 400, y: 400 });
    const done = await overlayButton(owner, sessionId, "done");
    const waited = command("wait_for_owner", ["20000"]);
    await delay(500);
    await press(owner, sessionId, done);
    const handedBack = await waited;
    assert.equal(handedBack.structuredContent?.outcome, "recording", handedBack.text);

    const after = await command("snapshot");
    assert.match(after.text, /Confirm order/);
    assert.deepEqual(overlayLines(after.text), [], "the overlay stays out of the snapshot after Done");
    await command("close");
  } finally {
    owner?.close();
    await client.close();
    await closeRetainedChrome(baoAgentProfileDir(home));
    server.close();
    await rm(root, { recursive: true, force: true });
    t.diagnostic(`bao mcp stderr: ${client.stderr.join("").slice(-2000)}`);
  }
});
