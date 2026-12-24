import type { CdpSocket } from "../../cdp/socket";
import { errorText, PAGE_STATE_SCHEMA, type PageCapture, type PageRead, type PageState } from "../../recording/step-page";
import { BROWSER_PICTURE_BYTES, type ShotBox } from "../../v1/shots";
import type { AgentBrowserCommandResult } from "../command-result";
import { measureScroll, scrollArgs, type NamedElement, type ScrollMove } from "./scroll-measure";

const PAGE_STATE_TIMEOUT_MS = 10_000;
const SCROLL_READ_MS = 2000;

type CdpSend = <T>(method: string, params?: Record<string, unknown>) => Promise<T>;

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

export interface Frame {
  bytes: Buffer;
  viewport?: { width: number; height: number };
}

async function readFrame(send: CdpSend, visual: boolean): Promise<Frame> {
  if (!visual) {
    const { data } = await send<{ data: string }>("Page.captureScreenshot", { format: "png" });
    return { bytes: Buffer.from(data, "base64") };
  }
  const metrics = await send<{ cssLayoutViewport: { pageX: number; pageY: number; clientWidth: number; clientHeight: number } }>("Page.getLayoutMetrics");
  const { result } = await send<{ result: { value: number } }>("Runtime.evaluate", { expression: "window.devicePixelRatio", returnByValue: true });
  const ratio = result.value > 0 ? result.value : 1;
  const view = metrics.cssLayoutViewport;
  const tries = [{ scale: Math.min(2, ratio) / ratio, quality: 85 }, { scale: 1 / ratio, quality: 80 }, { scale: 1 / ratio, quality: 65 }];
  let bytes = Buffer.alloc(0);
  for (const shot of tries) {
    const { data } = await send<{ data: string }>("Page.captureScreenshot", { format: "jpeg", quality: shot.quality,
      clip: { x: view.pageX, y: view.pageY, width: view.clientWidth, height: view.clientHeight, scale: shot.scale } });
    bytes = Buffer.from(data, "base64");
    if (bytes.length <= BROWSER_PICTURE_BYTES) break;
  }
  return { bytes, viewport: { width: view.clientWidth, height: view.clientHeight } };
}

async function readElement(send: CdpSend, selector: string): Promise<{ role: string; name?: string } | undefined> {
  const { result } = await send<{ result: { objectId?: string } }>("Runtime.evaluate", {
    expression: `((selector) => { try { const found = document.querySelector(selector); if (found) return found; } catch {} return selector.trim() === ":focus" ? document.activeElement : null; })(${JSON.stringify(selector)})`,
  });
  if (!result.objectId) return undefined;
  const { nodes } = await send<{ nodes: { ignored?: boolean; role?: { value?: unknown }; name?: { value?: unknown } }[] }>(
    "Accessibility.getPartialAXTree", { objectId: result.objectId, fetchRelatives: false });
  const node = nodes.find((item) => !item.ignored);
  const role = typeof node?.role?.value === "string" ? node.role.value : undefined;
  const name = typeof node?.name?.value === "string" ? node.name.value.trim() : "";
  return role && (name || role !== "generic") ? { role, ...(name ? { name } : {}) } : undefined;
}

const PAGE_FACTS = "({ url: location.href, title: document.title, x: scrollX, y: scrollY })";

export async function readPage(send: CdpSend, archive: (url: string) => boolean, withAx: boolean): Promise<PageRead> {
  const [facts, layout, dom, ax] = await Promise.all([
    send<{ result: { value?: { url: string; title: string; x: number; y: number } } }>("Runtime.evaluate", { expression: PAGE_FACTS, returnByValue: true }),
    send("Page.getLayoutMetrics"),
    send("DOMSnapshot.captureSnapshot", { computedStyles: [] }),
    withAx ? send("Accessibility.getFullAXTree") : undefined,
  ]);
  const value = facts.result?.value;
  if (typeof value?.url !== "string") throw new Error("page URL unavailable");
  const state: PageState = {
    schema: PAGE_STATE_SCHEMA, capturedAt: new Date().toISOString(),
    url: value.url, title: value.title, scroll: { x: value.x, y: value.y }, layout, dom, ...(withAx ? { ax } : {}),
  };
  let mhtml: { data: string } | { error: string } | undefined;
  if (archive(value.url)) {
    try { mhtml = { data: (await send<{ data: string }>("Page.captureSnapshot", { format: "mhtml" })).data }; }
    catch (error) { mhtml = { error: errorText(error) }; }
  }
  return { state, ...(mhtml ? { mhtml } : {}) };
}
