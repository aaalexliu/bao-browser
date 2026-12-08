import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { MCP_UPDATED_EXIT } from "../../src/mcp/version";
import { UI_EXTENSION, VIEWER_MIME, VIEWER_URI } from "../../src/mcp/viewer";
import { scaledMs } from "../runtime";

// desktop/dist/desktop/test/unit -> desktop/dist
const dist = path.resolve(__dirname, "../../..");
const nodeModules = path.resolve(dist, "../../node_modules");

interface Message {
  id?: number;
  method?: string;
  result?: { tools?: { name: string; description?: string }[]; contents?: { uri?: string; text?: string }[]; content?: { text?: string }[]; isError?: boolean };
  error?: { message?: string };
}

/** Lays out this checkout's build the way desktop/packaging/stage-runtime.sh does: Resources/bao/src and Resources/shared. */
function install(resources: string, edit?: (server: string) => string): void {
  cpSync(path.join(dist, "desktop", "src"), path.join(resources, "bao", "src"), { recursive: true });
  cpSync(path.resolve(dist, "../src/library-home.cjs"), path.join(resources, "bao", "src", "library-home.cjs"));
  cpSync(path.join(dist, "shared"), path.join(resources, "shared"), { recursive: true });
  symlinkSync(nodeModules, path.join(resources, "bao", "node_modules"));
  if (!edit) return;
  const server = path.join(resources, "bao", "src", "mcp", "server.js");
  const source = readFileSync(server, "utf8");
  const edited = edit(source);
  assert.notEqual(edited, source, "the newer build changes server.js");
  writeFileSync(server, edited);
}

const until = async (what: string, ok: () => boolean, ms = 20_000): Promise<void> => {
  const deadline = Date.now() + scaledMs(ms);
  while (!ok()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

/** An agent app's connection: bao-mcp starts the server from inside the bundle, as desktop/packaging/macos/bao-mcp.c does. */
function connect(resources: string, env: NodeJS.ProcessEnv) {
  return client([path.join(resources, "bao", "src", "app", "cli.js"), "mcp"], path.join(resources, "bao"), env);
}

function client(args: string[], cwd: string, env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  const messages: Message[] = [];
  const io = { stderr: "" };
  let buf = "";
  child.stderr.on("data", (chunk: Buffer) => { io.stderr += chunk.toString("utf8"); });
  child.stdout.on("data", (chunk: Buffer) => {
    buf += chunk.toString("utf8");
    for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) messages.push(JSON.parse(line) as Message);
    }
  });
  const exited = once(child, "exit");
  let nextId = 1;
  const send = (method: string, params?: unknown): number => {
    const id = nextId++;
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return id;
  };
  const replies = (id: number): Message[] => messages.filter((msg) => msg.id === id && !msg.method);
  const request = async (method: string, params?: unknown): Promise<Message> => {
    const id = send(method, params);
    await until(`a reply to ${method}; exit ${child.exitCode}; stderr: ${io.stderr}`, () => replies(id).length > 0);
    return replies(id)[0]!;
  };
  const getRun = async (): Promise<string | undefined> =>
    (await request("tools/list")).result?.tools?.find((tool) => tool.name === "get_run")?.description;
  const start = async (): Promise<Message> => {
    const init = await request("initialize", { protocolVersion: "2024-11-05", capabilities: { extensions: { [UI_EXTENSION]: { mimeTypes: [VIEWER_MIME] } } }, clientInfo: { name: "scripted", version: "0" } });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    return init;
  };
  const answers = async (): Promise<void> => {
    const card = await request("resources/read", { uri: VIEWER_URI });
    assert.equal(card.error, undefined);
    assert.match(card.result?.contents?.[0]?.text ?? "", /<html/i, "resources/read returns the card");
    const runs = await request("tools/call", { name: "list_runs", arguments: {} });
    assert.equal(runs.error, undefined);
    assert.equal(runs.result?.isError, false, runs.result?.content?.[0]?.text);
  };
  const listChanged = (): number => messages.filter((msg) => msg.method === "notifications/tools/list_changed").length;
  const close = async (): Promise<void> => {
    if (child.exitCode === null && child.signalCode === null) child.stdin.end();
    await exited;
  };
  return { child, io, send, replies, request, getRun, start, answers, listChanged, close };
}

