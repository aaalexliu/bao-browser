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
  ask(msg: Record<string, unknown>): Promise<Rpc>;
}

const RELIST_MS = 10_000;

const isRequest = (msg: Rpc): boolean => msg.method !== undefined && msg.id !== undefined && msg.id !== null;
const key = (id: unknown): string => JSON.stringify(id);

export async function mcpRelay(worker: readonly string[]): Promise<void> {
  const cwd = process.cwd();
  let initialize: Rpc | undefined;
  let initialized = false;
  const unanswered = new Map<string, string>();
  const toolLists = new Set<string>();
  let hostTools: string | undefined;
  let heldNotifications: string[] = [];
  let starting = false;
  let closing = false;
  let asked = 0;
  let hostReadNewTools = true;
  let relistOverdue = false;

  const toHost = (line: string): void => {
    process.stdout.write(`${line}\n`);
  };
  const exit = (code: number): void => {
    process.stdout.write("", () => process.exit(code));
  };
  const closeIfRelistOverdue = (): void => {
    if (!relistOverdue || closing || starting || unanswered.size > 0) return;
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
        unanswered.delete(id);
        if (toolLists.delete(id) && msg.result) hostTools = JSON.stringify(msg.result.tools);
        toHost(line);
        closeIfRelistOverdue();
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
      if (initialize && !unanswered.has(key(initialize.id))) {
        await next.ask({ ...initialize });
        if (initialized) next.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
      }
      if (hostTools !== undefined) {
        const listed = JSON.stringify((await next.ask({ method: "tools/list" })).result?.tools);
        if (listed !== hostTools) {
          hostTools = listed;
          hostReadNewTools = false;
          toHost(JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }));
          setTimeout(() => {
            relistOverdue = !hostReadNewTools;
            closeIfRelistOverdue();
          }, RELIST_MS);
        }
      }
    } catch {
      return;
    }
    starting = false;
    for (const body of unanswered.values()) next.write(body);
    for (const body of heldNotifications) next.write(body);
    heldNotifications = [];
    closeIfRelistOverdue();
  };

  const fromHost = (body: string): void => {
    let msg: Rpc = {};
    try { msg = JSON.parse(body) as Rpc; }
    catch {}
    if (msg.method === "initialize") initialize = msg;
    if (msg.method === "notifications/initialized") initialized = true;
    if (msg.method === "tools/list") {
      hostReadNewTools = true;
      relistOverdue = false;
    }
    if (isRequest(msg)) {
      unanswered.set(key(msg.id), body);
      if (msg.method === "tools/list") toolLists.add(key(msg.id));
    }
    if (!starting) server.write(body);
    else if (!isRequest(msg)) heldNotifications.push(body);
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
