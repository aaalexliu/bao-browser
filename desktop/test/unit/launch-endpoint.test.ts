import assert from "node:assert/strict";
import childProcess, { ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import * as sockets from "../../src/cdp/socket";
import { closeRetainedChrome, launchOwnedChromeEndpoint, pidsForDataDir, pinTestBrowser } from "../../src/chrome/launch";
import { readDevToolsActivePort } from "../../src/cdp/endpoint";
import { laneChildEnv, scaledMs } from "../runtime";
import { inTime, until } from "../support/wait";

pinTestBrowser();

const NEVER_EXPIRES = Date.parse("2100-01-01T00:00:00Z") / 1000;

for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"] as const) {
  test(`endpoint preserves a persistent cookie after process-group ${signal}`, { timeout: scaledMs(30_000), skip: process.platform === "win32" }, async () => {
    const browserCache = process.env.PLAYWRIGHT_BROWSERS_PATH ?? (process.platform === "darwin"
      ? path.join(homedir(), "Library", "Caches", "ms-playwright")
      : path.join(process.env.XDG_CACHE_HOME ?? path.join(homedir(), ".cache"), "ms-playwright"));
    const root = await mkdtemp(path.join(tmpdir(), "bao-group-cookie-"));
    const userDataDir = path.join(root, "profile");
    const env = laneChildEnv("hermetic", { ...process.env, PLAYWRIGHT_BROWSERS_PATH: browserCache });
    env.HOME = root;
    env.BAO_HOME = path.join(root, "bao");
    const script = `
      const { launchOwnedChromeEndpoint } = require(${JSON.stringify(path.resolve("desktop/dist/desktop/src/chrome/launch.js"))});
      (async () => {
        const chrome = await launchOwnedChromeEndpoint({ userDataDir: ${JSON.stringify(userDataDir)}, headless: true, detached: true });
        let closing;
        for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"]) {
          process.on(signal, () => closing ??= chrome.close().then(() => process.exit(0), () => process.exit(1)));
        }
        process.send("ready");
      })().catch(() => process.exit(1));
    `;
    const worker = spawn(process.execPath, ["-e", script], { env, detached: true, stdio: ["ignore", "ignore", "ignore", "ipc"] });
    const exited = once(worker, "exit");
    let cdp: sockets.CdpSocket | undefined;
    let reopened: Awaited<ReturnType<typeof launchOwnedChromeEndpoint>> | undefined;
    try {
      await Promise.race([once(worker, "message"), exited.then(() => { throw new Error("launch worker exited before ready"); })]);
      const endpoint = await readDevToolsActivePort(path.join(userDataDir, "DevToolsActivePort"));
      cdp = await sockets.connectCdp(endpoint.port, endpoint.browserPath);
      await cdp.send("Storage.setCookies", { cookies: [{
        name: "group_shutdown_probe", value: "synthetic", domain: "127.0.0.1", path: "/", expires: NEVER_EXPIRES,
      }] });
      process.kill(-worker.pid!, signal);
      const [code, exitSignal] = await exited as [number | null, NodeJS.Signals | null];
      assert.equal(code, 0, "group shutdown must complete gracefully");
      assert.equal(exitSignal, null);
      assert.deepEqual(pidsForDataDir(userDataDir), []);
      cdp.close();
      reopened = await launchOwnedChromeEndpoint({ userDataDir, headless: true });
      const next = await readDevToolsActivePort(reopened.portFile);
      cdp = await sockets.connectCdp(next.port, next.browserPath);
      const result = await cdp.send<{ cookies: Array<{ name: string; value: string }> }>("Storage.getCookies");
      assert.ok(result.cookies.some((cookie) => cookie.name === "group_shutdown_probe" && cookie.value === "synthetic"), "persistent cookie must survive a group signal and relaunch");
    } finally {
      if (cdp?.isOpen) await cdp.send("Browser.close", {}, undefined, 3000).catch(() => undefined);
      cdp?.close();
      await reopened?.close();
      if (worker.exitCode == null && worker.signalCode == null) {
        worker.kill("SIGKILL");
        await exited;
      }
      await until("the test to leave no owned Chrome processes", () => pidsForDataDir(userDataDir).length === 0, 5000);
      await rm(root, { recursive: true, force: true });
    }
  });
}

