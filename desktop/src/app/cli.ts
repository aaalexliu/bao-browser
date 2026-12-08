import { resolveHome, serverPort } from "../home";
import { mcpRelay } from "../mcp/relay";
import { baoVersion } from "./host/bundle";
import { parseBaoLink } from "./host/deeplink";

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === "--version") {
    console.log(baoVersion(__filename));
    return;
  }
  // mcp-live is the old name of the same server.
  if (cmd === "mcp" || cmd === "mcp-live") {
    await mcpRelay([process.execPath, ...process.execArgv, __filename, "mcp-worker", ...rest]);
    return;
  }
  // The tool server bao mcp runs. Every build keeps this name: an older bao mcp starts it after an update.
  if (cmd === "mcp-worker") {
    const { mcpMain } = await import("../mcp/server");
    await mcpMain(rest);
    return;
  }
  if (cmd === "agent") {
    const { agentMain } = await import("./config/agent-config");
    process.exitCode = agentMain(rest);
    return;
  }
  if (cmd === "setup") {
    const { setupMain } = await import("./config/setup");
    process.exitCode = await setupMain(rest);
    return;
  }
  if (cmd === "doctor") {
    const { doctorMain } = await import("./host/doctor");
    process.exitCode = await doctorMain(rest);
    return;
  }
  if (cmd === "mcp-ax") {
    const { mcpBaoMain } = await import("../proxy/mcp-bao");
    await mcpBaoMain();
    return;
  }
  if (cmd === "remote-debugging") {
    console.log(JSON.stringify(await remoteDebugging(rest)));
    return;
  }
  // Sessions spawn this and join its endpoint. It is not a user command.
  if (cmd === "chrome-hold") {
    const { holdMain } = await import("../cdp-live/chrome-hold");
    const { connectListeningChrome, connectOwnerChrome } = await import("../cdp-live/current-chrome");
    await holdMain(rest, rest.includes("--listen-only") ? connectListeningChrome : connectOwnerChrome);
    return;
  }
  if (cmd === "import-login") {
    await importLogin(rest);
    return;
  }
  if (cmd === "status") {
    const notices: string[] = [];
    const home = resolveHome({ args: rest, warn: (line) => notices.push(line) });
    for (const line of notices) console.error(line);
    console.log(JSON.stringify({
      home,
      ...(notices.length ? { notices } : {}),
    }));
    return;
  }
  if (cmd === "serve" || !cmd) {
    const notices: string[] = [];
    const home = resolveHome({ args: rest, warn: (line) => notices.push(line) });
    for (const line of notices) console.error(line);
    const port = Number(flag(rest, "--port") || process.env.BAO_PORT || 4787);
    const { startApp } = await import("./server");
    const app = await startApp({ home, port, libraryNotices: notices, extensionHost: true });
    console.log(`bao ${app.port} home ${home}`);
    await new Promise(() => {});
    return;
  }
  if (cmd === "open") {
    const link = positional(rest)[0] || "";
    if (!parseBaoLink(link)) {
      throw new Error("usage: bao open bao://receipt/<run id>");
    }
    const port = Number(flag(rest, "--port") || process.env.BAO_PORT || serverPort(rest) || 0);
    if (!port) {
      console.error("start Bao first");
      process.exit(1);
    }
    const res = await fetch(`http://127.0.0.1:${port}/api/open`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ link }),
    });
    const body = await res.json() as { ok?: boolean; error?: string };
    console.log(JSON.stringify(body));
    if (!res.ok || !body.ok) process.exitCode = 1;
    return;
  }
  console.error("usage: bao --version | bao serve [--home dir] [--port n] | bao status [--home dir] | bao mcp [--home dir] | bao agent config claude|codex [--write] [--app /Applications/Bao.app] | bao mcp-ax | bao remote-debugging on|off | bao import-login --from chrome --domain <host> [--profile <name>] | bao open bao://receipt/<run id>");
  process.exit(1);
}

async function importLogin(args: string[]): Promise<void> {
  const from = flag(args, "--from");
  const domain = flag(args, "--domain");
  const profile = flag(args, "--profile");
  if (from !== "chrome" || !domain) {
    console.error("usage: bao import-login --from chrome --domain <host> [--profile <name>]");
    process.exit(1);
  }
  const port = Number(flag(args, "--port") || process.env.BAO_PORT || serverPort(args) || 4787);
  const base = `http://127.0.0.1:${port}`;
  let created: { id?: string; message?: string; phase?: string; error?: string };
  try {
    const res = await fetch(`${base}/api/import-login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ from, domain, profile }),
    });
    created = await res.json() as typeof created;
  } catch {
    console.error("start Bao first, then run import-login");
    process.exit(1);
  }
  if (!created.id) {
    console.error(created.error || "start Bao first, then run import-login");
    process.exit(1);
  }
  console.log(created.message || "confirm in the Bao window");
  const deadline = Date.now() + 10 * 60 * 1000;
  let last = "";
  while (Date.now() < deadline) {
    const res = await fetch(`${base}/api/import-login?id=${encodeURIComponent(created.id || "")}`);
    const body = await res.json() as { phase?: string; error?: string; audit?: { domain?: string; count?: number } };
    const line = body.phase === "pick"
      ? "pick a Chrome profile in the Bao window"
      : body.phase === "running"
        ? "waiting for the keychain prompt"
        : body.phase === "confirm"
          ? "confirm in the Bao window"
          : "";
    if (line && line !== last) {
      console.log(line);
      last = line;
    }
    if (body.phase === "done") {
      console.log(`imported ${body.audit?.count ?? 0} cookies for ${body.audit?.domain || domain}`);
      return;
    }
    if (body.phase === "cancelled") {
      console.error("import cancelled");
      process.exit(1);
    }
    if (body.phase === "error") {
      console.error(body.error || "import failed");
      process.exit(1);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  console.error("timed out waiting for confirm");
  process.exit(1);
}

const REMOTE_DEBUGGING_USAGE = "usage: bao remote-debugging on|off [--home dir]";

/** The daily Chrome's remote-debugging checkbox, set by BaoOSHelper as a person would set it. */
async function remoteDebugging(args: string[]): Promise<unknown> {
  const want = args[0];
  if (want !== "on" && want !== "off") throw new Error(REMOTE_DEBUGGING_USAGE);
  const path = await import("node:path");
  const { chromeHelper } = await import("../cdp-live/ax");
  const { devToolsActivePortFile } = await import("../cdp-live/endpoint");
  const { acquireCdpLock, releaseCdpLock } = await import("../cdp-live/lock");
  const { explainRemoteDebuggingError, remoteDebuggingDeps, setRemoteDebugging } = await import("../cdp-live/remote-debugging");
  const { remoteDebuggingBlock } = await import("../helper-capabilities");
  const helper = chromeHelper();
  const block = remoteDebuggingBlock(await helper.permissions(false));
  if (block) {
    const { presentMissingMacPermission } = await import("./host/mac-permissions");
    if (block.startsWith("Device Control")) await presentMissingMacPermission();
    throw new Error(explainRemoteDebuggingError(new Error(block)).message);
  }
  const agent = "bao-remote-debugging";
  const axLog = path.join(resolveHome(args), "live-session", "ax.jsonl");
  await acquireCdpLock(agent, { timeoutMs: 5_000 });
  try {
    return await setRemoteDebugging(want === "on", remoteDebuggingDeps(helper, devToolsActivePortFile(), axLog));
  } finally {
    releaseCdpLock(agent);
  }
}

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function positional(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i]?.startsWith("--")) {
      i += 1;
      continue;
    }
    if (args[i]) out.push(args[i] as string);
  }
  return out;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
