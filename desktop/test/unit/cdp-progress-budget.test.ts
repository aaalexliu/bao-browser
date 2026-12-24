import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { shareConnection } from "../../src/cdp-live/shared-connection";
import type { CurrentChrome } from "../../src/cdp-live/chrome-hold";
import { CDP_PROGRESS_CEILING_MS, ServerFrameDecoder, connectCdp, serverFrame, type CdpSocket } from "../../src/cdp/socket";
import * as currentChrome from "../../src/cdp-live/current-chrome";
import { AgentBrowserProxy } from "../../src/engines/agent-browser-proxy";
import { chromeProfiles, fakeTaskTab } from "../support/chrome-profiles";
import { scaledMs } from "../runtime";
import { until } from "../support/wait";
import { replyOf } from "../support/command-reply";

const SWITCH = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n";

interface FakeCdp {
  port: number;
  browserPath: string;
  methods: string[];
  pings(): number;
  answerHeld(): void;
  close(): Promise<void>;
}

function fakeCdp(opts: {
  answerPings?: boolean;
  holds?: (method: string) => boolean;
  result?: (method: string) => Record<string, unknown>;
} = {}): Promise<FakeCdp> {
  const peers: Socket[] = [];
  const methods: string[] = [];
  const held: (() => void)[] = [];
  let pings = 0;
  const server = createServer((socket) => {
    peers.push(socket);
    const decoder = new ServerFrameDecoder();
    let header = Buffer.alloc(0);
    let upgraded = false;
    const onFrame = (bytes: Buffer) => {
      for (const frame of decoder.push(bytes)) {
        if (frame.opcode === 9 && opts.answerPings !== false) {
          pings += 1;
          socket.write(serverFrame(10, frame.payload ?? Buffer.alloc(0)));
          continue;
        }
        if (frame.opcode !== 1 || !frame.text) continue;
        const message = JSON.parse(frame.text) as { id: number; method: string };
        methods.push(message.method);
        const result = opts.result?.(message.method) ?? {};
        const answer = () => { if (!socket.destroyed) socket.write(serverFrame(1, Buffer.from(JSON.stringify({ id: message.id, result })))); };
        if (opts.holds?.(message.method)) held.push(answer);
        else answer();
      }
    };
    socket.on("data", (chunk) => {
      if (!upgraded) {
        header = Buffer.concat([header, chunk]);
        const split = header.indexOf("\r\n\r\n");
        if (split < 0) return;
        upgraded = true;
        socket.write(SWITCH);
        const rest = header.subarray(split + 4);
        header = Buffer.alloc(0);
        if (rest.length) onFrame(rest);
        return;
      }
      onFrame(chunk);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({
        port: (server.address() as AddressInfo).port,
        browserPath: "/devtools/browser/progress",
        methods,
        pings: () => pings,
        answerHeld: () => { for (const answer of held.splice(0)) answer(); },
        async close() {
          for (const peer of peers) peer.destroy();
          await new Promise<void>((done) => server.close(() => done()));
        },
      });
    });
  });
}

function clockWhileChromeAnswersPings(t: TestContext, cdp: CdpSocket): (ms: number) => Promise<void> {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const signsOfLife = t.mock.method(cdp, "noteLife").mock;
  return async (ms) => {
    for (let passed = 0; passed < ms; passed += 1_000) {
      const before = signsOfLife.callCount();
      t.mock.timers.tick(1_000);
      await until("Chrome to answer a ping", () => signsOfLife.callCount() > before, 5_000);
    }
  };
}

test("a focus-emulation wait survives a reply slower than 5s while the peer answers", { timeout: scaledMs(15_000) }, async (t) => {
  const fake = await fakeCdp({ holds: () => true, result: () => ({ enabled: true }) });
  const cdp = await connectCdp(fake.port, fake.browserPath);
  const pass = clockWhileChromeAnswersPings(t, cdp);
  try {
    const emulated = cdp.sendUntilProgress<{ enabled: boolean }>("Emulation.setFocusEmulationEnabled", { enabled: true }, "session-1");
    await pass(6_000);
    fake.answerHeld();
    assert.equal((await emulated).enabled, true);
  } finally {
    cdp.close();
    await fake.close();
  }
});

