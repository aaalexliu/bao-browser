import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as net from "node:net";
import { createServer } from "node:http";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { readDevToolsActivePort } from "../../src/cdp-live/endpoint";
import { CdpSocket, connectCdp } from "../../src/cdp-live/socket";
import { launchOwnedChromeEndpoint, pinTestBrowser, pidsForDataDir } from "../../src/launch";
import { trapPort } from "../support/trap-port";
import { scaledMs } from "../runtime";
import { inTime, until } from "../support/wait";

pinTestBrowser();

const leavesProfile = (userDataDir: string) => until("Chrome to leave its profile", () => pidsForDataDir(userDataDir).length === 0, 3000);

function countRefusals(t: TestContext): () => number {
  const sockets = require("node:net") as typeof net;
  const open = sockets.createConnection as (options: net.NetConnectOpts) => net.Socket;
  let refusals = 0;
  t.mock.method(sockets, "createConnection", (options: net.NetConnectOpts) => open(options).once("error", () => { refusals += 1; }));
  return () => refusals;
}

test("owned Chrome publishes its own nonzero debugging endpoint, replacing a stale file", { timeout: scaledMs(30_000) }, async (t) => {
  const sent: string[] = [];
  const send = CdpSocket.prototype.send;
  t.mock.method(CdpSocket.prototype, "send", function (this: CdpSocket, ...args: Parameters<typeof send>) {
    sent.push(args[0]);
    return send.apply(this, args);
  });
  const root = await mkdtemp(path.join(tmpdir(), "bao-startup-marker-"));
  const portFile = path.join(root, "DevToolsActivePort");
  const stalePort = await trapPort();
  await writeFile(portFile, `${stalePort}\n/devtools/browser/stale\n`);
  const chrome = await launchOwnedChromeEndpoint({ userDataDir: root, headless: true });
  try {
    assert.equal(chrome.portFile, portFile);
    assert.deepEqual(sent, ["Target.setDiscoverTargets"], "Bao startup must not enable renderer domains or inject scripts");
    const endpoint = await readDevToolsActivePort(portFile);
    assert.notEqual(endpoint.port, stalePort);
    assert.notEqual(endpoint.browserPath, "/devtools/browser/stale");
    const pid = pidsForDataDir(root)[0]!;
    const { execFileSync } = await import("node:child_process");
    const argv = execFileSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" });
    assert.ok(argv.includes(`--remote-debugging-port=${endpoint.port}`), argv);
    assert.ok(!argv.includes("--remote-debugging-port=0"), argv);
    assert.ok(!argv.includes("--enable-automation"), argv);
    assert.ok(!argv.includes("AutomationControlled"), argv);
    assert.equal((await readFile(portFile, "utf8")).trim(), `${endpoint.port}\n${endpoint.browserPath}`);
  } finally {
    await chrome.close();
    assert.deepEqual(pidsForDataDir(root), []);
    await rm(root, { recursive: true, force: true });
  }
});

