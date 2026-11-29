// Headed proof for ALE-366: Bao profile, take the tab, wait_for_owner, Done, snapshot. Prints both snapshots and saves two screenshots.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const dist = process.env.DIST;
const { readDevToolsActivePort } = require(`${dist}/bao/src/cdp-live/endpoint.js`);
const { connectCdp } = require(`${dist}/bao/src/cdp-live/socket.js`);
const { baoAgentProfileDir } = require(`${dist}/bao/src/engines/bao-profile.js`);
const { McpClient } = require(`${dist}/bao/src/eval/mcp-client.js`);
const laneChildEnv = (_lane, env) => ({ ...env });
const { closeRetainedChrome } = require(`${dist}/bao/src/launch.js`);
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const out = process.env.OUT;

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bao-ale366-proof-"));
  const source = path.join(root, "source");
  const home = path.join(root, "library");
  fs.mkdirSync(path.join(source, "Default"), { recursive: true });
  fs.writeFileSync(path.join(source, "Local State"), JSON.stringify({ profile: { info_cache: { Default: { name: "Synthetic" } } } }));
  fs.writeFileSync(path.join(source, "Default", "Preferences"), "{}");
  const server = http.createServer((_q, r) => { r.setHeader("Content-Type", "text/html"); r.end("<!doctype html><title>Corner Bakery - Order 4471</title><h1>Order 4471</h1><button>Confirm order</button>"); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const site = `http://127.0.0.1:${server.address().port}/`;
  const env = { ...laneChildEnv("hermetic", process.env), HOME: root, BAO_HOME: home, BAO_HEADED: "1", BAO_AGENT_BROWSER: process.env.AGENT_BROWSER_PROXY_BINARY, BAO_AGENT_BROWSER_PROFILE_ROOT: source };
  const client = McpClient.start(env);
  let run;
  const command = async (name, args = []) => {
    const result = await client.call("agent_browser", { command: name, args, ...(name === "open" ? { browser: "bao", task: "Confirm the order" } : {}), ...(run ? { run_id: run } : {}) });
    const named = result.structuredContent && result.structuredContent.run_id;
    run = (typeof named === "string" ? named : (/^Run (\S+)/m.exec(result.text) || [])[1]) || run;
    return result;
  };
  let owner;
  try {
    await client.handshake();
    console.log("$ agent_browser open", site, '(browser: "bao")');
    let opened = await command("open", [site]);
    if (opened.isError) { console.log("# first open failed, retrying:", opened.text.split("\n")[0]); run = undefined; opened = await command("open", [site]); }
    console.log(opened.text.split("\n")[0]);
    console.log("$ agent_browser snapshot   # before the owner takes the tab");
    console.log((await command("snapshot")).text);
    const endpoint = await readDevToolsActivePort(path.join(baoAgentProfileDir(home), "DevToolsActivePort"));
    owner = await connectCdp(endpoint.port, endpoint.browserPath);
    const { targetInfos } = await owner.send("Target.getTargets");
    const tab = targetInfos.find((t) => t.type === "page" && t.url === site);
    const { sessionId } = await owner.send("Target.attachToTarget", { targetId: tab.targetId, flatten: true });
    await owner.send("DOM.enable", {}, sessionId);
    const press = async (p) => {
      await owner.send("Input.dispatchMouseEvent", { type: "mousePressed", ...p, button: "left", clickCount: 1 }, sessionId);
      await owner.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...p, button: "left", clickCount: 1 }, sessionId);
    };
    console.log("# owner clicks the page to take the tab");
    await press({ x: 400, y: 400 });
    let done;
    for (let i = 0; !done && i < 100; i++) {
      const { nodes } = await owner.send("DOM.getFlattenedDocument", { depth: -1, pierce: true }, sessionId);
      const b = nodes.find((n) => n.nodeName === "BUTTON" && (n.attributes || []).includes("done"));
      const box = b && await owner.send("DOM.getBoxModel", { nodeId: b.nodeId }, sessionId).catch(() => undefined);
      if (box) { const c = box.model.content; done = { x: (c[0] + c[4]) / 2, y: (c[1] + c[5]) / 2 }; } else await delay(100);
    }
    const shot = async (name) => fs.writeFileSync(path.join(out, name), Buffer.from((await owner.send("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
    await shot("owner-pill.png");
    console.log("$ agent_browser wait_for_owner 20000");
    const waited = command("wait_for_owner", ["20000"]);
    await delay(1500);
    console.log("# owner clicks Done on the pill");
    await press(done);
    const w = await waited;
    console.log(w.text.split("\n").slice(0, 2).join("\n"), "| outcome:", w.structuredContent && w.structuredContent.outcome);
    await delay(500);
    await shot("after-done.png");
    console.log("$ agent_browser snapshot   # after Done");
    const after = await command("snapshot");
    console.log(after.text);
    console.log("OVERLAY LINES:", JSON.stringify(after.text.split("\n").filter((l) => /Disconnect|StaticText "Bao"|You're in control/.test(l))));
    await command("close");
  } finally {
    if (owner) owner.close();
    await client.close();
    await closeRetainedChrome(baoAgentProfileDir(home)).catch(() => undefined);
    server.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