test("a progress wait ends when the peer goes quiet, not after a long hang", { timeout: scaledMs(45_000) }, async (t) => {
  const fake = await fakeCdp({ answerPings: false, holds: () => true });
  const cdp = await connectCdp(fake.port, fake.browserPath);
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  try {
    let ended = false;
    const quiet = assert.rejects(cdp.sendUntilProgress("Emulation.setFocusEmulationEnabled", { enabled: true }, undefined, { silenceMs: 400 }), /cdp timeout Emulation.setFocusEmulationEnabled/)
      .finally(() => { ended = true; });
    t.mock.timers.tick(399);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(ended, false, "the peer has its whole silence budget");
    t.mock.timers.tick(1);
    await quiet;
  } finally {
    cdp.close();
    await fake.close();
  }
});

test("a progress wait keeps going past its silence budget while pongs arrive", { timeout: scaledMs(30_000) }, async (t) => {
  const fake = await fakeCdp({ holds: () => true });
  const cdp = await connectCdp(fake.port, fake.browserPath);
  const pass = clockWhileChromeAnswersPings(t, cdp);
  try {
    const evaluated = cdp.sendUntilProgress("Runtime.evaluate", { expression: "1" }, "s", { silenceMs: 2_000 });
    await pass(5_000);
    fake.answerHeld();
    await evaluated;
  } finally {
    cdp.close();
    await fake.close();
  }
});

test("an aborted progress wait stops without waiting out the silence", { timeout: scaledMs(20_000) }, async () => {
  const fake = await fakeCdp({ holds: () => true });
  const cdp = await connectCdp(fake.port, fake.browserPath);
  const signal = AbortSignal.timeout(150);
  try {
    await assert.rejects(cdp.sendUntilProgress("Runtime.enable", {}, "s", { signal, silenceMs: 30_000 }), /cdp aborted Runtime.enable/);
  } finally {
    cdp.close();
    await fake.close();
  }
});