test("a debugging connection refused while the port opens is retried", { timeout: scaledMs(5_000) }, async (t) => {
  const server = net.createServer((socket) => {
    socket.once("data", () => {
      socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  const refusals = countRefusals(t);
  const opened = connectCdp(port, "/devtools/browser/retry", { timeoutMs: 4_000 });
  await until("a refused connection", refusals);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => { server.off("error", reject); resolve(); });
  });
  try {
    const cdp = await opened;
    cdp.close();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("a refused debugging connection still fails inside the caller's timeout", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const refusals = countRefusals(t);
  let failed = false;
  const refused = assert.rejects(connectCdp(1, "/devtools/browser/closed", { timeoutMs: 400 })).finally(() => { failed = true; });
  for (let retry = 1; retry <= 8; retry++) {
    await until(`refusal ${retry}`, () => refusals() === retry);
    assert.equal(failed, false, "a refused connection is tried again inside the timeout");
    t.mock.timers.tick(50);
  }
  await inTime("the refused connection to fail at its 400 ms timeout", refused, 5_000);
});

test("a Chrome that exits once before its debugging port opens is started again", { timeout: scaledMs(60_000) }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-startup-exit-retry-"));
  const profile = path.join(root, "profile");
  const marker = path.join(root, "exited");
  const wrapper = path.join(root, "chrome");
  await writeFile(wrapper, `#!/bin/sh
if [ ! -f ${JSON.stringify(marker)} ]; then
  echo 1 > ${JSON.stringify(marker)}
  exit 1
fi
exec ${JSON.stringify(pinTestBrowser())} "$@"
`);
  await chmod(wrapper, 0o755);
  const chrome = await launchOwnedChromeEndpoint({ userDataDir: profile, headless: true, executablePath: wrapper });
  try {
    assert.equal(await readFile(marker, "utf8"), "1\n");
    assert.ok(pidsForDataDir(profile).length > 0);
  } finally {
    await chrome.close();
    await leavesProfile(profile);
    await rm(root, { recursive: true, force: true });
  }
});

test("a Chrome that listens on ::1 because 127.0.0.1 was taken is started again", { timeout: scaledMs(60_000) }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-startup-ipv6-retry-"));
  const profile = path.join(root, "profile");
  const first = path.join(root, "first");
  const second = path.join(root, "second");
  const wrapper = path.join(root, "chrome");
  await writeFile(wrapper, `#!/bin/sh
port=
for arg in "$@"; do
  case "$arg" in --remote-debugging-port=*) port=\${arg#--remote-debugging-port=} ;; esac
done
now=$(date +%s)
if [ ! -f ${JSON.stringify(first)} ]; then
  echo "$now" > ${JSON.stringify(first)}
  printf '\\nDevTools listening on ws://[::1]:%s/devtools/browser/ipv6-id\\n' "$port" >&2
  exec sleep 60
fi
echo "$now" > ${JSON.stringify(second)}
exec ${JSON.stringify(pinTestBrowser())} "$@"
`);
  await chmod(wrapper, 0o755);
  const chrome = await launchOwnedChromeEndpoint({ userDataDir: profile, headless: true, executablePath: wrapper });
  try {
    const started = Number(await readFile(first, "utf8"));
    const retried = Number(await readFile(second, "utf8"));
    assert.ok(retried - started < 8, `the ::1 attempt was kept for ${retried - started}s`);
    assert.notEqual((await readDevToolsActivePort(chrome.portFile)).browserPath, "/devtools/browser/ipv6-id");
  } finally {
    await chrome.close();
    await leavesProfile(profile);
    await rm(root, { recursive: true, force: true });
  }
});

test("a Chrome that cannot start its debugging server is started again without the startup wait", { timeout: scaledMs(30_000) }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-startup-devtools-down-"));
  const profile = path.join(root, "profile");
  const marker = path.join(root, "attempts");
  const wrapper = path.join(root, "chrome");
  await writeFile(wrapper, `#!/bin/sh
echo x >> ${JSON.stringify(marker)}
printf 'Cannot start http server for devtools.\\n' >&2
exec sleep 60
`);
  await chmod(wrapper, 0o755);
  await inTime("three failed starts, none of which waits out the 15 s startup deadline", assert.rejects(
    launchOwnedChromeEndpoint({ userDataDir: profile, headless: true, executablePath: wrapper }), /could not start its debugging server/), 10_000);
  assert.equal((await readFile(marker, "utf8")).trim().split("\n").length, 3);
  await leavesProfile(profile);
  await rm(root, { recursive: true, force: true });
});

test("a debugging-port bind race fails without connecting to the other listener", { timeout: scaledMs(60_000) }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-startup-port-race-"));
  let requests = 0;
  const listener = createServer((_request, response) => { requests++; response.end("not our Chrome"); });
  await new Promise<void>(resolve => listener.listen(0, "127.0.0.1", resolve));
  const address = listener.address() as net.AddressInfo;
  try {
    const sockets = require("node:net") as typeof net;
    t.mock.method(sockets, "createServer", () => ({
      once() { return this; },
      listen(_port: number, _host: string, ready: () => void) { ready(); },
      address() { return address; },
      close(done: () => void) { done(); },
    } as unknown as net.Server));
    await assert.rejects(launchOwnedChromeEndpoint({ userDataDir: root, headless: true }), /did not bind 127\.0\.0\.1:|could not start its debugging server|debugging port did not open|Chrome exited/);
    assert.equal(requests, 0);
  } finally {
    await new Promise<void>(resolve => listener.close(() => resolve()));
    await leavesProfile(root);
    await rm(root, { recursive: true, force: true });
  }
});

test("headed owned Chrome keeps navigator.webdriver false before and after a Runtime attach", {
  skip: process.env.BAO_LANE === "live" || process.env.BAO_LIVE_TESTS === "1"
    ? process.platform !== "darwin" && !process.env.DISPLAY
    : "a headed browser belongs in the live lane",
  timeout: scaledMs(30_000),
}, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-headed-marker-"));
  const chrome = await launchOwnedChromeEndpoint({ userDataDir: root, headless: false });
  const endpoint = await readDevToolsActivePort(chrome.portFile);
  const cdp = await connectCdp(endpoint.port, endpoint.browserPath);
  try {
    const { targetInfos } = await cdp.send<{ targetInfos: { targetId: string; type: string }[] }>("Target.getTargets");
    const target = targetInfos.find(info => info.type === "page")!;
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId: target.targetId, flatten: true });
    const webdriver = async () => {
      const { result } = await cdp.send<{ result: { value: boolean } }>("Runtime.evaluate", {
        expression: "navigator.webdriver", returnByValue: true,
      }, sessionId);
      return result.value;
    };
    assert.equal(await webdriver(), false, "browser-level startup must not set the marker");
    await cdp.send("Runtime.enable", {}, sessionId);
    assert.equal(await webdriver(), false, "native page-domain startup must not set the marker");
  } finally {
    cdp.close();
    await chrome.close();
    await rm(root, { recursive: true, force: true });
  }
});
