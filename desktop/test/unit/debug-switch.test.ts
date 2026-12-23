// The hold owns the debugging switch. A missing listener is not a claim. A dead Chrome does not clear one.
// Off uses the pid-scoped checkbox, never an Apple Event. A test process throws before any platform return.

import assert from "node:assert/strict";
import { lstatSync } from "node:fs";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { heldForOff, holdDir, holdEnd, settleDebugSwitch, switchDir } from "../../src/cdp-live/chrome-hold";
import { connectOwnerChrome } from "../../src/cdp-live/current-chrome";
import {
  claimForEnable,
  claimOwned,
  clearClaim,
  finishOwnedSwitch,
  readClaim,
  setSwitchByAx,
  switchOff,
  turnSwitchOff,
  writeClaim,
  type HeldConnection,
} from "../../src/cdp-live/debug-switch";
import { REMOTE_CHECKBOX } from "../../src/cdp-live/consent";
import { INSPECT_URL } from "../../src/cdp-live/ax";

async function scratchDir(prefix: string): Promise<string> {
  return realpath(await mkdtemp(path.join(tmpdir(), prefix)));
}

test("a claim records exactly whether Bao turned the switch on", async () => {
  const dir = await scratchDir("bao-switch-claim-");
  try {
    writeClaim(dir, false);
    assert.equal(readClaim(dir)?.owned, false);
    assert.equal(claimOwned(dir), false);
    assert.equal(lstatSync(path.join(dir, "switch.json")).mode & 0o777, 0o600);
    writeClaim(dir, true);
    assert.equal(claimOwned(dir), true);
    writeClaim(dir, false);
    assert.equal(claimOwned(dir), false);
    clearClaim(dir);
    assert.equal(readClaim(dir), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a missing listener is not a claim, and a checkbox that is already on is not Bao's", () => {
  assert.equal(claimForEnable(false, undefined, false), undefined);
  assert.equal(claimForEnable(false, true, false), false);
  assert.equal(claimForEnable(false, false, false), true);
  assert.equal(claimForEnable(true, true, false), true);
  assert.equal(claimForEnable(true, undefined, true), true);
  assert.equal(claimForEnable(false, undefined, true), false);
});

test("off clears the claim only when the checkbox change finished", async () => {
  const dir = await scratchDir("bao-switch-off-");
  try {
    writeClaim(dir, true);
    await finishOwnedSwitch(dir, () => Promise.resolve("unavailable"));
    assert.equal(claimOwned(dir), true);
    await finishOwnedSwitch(dir, () => Promise.reject(new Error("helper failed")));
    assert.equal(claimOwned(dir), true);
    await finishOwnedSwitch(dir, () => Promise.resolve("failed"));
    assert.equal(claimOwned(dir), true);
    await finishOwnedSwitch(dir, () => Promise.resolve("done"));
    assert.equal(claimOwned(dir), false);
    writeClaim(dir, false);
    let called = false;
    await finishOwnedSwitch(dir, () => { called = true; return Promise.resolve("done"); });
    assert.equal(called, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the switch moves by pid through the checkbox, and a dead pid is not a success", async () => {
  const dir = await scratchDir("bao-switch-ax-");
  const axLog = path.join(dir, "ax.jsonl");
  const calls: string[][] = [];
  let on = true;
  const helper = {
    exec(args: string[]) {
      calls.push(args);
      assert.equal(args.includes("ae-open"), false);
      assert.equal(args[args.indexOf("--pid") + 1], "7");
      if (args[0] === "checkbox-read") return Promise.resolve({ ok: true, found: true, value: on ? "1" : "0" });
      if (args[0] === "checkbox-set") {
        assert.equal(args[args.indexOf("--value") + 1], "0");
        assert.equal(args[args.indexOf("--name") + 1], REMOTE_CHECKBOX);
        on = false;
        return Promise.resolve({ ok: true, found: true, pressed: true });
      }
      return Promise.resolve({ ok: true, found: false, nodes: [] });
    },
  };
  try {
    assert.equal(await setSwitchByAx(helper, 7, false, axLog, () => false), "unavailable");
    assert.equal(calls.length, 0);
    const done = await setSwitchByAx(helper, 7, false, axLog, () => true);
    assert.equal(done, "done");
    assert.equal(on, false);
    assert.ok(calls.some((call) => call[0] === "inspect-open-ax"));
    assert.ok(calls.some((call) => call[0] === "checkbox-set"));
    assert.equal(calls.some((call) => call[0] === "ae-open" || call[0] === "ae-close"), false);
    calls.length = 0;
    assert.equal(await setSwitchByAx(helper, 7, false, axLog, () => true), "done");
    assert.equal(calls.some((call) => call[0] === "checkbox-set"), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/** A Chrome connection whose chrome://inspect page draws the checkbox disabled first, as Chrome 158 does, then on. */
function heldChrome(options: { createFails?: boolean; attachFails?: boolean; inspectFails?: boolean; claimsStopped?: boolean; crashesOnClick?: boolean; firstReadTimesOut?: boolean } = {}) {
  const sent: { method: string; params: Record<string, unknown> }[] = [];
  let listening = true;
  let running = true;
  let reads = 0;
  const cdp = {
    send(method: string, params: Record<string, unknown> = {}) {
      sent.push({ method, params });
      if (method === "Target.createTarget") {
        if (options.createFails) return Promise.reject(new Error("cdp closed"));
        return Promise.resolve({ targetId: "inspect" });
      }
      if (method === "Target.attachToTarget") {
        if (options.attachFails) return Promise.reject(new Error("attach failed"));
        return Promise.resolve({ sessionId: "s" });
      }
      if (method === "Runtime.evaluate" && String(params.expression).includes(".click()")) {
        listening = false;
        if (options.crashesOnClick) running = false;
        return Promise.reject(new Error("Session with given id not found."));
      }
      if (method === "Runtime.evaluate") {
        reads += 1;
        if (options.firstReadTimesOut && reads === 1) return Promise.reject(new Error("cdp timeout Runtime.evaluate"));
        return Promise.resolve({ result: { value: reads === 1 ? { checked: false, disabled: true } : { checked: listening, disabled: false } } });
      }
      return Promise.resolve({});
    },
  } as unknown as HeldConnection["cdp"];
  const stopped = () => {
    if (options.inspectFails) return Promise.reject(new Error("lsof timed out"));
    return Promise.resolve(!listening);
  };
  return { sent, cdp, stopped, running: () => running, ports: () => Promise.resolve(running && listening ? [9] : []) };
}

type AuditLine = { what?: string; why?: string; result?: string; via?: string; connectionFailed?: string };

async function auditLines(axLog: string): Promise<AuditLine[]> {
  return (await readFile(axLog, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as AuditLine);
}

test("the off with the hold's live connection types nothing into the screen and clears the claim", async () => {
  const dir = await scratchDir("bao-switch-held-off-");
  const axLog = path.join(dir, "ax.jsonl");
  writeClaim(dir, true);
  const calls: string[] = [];
  const helper = { exec(args: string[]) { calls.push(args[0] ?? ""); return Promise.resolve({ ok: true, found: false, nodes: [] }); } };
  const held = heldChrome();
  try {
    await finishOwnedSwitch(dir, () => switchOff(helper, 7, axLog, { cdp: held.cdp, stopped: held.stopped }, () => true));
    assert.deepEqual(calls, []);
    // Chrome frees a hidden target with the connection that made it, and the click closes that connection: Chrome 158 crashes.
    assert.deepEqual(held.sent.find((call) => call.method === "Target.createTarget")?.params, { url: INSPECT_URL, background: true });
    const clicks = held.sent.filter((call) => String(call.params.expression ?? "").includes(".click()"));
    assert.equal(clicks.length, 1);
    // The connection is gone after the click, so the background tab closes itself.
    assert.match(String(clicks[0]?.params.expression), /window\.close\(\)/);
    assert.equal(await held.stopped(), true);
    assert.equal(readClaim(dir), undefined);
    assert.deepEqual((await auditLines(axLog)).map((hit) => [hit.what, hit.why ?? hit.result, hit.via]), [
      ["inspect-open-cdp", "turn off", "Chrome connection"],
      ["switch-off", "done", "Chrome connection"],
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a checkbox read that gets no answer while the inspect tab loads is read again, not handed to the helper", async () => {
  const dir = await scratchDir("bao-switch-held-slow-read-");
  const axLog = path.join(dir, "ax.jsonl");
  writeClaim(dir, true);
  const calls: string[] = [];
  const helper = { exec(args: string[]) { calls.push(args[0] ?? ""); return Promise.resolve({ ok: true, found: false, nodes: [] }); } };
  const held = heldChrome({ firstReadTimesOut: true });
  try {
    await finishOwnedSwitch(dir, () => switchOff(helper, 7, axLog, { cdp: held.cdp, stopped: held.stopped }, () => true));
    assert.deepEqual(calls, []);
    assert.equal(readClaim(dir), undefined);
    const last = (await auditLines(axLog)).at(-1);
    assert.deepEqual([last?.what, last?.result, last?.via, last?.connectionFailed], ["switch-off", "done", "Chrome connection", undefined]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the off falls back to the helper only when the hold's connection cannot do it", async () => {
  const dir = await scratchDir("bao-switch-held-fallback-");
  const axLog = path.join(dir, "ax.jsonl");
  writeClaim(dir, true);
  const calls: string[] = [];
  let on = true;
  const helper = {
    exec(args: string[]) {
      calls.push(args[0] ?? "");
      if (args[0] === "checkbox-read") return Promise.resolve({ ok: true, found: true, value: on ? "1" : "0" });
      if (args[0] === "checkbox-set") { on = false; return Promise.resolve({ ok: true, found: true, pressed: true }); }
      return Promise.resolve({ ok: true, found: false, nodes: [] });
    },
  };
  const held = heldChrome({ createFails: true });
  try {
    await finishOwnedSwitch(dir, () => switchOff(helper, 7, axLog, { cdp: held.cdp, stopped: held.stopped }, () => true));
    assert.equal(calls.filter((call) => call === "inspect-open-ax").length, 1);
    assert.equal(on, false);
    assert.equal(readClaim(dir), undefined);
    assert.deepEqual((await auditLines(axLog)).map((hit) => [hit.what, hit.why ?? hit.result ?? hit.what]), [
      ["inspect-open-cdp", "turn off"], ["inspect-open-ax", "turn off"], ["AXPress", "AXPress"], ["switch-off", "done"],
    ]);
    assert.equal((await auditLines(axLog)).at(-1)?.connectionFailed, "open the inspect tab: cdp closed");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an off that fails before the click, or cannot read the port, is not taken as done", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const cases: { attachFails?: boolean; inspectFails?: boolean; claimsStopped?: boolean }[] = [
    { attachFails: true, claimsStopped: true },
    { inspectFails: true },
  ];
  for (const options of cases) {
    const dir = await scratchDir("bao-switch-held-unproven-");
    const axLog = path.join(dir, "ax.jsonl");
    writeClaim(dir, true);
    const calls: string[] = [];
    const helper = {
      exec(args: string[]) {
        calls.push(args[0] ?? "");
        now += 3_000;
        return Promise.resolve({ ok: true, found: false, nodes: [] });
      },
    };
    const held = heldChrome(options);
    const stopped = options.claimsStopped ? () => Promise.resolve(true) : held.stopped;
    try {
      await finishOwnedSwitch(dir, () => switchOff(helper, 7, axLog, { cdp: held.cdp, stopped }, () => true));
      assert.equal(calls.filter((call) => call === "inspect-open-ax").length, 1, JSON.stringify(options));
      assert.equal(claimOwned(dir), true, JSON.stringify(options));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

test("a Chrome that exits during the off is not counted as off: the claim stays and the audit says unavailable", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const dir = await scratchDir("bao-switch-held-crash-");
  const axLog = path.join(dir, "ax.jsonl");
  writeClaim(dir, true);
  const held = heldChrome({ crashesOnClick: true });
  const ports = async () => { now += 1_000; return held.ports(); };
  const helper = { exec() { return Promise.resolve({ ok: true, found: false, nodes: [] }); } };
  try {
    const connection = await heldForOff({ pid: 7, cdp: held.cdp, isClosed: () => false }, 7, () => Promise.resolve({ port: 9 }), ports, held.running);
    assert.ok(connection);
    await finishOwnedSwitch(dir, () => switchOff(helper, 7, axLog, connection, held.running));
    assert.equal(claimOwned(dir), true);
    const audit = await auditLines(axLog);
    assert.deepEqual(audit.map((hit) => hit.what), ["inspect-open-cdp", "switch-off"]);
    assert.equal(audit.at(-1)?.result, "unavailable");
    assert.match(audit.at(-1)?.connectionFailed ?? "", /^wait for Chrome to stop listening/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the hold's off reads Chrome's port first and counts it closed only on an lsof answer", async () => {
  const chrome = { pid: 7, cdp: {} as HeldConnection["cdp"], isClosed: () => false };
  let ports: number[] | Error = [9, 40];
  const listen = () => { if (ports instanceof Error) return Promise.reject(ports); return Promise.resolve(ports); };
  const held = await heldForOff(chrome, 7, () => Promise.resolve({ port: 9 }), listen, () => true);
  assert.ok(held);
  assert.equal(await held.stopped(), false);
  ports = [40];
  assert.equal(await held.stopped(), true);
  ports = new Error("lsof timed out");
  await assert.rejects(held.stopped(), /lsof timed out/);
  assert.equal(await heldForOff(chrome, 7, () => Promise.resolve(undefined), listen), undefined);
  assert.equal(await heldForOff(chrome, 7, () => Promise.reject(new Error("lsof timed out")), listen), undefined);
  assert.equal(await heldForOff({ ...chrome, isClosed: () => true }, 7, () => Promise.resolve({ port: 9 }), listen), undefined);
  assert.equal(await heldForOff(chrome, 8, () => Promise.resolve({ port: 9 }), listen), undefined);
});

test("a test process refuses to change the switch before any platform return", async () => {
  await assert.rejects(turnSwitchOff(1, "/tmp/ax.jsonl"), /tests never change/);
  await settleDebugSwitch();
});

test("the hold claims a confirmed-off switch before the press, and does not claim one that is already on", async () => {
  const root = await scratchDir("bao-switch-enable-");
  const dir = switchDir(root);
  const axLog = path.join(root, "ax.jsonl");
  try {
    let portReady = false;
    let claimedBeforePress = false;
    const calls: string[] = [];
    const helper = {
      permissions() { return Promise.resolve({ ok: true, accessibility: true }); },
      screenLocked() { return Promise.resolve(false); },
      exec(args: string[]) {
        calls.push(args[0] ?? "");
        if (args[0] === "checkbox-read") {
          assert.notEqual(readClaim(dir)?.owned, true);
          return Promise.resolve({ ok: true, found: true, value: "0" });
        }
        if (args[0] === "checkbox-set") {
          claimedBeforePress = readClaim(dir)?.owned === true;
          portReady = true;
          return Promise.resolve({ ok: true, found: true, pressed: true });
        }
        return Promise.resolve({ ok: true, found: false });
      },
    };
    await assert.rejects(connectOwnerChrome({ root, axLog, recordClaim: true }, {
      helper,
      findChrome: () => Promise.resolve([7]),
      startChrome: () => Promise.resolve(false),
      executable: () => "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      readPort: () => {
        if (!portReady) return Promise.reject(new Error("missing"));
        return Promise.resolve({ port: 9, browserPath: "/devtools/browser/fixture" });
      },
      listener: () => Promise.resolve(portReady ? 7 : undefined),
      listenPorts: () => Promise.resolve([]),
      probeVersion: () => Promise.resolve(undefined),
      connect: () => Promise.reject(new Error("stop after the press")),
    }), /stop after the press/);
    assert.equal(claimedBeforePress, true);
    assert.equal(claimOwned(dir), true);
    assert.ok(calls.includes("checkbox-set"));
    assert.equal(calls.includes("ae-open"), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
});

/** What macOS's daily /usr/libexec/tmp_cleaner does to a /tmp file that no one has touched for more than 3 days. */
async function cleanTmpLikeMacOS(dir: string): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (entry.isFile()) await rm(path.join(dir, entry.name));
  }
}

test("a switch Bao turned on is still Bao's to turn off after macOS cleans /tmp and the next run starts", async () => {
  const root = await scratchDir("bao-switch-tmp-cleaned-");
  const axLog = path.join(root, "ax.jsonl");
  const chrome = (listening: () => boolean, helper: { exec(args: string[]): Promise<{ ok: boolean; found: boolean; value?: string; pressed?: boolean }> }) => connectOwnerChrome({ root, axLog, recordClaim: true }, {
    helper: { permissions() { return Promise.resolve({ ok: true, accessibility: true }); }, screenLocked() { return Promise.resolve(false); }, exec: helper.exec },
    findChrome: () => Promise.resolve([7]),
    startChrome: () => Promise.resolve(false),
    executable: () => "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    readPort: () => {
      if (!listening()) return Promise.reject(new Error("missing"));
      return Promise.resolve({ port: 9, browserPath: "/devtools/browser/fixture" });
    },
    listener: () => Promise.resolve(listening() ? 7 : undefined),
    listenPorts: () => Promise.resolve([]),
    probeVersion: () => Promise.resolve(undefined),
    connect: () => Promise.reject(new Error("stop before the session")),
  });
  try {
    let on = false;
    await assert.rejects(chrome(() => on, {
      exec(args) {
        if (args[0] === "checkbox-read") return Promise.resolve({ ok: true, found: true, value: "0" });
        if (args[0] === "checkbox-set") { on = true; return Promise.resolve({ ok: true, found: true, pressed: true }); }
        return Promise.resolve({ ok: true, found: false });
      },
    }), /stop before the session/);
    // The run's off never finished (Chrome quit or crashed), and Bao did not start for 4 days.
    await cleanTmpLikeMacOS(holdDir(root));
    const calls: string[] = [];
    await assert.rejects(chrome(() => on, {
      exec(args) { calls.push(args[0] ?? ""); return Promise.resolve({ ok: true, found: false }); },
    }), /stop before the session/);
    assert.equal(calls.includes("checkbox-set"), false, "the next run finds the switch on and does not press it");
    assert.equal(
      holdEnd({ signaled: false, chromeClosed: false, sessions: 0, owned: claimOwned(switchDir(root)), seenSession: true }),
      "turn-off",
      "the next run's last session turns off the switch Bao turned on",
    );
  } finally {
    await rm(holdDir(root), { recursive: true, force: true });
    await rm(switchDir(root), { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
});

test("a checkbox that already reads on is not pressed and is not claimed", async () => {
  const root = await scratchDir("bao-switch-already-");
  const dir = switchDir(root);
  const axLog = path.join(root, "ax.jsonl");
  try {
    let portReady = false;
    const calls: string[] = [];
    const helper = {
      permissions() { return Promise.resolve({ ok: true, accessibility: true }); },
      screenLocked() { return Promise.resolve(false); },
      exec(args: string[]) {
        calls.push(args[0] ?? "");
        if (args[0] === "checkbox-read") {
          portReady = true;
          return Promise.resolve({ ok: true, found: true, value: "1" });
        }
        return Promise.resolve({ ok: true, found: false });
      },
    };
    await assert.rejects(connectOwnerChrome({ root, axLog, recordClaim: true }, {
      helper,
      findChrome: () => Promise.resolve([7]),
      startChrome: () => Promise.resolve(false),
      executable: () => "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      readPort: () => {
        if (!portReady) return Promise.reject(new Error("missing"));
        return Promise.resolve({ port: 9, browserPath: "/devtools/browser/fixture" });
      },
      listener: () => Promise.resolve(portReady ? 7 : undefined),
      listenPorts: () => Promise.resolve([]),
      probeVersion: () => Promise.resolve(undefined),
      connect: () => Promise.reject(new Error("stop after the read")),
    }), /stop after the read/);
    assert.equal(calls.includes("checkbox-set"), false);
    assert.equal(claimOwned(dir), false);
    assert.equal(readClaim(dir)?.owned, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
});

test("a listener that is already up is not claimed when Bao has no prior claim", async () => {
  const root = await scratchDir("bao-switch-listening-");
  const dir = switchDir(root);
  const axLog = path.join(root, "ax.jsonl");
  try {
    const calls: string[] = [];
    const helper = {
      permissions() { return Promise.resolve({ ok: true, accessibility: true }); },
      screenLocked() { return Promise.resolve(false); },
      exec(args: string[]) {
        calls.push(args[0] ?? "");
        return Promise.resolve({ ok: true, found: false });
      },
    };
    await assert.rejects(connectOwnerChrome({ root, axLog, recordClaim: true }, {
      helper,
      findChrome: () => Promise.resolve([7]),
      startChrome: () => Promise.resolve(false),
      executable: () => "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      readPort: () => Promise.reject(new Error("missing")),
      listener: () => Promise.resolve(7),
      listenPorts: () => Promise.resolve([9]),
      probeVersion: () => Promise.resolve({ status: 200, body: JSON.stringify({ webSocketDebuggerUrl: "ws://127.0.0.1:9/devtools/browser/fixture" }) }),
      connect: () => Promise.reject(new Error("stop before press")),
    }), /stop before press/);
    assert.equal(calls.includes("checkbox-set"), false);
    assert.equal(calls.includes("inspect-open-ax"), false);
    assert.equal(claimOwned(dir), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
});

test("an empty checkbox value does not finish the off or clear the claim", async (t) => {
  const dir = await scratchDir("bao-switch-empty-off-");
  const axLog = path.join(dir, "ax.jsonl");
  writeClaim(dir, true);
  const calls: string[] = [];
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const helper = {
    exec(args: string[]) {
      calls.push(args[0] ?? "");
      if (args[0] === "checkbox-read") { now += 3_000; return Promise.resolve({ ok: true, found: true, value: "" }); }
      if (args[0] === "checkbox-set") return Promise.resolve({ ok: true, found: true, pressed: true });
      return Promise.resolve({ ok: true, found: false, nodes: [] });
    },
  };
  try {
    await finishOwnedSwitch(dir, () => setSwitchByAx(helper, 7, false, axLog, () => true));
    assert.equal(calls.includes("checkbox-set"), false);
    assert.equal(claimOwned(dir), true);
    calls.length = 0;
    let reads = 0;
    const afterEmpty = {
      exec(args: string[]) {
        calls.push(args[0] ?? "");
        if (args[0] === "checkbox-read") {
          reads += 1;
          return Promise.resolve({ ok: true, found: true, value: reads === 1 ? "1" : "" });
        }
        if (args[0] === "checkbox-set") return Promise.resolve({ ok: true, found: true, pressed: true });
        return Promise.resolve({ ok: true, found: false, nodes: [] });
      },
    };
    await finishOwnedSwitch(dir, () => setSwitchByAx(afterEmpty, 7, false, axLog, () => true));
    assert.equal(calls.includes("checkbox-set"), true);
    assert.equal(claimOwned(dir), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an off waits past an empty checkbox value on the page it opened and finishes", async () => {
  const dir = await scratchDir("bao-switch-empty-then-on-");
  const axLog = path.join(dir, "ax.jsonl");
  writeClaim(dir, true);
  const values = ["", "", "1", "0"];
  const calls: string[] = [];
  const helper = {
    exec(args: string[]) {
      calls.push(args[0] ?? "");
      if (args[0] === "checkbox-read") return Promise.resolve({ ok: true, found: true, value: values.shift() ?? "0" });
      if (args[0] === "checkbox-set") return Promise.resolve({ ok: true, found: true, pressed: true });
      return Promise.resolve({ ok: true, found: false, nodes: [] });
    },
  };
  try {
    await finishOwnedSwitch(dir, () => setSwitchByAx(helper, 7, false, axLog, () => true));
    assert.equal(calls.filter((call) => call === "inspect-open-ax").length, 1);
    assert.equal(calls.filter((call) => call === "checkbox-set").length, 1);
    assert.equal(readClaim(dir), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an empty checkbox value does not claim the switch or press it on", async (t) => {
  const root = await scratchDir("bao-switch-empty-on-");
  const dir = switchDir(root);
  const axLog = path.join(root, "ax.jsonl");
  writeClaim(dir, true);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  try {
    const calls: string[] = [];
    const helper = {
      permissions() { return Promise.resolve({ ok: true, accessibility: true }); },
      screenLocked() { return Promise.resolve(false); },
      exec(args: string[]) {
        calls.push(args[0] ?? "");
        if (args[0] === "checkbox-read") { now += 30_000; return Promise.resolve({ ok: true, found: true, value: "" }); }
        if (args[0] === "checkbox-set") return Promise.resolve({ ok: true, found: true, pressed: true });
        return Promise.resolve({ ok: true, found: false });
      },
    };
    await assert.rejects(connectOwnerChrome({ root, axLog, recordClaim: true }, {
      helper,
      findChrome: () => Promise.resolve([7]),
      startChrome: () => Promise.resolve(false),
      executable: () => "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      readPort: () => Promise.reject(new Error("missing")),
      listener: () => Promise.resolve(undefined),
      listenPorts: () => Promise.resolve([]),
      probeVersion: () => Promise.resolve(undefined),
      connect: () => Promise.reject(new Error("must not connect")),
    }), /checkbox value was not read \(last value ""\)/);
    assert.equal(calls.includes("checkbox-set"), false);
    assert.equal(claimOwned(dir), true);
    clearClaim(dir);
    calls.length = 0;
    await assert.rejects(connectOwnerChrome({ root, axLog, recordClaim: true }, {
      helper,
      findChrome: () => Promise.resolve([7]),
      startChrome: () => Promise.resolve(false),
      executable: () => "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      readPort: () => Promise.reject(new Error("missing")),
      listener: () => Promise.resolve(undefined),
      listenPorts: () => Promise.resolve([]),
      probeVersion: () => Promise.resolve(undefined),
      connect: () => Promise.reject(new Error("must not connect")),
    }), /checkbox value was not read \(last value ""\)/);
    assert.equal(calls.includes("checkbox-set"), false);
    assert.equal(readClaim(dir), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
});
