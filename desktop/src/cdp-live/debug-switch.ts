// The hold process is the only writer of this claim. It records that Bao turned the switch on.
// There is no lease file and no switch lock: a session is a connection to that process, and a crash cannot leave a lock.

import { closeSync, constants, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from "node:fs";
import path from "node:path";
import { INSPECT_URL, inspectTabCloseArgs, logAx, type ChromeAx } from "./ax";
import { REMOTE_CHECKBOX } from "./consent";
import { checkboxKnown } from "./remote-debugging";
import type { CdpSocket } from "./socket";

const CLAIM = "switch.json";

export interface SwitchClaim {
  /** True when Bao turned the switch on and has not turned it off since. */
  owned: boolean;
}

export function testProcess(): boolean {
  return process.env.BAO_LANE === "hermetic" || process.env.BAO_LANE === "integration"
    || process.env.BAO_TEST_BROWSER !== undefined || process.env.BAO_LIVE_TESTS === "1";
}

function readText(file: string): string | undefined {
  try {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try { return readFileSync(fd, "utf8"); }
    finally { closeSync(fd); }
  } catch {
    return undefined;
  }
}

function writePrivate(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const fd = openSync(tmp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  try { writeSync(fd, text); }
  finally { closeSync(fd); }
  renameSync(tmp, file);
}

export function readClaim(dir: string): SwitchClaim | undefined {
  const text = readText(path.join(dir, CLAIM));
  if (!text) return undefined;
  try {
    const parsed = JSON.parse(text) as { owned?: unknown };
    if (typeof parsed.owned !== "boolean") return undefined;
    return { owned: parsed.owned };
  } catch {
    return undefined;
  }
}

export function claimOwned(dir: string): boolean {
  return readClaim(dir)?.owned === true;
}

/** Writes the claim exactly. A false observation must not be stored as owned. */
export function writeClaim(dir: string, owned: boolean): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writePrivate(path.join(dir, CLAIM), JSON.stringify({ owned }));
}

export function clearClaim(dir: string): void {
  try { unlinkSync(path.join(dir, CLAIM)); }
  catch { /* already gone */ }
}

/**
 * What to record before any press. Undefined means the checkbox has not been read and nothing is listening:
 * a missing endpoint is not a claim. A listener, or a checkbox that is already on, keeps an earlier claim and
 * does not start a new one. A checkbox that reads off is Bao's to turn on, so the claim is written before the press.
 */
export function claimForEnable(prior: boolean, checkboxOn: boolean | undefined, listenerUp: boolean): boolean | undefined {
  if (listenerUp) return prior;
  if (checkboxOn === undefined) return undefined;
  if (checkboxOn) return prior ? true : false;
  return true;
}

/** Clears the claim only when the off finished. A dead Chrome or a failed press leaves the claim for the next start. */
export async function finishOwnedSwitch(
  dir: string,
  off: () => Promise<"done" | "unavailable" | "failed">,
): Promise<void> {
  if (!claimOwned(dir)) return;
  let result: "done" | "unavailable" | "failed";
  try { result = await off(); }
  catch { result = "failed"; }
  if (result === "done") clearClaim(dir);
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function closeInspect(helper: Pick<ChromeAx, "exec">, pid: number): Promise<void> {
  try {
    const tree = await helper.exec(["nodes", "--bundle", "com.google.Chrome", "--pid", String(pid)], 30_000);
    const args = inspectTabCloseArgs(tree.nodes || [], pid);
    if (args) await helper.exec(args, 15_000);
  } catch {
    // The switch result stands. A later start can close a leftover inspect tab.
  }
}

/**
 * Turns the checkbox by pid through Accessibility. Never opens Chrome by Apple Event.
 * Done only when a checkbox read matches. A dead pid is unavailable and must not clear the claim.
 */
export async function setSwitchByAx(
  helper: Pick<ChromeAx, "exec">,
  pid: number,
  on: boolean,
  axLog: string,
  alive: (pid: number) => boolean = pidAlive,
): Promise<"done" | "unavailable" | "failed"> {
  if (!alive(pid)) return "unavailable";
  try {
    await helper.exec(["inspect-open-ax", "--pid", String(pid)], 30_000);
  } catch {
    return alive(pid) ? "failed" : "unavailable";
  }
  await logAx(axLog, { what: "inspect-open-ax", name: INSPECT_URL, window: "Inspect with Chrome Developer Tools", why: on ? "turn on" : "turn off", at: new Date().toISOString(), via: "BaoOSHelper" });
  const deadline = Date.now() + 8_000;
  let value = "";
  for (;;) {
    if (!alive(pid)) return "unavailable";
    let box: { found?: boolean; value?: string };
    try {
      box = await helper.exec(["checkbox-read", "--pid", String(pid), "--name", REMOTE_CHECKBOX], 30_000);
    } catch {
      return alive(pid) ? "failed" : "unavailable";
    }
    // An unreadable value is a page still loading: read again until the deadline, never press on it.
    if (box.found) {
      value = String(box.value ?? "");
      if (checkboxKnown(value) !== null) break;
    }
    if (Date.now() >= deadline) {
      await closeInspect(helper, pid);
      return "failed";
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (checkboxKnown(value) === on) {
    await closeInspect(helper, pid);
    return "done";
  }
  let pressed = false;
  try {
    const set = await helper.exec(
      ["checkbox-set", "--pid", String(pid), "--name", REMOTE_CHECKBOX, "--value", on ? "1" : "0"],
      30_000,
    );
    if (!set.found) {
      await closeInspect(helper, pid);
      return alive(pid) ? "failed" : "unavailable";
    }
    pressed = set.pressed === true;
  } catch {
    await closeInspect(helper, pid);
    return alive(pid) ? "failed" : "unavailable";
  }
  if (pressed) {
    await logAx(axLog, {
      what: "AXPress", role: "AXCheckBox", name: REMOTE_CHECKBOX,
      window: "Inspect with Chrome Developer Tools", at: new Date().toISOString(), via: "BaoOSHelper",
    });
  }
  if (!alive(pid)) return "unavailable";
  try {
    const after = await helper.exec(["checkbox-read", "--pid", String(pid), "--name", REMOTE_CHECKBOX], 30_000);
    await closeInspect(helper, pid);
    if (!after.found) return "failed";
    const known = checkboxKnown(String(after.value ?? ""));
    if (known === null) return "failed";
    return known === on ? "done" : "failed";
  } catch {
    await closeInspect(helper, pid);
    return alive(pid) ? "failed" : "unavailable";
  }
}

const READ_BOX = "(() => { const box = document.getElementById('remote-debugging-enabled'); return box ? { checked: box.checked, disabled: box.disabled } : null; })()";

/**
 * Clears the checkbox from inside Chrome, on the debugging connection the hold already has, in a background
 * chrome://inspect tab: nothing typed, no window, no focus. The page draws the checkbox disabled until it has Chrome's real state.
 * The click closes this connection, so its reply may never come, and the tab closes itself.
 * Never a hidden target: Chrome frees one with the connection that made it, so the click would free the page running it,
 * and Chrome 158 crashes (ALE-831).
 * Done only when `stopped` sees Chrome stop listening. An error before the click, or from `stopped`, is a failure,
 * and `failed` says which step it was, for the audit.
 */
export async function switchOffByCdp(
  cdp: Pick<CdpSocket, "send">,
  stopped: () => Promise<boolean>,
): Promise<{ done: true } | { done: false; failed: string }> {
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
  let step = "open the inspect tab";
  let targetId: string | undefined;
  try {
    ({ targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", { url: INSPECT_URL, background: true }, undefined, 5_000));
    step = "attach to the inspect tab";
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true }, undefined, 5_000);
    step = "read the checkbox";
    const deadline = Date.now() + 10_000;
    let last: unknown;
    for (;;) {
      // A read can get no answer while the new tab swaps from about:blank to the inspect page's process: read again.
      const value = await cdp.send<{ result: { value?: { checked?: unknown; disabled?: unknown } | null } }>(
        "Runtime.evaluate", { expression: READ_BOX, returnByValue: true }, sessionId, 2_000)
        .then(({ result }) => result.value ?? null, (error: unknown) => new Error(message(error)));
      last = value instanceof Error ? value.message : value;
      if (value && !(value instanceof Error) && value.disabled === false) {
        if (value.checked === true) {
          const expression = "document.getElementById('remote-debugging-enabled').click(); setTimeout(() => window.close(), 0)";
          await cdp.send("Runtime.evaluate", { expression }, sessionId, 2_000).catch(() => undefined);
        }
        break;
      }
      if (Date.now() >= deadline) return { done: false, failed: `${step}: still ${JSON.stringify(last)} after 10 s` };
      await sleep(50);
    }
    step = "wait for Chrome to stop listening";
    const stopBy = Date.now() + 5_000;
    while (!(await stopped())) {
      if (Date.now() >= stopBy) return { done: false, failed: `${step}: still listening, or Chrome is gone, after 5 s` };
      await sleep(100);
    }
    return { done: true };
  } catch (error) {
    return { done: false, failed: `${step}: ${message(error)}` };
  } finally {
    if (targetId) await cdp.send("Target.closeTarget", { targetId }, undefined, 2_000).catch(() => undefined);
  }
}

/** The hold's own Chrome connection, and a check that resolves true only on a definite read that a running Chrome stopped listening. */
export interface HeldConnection {
  cdp: Pick<CdpSocket, "send">;
  stopped: () => Promise<boolean>;
}

/**
 * The off. A hold that still has its Chrome connection clears the checkbox through it, so nothing is typed into the owner's
 * screen. The helper's typed path runs only when there is no connection or its off did not finish.
 */
export async function switchOff(
  helper: Pick<ChromeAx, "exec">,
  pid: number,
  axLog: string,
  held?: HeldConnection,
  alive: (pid: number) => boolean = pidAlive,
): Promise<"done" | "unavailable" | "failed"> {
  let result: "done" | "unavailable" | "failed" | undefined;
  let via: "Chrome connection" | "BaoOSHelper" = "Chrome connection";
  let connectionFailed: string | undefined;
  if (held && alive(pid)) {
    await logAx(axLog, { what: "inspect-open-cdp", name: INSPECT_URL, why: "turn off", at: new Date().toISOString(), via });
    const off = await switchOffByCdp(held.cdp, held.stopped);
    if (off.done) result = "done";
    else connectionFailed = off.failed;
  }
  if (!result) {
    via = "BaoOSHelper";
    result = await setSwitchByAx(helper, pid, false, axLog, alive);
  }
  await logAx(axLog, { what: "switch-off", result, at: new Date().toISOString(), via, ...(connectionFailed ? { connectionFailed } : {}) });
  return result;
}

/** The hold calls this. A test process throws before any platform check, on every platform. */
export async function turnSwitchOff(
  pid: number,
  axLog: string,
  held?: HeldConnection,
): Promise<"done" | "unavailable" | "failed"> {
  if (testProcess()) throw new Error("tests never change Chrome's debugging switch");
  if (process.platform !== "darwin") return "unavailable";
  const { chromeHelper } = await import("./ax");
  return switchOff(chromeHelper(), pid, axLog, held);
}

