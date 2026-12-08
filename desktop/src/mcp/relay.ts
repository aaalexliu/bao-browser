// `bao mcp`: holds the agent app's stdio connection and runs the tool server, `bao mcp-worker`, as a child.
// Claude Desktop keeps two connections to a local MCP server, one for the model's tools and one for MCP Apps
// cards, and reopens only the first when the server exits. So this process never exits for a Bao update: when
// the server exits with MCP_UPDATED_EXIT, it starts the new build's server behind the same connection, replays
// initialize, resends each request the old server never answered, and sends notifications/tools/list_changed
// when the tool list changed. The server decides when to stop (desktop/src/mcp/server.ts).
//
// A host may ignore list_changed and keep the old tools; Claude Desktop does on its chat connection, which every
// chat shares. When a host has not read the tools again RELIST_MS after list_changed, this closes the connection once
// no request is open. The host opens it again at its next call and reads the new list; Claude Desktop gives that list
// to each new chat (a chat keeps the tools it started with). Its card connection reads the list again at once, so it
// stays open.
//
// This file stays loaded for the life of the connection, so every later build must keep the `mcp-worker`
// command and the MCP_UPDATED_EXIT code. Keep it small: a change here reaches a connection only when it opens.

import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { takeRpcChunk } from "./frame";
import { MCP_UPDATED_EXIT } from "./version";

interface Rpc {
  id?: number | string | null;
  method?: string;
  result?: { tools?: unknown };
}

interface Server {
  proc: ChildProcessByStdio<Writable, Readable, null>;
  write(body: string): void;
  /** Sends a request of the relay's own; its reply does not reach the host. Rejects when this server exits. */
  ask(msg: Record<string, unknown>): Promise<Rpc>;
}

const RELIST_MS = 10_000;

const isRequest = (msg: Rpc): boolean => msg.method !== undefined && msg.id !== undefined && msg.id !== null;
const key = (id: unknown): string => JSON.stringify(id);

/** Runs `worker` (an argv) as the tool server and relays stdio to it until the host closes the connection. */
export async function mcpRelay(worker: readonly string[]): Promise<void> {
  // A path, not this directory: an update replaces the bundle folder bao-mcp starts us in.
  const cwd = process.cwd();
  let initialize: Rpc | undefined;
  let initialized = false;
  // Host requests no server has answered, in the order they came.
  const open = new Map<string, string>();
  const toolLists = new Set<string>();
  // The tool list the host last read, as JSON.
  let tools: string | undefined;
  // Host messages other than requests that came while a new server started.
  let later: string[] = [];
  let starting = false;
  let closing = false;
  let asked = 0;
  // Whether the host read the tools since the last list_changed, and whether it waited too long to.
  let relisted = true;
  let stale = false;

  // Replies are newline JSON whatever framing the host sent, as the server writes them (desktop/src/mcp/frame.ts).
  const toHost = (line: string): void => {
    process.stdout.write(`${line}\n`);
  };
  const exit = (code: number): void => {
    process.stdout.write("", () => process.exit(code));
  };
  const closeIfStale = (): void => {
    if (!stale || closing || starting || open.size > 0) return;
    process.stderr.write("bao mcp: the agent app did not read Bao's new tools, so this connection closes for it to reopen.\n");
    closing = true;
    server.proc.stdin.end();
  };

  const start = (): Server => {
    const proc = spawn(worker[0]!, worker.slice(1), { cwd, stdio: ["pipe", "pipe", "inherit"] });
    const waiting = new Map<string, { resolve: (msg: Rpc) => void; reject: (error: Error) => void }>();
    proc.stdin.on("error", () => {});
    proc.on("error", (error) => {
      process.stderr.write(`bao mcp: cannot start the Bao tool server: ${error.message}\n`);
      exit(1);
    });
    const fromServer = (line: string): void => {
      let msg: Rpc;
      try { msg = JSON.parse(line) as Rpc; }
      catch { toHost(line); return; }
      if (msg.method === undefined && msg.id !== undefined && msg.id !== null) {
        const id = key(msg.id);
        const mine = waiting.get(id);
        if (mine) {
          waiting.delete(id);
          mine.resolve(msg);
          return;
        }
        open.delete(id);
        if (toolLists.delete(id) && msg.result) tools = JSON.stringify(msg.result.tools);
        toHost(line);
        closeIfStale();
        return;
      }
      toHost(line);
    };
    let out = "";
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk: string) => {
      let from = out.length;
      out += chunk;
      for (let nl = out.indexOf("\n", from); nl >= 0; nl = out.indexOf("\n", from)) {
        const line = out.slice(0, nl);
        out = out.slice(nl + 1);
        from = 0;
        if (line.trim()) fromServer(line);
      }
    });
    proc.on("exit", (code) => {
      // Read what the server wrote before it exited, but do not wait on a process it left holding the pipe.
      const drained = new Promise((resolve) => {
        proc.stdout.once("close", resolve);
        setTimeout(resolve, 1000).unref();
      });
      void drained.then(() => {
        proc.stdout.destroy();
        for (const mine of waiting.values()) mine.reject(new Error("the Bao tool server exited"));
        waiting.clear();
        if (code === MCP_UPDATED_EXIT && !closing) void restart();
        else exit(code === MCP_UPDATED_EXIT ? 0 : code ?? 1);
      });
    });
    return {
      proc,
      write: (body) => proc.stdin.write(`${body}\n`),
      ask: (msg) => new Promise((resolve, reject) => {
        const id = `bao-mcp-relay-${++asked}`;
        waiting.set(key(id), { resolve, reject });
        proc.stdin.write(`${JSON.stringify({ ...msg, jsonrpc: "2.0", id })}\n`);
      }),
    };
  };

  let server = start();

  const restart = async (): Promise<void> => {
    starting = true;
    const next = server = start();
    try {
      if (initialize && !open.has(key(initialize.id))) {
        await next.ask({ ...initialize });
        if (initialized) next.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
      }
      if (tools !== undefined) {
        const listed = JSON.stringify((await next.ask({ method: "tools/list" })).result?.tools);
        if (listed !== tools) {
          tools = listed;
          relisted = false;
          toHost(JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }));
          setTimeout(() => {
            stale = !relisted;
            closeIfStale();
          }, RELIST_MS);
        }
      }
    } catch {
      // This server exited too; its exit starts the next one or ends the connection.
      return;
    }
    starting = false;
    for (const body of open.values()) next.write(body);
    for (const body of later) next.write(body);
    later = [];
    closeIfStale();
  };

  const fromHost = (body: string): void => {
    let msg: Rpc = {};
    try { msg = JSON.parse(body) as Rpc; }
    catch {}
    if (msg.method === "initialize") initialize = msg;
    if (msg.method === "notifications/initialized") initialized = true;
    if (msg.method === "tools/list") {
      relisted = true;
      stale = false;
    }
    if (isRequest(msg)) {
      open.set(key(msg.id), body);
      if (msg.method === "tools/list") toolLists.add(key(msg.id));
    }
    if (!starting) server.write(body);
    else if (!isRequest(msg)) later.push(body);
  };

  let input = Buffer.alloc(0);
  process.stdin.on("data", (chunk: Buffer) => {
    input = Buffer.concat([input, chunk]);
    for (let next = takeRpcChunk(input, null); next; next = takeRpcChunk(input, null)) {
      input = Buffer.from(next.rest);
      fromHost(next.body);
    }
  });
  process.stdin.on("end", () => {
    closing = true;
    server.proc.stdin.end();
  });
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(signal, () => {
      closing = true;
      server.proc.kill(signal);
    });
  }
  await new Promise(() => {});
}
