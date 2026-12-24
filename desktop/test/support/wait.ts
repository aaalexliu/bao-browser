import assert from "node:assert/strict";
import * as realTimers from "node:timers/promises";
import { scaledMs } from "../runtime";

const pause = realTimers.setTimeout;

const LOOK_EVERY_MS = 25;

export async function until<T>(what: string, read: () => T | Promise<T>, ms = 20_000): Promise<NonNullable<T>> {
  const deadline = performance.now() + scaledMs(ms);
  for (;;) {
    const lastLook = performance.now() >= deadline;
    const value = await read();
    if (value) return value;
    if (lastLook) throw new Error(`timed out waiting for ${what}`);
    await pause(LOOK_EVERY_MS);
  }
}

export async function holds(what: string, check: () => boolean | Promise<boolean>, ms: number): Promise<void> {
  const end = performance.now() + scaledMs(ms);
  for (;;) {
    const lastLook = performance.now() >= end;
    assert.ok(await check(), `stopped being true: ${what}`);
    if (lastLook) return;
    await pause(LOOK_EVERY_MS);
  }
}

export async function inTime<T>(what: string, promise: Promise<T>, ms: number): Promise<T> {
  const settled = new AbortController();
  const late = pause(scaledMs(ms), undefined, { signal: settled.signal }).then(() => { throw new Error(`timed out waiting for ${what}`); });
  try { return await Promise.race([promise, late]); }
  finally { settled.abort(); }
}
