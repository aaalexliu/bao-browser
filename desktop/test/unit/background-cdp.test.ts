import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import * as net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import { readDevToolsActivePort } from "../../src/cdp-live/endpoint";
import { connectCdp, serverFrame, ServerFrameDecoder } from "../../src/cdp-live/socket";
import { keepBehind, openBackgroundCdp } from "../../src/engines/background-cdp";
import { launchOwnedChromeEndpoint, pinTestBrowser } from "../../src/launch";
import { scaledMs } from "../runtime";

pinTestBrowser();

test("agent commands that would bring Bao's Chrome forward are answered in place or opened in the background", () => {
  assert.deepEqual(keepBehind({ id: 1, method: "Page.bringToFront", sessionId: "S" }), { reply: {} });
  assert.deepEqual(keepBehind({ id: 2, method: "Target.activateTarget", params: { targetId: "T" } }), { reply: {} });
  assert.deepEqual(keepBehind({ id: 3, method: "Target.createTarget", params: { url: "https://example.test/" } }),
    { forward: { id: 3, method: "Target.createTarget", params: { url: "https://example.test/", background: true } } });
  const navigate = { id: 4, method: "Page.navigate", params: { url: "https://example.test/" }, sessionId: "S" };
  assert.deepEqual(keepBehind(navigate), { forward: navigate });
});

test("a refused Chrome debugging connection is retried before the agent gets a gateway error", { timeout: scaledMs(5_000) }, async () => {
  const chrome = net.createServer();
  let attempts = 0;
  chrome.on("connection", (socket) => {
    attempts += 1;
    if (attempts === 1) {
      socket.destroy();
      return;
    }
    socket.once("data", () => {
      socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
    });
  });
  await new Promise<void>((resolve) => chrome.listen(0, "127.0.0.1", resolve));
  const port = (chrome.address() as net.AddressInfo).port;
  const background = await openBackgroundCdp({ port, browserPath: "/devtools/browser/retry" });
  const socket = new WebSocket(`ws://127.0.0.1:${background.endpoint.port}${background.endpoint.browserPath}`);
  try {
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", () => reject(new Error("agent connection failed")), { once: true });
    });
    assert.equal(attempts, 2);
  } finally {
    socket.close();
    background.close();
    await new Promise<void>((resolve) => chrome.close(() => resolve()));
  }
});

test("the native daemon reads the agent's tab first in Chrome's target list, so its start leaves restored tabs alone", { timeout: scaledMs(5_000) }, async () => {
  // The native daemon starts on the first page in Target.getTargets whose renderer answers, and enables its domains there.
  // Chrome can list a restored tab first; one whose renderer hangs right after that answer held the daemon's start 30 s.
  const targets = [
    { targetId: "RESTORED-1", type: "page", url: "https://restored.test/1" },
    { targetId: "WORKER", type: "service_worker", url: "https://restored.test/sw.js" },
    { targetId: "AGENT", type: "page", url: "about:blank" },
    { targetId: "RESTORED-2", type: "page", url: "https://restored.test/2" },
  ];
  const chrome = net.createServer((socket) => {
    const frames = new ServerFrameDecoder();
    let upgraded = false;
    socket.on("data", (chunk: Buffer) => {
      if (!upgraded) {
        upgraded = true;
        socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
        return;
      }
      for (const frame of frames.push(chunk)) {
        const command = JSON.parse(frame.text!) as { id: number; method: string; sessionId?: string };
        const result = command.method === "Target.getTargets" ? { targetInfos: targets } : {};
        socket.write(serverFrame(1, Buffer.from(JSON.stringify({ id: command.id, result, ...command.sessionId ? { sessionId: command.sessionId } : {} }))));
      }
    });
  });
  await new Promise<void>((resolve) => chrome.listen(0, "127.0.0.1", resolve));
  const background = await openBackgroundCdp({ port: (chrome.address() as net.AddressInfo).port, browserPath: "/devtools/browser/fake" }, "AGENT");
  const socket = new WebSocket(`ws://127.0.0.1:${background.endpoint.port}${background.endpoint.browserPath}`);
  const replies = new Map<number, (result: { targetInfos?: { targetId: string }[] }) => void>();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as { id: number; result: { targetInfos?: { targetId: string }[] } };
    replies.get(message.id)?.(message.result);
  });
  const send = (id: number, method: string) => new Promise<{ targetInfos?: { targetId: string }[] }>((resolve) => {
    replies.set(id, resolve);
    socket.send(JSON.stringify({ id, method, params: {} }));
  });
  try {
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", () => reject(new Error("agent socket failed")), { once: true });
    });
    for (const id of [1, 3]) {
      const { targetInfos } = await send(id, "Target.getTargets");
      assert.deepEqual(targetInfos!.map((target) => target.targetId), ["AGENT", "RESTORED-1", "WORKER", "RESTORED-2"],
        "the agent's tab leads, and the rest keep Chrome's order");
      assert.deepEqual(await send(id + 1, "Browser.getVersion"), {}, "other replies pass through");
    }
  } finally {
    socket.close();
    background.close();
    await new Promise<void>((resolve) => chrome.close(() => resolve()));
  }
});

