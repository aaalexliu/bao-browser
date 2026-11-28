import { randomUUID } from "node:crypto";
import { createConnection } from "node:net";
import type { AgentBrowserCommandResult } from "./agent-browser-proxy";

/** How long an open that reached DOMContentLoaded still waits for the load event. */
export const LOAD_GRACE_MS = 5000;
/** The CLI's own read limit for a request without a timeout. */
const READ_LIMIT_MS = 30_000;

interface Reply { success: boolean; data?: { url?: string; title?: string }; error?: string; warning?: string }

/**
 * Opens `url` the way `agent-browser open <url>` does, but returns once the page is usable.
 *
 * The CLI's `open` makes its daemon wait for the load event, so one image or ad request that never ends fails the open
 * after 25 s on a page that works. Through 0.45.0 the CLI cannot ask for another wait, though the daemon's `navigate`
 * takes `waitUntil` (ALE-35). So this sends `navigate` on the daemon socket the CLI uses, waiting for DOMContentLoaded,
 * then gives the load event up to {@link LOAD_GRACE_MS}, so a page that loads normally returns when the CLI would.
 *
 * Returns undefined when the daemon socket is not there, so the caller runs the CLI instead.
 */
export async function openWhenUsable(socketPath: string, url: string, signal: AbortSignal): Promise<AgentBrowserCommandResult | undefined> {
  const opened = await request(socketPath, { action: "navigate", url: navigationUrl(url), waitUntil: "domcontentloaded" }, signal);
  if (!opened) return undefined;
  if (opened.success) await request(socketPath, { action: "waitforloadstate", state: "load", timeout: LOAD_GRACE_MS }, signal);
  const warning = opened.warning ? `\u26a0 ${opened.warning}\n` : "";
  return opened.success
    ? { stdout: `\u2713 ${opened.data?.title ?? ""}\n  ${opened.data?.url ?? ""}\n`, stderr: warning, exitCode: 0 }
    : { stdout: "", stderr: `\u2717 ${opened.error ?? "Unknown error"}\n${warning}`, exitCode: 1 };
}

/** The CLI's `normalize_navigation_url`: a URL with no scheme it knows gets `https://`. */
function navigationUrl(url: string): string {
  return /^(https?:\/\/|about:|data:|file:|chrome-extension:\/\/|chrome:\/\/)/i.test(url) ? url : `https://${url}`;
}

/** Sends one request line and reads one reply line. Undefined when the socket refused the connection, so nothing was sent. */
function request(socketPath: string, body: Record<string, unknown>, signal: AbortSignal): Promise<Reply | undefined> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(aborted(signal)); return; }
    const socket = createConnection(socketPath);
    let connected = false;
    let buffer = "";
    const finish = (settle: () => void) => {
      clearTimeout(limit);
      signal.removeEventListener("abort", onAbort);
      socket.destroy();
      settle();
    };
    const onAbort = () => finish(() => reject(aborted(signal)));
    const limit = setTimeout(() => finish(() => resolve({ success: false, error: `agent-browser did not answer within ${READ_LIMIT_MS / 1000} s` })), READ_LIMIT_MS);
    signal.addEventListener("abort", onAbort, { once: true });
    socket.setEncoding("utf8");
    socket.on("connect", () => {
      connected = true;
      socket.write(`${JSON.stringify({ id: `bao-${randomUUID()}`, ...body })}\n`);
    });
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      const end = buffer.indexOf("\n");
      if (end < 0) return;
      const line = buffer.slice(0, end);
      finish(() => {
        try { resolve(JSON.parse(line) as Reply); }
        catch { resolve({ success: false, error: `Invalid response: ${line}` }); }
      });
    });
    socket.on("error", (error) => finish(() => resolve(connected ? { success: false, error: error.message } : undefined)));
    socket.on("end", () => finish(() => resolve(connected ? { success: false, error: "agent-browser closed the connection without an answer" } : undefined)));
  });
}

/** The error a child process run with this signal rejects with, so callers treat both paths alike. */
function aborted(signal: AbortSignal): Error {
  return Object.assign(new Error("The operation was aborted", { cause: signal.reason }), { name: "AbortError", code: "ABORT_ERR" });
}
