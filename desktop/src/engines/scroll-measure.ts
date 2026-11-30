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

/** The page's own scroller, which agent-browser moves when a scroll names no element. */
const PAGE = "[document.scrollingElement]";

/**
 * The element agent-browser resolved for a selector or ref, found by the border box it reported, open shadow roots included.
 * Only that element counts, so a panel a scroll handler moves along with it does not change the distance.
 */
function named(box: ShotBox): string {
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
  return found.length ? found : undefined;
})(${JSON.stringify(box)})`;
}

const POSITIONS = "function () { return this.map((element) => [element.scrollLeft, element.scrollTop]); }";

const POLL_MS = 100;
/** A scroll that has not moved by now did not happen. Smooth scrolling can start a frame or two late. */
const NOTHING_AFTER_MS = 400;
const SETTLE_LIMIT_MS = 2000;

/**
 * Runs a scroll, then reads how far the page, or the element at `target`, moved once smooth scrolling settles.
 * The scroll runs whether or not the page can be read; a page Bao cannot read gives no measurement.
 */
export async function measureScroll(send: CdpSend, run: () => Promise<AgentBrowserCommandResult>, target?: ShotBox): Promise<{ result: AgentBrowserCommandResult; scrolled?: ScrollMove }> {
  const held = await hold(send, target ? named(target) : PAGE).catch(() => undefined);
  try {
    const result = await run();
    if (!held || result.exitCode !== 0) return { result };
    const scrolled = await settle(held.read, held.before).catch(() => undefined);
    return scrolled ? { result, scrolled } : { result };
  } finally {
    if (held) await send("Runtime.releaseObjectGroup", { objectGroup: GROUP }).catch(() => undefined);
  }
}

/** Bao keeps the elements themselves, not their order, so a list that grows or reorders as it scrolls still compares. */
async function hold(send: CdpSend, expression: string): Promise<{ read: () => Promise<number[][]>; before: number[][] }> {
  const { result } = await send<{ result: { objectId?: string } }>("Runtime.evaluate", { expression, objectGroup: GROUP });
  const objectId = result.objectId;
  if (!objectId) throw new Error("no element to measure");
  const read = async () => (await send<{ result: { value: number[][] } }>("Runtime.callFunctionOn", { objectId, functionDeclaration: POSITIONS, returnByValue: true })).result.value;
  return { read, before: await read() };
}

async function settle(read: () => Promise<number[][]>, before: number[][]): Promise<ScrollMove> {
  const started = Date.now();
  let last = await read();
  for (;;) {
    await delay(POLL_MS);
    const now = await read();
    const move = largest(before, now);
    const still = same(last, now);
    const waited = Date.now() - started;
    if (still && (move.x !== 0 || move.y !== 0 || waited >= NOTHING_AFTER_MS) || waited >= SETTLE_LIMIT_MS) return move;
    last = now;
  }
}

function largest(before: number[][], after: number[][]): ScrollMove {
  let best: ScrollMove = { x: 0, y: 0 };
  after.forEach(([x = 0, y = 0], index) => {
    const [x0 = 0, y0 = 0] = before[index] ?? [];
    const move = { x: x - x0, y: y - y0 };
    if (Math.max(Math.abs(move.x), Math.abs(move.y)) > Math.max(Math.abs(best.x), Math.abs(best.y))) best = move;
  });
  return best;
}

function same(a: number[][], b: number[][]): boolean {
  return a.length === b.length && a.every(([x, y], index) => b[index]![0] === x && b[index]![1] === y);
}