test("the agent's endpoint keeps Chrome behind, gives each page focus, and hides Bao's own replies", { timeout: scaledMs(60_000) }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-background-cdp-"));
  const chrome = await launchOwnedChromeEndpoint({ userDataDir: path.join(root, "chrome"), headless: true, background: "window" });
  const endpoint = await readDevToolsActivePort(chrome.portFile);
  const background = await openBackgroundCdp(endpoint);
  const direct = await connectCdp(endpoint.port, endpoint.browserPath);
  const socket = new WebSocket(`ws://127.0.0.1:${background.endpoint.port}${background.endpoint.browserPath}`);
  const received: { id?: number; result?: Record<string, unknown>; error?: unknown }[] = [];
  const waiting = new Map<number, (message: { result?: Record<string, unknown>; error?: unknown }) => void>();
  let id = 0;
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as { id?: number; result?: Record<string, unknown>; error?: unknown };
    received.push(message);
    if (message.id !== undefined) waiting.get(message.id)?.(message);
  });
  const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string) => new Promise<Record<string, unknown>>((resolve, reject) => {
    const next = ++id;
    waiting.set(next, (message) => message.error ? reject(new Error(JSON.stringify(message.error))) : resolve(message.result!));
    socket.send(JSON.stringify({ id: next, method, params, ...sessionId ? { sessionId } : {} }));
  });
  try {
    await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
    const { targetInfos } = await send("Target.getTargets") as { targetInfos: { targetId: string; type: string }[] };
    const pages = targetInfos.filter((target) => target.type === "page");
    assert.equal(pages.length, 1, "a background launch opens Bao's one window");
    const first = pages[0]!.targetId;
    const { sessionId } = await send("Target.attachToTarget", { targetId: first, flatten: true }) as { sessionId: string };
    const { sessionId: own } = await direct.send<{ sessionId: string }>("Target.attachToTarget", { targetId: first, flatten: true });
    assert.deepEqual(await direct.send("Runtime.evaluate", { expression: "document.hasFocus()", returnByValue: true }, own),
      { result: { type: "boolean", value: false } }, "a background window's page has no focus of its own");
    assert.deepEqual(await send("Runtime.evaluate", { expression: "document.hasFocus()", returnByValue: true }, sessionId),
      { result: { type: "boolean", value: true } }, "the page acts as if its window had focus");
    assert.deepEqual(await send("Page.bringToFront", {}, sessionId), {});
    assert.deepEqual(await send("Target.activateTarget", { targetId: first }), {});
    const { targetId: second } = await send("Target.createTarget", { url: "about:blank" }) as { targetId: string };
    const windowOf = async (targetId: string) => (await direct.send<{ windowId: number }>("Browser.getWindowForTarget", { targetId })).windowId;
    assert.equal(await windowOf(second), await windowOf(first), "a new tab opens in the background of Bao's window");
    const { sessionId: next } = await send("Target.attachToTarget", { targetId: second, flatten: true }) as { sessionId: string };
    assert.deepEqual(await send("Runtime.evaluate", { expression: "[document.visibilityState, document.hasFocus()]", returnByValue: true }, next),
      { result: { type: "object", value: ["visible", true] } }, "focus emulation keeps the background tab visible and focused");
    for (const route of ["/json/list", "/json/version", `/json/activate/${first}`]) {
      assert.equal((await fetch(`http://127.0.0.1:${background.endpoint.port}${route}`)).status, 404, `${route} would raise a tab or hand out Chrome's own port`);
    }
    assert.ok(received.every((message) => message.id === undefined || message.id <= id), "Bao's own replies never reach the agent");
  } finally {
    socket.close();
    direct.close();
    background.close();
    await chrome.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("a swallowed tab switch drives an unselected tab and does not forward the raising commands", { timeout: scaledMs(60_000) }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-background-tab-"));
  const chrome = await launchOwnedChromeEndpoint({ userDataDir: path.join(root, "chrome"), headless: true, background: "window" });
  const endpoint = await readDevToolsActivePort(chrome.portFile);
  const background = await openBackgroundCdp(endpoint);
  const direct = await connectCdp(endpoint.port, endpoint.browserPath);
  const socket = new WebSocket(`ws://127.0.0.1:${background.endpoint.port}${background.endpoint.browserPath}`);
  const received: { id?: number; result?: Record<string, unknown> }[] = [];
  const waiting = new Map<number, (message: { result?: Record<string, unknown>; error?: unknown }) => void>();
  let id = 0;
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as { id?: number; result?: Record<string, unknown>; error?: unknown };
    received.push(message);
    if (message.id !== undefined) waiting.get(message.id)?.(message);
  });
  const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string) => new Promise<Record<string, unknown>>((resolve, reject) => {
    const next = ++id;
    waiting.set(next, (message) => message.error ? reject(new Error(JSON.stringify(message.error))) : resolve(message.result!));
    socket.send(JSON.stringify({ id: next, method, params, ...sessionId ? { sessionId } : {} }));
  });
  const read = async <T>(targetId: string, expression: string, timeout = 5_000): Promise<T> => {
    const { sessionId } = await direct.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    const result = await direct.send<{ result: { value: T } }>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, sessionId, timeout);
    await direct.send("Target.detachFromTarget", { sessionId }).catch(() => undefined);
    return result.result.value;
  };
  const visibility = (targetId: string) => read<string>(targetId, "document.visibilityState");
  try {
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", () => reject(new Error("agent socket failed")), { once: true });
    });
    const { targetInfos } = await direct.send<{ targetInfos: { targetId: string; type: string }[] }>("Target.getTargets");
    const pages = targetInfos.filter((target) => target.type === "page");
    assert.equal(pages.length, 1, "the window starts on one tab");
    const shown = pages[0]!.targetId;
    const page = "data:text/html," + encodeURIComponent(
      "<body style=\"margin:0;background:#c81414\"><button data-testid=go style=\"position:absolute;left:20px;top:20px;width:120px;height:40px\">Go</button><input data-testid=field style=\"position:absolute;left:20px;top:80px;width:200px;height:30px\"><script>document.querySelector('[data-testid=go]').addEventListener('click',()=>{document.querySelector('[data-testid=go]').textContent='Done'})</script>",
    );
    const { targetId: hidden } = await direct.send<{ targetId: string }>("Target.createTarget", { url: page, background: true });
    const ready = Date.now() + 5_000;
    let button = false;
    while (!button && Date.now() < ready) {
      try {
        const { sessionId } = await direct.send<{ sessionId: string }>("Target.attachToTarget", { targetId: hidden, flatten: true });
        const read = await direct.send<{ result: { value: boolean } }>("Runtime.evaluate", {
          expression: "!!document.querySelector('[data-testid=go]')", returnByValue: true,
        }, sessionId);
        button = read.result.value;
        await direct.send("Target.detachFromTarget", { sessionId }).catch(() => undefined);
      } catch { /* the renderer is still starting */ }
      if (!button) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(button, true, "the restored tab painted its button");
    // Selection is exclusive: Target.activateTarget hides the tab the window already showed. Focus emulation can make the
    // driven tab report itself visible, and on Linux it also runs that tab's timers, so neither of those is selection.
    const windowStays = async (where: string) => {
      assert.equal(await visibility(shown), "visible", `${where} leaves the window on the tab it already showed`);
    };
    assert.equal(await visibility(shown), "visible", "the window starts on the tab it already showed");
    assert.equal(await visibility(hidden), "hidden", "the restored tab is not the selected tab");
    const { sessionId } = await send("Target.attachToTarget", { targetId: hidden, flatten: true }) as { sessionId: string };
    assert.equal(await visibility(shown), "visible", "attaching leaves the window on the tab it already showed");
    assert.equal(await visibility(hidden), "hidden", "attaching does not select the restored tab");
    assert.deepEqual(await send("Page.bringToFront", {}, sessionId), {});
    assert.equal(received.filter((message) => message.id === id).length, 1, "bringToFront is answered once, not forwarded");
    assert.deepEqual(await send("Target.activateTarget", { targetId: hidden }), {});
    assert.equal(received.filter((message) => message.id === id).length, 1, "activateTarget is answered once, not forwarded");
    await windowStays("the switch");
    await send("Emulation.setDeviceMetricsOverride", { width: 800, height: 600, deviceScaleFactor: 1, mobile: false }, sessionId);
    const box = await send("Runtime.evaluate", {
      expression: "(() => { const el = document.querySelector('[data-testid=go]'); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width }; })()",
      returnByValue: true,
    }, sessionId) as { result: { value: { x: number; y: number; w: number } } };
    assert.ok(box.result.value.w > 0, "the button has a box");
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: box.result.value.x, y: box.result.value.y, button: "left", clickCount: 1 }, sessionId);
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.result.value.x, y: box.result.value.y, button: "left", clickCount: 1 }, sessionId);
    const label = await send("Runtime.evaluate", { expression: "document.querySelector('[data-testid=go]').textContent", returnByValue: true }, sessionId) as { result: { value: string } };
    assert.equal(label.result.value, "Done", "a click lands in the unselected tab");
    const field = await send("Runtime.evaluate", {
      expression: "(() => { const el = document.querySelector('[data-testid=field]'); const r = el.getBoundingClientRect(); return { x: r.x + 8, y: r.y + r.height / 2 }; })()",
      returnByValue: true,
    }, sessionId) as { result: { value: { x: number; y: number } } };
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: field.result.value.x, y: field.result.value.y, button: "left", clickCount: 1 }, sessionId);
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: field.result.value.x, y: field.result.value.y, button: "left", clickCount: 1 }, sessionId);
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", text: "a", unmodifiedText: "a" }, sessionId);
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "a" }, sessionId);
    const typed = await send("Runtime.evaluate", { expression: "document.querySelector('[data-testid=field]').value", returnByValue: true }, sessionId) as { result: { value: string } };
    assert.equal(typed.result.value, "a", "typing lands in the unselected tab");
    const shot = await send("Page.captureScreenshot", { format: "png" }, sessionId) as { data: string };
    const decoded = await sharp(Buffer.from(shot.data, "base64")).raw().toBuffer({ resolveWithObject: true });
    const { width, height, channels } = decoded.info;
    assert.ok(width > 400 && height > 300 && channels >= 3, `png ${width}x${height} channels ${channels}`);
    const i = (300 * width + 400) * channels;
    const pixel: [number, number, number] = [decoded.data[i]!, decoded.data[i + 1]!, decoded.data[i + 2]!];
    assert.ok(pixel[0] > 160 && pixel[1] < 60 && pixel[2] < 60, `the screenshot shows the page, got ${pixel.join(",")}`);
    await windowStays("click, typing, and the screenshot");
  } finally {
    socket.close();
    direct.close();
    background.close();
    await chrome.close();
    await rm(root, { recursive: true, force: true });
  }
});

