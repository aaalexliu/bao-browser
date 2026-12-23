// Unix socket the native host dials. The token stays in a 0600 file the extension cannot read.

import { randomBytes } from "node:crypto";
import { prepareSocketPath } from "../unix-socket";
import { chmodSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import path from "node:path";
import { FrameDecoder, MAX_FROM_CHROME_BYTES, encodeFrame } from "./frames";
import { appHostScript, installNativeHost } from "./install-host";
import type { RelayEvent } from "../../../shared/agent-tabs";
import type { HelloMessage } from "./protocol";
import { EXTENSION_ID } from "./protocol";

export interface ExtensionLink {
  socketPath: string;
  helloSerial: number;
  connected(): boolean;
  /** The linked extension can open and drive Bao's grouped tabs. An older build cannot. */
  agentTabs(): boolean;
  /** Calls the extension's tab relay. `done` runs before any frame that arrived after the reply. */
  relay(op: string, params: Record<string, unknown>, done: (error: Error | undefined, value?: unknown) => void, timeoutMs?: number): void;
  onRelayEvent(handler: (event: RelayEvent) => void): void;
  /** Runs when the extension's native port drops or the link closes. */
  onDrop(handler: () => void): void;
  waitForHello(afterSerial: number, timeoutMs?: number): Promise<HelloMessage>;
  close(): Promise<void>;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer?: NodeJS.Timeout;
}

export async function startExtensionLink(opts: {
  home: string;
  configHome?: string;
  hostScript: string;
  extraDirs?: string[] | undefined;
  nodePath?: string;
}): Promise<ExtensionLink> {
  const dir = path.join(opts.home, "extension-host");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const socketPath = prepareSocketPath(opts.home, "bridge.sock");
  const tokenPath = path.join(dir, "token");
  let token = "";
  try {
    token = readFileSync(tokenPath, "utf8").trim();
  } catch {
    token = "";
  }
  if (!token) {
    token = randomBytes(32).toString("hex");
    writeFileSync(tokenPath, `${token}\n`, { mode: 0o600 });
  }
  chmodSync(tokenPath, 0o600);
  try {
    unlinkSync(socketPath);
  } catch {
    /* fresh socket */
  }
  installNativeHost({
    home: opts.configHome || opts.home,
    socketPath,
    tokenPath,
    hostScript: opts.hostScript,
    nodePath: opts.nodePath,
    extensionId: EXTENSION_ID,
    extraDirs: opts.extraDirs,
  });

  let server: Server;
  let active: Socket | null = null;
  let generation = 0;
  let hello: HelloMessage | null = null;
  let helloSerial = 0;
  const pending = new Map<string, Pending>();
  const helloWaiters: { after: number; resolve: (hello: HelloMessage) => void; timer: NodeJS.Timeout }[] = [];
  let relayEvent: (event: RelayEvent) => void = () => {};
  let dropped: () => void = () => {};
  let closed = false;

  const failPending = (message: string) => {
    for (const [id, item] of pending) {
      clearTimeout(item.timer);
      item.reject(new Error(message));
      pending.delete(id);
    }
    dropped();
  };

  const noteHello = (message: HelloMessage) => {
    hello = message;
    helloSerial += 1;
    const serial = helloSerial;
    for (let i = helloWaiters.length - 1; i >= 0; i--) {
      const waiter = helloWaiters[i];
      if (!waiter || waiter.after >= serial) continue;
      clearTimeout(waiter.timer);
      helloWaiters.splice(i, 1);
      waiter.resolve(message);
    }
  };

  const onFrame = (message: unknown) => {
    if (!message || typeof message !== "object") return;
    const body = message as { type?: string; id?: string; ok?: boolean; value?: unknown; error?: string; resumed?: boolean; extensionId?: string; version?: string; agentTabs?: boolean };
    if (body.type === "hello") {
      noteHello({
        type: "hello",
        extensionId: String(body.extensionId || ""),
        version: String(body.version || ""),
        resumed: body.resumed === true,
        agentTabs: body.agentTabs === true,
      });
      return;
    }
    if (body.type === "relay-event") {
      relayEvent(body as unknown as RelayEvent);
      return;
    }
    if (body.type === "result" && body.id) {
      const item = pending.get(body.id);
      if (!item) return;
      clearTimeout(item.timer);
      pending.delete(body.id);
      if (body.ok) item.resolve(body.value);
      else item.reject(new Error(body.error || "extension command failed"));
      return;
    }
  };

  await new Promise<void>((resolve, reject) => {
    server = createServer((socket) => {
      const decoder = new FrameDecoder(MAX_FROM_CHROME_BYTES);
      let authed = false;
      let mine = 0;
      const drop = () => {
        if (!authed || mine === 0 || mine !== generation) return;
        if (active === socket) active = null;
        hello = null;
        failPending("link dropped");
      };
      socket.on("error", () => socket.destroy());
      socket.on("close", drop);
      socket.on("data", (chunk) => {
        let frames: unknown[];
        try {
          frames = decoder.push(chunk);
        } catch {
          socket.destroy();
          return;
        }
        for (const frame of frames) {
          if (!authed) {
            const body = frame as { type?: string; token?: string; extensionId?: string };
            if (body.type !== "auth" || body.token !== token || body.extensionId !== EXTENSION_ID) {
              socket.destroy();
              return;
            }
            authed = true;
            mine = ++generation;
            const previous = active;
            active = socket;
            if (previous && previous !== socket) {
              previous.destroy();
              failPending("link dropped");
            }
            socket.write(encodeFrame({ type: "auth-ok" }));
            continue;
          }
          if (active !== socket) return;
          onFrame(frame);
        }
      });
    });
    server.on("error", reject);
    server.listen(socketPath, () => {
      try {
        chmodSync(socketPath, 0o600);
      } catch {
        /* some platforms ignore chmod on sockets */
      }
      resolve();
    });
  });

  let commandSeq = 0;
  const link: ExtensionLink = {
    socketPath,
    get helloSerial() {
      return helloSerial;
    },
    connected: () => active !== null && !active.destroyed,
    agentTabs: () => active !== null && !active.destroyed && hello?.agentTabs === true,
    relay(op, params, done, timeoutMs = 30000) {
      if (!active || active.destroyed) {
        done(new Error("extension is not connected"));
        return;
      }
      const id = `r${Date.now().toString(36)}-${++commandSeq}`;
      const item: Pending = { resolve: (value) => done(undefined, value), reject: (err) => done(err) };
      item.timer = setTimeout(() => {
        pending.delete(id);
        done(new Error(`extension timed out on ${op}`));
      }, timeoutMs);
      pending.set(id, item);
      try {
        active.write(encodeFrame({ type: "relay", id, op, ...params }));
      } catch (err) {
        clearTimeout(item.timer);
        pending.delete(id);
        done(err instanceof Error ? err : new Error(String(err)));
      }
    },
    onRelayEvent(handler) {
      relayEvent = handler;
    },
    onDrop(handler) {
      dropped = handler;
    },
    waitForHello(afterSerial, timeoutMs = 15000) {
      if (hello && helloSerial > afterSerial) return Promise.resolve(hello);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const index = helloWaiters.findIndex((item) => item.timer === timer);
          if (index >= 0) helloWaiters.splice(index, 1);
          reject(new Error("extension did not reconnect"));
        }, timeoutMs);
        helloWaiters.push({ after: afterSerial, resolve, timer });
      });
    },
    async close() {
      if (closed) return;
      closed = true;
      failPending("link closed");
      active?.destroy();
      active = null;
      await new Promise<void>((resolve) => server.close(() => resolve()));
      try {
        unlinkSync(socketPath);
      } catch {
        /* already gone */
      }
    },
  };
  return link;
}

export function hostScriptPath(): string {
  return appHostScript(__dirname) || path.join(__dirname, "native-host.js");
}