test("startup keeps its original error when cleanup cannot signal the browser", { timeout: scaledMs(40_000) }, async (t) => {
  const userDataDir = await mkdtemp(path.join(tmpdir(), "bao-startup-error-"));
  const startupError = new Error("discovery rejected during startup");
  const connect = sockets.connectCdp;
  const kill = process.kill.bind(process);
  const signals: Array<NodeJS.Signals | number | undefined> = [];
  const killMock = t.mock.method(process, "kill", (pid: number, signal?: NodeJS.Signals | number) => {
    if (signal === "SIGTERM" || signal === "SIGKILL") {
      signals.push(signal);
      if (signal === "SIGKILL") throw Object.assign(new Error("cleanup signal denied"), { code: "EPERM" });
      return true;
    }
    return kill(pid, signal);
  });
  const childKillMock = t.mock.method(ChildProcess.prototype, "kill", (signal?: NodeJS.Signals | number) => {
    signals.push(signal);
    return true;
  });
  t.mock.method(sockets, "connectCdp", async (...args: Parameters<typeof connect>) => {
    const cdp = await connect(...args);
    const send = cdp.send.bind(cdp);
    t.mock.method(cdp, "send", (method: string, params?: Record<string, unknown>, sessionId?: string, timeoutMs?: number) => {
      if (method === "Target.setDiscoverTargets") return Promise.reject(startupError);
      if (method === "Browser.close") return Promise.reject(new Error("shutdown request failed"));
      return send(method, params, sessionId, timeoutMs);
    });
    return cdp;
  });
  try {
    await assert.rejects(launchOwnedChromeEndpoint({ userDataDir, headless: true }), (error) => error === startupError);
    assert.ok(signals.includes("SIGTERM"));
    assert.ok(signals.includes("SIGKILL"), "cleanup must escalate when graceful shutdown stalls");
    assert.ok(pidsForDataDir(userDataDir).length > 0, "a denied SIGKILL must leave Chrome alive");
  } finally {
    killMock.mock.restore();
    childKillMock.mock.restore();
    await closeRetainedChrome(userDataDir);
    assert.deepEqual(pidsForDataDir(userDataDir), []);
    await rm(userDataDir, { recursive: true, force: true });
  }
});

test("retained reclaim lets Chrome save a cookie before sending signals", { timeout: scaledMs(60_000) }, async (t) => {
  const userDataDir = await mkdtemp(path.join(tmpdir(), "bao-reclaim-cookie-"));
  const connect = sockets.connectCdp;
  const kill = process.kill.bind(process);
  const signals: (NodeJS.Signals | number)[] = [];
  t.mock.method(process, "kill", (pid: number, signal?: NodeJS.Signals | number) => {
    if (signal === "SIGTERM" || signal === "SIGKILL") signals.push(signal);
    return kill(pid, signal);
  });
  let delayClose = false;
  let chromeCloses: (() => void) | undefined;
  let requestedClose: Promise<unknown> | undefined;
  t.mock.method(sockets, "connectCdp", async (...args: Parameters<typeof connect>) => {
    const cdp = await connect(...args);
    const send = cdp.send.bind(cdp);
    t.mock.method(cdp, "send", (method: string, params?: Record<string, unknown>, sessionId?: string, timeoutMs?: number) => {
      if (delayClose && method === "Browser.close") {
        const close = cdp.close.bind(cdp);
        requestedClose = new Promise<void>((resolve) => { chromeCloses = resolve; }).then(() => send(method, params, sessionId, timeoutMs)).catch(() => undefined).finally(close);
        t.mock.method(cdp, "close", () => undefined);
        return Promise.resolve({});
      }
      return send(method, params, sessionId, timeoutMs);
    });
    return cdp;
  });
  let chrome: Awaited<ReturnType<typeof launchOwnedChromeEndpoint>> | undefined;
  let inspector: sockets.CdpSocket | undefined;
  try {
    chrome = await launchOwnedChromeEndpoint({ userDataDir, headless: true });
    let endpoint = await readDevToolsActivePort(chrome.portFile);
    inspector = await connect(endpoint.port, endpoint.browserPath);
    await inspector.send("Storage.setCookies", { cookies: [{ name: "reclaim_probe", value: "saved", domain: "127.0.0.1", path: "/", expires: NEVER_EXPIRES }] });
    inspector.close();
    chrome.keepOpen();
    delayClose = true;
    let waited = 0;
    const clock = t.mock.method(Date, "now", () => {
      if (chromeCloses && waited < 14_000) waited += 1_000;
      if (waited === 14_000) chromeCloses?.();
      return waited;
    });
    await closeRetainedChrome(userDataDir);
    clock.mock.restore();
    chromeCloses?.();
    await requestedClose;
    assert.equal(waited, 14_000, "reclaim still waits 14 s after Chrome accepts the close");
    assert.deepEqual(signals, [], "an accepted close gets reclaim's whole grace before any signal");
    delayClose = false;
    chrome = await launchOwnedChromeEndpoint({ userDataDir, headless: true });
    endpoint = await readDevToolsActivePort(chrome.portFile);
    inspector = await connect(endpoint.port, endpoint.browserPath);
    const { cookies } = await inspector.send<{ cookies: { name: string; value: string }[] }>("Storage.getCookies");
    assert.ok(cookies.some((cookie) => cookie.name === "reclaim_probe" && cookie.value === "saved"), "the persistent cookie contract survives reclaim and relaunch");
  } finally {
    delayClose = false;
    chromeCloses?.();
    await requestedClose;
    inspector?.close();
    await chrome?.close();
    await closeRetainedChrome(userDataDir);
    await rm(userDataDir, { recursive: true, force: true });
  }
});

