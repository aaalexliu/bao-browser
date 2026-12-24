import type { CdpSocket } from "../../cdp/socket";
import { errorText, readPage, type PageCapture } from "../../recording/step-page";
import { readElement, readFrame, type Frame } from "../../recording/step-evidence";
import type { ShotBox } from "../../v1/shots";
import type { AgentBrowserCommandResult } from "../command-result";
import { measureScroll, scrollArgs, type NamedElement, type ScrollMove } from "./scroll-measure";

const PAGE_STATE_TIMEOUT_MS = 10_000;
const SCROLL_READ_MS = 2000;

export interface AgentPage {
  targetId: string | undefined;
  signal: AbortSignal;
  ownSocket: boolean;
  closed: () => boolean;
  connect: (options: { timeoutMs: number; signal?: AbortSignal }) => Promise<CdpSocket>;
  get: (args: string[]) => Promise<AgentBrowserCommandResult>;
}

export async function measuredScroll(page: AgentPage, args: string[], run: () => Promise<AgentBrowserCommandResult>): Promise<{ result: AgentBrowserCommandResult; scrolled?: ScrollMove }> {
  let cdp: CdpSocket | undefined;
  let attached: string | undefined;
  let named: NamedElement | undefined;
  try {
    const targetId = page.targetId;
    const { selector } = scrollArgs(args);
    const box = selector ? await elementBox(page, selector) : undefined;
    if (selector && box) named = { box, attribute: (name) => attribute(page, selector, name) };
    if (targetId && (!selector || named)) {
      cdp = await page.connect({ signal: page.signal, timeoutMs: SCROLL_READ_MS });
      attached = (await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true }, undefined, SCROLL_READ_MS)).sessionId;
    }
  } catch (error) {
    if (page.signal.aborted) {
      if (page.ownSocket) cdp?.close();
      throw error;
    }
  }
  try {
    const socket = cdp;
    const sessionId = attached;
    if (!socket || !sessionId) return { result: await run() };
    return await measureScroll(<T>(method: string, params?: Record<string, unknown>) => socket.send<T>(method, params ?? {}, sessionId, SCROLL_READ_MS), run, named);
  } finally {
    if (page.ownSocket) cdp?.close();
    else if (attached) await cdp?.send("Target.detachFromTarget", { sessionId: attached }, undefined, 2000).catch(() => undefined);
  }
}

async function attribute(page: AgentPage, target: string, name: string): Promise<string | undefined> {
  const result = await page.get(["attr", target, name, "--json"]);
  if (result.exitCode !== 0) return undefined;
  const { data } = JSON.parse(result.stdout) as { data?: { value?: unknown } };
  return typeof data?.value === "string" ? data.value : undefined;
}

export async function elementBox(page: AgentPage, target: string): Promise<ShotBox | undefined> {
  const result = await page.get(["box", target, "--json"]);
  if (result.exitCode !== 0) return undefined;
  const { data } = JSON.parse(result.stdout) as { data?: { x?: unknown; y?: unknown; width?: unknown; height?: unknown } };
  if (!data) return undefined;
  const { x, y, width, height } = data;
  if (typeof x !== "number" || typeof y !== "number" || typeof width !== "number" || typeof height !== "number"
      || ![x, y, width, height].every(Number.isFinite)) return undefined;
  return { x, y, width, height };
}

export async function selectorElement(page: AgentPage, selector: string): Promise<{ role: string; name?: string } | undefined> {
  const targetId = page.targetId;
  if (!targetId) return undefined;
  const deadline = Date.now() + 2000;
  const remaining = () => Math.max(1, deadline - Date.now());
  let cdp: CdpSocket | undefined;
  let attached: string | undefined;
  try {
    const socket = cdp = await page.connect({ timeoutMs: remaining(), signal: page.signal });
    const { sessionId } = await socket.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true }, undefined, remaining());
    attached = sessionId;
    return await readElement(<T>(method: string, params?: Record<string, unknown>) => socket.send<T>(method, params ?? {}, sessionId, remaining()), selector);
  } catch (error) {
    if (page.signal.aborted) throw error;
    return undefined;
  } finally {
    if (page.ownSocket) cdp?.close();
    else if (attached) await cdp?.send("Target.detachFromTarget", { sessionId: attached }, undefined, 2000).catch(() => undefined);
  }
}

export async function capturePage(page: AgentPage, needsArchive: (url: string) => boolean, phase: "before" | "after"): Promise<PageCapture> {
  const started = Date.now();
  const deadline = started + PAGE_STATE_TIMEOUT_MS;
  const remaining = () => Math.max(1, deadline - Date.now());
  const signal = AbortSignal.any([page.signal, AbortSignal.timeout(PAGE_STATE_TIMEOUT_MS)]);
  let cdp: CdpSocket | undefined;
  let attached: string | undefined;
  const close = () => { if (page.ownSocket) cdp?.close(); };
  signal.addEventListener("abort", close, { once: true });
  try {
    if (page.closed()) throw new Error("page closed");
    const targetId = page.targetId;
    if (!targetId) throw new Error("no active page");
    const socket = cdp = await page.connect({ signal, timeoutMs: remaining() });
    const { sessionId } = await socket.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true }, undefined, remaining());
    attached = sessionId;
    const read = await readPage(<T>(method: string, params?: Record<string, unknown>) => socket.send<T>(method, params ?? {}, sessionId, remaining()),
      needsArchive, phase === "after");
    return { ...read, ms: Date.now() - started };
  } catch (error) {
    return { error: errorText(error), ms: Date.now() - started };
  } finally {
    signal.removeEventListener("abort", close);
    if (page.ownSocket) cdp?.close();
    else if (attached) await cdp?.send("Target.detachFromTarget", { sessionId: attached }, undefined, 2000).catch(() => undefined);
  }
}

export async function captureFrame(page: AgentPage, targetId: string, visual: boolean, budget: number): Promise<Frame> {
  const deadline = Date.now() + budget;
  const remaining = () => Math.max(1, deadline - Date.now());
  const signal = AbortSignal.any([page.signal, AbortSignal.timeout(budget)]);
  let cdp: CdpSocket | undefined;
  let attached: string | undefined;
  const close = () => { if (page.ownSocket) cdp?.close(); };
  signal.addEventListener("abort", close, { once: true });
  try {
    const socket = cdp = await page.connect({ signal, timeoutMs: remaining() });
    if (signal.aborted) throw new Error("screenshot timed out");
    const { sessionId } = await socket.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true }, undefined, remaining());
    attached = sessionId;
    return await readFrame(<T>(method: string, params?: Record<string, unknown>) => socket.send<T>(method, params ?? {}, sessionId, remaining()), visual);
  } finally {
    signal.removeEventListener("abort", close);
    if (page.ownSocket) cdp?.close();
    else if (attached) await cdp?.send("Target.detachFromTarget", { sessionId: attached }, undefined, remaining()).catch(() => undefined);
  }
}