// Chrome sends Target.detachedFromTarget when a tab closes, and never answers a call still waiting on that tab. The native
// daemon then waited out its 30 s command limit, and every later native call waited behind it.
test("an agent call waiting on a tab that closes fails at once with Chrome's error for a gone session", { timeout: scaledMs(60_000) }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-background-closed-"));
  const chrome = await launchOwnedChromeEndpoint({ userDataDir: path.join(root, "chrome"), headless: true, background: "window" });
  const endpoint = await readDevToolsActivePort(chrome.portFile);
  const background = await openBackgroundCdp(endpoint);
  const direct = await connectCdp(endpoint.port, endpoint.browserPath);
  const socket = new WebSocket(`ws://127.0.0.1:${background.endpoint.port}${background.endpoint.browserPath}`);
  type Reply = { id?: number; result?: { sessionId?: string }; error?: { code: number; message: string }; sessionId?: string };
  const replies = new Map<number, Reply>();
  let replied = () => {};
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as Reply;
    if (message.id !== undefined) { replies.set(message.id, message); replied(); }
  });
  const ask = (id: number, method: string, params: Record<string, unknown>, sessionId?: string) => {
    socket.send(JSON.stringify({ id, method, params, ...sessionId ? { sessionId } : {} }));
    return new Promise<Reply | undefined>((resolve) => {
      const timer = setTimeout(() => resolve(undefined), scaledMs(5000));
      replied = () => { if (replies.has(id)) { clearTimeout(timer); resolve(replies.get(id)); } };
      replied();
    });
  };
  try {
    await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
    const { targetId } = await direct.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", background: true });
    const tab = (await ask(1, "Target.attachToTarget", { targetId, flatten: true }))!.result!.sessionId!;
    const call = ask(2, "Runtime.evaluate", { expression: "new Promise(() => {})", awaitPromise: true }, tab);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(replies.has(2), false, "the call is still waiting while its tab is open");
    await direct.send("Target.closeTarget", { targetId });
    assert.deepEqual(await call, { id: 2, error: { code: -32001, message: "Session with given id not found." } });
  } finally {
    socket.close();
    direct.close();
    background.close();
    await chrome.close();
    await rm(root, { recursive: true, force: true });
  }
});
