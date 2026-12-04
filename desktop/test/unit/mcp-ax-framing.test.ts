import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const server = path.resolve(__dirname, "../../src/proxy/mcp-bao.js");
const ping = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" });
const parseError = { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } };
const pong = { jsonrpc: "2.0", id: 1, result: {} };

function framed(body: string): string {
  return `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
}

async function replies(t: test.TestContext, input: string): Promise<unknown[]> {
  const work = mkdtempSync(path.join(tmpdir(), "bao-mcp-ax-"));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const child = spawn(process.execPath, [server], { env: { ...process.env, BAO_WORK: work }, stdio: ["pipe", "pipe", "pipe"] });
  t.after(() => { if (child.exitCode == null) child.kill(); });
  let output = "";
  let errors = "";
  child.stdout.on("data", (bytes: Buffer) => { output += bytes.toString(); });
  child.stderr.on("data", (bytes: Buffer) => { errors += bytes.toString(); });
  child.stdin.end(input);
  const [code] = await once(child, "exit") as [number | null];
  assert.equal(code, 0, errors);
  return output.split("\n").filter(Boolean).map((line) => JSON.parse(line) as unknown);
}

test("mcp-ax answers a malformed newline message with a parse error and keeps serving", async (t) => {
  assert.deepEqual(await replies(t, `{not json\n${ping}\n`), [parseError, pong]);
});

test("mcp-ax answers a malformed Content-Length message with a parse error and keeps serving", async (t) => {
  assert.deepEqual(await replies(t, `${framed("{not json")}${framed(ping)}`), [parseError, pong]);
});