const running = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

test("retained reclaim lets the profile's helpers exit before sending signals", { timeout: scaledMs(20_000) }, async (t) => {
  const userDataDir = await mkdtemp(path.join(tmpdir(), "bao-reclaim-helper-"));
  const kill = process.kill.bind(process);
  const signals: Array<NodeJS.Signals | number | undefined> = [];
  t.mock.method(process, "kill", (pid: number, signal?: NodeJS.Signals | number) => {
    if (signal === "SIGTERM" || signal === "SIGKILL") signals.push(signal);
    return kill(pid, signal);
  });
  let chrome: Awaited<ReturnType<typeof launchOwnedChromeEndpoint>> | undefined;
  let helper: ChildProcess | undefined;
  try {
    chrome = await launchOwnedChromeEndpoint({ userDataDir, headless: true });
    const browser = chrome.pid!;
    chrome.keepOpen();
    helper = spawn(process.execPath, ["-e", `const browser = Number(process.argv[1]); console.log("ready");
      setInterval(() => { try { process.kill(browser, 0); } catch { setTimeout(() => process.exit(0), 500); } }, 50);`,
    String(browser), "Chromium", "--type=renderer", `--user-data-dir=${userDataDir}`], { stdio: ["ignore", "pipe", "ignore"] });
    await once(helper.stdout!, "data");
    const helperPid = helper.pid!;
    t.mock.method(sockets, "connectCdp", () => Promise.resolve({
      async send(method: string) {
        assert.equal(method, "Browser.close");
        for (const pid of pidsForDataDir(userDataDir)) if (pid !== helperPid) kill(pid, "SIGKILL");
        await until("Chrome to exit", () => pidsForDataDir(userDataDir).every((pid) => pid === helperPid));
        return {};
      },
      close() {},
    }));
    await closeRetainedChrome(userDataDir);
    assert.deepEqual(signals, [], "a helper that exits on its own within the grace period must not be signalled");
    assert.deepEqual(pidsForDataDir(userDataDir), []);
  } finally {
    t.mock.restoreAll();
    if (helper && helper.exitCode === null && helper.signalCode === null) helper.kill("SIGKILL");
    await chrome?.close();
    await closeRetainedChrome(userDataDir);
    await rm(userDataDir, { recursive: true, force: true });
  }
});

test("reclaim leaves no helper that the browser started just before it exited", { timeout: scaledMs(40_000) }, async (t) => {
  const userDataDir = await mkdtemp(path.join(tmpdir(), "bao-late-helper-"));
  let chrome: Awaited<ReturnType<typeof launchOwnedChromeEndpoint>> | undefined;
  try {
    chrome = await launchOwnedChromeEndpoint({ userDataDir, headless: true });
    const browser = chrome.pid!;
    chrome.keepOpen();
    t.mock.method(sockets, "connectCdp", async () => {
      spawnSync("/bin/sh", ["-c", `"$0" -e 'setTimeout(() => {}, 1000)' Chromium --type=renderer --user-data-dir="$1" >/dev/null 2>&1 &`,
        process.execPath, userDataDir]);
      process.kill(browser, "SIGKILL");
      await until("Chrome to exit", () => !running(browser));
      throw new Error("browser exited");
    });
    await closeRetainedChrome(userDataDir);
    assert.deepEqual(pidsForDataDir(userDataDir), [], "reclaim must leave the profile free for the next launch");
  } finally {
    t.mock.restoreAll();
    await chrome?.close();
    await closeRetainedChrome(userDataDir);
    await rm(userDataDir, { recursive: true, force: true });
  }
});

test("a late close cannot kill the replacement of a retained browser", { timeout: scaledMs(40_000) }, async () => {
  const userDataDir = await mkdtemp(path.join(tmpdir(), "bao-late-close-"));
  let original: Awaited<ReturnType<typeof launchOwnedChromeEndpoint>> | undefined;
  let replacement: Awaited<ReturnType<typeof launchOwnedChromeEndpoint>> | undefined;
  let cdp: sockets.CdpSocket | undefined;
  try {
    original = await launchOwnedChromeEndpoint({ userDataDir, headless: true });
    original.keepOpen();
    await closeRetainedChrome(userDataDir);
    replacement = await launchOwnedChromeEndpoint({ userDataDir, headless: true });
    await original.close();
    const endpoint = await readDevToolsActivePort(replacement.portFile);
    cdp = await sockets.connectCdp(endpoint.port, endpoint.browserPath);
    const { targetInfos } = await cdp.send<{ targetInfos: { type: string }[] }>("Target.getTargets");
    assert.ok(targetInfos.some((target) => target.type === "page"), "a replacement remains usable after the original owner's delayed cleanup");
  } finally {
    cdp?.close();
    await original?.close();
    await replacement?.close();
    await rm(userDataDir, { recursive: true, force: true });
  }
});