test("a Bao update keeps the MCP stdio connection open and serves the new build on it", { timeout: scaledMs(90_000) }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "bao-mcp-update-"));
  const resources = path.join(root, "Resources");
  const user = path.join(root, "user");
  const sourceRoot = path.join(root, "chrome-source");
  mkdirSync(path.join(user), { recursive: true });
  mkdirSync(path.join(sourceRoot, "Default"), { recursive: true });
  writeFileSync(path.join(sourceRoot, "Local State"), JSON.stringify({ profile: { info_cache: { Default: { name: "Fixture" } } } }));
  install(resources);
  // An app update replaces the whole bundle folder and deletes the old one.
  const update = (edit?: (server: string) => string): void => {
    install(path.join(root, "Resources.next"), edit);
    renameSync(resources, path.join(root, "Resources.old"));
    renameSync(path.join(root, "Resources.next"), resources);
    rmSync(path.join(root, "Resources.old"), { recursive: true, force: true });
  };
  const env = { ...process.env, HOME: user, BAO_HOME: path.join(root, "library"), BAO_AGENT_BROWSER_PROFILE_ROOT: sourceRoot };
  // A host that reads the tools again on list_changed, and one that ignores it, as Claude Desktop's chat connection does.
  const host = connect(resources, env);
  const deaf = connect(resources, env);

  try {
    const init = await host.start();
    await deaf.start();
    const before = await host.getRun();
    assert.match(before ?? "", /^Read one run by run id, including/);
    assert.equal(await deaf.getRun(), before);
    await host.answers();

    // A newer build with the same tools: the connection stays and nothing says the list changed.
    update();
    await until("the old server to see the update", () => /Bao was updated/.test(host.io.stderr));
    await host.answers();
    assert.equal(await host.getRun(), before);
    assert.equal(host.listChanged(), 0);

    // A newer build whose tools differ. Calls keep coming while the server restarts; each gets one answer.
    update((server) => server.replace("\"Read one run by run id, including", "\"Read one run by run id (newer build), including"));
    const during: number[] = [];
    await until("notifications/tools/list_changed", () => {
      if (during.length === 0 || host.replies(during.at(-1)!).length > 0) during.push(host.send("tools/call", { name: "list_runs", arguments: {} }));
      return host.listChanged() > 0;
    });
    await until("an answer to each call made during the restart", () => during.every((id) => host.replies(id).length > 0));
    for (const id of during) {
      assert.equal(host.replies(id).length, 1, `call ${id} got one answer`);
      assert.equal(host.replies(id)[0]!.error, undefined, `call ${id}: ${host.replies(id)[0]!.error?.message}`);
      assert.equal(host.replies(id)[0]!.result?.isError, false);
    }
    assert.equal(host.listChanged(), 1);
    assert.match(await host.getRun() ?? "", /^Read one run by run id \(newer build\), including/);

    // The host that never read the new tools gets its connection closed, so it reopens it and reads them.
    await until("list_changed on the connection that ignores it", () => deaf.listChanged() > 0);
    await deaf.answers();
    await until("the ignored connection to close", () => deaf.child.exitCode !== null, 30_000);
    assert.equal(deaf.child.exitCode, 0);

    await host.answers();
    assert.equal(host.child.exitCode, null, "the process the host started still runs");
    // Hosts refetch tools on list_changed only from a server that says it sends it.
    assert.deepEqual((init.result as { capabilities?: { tools?: unknown } }).capabilities?.tools, { listChanged: true });
  } finally {
    await Promise.all([host.close(), deaf.close()]);
    rmSync(root, { recursive: true, force: true });
  }
});

// A tool server that answers tools/list from tools.json, holds "slow" until a release file exists, and exits for an
// update when an update file exists and nothing is pending.
const FAKE_SERVER = `
const fs = require("node:fs");
const dir = process.argv[2];
let buf = "";
let pending = 0;
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  for (let nl = buf.indexOf("\\n"); nl >= 0; nl = buf.indexOf("\\n")) {
    const line = buf.slice(0, nl);
    buf = buf.slice(nl + 1);
    if (line.trim()) handle(JSON.parse(line));
  }
});
process.stdin.on("end", () => process.exit(0));
function handle(msg) {
  if (msg.id === undefined) return;
  if (msg.method === "tools/list") return send({ jsonrpc: "2.0", id: msg.id, result: { tools: JSON.parse(fs.readFileSync(dir + "/tools.json", "utf8")) } });
  if (msg.method !== "slow") return send({ jsonrpc: "2.0", id: msg.id, result: { method: msg.method } });
  pending++;
  const wait = setInterval(() => {
    if (!fs.existsSync(dir + "/release")) return;
    clearInterval(wait);
    pending--;
    send({ jsonrpc: "2.0", id: msg.id, result: { method: msg.method } });
  }, 50);
}
setInterval(() => {
  if (pending === 0 && fs.existsSync(dir + "/update")) {
    fs.rmSync(dir + "/update");
    process.exit(${MCP_UPDATED_EXIT});
  }
}, 50);
`;

test("a host that reads the new tools while a request is still open keeps its connection", { timeout: scaledMs(60_000) }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "bao-mcp-relist-"));
  writeFileSync(path.join(dir, "server.js"), FAKE_SERVER);
  writeFileSync(path.join(dir, "tools.json"), JSON.stringify([{ name: "one" }]));
  const relay = path.resolve(__dirname, "../../src/mcp/relay.js");
  const host = client(["-e", `require(${JSON.stringify(relay)}).mcpRelay([process.execPath, ${JSON.stringify(path.join(dir, "server.js"))}, ${JSON.stringify(dir)}])`], dir, process.env);
  try {
    await host.request("initialize", {});
    await host.request("tools/list");
    writeFileSync(path.join(dir, "tools.json"), JSON.stringify([{ name: "two" }]));
    writeFileSync(path.join(dir, "update"), "");
    await until("list_changed", () => host.listChanged() > 0);
    // A request stays open past the relist deadline; the host reads the new tools before it ends.
    const slow = host.send("slow");
    await new Promise((resolve) => setTimeout(resolve, scaledMs(11_000)));
    assert.deepEqual((await host.request("tools/list")).result?.tools, [{ name: "two" }]);
    writeFileSync(path.join(dir, "release"), "");
    await until("the open request to end", () => host.replies(slow).length > 0);
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(host.child.exitCode, null, host.io.stderr);
    assert.deepEqual((await host.request("tools/call", { name: "one" })).result, { method: "tools/call" });
  } finally {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
