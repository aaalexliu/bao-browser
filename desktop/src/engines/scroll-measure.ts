import { setTimeout as delay } from "node:timers/promises";
import type { AgentBrowserCommandResult } from "./agent-browser-proxy";
import type { ShotBox } from "../v1/shots";

type CdpSend = <T>(method: string, params?: Record<string, unknown>) => Promise<T>;

/** How far, in CSS px, the page or the named element went: positive is right and down. */
export interface ScrollMove { x: number; y: number }

/** A scroll's direction, amount and --selector, with agent-browser's defaults: down 300 px over the page. */
export function scrollArgs(args: readonly string[]): { direction: string; amount: number; selector?: string } {
  const positional: string[] = [];
  let selector: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "--selector" || arg === "-s") selector = args[++index];
    else if (!arg.startsWith("-")) positional.push(arg);
  }
  return { direction: positional[0] ?? "down", amount: positional[1] === undefined ? 300 : Number(positional[1]), ...(selector ? { selector } : {}) };
}

const GROUP = "bao-scroll-measure";
const PROBE = "data-bao-scroll-probe";

/** The page's own scroller, which agent-browser moves when a scroll names no element. */
const PAGE = "document.scrollingElement";

/** Every element whose border box is the one agent-browser reported for the selector or ref, open shadow roots included. */
function sameBox(box: ShotBox): string {
  return `((box) => {
  const found = [];
  const near = (a, b) => Math.abs(a - b) < 1;
  const walk = (scope) => {
    for (const element of scope.querySelectorAll("*")) {
      const rect = element.getBoundingClientRect();
      if (near(rect.x, box.x) && near(rect.y, box.y) && near(rect.width, box.width) && near(rect.height, box.height)) found.push(element);
      if (element.shadowRoot) walk(element.shadowRoot);
    }
  };
  walk(document);
  return found;
})(${JSON.stringify(box)})`;
}

const POSITION = "function () { return [this.scrollLeft, this.scrollTop]; }";

const POLL_MS = 100;
/** A scroll that has not moved by now did not happen. Smooth scrolling can start a frame or two late. */
const NOTHING_AFTER_MS = 400;
const SETTLE_LIMIT_MS = 2000;

/**
 * The element a scroll names: its border box as agent-browser reported it, and a way to read an attribute on the element
 * agent-browser resolves for the same selector or ref.
 */
export interface NamedElement {
  box: ShotBox;
  attribute: (name: string) => Promise<string | undefined>;
}

/**
 * Runs a scroll, then reads how far the page, or the element it names, moved once smooth scrolling settles.
 * Only that one element counts, so a panel a scroll handler moves along with it does not change the distance.
 * The scroll runs whether or not Bao can find the element; then there is no measurement.
 */
export async function measureScroll(send: CdpSend, run: () => Promise<AgentBrowserCommandResult>, named?: NamedElement): Promise<{ result: AgentBrowserCommandResult; scrolled?: ScrollMove }> {
  const held = await hold(send, named).catch(() => undefined);
  try {
    const result = await run();
    if (!held || result.exitCode !== 0) return { result };
    const scrolled = await settle(held.read, held.before).catch(() => undefined);
    return scrolled ? { result, scrolled } : { result };
  } finally {
    await send("Runtime.releaseObjectGroup", { objectGroup: GROUP }).catch(() => undefined);
  }
}

/** Bao keeps the element itself, not its place in the page, so a list that grows or reorders as it scrolls still compares. */
async function hold(send: CdpSend, named: NamedElement | undefined): Promise<{ read: () => Promise<number[]>; before: number[] }> {
  const objectId = named ? await identify(send, named) : (await send<{ result: { objectId?: string } }>("Runtime.evaluate", { expression: PAGE, objectGroup: GROUP })).result.objectId;
  if (!objectId) throw new Error("no element to measure");
  const read = async () => (await send<{ result: { value: number[] } }>("Runtime.callFunctionOn", { objectId, functionDeclaration: POSITION, returnByValue: true })).result.value;
  return { read, before: await read() };
}

/**
 * The element agent-browser resolved. One element with its box is that element. When several share the box, such as a
 * wrapper and the list inside it, Bao marks each with its index, asks agent-browser which mark its element carries, and
 * removes the marks.
 */
async function identify(send: CdpSend, named: NamedElement): Promise<string | undefined> {
  const call = async (objectId: string, functionDeclaration: string, args: unknown[] = []) =>
    (await send<{ result: { objectId?: string; value?: unknown } }>("Runtime.callFunctionOn", { objectId, functionDeclaration, arguments: args.map((value) => ({ value })), objectGroup: GROUP })).result;
  const found = (await send<{ result: { objectId?: string } }>("Runtime.evaluate", { expression: sameBox(named.box), objectGroup: GROUP })).result.objectId;
  if (!found) return undefined;
  const count = (await call(found, "function () { return this.length; }")).value;
  if (count === 1) return (await call(found, "function () { return this[0]; }")).objectId;
  if (typeof count !== "number" || count === 0) return undefined;
  await call(found, "function (name) { this.forEach((element, index) => element.setAttribute(name, String(index))); }", [PROBE]);
  let index: number;
  try { index = Number(await named.attribute(PROBE)); }
  finally { await call(found, "function (name) { this.forEach((element) => element.removeAttribute(name)); }", [PROBE]); }
  if (!Number.isInteger(index) || index < 0 || index >= count) return undefined;
  return (await call(found, "function (index) { return this[index]; }", [index])).objectId;
}

async function settle(read: () => Promise<number[]>, before: number[]): Promise<ScrollMove> {
  const started = Date.now();
  let last = await read();
  for (;;) {
    await delay(POLL_MS);
    const now = await read();
    const move = { x: (now[0] ?? 0) - (before[0] ?? 0), y: (now[1] ?? 0) - (before[1] ?? 0) };
    const still = now[0] === last[0] && now[1] === last[1];
    const waited = Date.now() - started;
    if (still && (move.x !== 0 || move.y !== 0 || waited >= NOTHING_AFTER_MS) || waited >= SETTLE_LIMIT_MS) return move;
    last = now;
  }
}