test("closing a Chrome whose exit Node has not handled yet spares the next Chrome on its profile", { timeout: scaledMs(20_000) }, async () => {
  const userDataDir = await mkdtemp(path.join(tmpdir(), "bao-unhandled-exit-"));
  let next: ChildProcess | undefined;
  let chrome: Awaited<ReturnType<typeof launchOwnedChromeEndpoint>> | undefined;
  try {
    chrome = await launchOwnedChromeEndpoint({ userDataDir, headless: true });
    process.kill(chrome.pid!, "SIGKILL");
    while (pidsForDataDir(userDataDir).includes(chrome.pid!));
    next = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "--", "Chromium", `--user-data-dir=${userDataDir}`], { stdio: "ignore" });
    while (!pidsForDataDir(userDataDir).includes(next.pid!));
    await chrome.close();
    assert.deepEqual(pidsForDataDir(userDataDir), [next.pid]);
  } finally {
    if (next && next.exitCode === null && next.signalCode === null) {
      const exited = once(next, "exit");
      next.kill("SIGKILL");
      await exited;
    }
    await chrome?.close();
    await closeRetainedChrome(userDataDir);
    await rm(userDataDir, { recursive: true, force: true });
  }
});

for (const mode of ["close", "retained-close", "failed-close", "disconnect", "process-exit", "startup-failure"] as const) {
  test(`endpoint-only launch releases its owned Chrome after ${mode}`, { timeout: scaledMs(20_000) }, async (t) => {
    const userDataDir = await mkdtemp(path.join(tmpdir(), "bao-endpoint-"));
    const connect = sockets.connectCdp;
    const spawn = childProcess.spawn;
    let ownedChild: ChildProcess | undefined;
    t.mock.method(childProcess, "spawn", (...args: Parameters<typeof spawn>) => {
      const child = spawn(...args);
      if (args[1].includes(`--user-data-dir=${userDataDir}`)) ownedChild = child;
      return child;
    });
    let cdp: sockets.CdpSocket | undefined;
    const methods: string[] = [];
    t.mock.method(chromium, "connectOverCDP", () => { throw new Error("must not initialize Playwright"); });
    t.mock.method(sockets, "connectCdp", async (...args: Parameters<typeof connect>) => {
      cdp = await connect(...args);
      const send = cdp.send.bind(cdp);
      t.mock.method(cdp, "send", (method: string, params?: Record<string, unknown>, sessionId?: string, timeoutMs?: number) => {
        methods.push(method);
        if (mode === "startup-failure" && method === "Target.setDiscoverTargets") return Promise.reject(new Error("discovery failed"));
        if (mode === "failed-close" && method === "Browser.close") return Promise.reject(new Error("close failed"));
        return send(method, params, sessionId, timeoutMs);
      });
      return cdp;
    });
    let chrome: Awaited<ReturnType<typeof launchOwnedChromeEndpoint>> | undefined;
    try {
      const launching = launchOwnedChromeEndpoint({ userDataDir, headless: true });
      if (mode === "startup-failure") {
        await assert.rejects(launching, /discovery failed/);
      } else {
        chrome = await launching;
        assert.ok(cdp);
        assert.deepEqual(methods, ["Target.setDiscoverTargets"]);
        assert.ok(pidsForDataDir(userDataDir).length > 0);
        if (mode === "disconnect") cdp.close();
        else if (mode === "process-exit") {
          assert.ok(ownedChild);
          ownedChild.kill("SIGTERM");
        } else {
          if (mode === "retained-close") {
            chrome.keepOpen();
            assert.equal(cdp.isOpen, false);
            assert.ok(pidsForDataDir(userDataDir).length > 0);
          }
          const closing = chrome.close();
          assert.equal(chrome.close(), closing);
          if (mode === "failed-close") await inTime("a close without a sent Browser.close, which must fit in the last four seconds of MCP shutdown", closing, 3000);
          else await closing;
          if (mode === "retained-close") assert.ok(methods.includes("Browser.close"));
        }
        await chrome.closed;
        await chrome.close();
      }
      assert.deepEqual(pidsForDataDir(userDataDir), []);
      assert.equal(cdp?.isOpen, false);
      assert.ok(methods.every(method => method === "Target.setDiscoverTargets" || method === "Browser.close"));
    } finally {
      await chrome?.close();
      cdp?.close();
      await rm(userDataDir, { recursive: true, force: true });
    }
  });
}
