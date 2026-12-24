import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { MCP_UPDATED_EXIT } from "../../src/mcp/version";
import { UI_EXTENSION, VIEWER_MIME, VIEWER_URI } from "../../src/mcp/viewer";
import { baoDriver } from "../helpers/driver";
import { scaledMs } from "../runtime";
import { inTime, until } from "../support/wait";

const dist = path.resolve(__dirname, "../../..");
const nodeModules = path.resolve(dist, "../../node_modules");

interface Result {
  capabilities?: { tools?: unknown };
  tools?: { name: string; description?: string }[];
  contents?: { uri?: string; text?: string }[];
  content?: { text?: string }[];
  isError?: boolean;
  method?: string;
}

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

function connect(resources: string, env: NodeJS.ProcessEnv) {
  return client([path.join(resources, "bao", "src", "app", "cli.js"), "mcp"], path.join(resources, "bao"), env);
}

function client(args: string[], cwd: string, env: NodeJS.ProcessEnv) {
  const driver = baoDriver<Result>(env, undefined, { args, cwd });
  const { messages, request } = driver;
  return {
    ...driver,
    replies: (id: number) => messages.filter((msg) => msg.id === id && !msg.method),
    getRun: async () => (await request("tools/list")).tools?.find((tool) => tool.name === "get_run")?.description,
    start: () => driver.initialize({ protocolVersion: "2024-11-05", capabilities: { extensions: { [UI_EXTENSION]: { mimeTypes: [VIEWER_MIME] } } }, clientInfo: { name: "scripted", version: "0" } }),
    async answers() {
      const card = await request("resources/read", { uri: VIEWER_URI });
      assert.match(card.contents?.[0]?.text ?? "", /<html/i, "resources/read returns the card");
      const runs = await driver.tool("list_runs", {});
      assert.equal(runs.isError, false, runs.content?.[0]?.text);
    },
    listChanged: () => messages.filter((msg) => msg.method === "notifications/tools/list_changed").length,
  };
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
  const update = (edit?: (server: string) => string): void => {
    install(path.join(root, "Resources.next"), edit);
    renameSync(resources, path.join(root, "Resources.old"));
    renameSync(path.join(root, "Resources.next"), resources);
    rmSync(path.join(root, "Resources.old"), { recursive: true, force: true });
  };
  const env = { ...process.env, HOME: user, BAO_HOME: path.join(root, "library"), BAO_AGENT_BROWSER_PROFILE_ROOT: sourceRoot };
  const host = connect(resources, env);
  const deaf = connect(resources, env);

  try {
    const init = await host.start();
    await deaf.start();
    const before = await host.getRun();
    assert.match(before ?? "", /^Read one run by run id, including/);
    assert.equal(await deaf.getRun(), before);
    await host.answers();

    update();
    await until("both old servers to see the update", () => [host, deaf].every((agent) => /Bao was updated/.test(agent.stderr())));
    await host.answers();
    assert.equal(await host.getRun(), before);
    assert.equal(await deaf.getRun(), before);
    assert.equal(host.listChanged(), 0);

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

    await until("list_changed on the connection that ignores it", () => deaf.listChanged() > 0);
    await deaf.answers();
    await inTime("the ignored connection to close", deaf.exited, 30_000);
    assert.equal(deaf.child.exitCode, 0);

    await host.answers();
    assert.equal(host.child.exitCode, null, "the process the host started still runs");
    assert.deepEqual(init.capabilities?.tools, { listChanged: true });
  } finally {
    await Promise.all([host.close(), deaf.close()]);
    rmSync(root, { recursive: true, force: true });
  }
});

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
  fs.writeFileSync(dir + "/slow", "");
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

const RELIST_LIMIT_MS = 10_000;

test("a host that reads the new tools while a request is still open keeps its connection", { timeout: scaledMs(60_000) }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "bao-mcp-relist-"));
  writeFileSync(path.join(dir, "server.js"), FAKE_SERVER);
  writeFileSync(path.join(dir, "tools.json"), JSON.stringify([{ name: "one" }]));
  const relay = path.resolve(__dirname, "../../src/mcp/relay.js");
  const host = client(["-e", `const startTimer = setTimeout;
    let relistLimit;
    globalThis.setTimeout = (run, ms, ...rest) => ms === ${RELIST_LIMIT_MS} ? void (relistLimit = run) : startTimer(run, ms, ...rest);
    process.on("SIGUSR2", () => { relistLimit(); process.stderr.write("limit passed\\n"); });
    require(${JSON.stringify(relay)}).mcpRelay([process.execPath, ${JSON.stringify(path.join(dir, "server.js"))}, ${JSON.stringify(dir)}])`], dir, process.env);
  try {
    await host.request("initialize", {});
    await host.request("tools/list");
    writeFileSync(path.join(dir, "tools.json"), JSON.stringify([{ name: "two" }]));
    writeFileSync(path.join(dir, "update"), "");
    await until("list_changed", () => host.listChanged() > 0);
    const slow = host.send("slow");
    await until("the slow request to open", () => existsSync(path.join(dir, "slow")));
    host.child.kill("SIGUSR2");
    await until("the relay's limit on reading the new tools to pass", () => host.stderr().includes("limit passed"));
    assert.deepEqual((await host.request("tools/list")).tools, [{ name: "two" }]);
    writeFileSync(path.join(dir, "release"), "");
    await until("the open request to end", () => host.replies(slow).length > 0);
    assert.deepEqual(await host.request("tools/call", { name: "one" }), { method: "tools/call" });
    assert.equal(host.child.exitCode, null, host.stderr());
  } finally {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
