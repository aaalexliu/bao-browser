import { LIST_TARGETS } from "./fake-agent-browser";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { frameRpc } from "../../src/mcp/frame";
import { Library } from "../../src/v1/store";
import { scaledMs } from "../runtime";

export type Block = { type: string; text?: string };
export interface Reply { id?: number; result?: { content?: Block[]; isError?: boolean; structuredContent?: { run_id?: string } } }

export function fakeNative(root: string, consoleReadMs?: number): string {
  const native = path.join(root, "agent-browser");
  writeFileSync(native, nativeScript(consoleReadMs), { mode: 0o700 });
  return native;
}

const PAGE_LOG = JSON.stringify([
  { command: ["console"], success: true, result: { messages: [{ text: "list ready", type: "log" }] } }, { success: true },
  { command: ["errors"], success: true, result: { errors: [] } }, { success: true },
]);

const nativeScript = (consoleReadMs?: number) => `#!${process.execPath}
${LIST_TARGETS}
const args = process.argv.slice(2);
if (${consoleReadMs !== undefined} && args.includes('batch')) setTimeout(() => process.stdout.write(${JSON.stringify(PAGE_LOG)}), ${consoleReadMs ?? 0});
else if (args.includes('--json')) {
  listTargets(new URL(args[args.indexOf('--cdp') + 1]).href).then((tabs) => {
    process.stdout.write(JSON.stringify({ data: { tabs: tabs.filter((tab) => tab.type === 'page').map((tab) => ({ active: true, targetId: tab.id })) } }));
  }).catch((error) => { console.error(String(error && error.message || error)); process.exitCode = 1; });
} else if (args.includes('snapshot')) process.stdout.write('- heading "Lungi <|endoftext|> menu" [level=1, ref=e1]\\n- button "Add note" [ref=e2]');
else if (args.includes('get')) process.stdout.write('Places fixture');
else process.stdout.write('native success');
`;

export function startMcp(root: string, name: string, native: string) {
  const home = path.join(root, name);
  const sourceRoot = path.join(root, `${name}-chrome`);
  mkdirSync(path.join(sourceRoot, "Default"), { recursive: true });
  writeFileSync(path.join(sourceRoot, "Local State"), JSON.stringify({ profile: { info_cache: { Default: { name: "Fixture" } } } }));
  const child = spawn(process.execPath, [path.resolve(__dirname, "../../src/app/cli.js"), "mcp"], {
    env: { ...process.env, HOME: root, BAO_HOME: home, BAO_AGENT_BROWSER_PROFILE_ROOT: sourceRoot, BAO_AGENT_BROWSER: native, BAO_HEADED: "0" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const replies = new Map<number, Reply>();
  let buffer = "";
  child.stdout.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line.startsWith("{")) {
        const reply = JSON.parse(line) as Reply;
        if (reply.id !== undefined) replies.set(reply.id, reply);
      }
    }
  });
  let next = 1;
  const request = async (method: string, params?: unknown): Promise<Reply> => {
    const id = next++;
    child.stdin.write(frameRpc({ jsonrpc: "2.0", id, method, params }, "json"));
    const start = Date.now();
    while (Date.now() - start < scaledMs(60_000)) {
      const reply = replies.get(id);
      if (reply) return reply;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`no reply to ${method}`);
  };
  const call = (tool: string, args: Record<string, unknown>) => request("tools/call", { name: tool, arguments: args });
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, "exit");
    child.kill();
    await exited;
  };
  const leave = async () => {
    const exited = once(child, "exit");
    child.stdin.end();
    await exited;
  };
  return { library: new Library(home), request, call, stop, leave };
}
