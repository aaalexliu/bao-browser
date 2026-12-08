// Runs Bao's MCP server for Claude Desktop in the proof VM and keeps a copy of the traffic.
// Usage: node mcp-tap.mjs <state dir> <command> [args...]
//
// It appends what Claude sends to <state dir>/mcp-in.jsonl and what Bao sends back to mcp-out.jsonl, over every
// connection, and each connection's own to conn-<pid>-in.jsonl, conn-<pid>-out.jsonl and conn-<pid>-err.log. It exits
// when the server does, as Bao.app's bao-mcp launcher does, so Claude sees a server that ends. A shell pipeline of tee
// would hide that: its first tee lives on until Claude next writes.

import { spawn } from "node:child_process";
import { appendFileSync, openSync } from "node:fs";
import path from "node:path";

const [state, command, ...args] = process.argv.slice(2);
const log = (name) => path.join(state, name);
const err = openSync(log(`conn-${process.pid}-err.log`), "a");
const server = spawn(command, args, { stdio: ["pipe", "pipe", err] });
server.stdin.on("error", () => {});
process.stdin.on("data", (chunk) => {
  appendFileSync(log("mcp-in.jsonl"), chunk);
  appendFileSync(log(`conn-${process.pid}-in.jsonl`), chunk);
  server.stdin.write(chunk);
});
process.stdin.on("end", () => server.stdin.end());
server.stdout.on("data", (chunk) => {
  appendFileSync(log("mcp-out.jsonl"), chunk);
  appendFileSync(log(`conn-${process.pid}-out.jsonl`), chunk);
  process.stdout.write(chunk);
});
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, () => server.kill(signal));
server.on("exit", (code, signal) => process.stdout.write("", () => process.exit(code ?? (signal ? 1 : 0))));