test("opening the owner's Chrome waits out a slow attach reply", { timeout: scaledMs(20_000) }, async (t: TestContext) => {
  const fake = await fakeCdp({
    holds: (method) => method === "Target.attachToTarget",
    result: (method) => method === "Target.attachToTarget" || method === "Target.createTarget" ? { targetId: "tab-1", sessionId: "s1" } : {},
  });
  const root = await mkdtemp(path.join(tmpdir(), "bao-progress-attach-"));
  const userDataDir = await chromeProfiles(path.join(root, "chrome"));
  const home = path.join(root, "home");
  await mkdir(home, { recursive: true });
  const cdp = await connectCdp(fake.port, fake.browserPath);
  t.mock.method(currentChrome, "openCurrentChrome", () => Promise.resolve(({
    cdp, executable: "/usr/bin/false", root: userDataDir, detach() { cdp.close(); },
  }) as unknown as CurrentChrome));
  fakeTaskTab(t);
  const proxy = new AgentBrowserProxy({ home, sourceRoot: userDataDir, executable: "/usr/bin/false" });
  const pass = clockWhileChromeAnswersPings(t, cdp);
  try {
    const opening = assert.rejects(
      replyOf(proxy.execute("open", ["http://fixture.test/"], { browser: "current", profile: "Default" })),
      (error: Error) => {
        assert.doesNotMatch(error.message, /cdp timeout Target.attachToTarget/);
        return true;
      },
    );
    await until("Bao to attach to its tab", () => fake.methods.includes("Target.attachToTarget"));
    await pass(6_000);
    t.mock.timers.reset();
    fake.answerHeld();
    await opening;
  } finally {
    cdp.close();
    await fake.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("opening the owner's Chrome waits out a slow focus-emulation reply", { timeout: scaledMs(20_000) }, async (t: TestContext) => {
  const fake = await fakeCdp({
    holds: (method) => method === "Emulation.setFocusEmulationEnabled",
    result: (method) => method === "Target.attachToTarget" || method === "Target.createTarget" ? { targetId: "tab-1", sessionId: "s1" } : {},
  });
  const root = await mkdtemp(path.join(tmpdir(), "bao-progress-open-"));
  const userDataDir = await chromeProfiles(path.join(root, "chrome"));
  const home = path.join(root, "home");
  await mkdir(home, { recursive: true });
  const cdp = await connectCdp(fake.port, fake.browserPath);
  t.mock.method(currentChrome, "openCurrentChrome", () => Promise.resolve(({
    cdp, executable: "/usr/bin/false", root: userDataDir, detach() { cdp.close(); },
  }) as unknown as CurrentChrome));
  fakeTaskTab(t);
  const proxy = new AgentBrowserProxy({ home, sourceRoot: userDataDir, executable: "/usr/bin/false" });
  const pass = clockWhileChromeAnswersPings(t, cdp);
  try {
    const opening = assert.rejects(
      replyOf(proxy.execute("open", ["http://fixture.test/"], { browser: "current", profile: "Default" })),
      (error: Error) => {
        assert.doesNotMatch(error.message, /cdp timeout Emulation.setFocusEmulationEnabled/);
        return true;
      },
    );
    await until("Bao to ask for focus emulation", () => fake.methods.includes("Emulation.setFocusEmulationEnabled"));
    await pass(6_000);
    t.mock.timers.reset();
    fake.answerHeld();
    await opening;
  } finally {
    cdp.close();
    await fake.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("the session's first native call is not killed at the capture ceiling", { timeout: scaledMs(50_000) }, async (t: TestContext) => {
  let evaluates = 0;
  const observation = { page: { url: "http://fixture.test/", title: "Fixture", nodes: [], texts: [], values: [] }, leaves: {} };
  const fake = await fakeCdp({
    result: (method) => {
      if (method === "Target.createTarget") return { targetId: "tab-1" };
      if (method === "Target.attachToTarget") return { sessionId: "s1" };
      if (method === "Target.getTargetInfo") return { targetInfo: { url: "http://fixture.test/", title: "Fixture" } };
      if (method === "Target.getTargets") return { targetInfos: [{ targetId: "tab-1", type: "page" }] };
      if (method === "Runtime.evaluate") {
        evaluates += 1;
        return { result: { value: evaluates === 1 ? { before: observation } : observation } };
      }
      return {};
    },
  });
  const root = await mkdtemp(path.join(tmpdir(), "bao-progress-daemon-"));
  const marker = path.join(root, "first-call");
  const finish = path.join(root, "finish-first-call");
  const userDataDir = await chromeProfiles(path.join(root, "chrome"));
  const home = path.join(root, "home");
  await mkdir(home, { recursive: true });
  const executable = path.join(root, "native");
  await writeFile(executable, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const command = args[args.indexOf('--idle-timeout') + 2];
const marker = ${JSON.stringify(marker)};
if (!fs.existsSync(marker)) {
  fs.writeFileSync(marker, 'started');
  while (!fs.existsSync(${JSON.stringify(finish)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
  fs.writeFileSync(marker, 'done');
}
if (command === 'tab' && args.includes('--json')) process.stdout.write(JSON.stringify({ data: { tabs: [{ active: true, targetId: 'tab-1', tabId: 't1' }] } }));
else process.stdout.write('ok');
`, { mode: 0o700 });
  const cdp = await connectCdp(fake.port, fake.browserPath);
  t.mock.method(currentChrome, "openCurrentChrome", () => Promise.resolve({
    pid: 7, executable: "/usr/bin/false", root: userDataDir, endpoint: { port: fake.port, browserPath: fake.browserPath },
    cdp, closed: new Promise<void>(() => undefined), isClosed: () => false, detach() { cdp.close(); },
  }));
  fakeTaskTab(t);
  const proxy = new AgentBrowserProxy({ home, sourceRoot: userDataDir, executable });
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const callLimits: { ms: number; end(): void }[] = [];
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    const limit = new AbortController();
    callLimits.push({ ms, end: () => limit.abort() });
    return limit.signal;
  });
  try {
    const opening = replyOf(proxy.execute("open", ["http://fixture.test/"], { browser: "current", profile: "Default" }));
    await until("the first native call", () => existsSync(marker));
    const waited = CDP_PROGRESS_CEILING_MS + 1_000;
    t.mock.timers.tick(waited);
    for (const limit of callLimits) if (limit.ms <= waited) limit.end();
    t.mock.timers.reset();
    await writeFile(finish, "");
    const { results: [opened] } = await opening;
    assert.equal(opened!.exitCode, 0, opened!.stderr.slice(0, 200));
    assert.equal(await readFile(marker, "utf8"), "done", "the first native call outlives the capture ceiling");
    await proxy.end();
  } finally {
    await proxy.end().catch(() => undefined);
    cdp.close();
    await fake.close();
    await rm(root, { recursive: true, force: true });
  }
});

const holdsJoin = (method: string) => method === "Target.attachToBrowserTarget";

test("shared-endpoint join waits past 10s while the peer answers", { timeout: scaledMs(60_000) }, async (t) => {
  const fake = await fakeCdp({ holds: holdsJoin, result: (method) => holdsJoin(method) ? { sessionId: "browser-1" } : {} });
  const bao = await connectCdp(fake.port, fake.browserPath);
  const shared = await shareConnection(bao);
  const pass = clockWhileChromeAnswersPings(t, bao);
  try {
    const joining = connectCdp(shared.endpoint.port, shared.endpoint.browserPath);
    await until("the join to reach Chrome", () => fake.methods.some(holdsJoin));
    await pass(11_000);
    fake.answerHeld();
    (await joining).close();
  } finally {
    shared.close();
    bao.close();
    await fake.close();
  }
});

test("shared-endpoint join stops at the capture ceiling while pings continue", { timeout: scaledMs(120_000) }, async (t) => {
  const fake = await fakeCdp({ holds: holdsJoin });
  const bao = await connectCdp(fake.port, fake.browserPath);
  const shared = await shareConnection(bao);
  const pass = clockWhileChromeAnswersPings(t, bao);
  try {
    let ended = false;
    const refused = assert.rejects(connectCdp(shared.endpoint.port, shared.endpoint.browserPath), /cdp handshake status 502/).finally(() => { ended = true; });
    await until("the join to reach Chrome", () => fake.methods.some(holdsJoin));
    await pass(CDP_PROGRESS_CEILING_MS - 1_000);
    assert.equal(ended, false, "the join has the whole ceiling");
    t.mock.timers.tick(1_000);
    await refused;
  } finally {
    shared.close();
    bao.close();
    await fake.close();
  }
});

test("shared-endpoint join stops when the client closes", { timeout: scaledMs(30_000) }, async (t) => {
  const fake = await fakeCdp({ holds: holdsJoin });
  const bao = await connectCdp(fake.port, fake.browserPath);
  const shared = await shareConnection(bao);
  const pass = clockWhileChromeAnswersPings(t, bao);
  const socket = connect({ host: "127.0.0.1", port: shared.endpoint.port });
  socket.on("error", () => undefined);
  socket.write(`GET ${shared.endpoint.browserPath} HTTP/1.1\r\nHost: 127.0.0.1:${shared.endpoint.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
  try {
    await until("the join to reach Chrome", () => fake.methods.some(holdsJoin));
    await pass(1_000);
    socket.destroy();
    let passed = 0;
    await until("the join to stop pinging", async () => {
      const before = fake.pings();
      t.mock.timers.tick(1_000);
      passed += 1_000;
      await bao.send("Browser.getVersion");
      return fake.pings() === before;
    }, 5_000);
    assert.ok(passed < CDP_PROGRESS_CEILING_MS - 1_000, `the join ended with its client, not at its ceiling: ${passed} ms`);
  } finally {
    socket.destroy();
    shared.close();
    bao.close();
    await fake.close();
  }
});
