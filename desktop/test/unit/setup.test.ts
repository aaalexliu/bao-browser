import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test, { type TestContext } from "node:test";
import { doctorChecks, signer } from "../../src/app/doctor";
import { openPermissionWindow, PERMISSION_ALREADY_OPEN, PERMISSION_OPENED } from "../../src/app/host/mac-permissions";
import { applyTarget, chosenByFlags, detectOthers, detectTargets, parseSetup, pickInTerminal, setupMain, type Probe, type SetupIo, type Target } from "../../src/app/config/setup";
import { until } from "../support/wait";

interface Lab {
  probe: Probe;
  app: string;
  launcher: string;
  apps: string;
  bin: string;
}

function lab(t: TestContext): Lab {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "bao-setup-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const apps = path.join(root, "Applications");
  const bin = path.join(root, "bin");
  const app = path.join(apps, "Bao.app");
  const launcher = path.join(app, "Contents", "MacOS", "bao-mcp");
  for (const dir of [home, bin, path.dirname(launcher)]) mkdirSync(dir, { recursive: true });
  writeFileSync(launcher, "#!/bin/sh\nexit 0\n");
  chmodSync(launcher, 0o755);
  return { probe: { home, env: { HOME: home, PATH: bin }, pathDirs: [bin], appDirs: [apps], openPermissions: () => ({ opened: true, line: "" }) }, app, launcher, apps, bin };
}

function tool(dir: string, name: string): void {
  writeFileSync(path.join(dir, name), "#!/bin/sh\nexit 0\n");
  chmodSync(path.join(dir, name), 0o755);
}

function byId(targets: readonly Target[], id: Target["id"]): Target {
  const target = targets.find((item) => item.id === id);
  assert.ok(target, id);
  return target;
}

test("an empty Mac shows every target as not found, and Claude Code as blocked without its CLI", (t) => {
  const { probe } = lab(t);
  const targets = detectTargets(probe);
  assert.deepEqual(targets.map((target) => target.id), ["claude-code", "codex", "claude-desktop", "cursor"]);
  assert.ok(targets.every((target) => target.found === "" && target.command === ""));
  assert.equal(byId(targets, "claude-code").blocked, "needs the claude command on PATH");
  assert.deepEqual(detectOthers(probe), []);
  assert.deepEqual(chosenByFlags(targets, { app: "", yes: true, none: false }), []);
});

test("setup finds CLIs on PATH, app bundles, and config folders", (t) => {
  const { probe, apps, bin } = lab(t);
  tool(bin, "claude");
  tool(bin, "opencode");
  mkdirSync(path.join(apps, "ChatGPT.app"));
  mkdirSync(path.join(apps, "Claude.app"));
  mkdirSync(path.join(probe.home, ".cursor"));
  const targets = detectTargets(probe);
  assert.equal(byId(targets, "claude-code").found, "claude on PATH");
  assert.equal(byId(targets, "claude-code").blocked, "");
  assert.equal(byId(targets, "codex").found, path.join(apps, "ChatGPT.app"));
  assert.equal(byId(targets, "claude-desktop").found, path.join(apps, "Claude.app"));
  assert.equal(byId(targets, "cursor").found, "~/.cursor");
  assert.deepEqual(detectOthers(probe), [{ label: "opencode", found: "opencode on PATH" }]);
  const yes = chosenByFlags(targets, { app: "", yes: true, none: false });
  assert.deepEqual(yes?.map((target) => target.id), ["claude-code", "codex", "claude-desktop", "cursor"]);
});

test("flags pick targets by name and refuse unknown or blocked ones", (t) => {
  const { probe } = lab(t);
  const targets = detectTargets(probe);
  const options = parseSetup(["--agents", "codex,cursor"], "/nowhere/cli.js");
  assert.deepEqual(chosenByFlags(targets, options)?.map((target) => target.id), ["codex", "cursor"]);
  assert.equal(chosenByFlags(targets, parseSetup([], "/nowhere/cli.js")), undefined);
  assert.deepEqual(chosenByFlags(targets, parseSetup(["--none"], "/nowhere/cli.js")), []);
  assert.throws(() => chosenByFlags(targets, parseSetup(["--agents", "emacs"], "/nowhere/cli.js")), /unknown agent: emacs/);
  for (const name of ["claude", "chatgpt", "all", "*"]) assert.throws(() => chosenByFlags(targets, parseSetup(["--agents", name], "/nowhere/cli.js")), /unknown agent/);
  assert.throws(() => chosenByFlags(targets, parseSetup(["--agents", "claude-code"], "/nowhere/cli.js")), /Claude Code needs the claude command on PATH/);
  assert.throws(() => parseSetup(["--yes", "--none"]), /only one of/);
  for (const short of ["-y", "-a"]) assert.throws(() => parseSetup([short, "codex"]), /unknown argument/);
});

test("the app comes from the server copy that runs setup, unless --app names one", () => {
  assert.equal(parseSetup([], "/Applications/Bao.app/Contents/Resources/bao/src/app/config/setup.js").app, "/Applications/Bao.app");
  assert.equal(parseSetup([], "/repo/desktop/dist/desktop/src/app/config/setup.js").app, "/Applications/Bao.app");
  assert.equal(parseSetup(["--app", "/nowhere/Other Bao.app"]).app, "/nowhere/Other Bao.app");
});

test("doctor names how a bundle is signed", () => {
  assert.equal(signer("Identifier=dev.bao.desktop\nSignature=adhoc\nTeamIdentifier=not set\n"), "signed ad-hoc, with no certificate");
  assert.equal(signer("Authority=bao dev signing\nTeamIdentifier=not set\n"), "signed by bao dev signing (self-signed, not notarized)");
  assert.equal(signer("Authority=Developer ID Application: Example (ABC123)\nAuthority=Apple Root CA\nTeamIdentifier=ABC123\n"), "signed by Developer ID Application: Example (ABC123) (team ABC123)");
  assert.equal(signer("code object is not signed at all\n"), "unsigned");
});

test("writing Codex and Cursor names this app's launcher, and a second run changes nothing", (t) => {
  const { probe, app, launcher } = lab(t);
  const out: string[] = [];
  const io = { env: probe.env, out: (text: string) => out.push(text), err: (text: string) => out.push(text) };
  const cursorFile = path.join(probe.home, ".cursor", "mcp.json");
  mkdirSync(path.dirname(cursorFile));
  writeFileSync(cursorFile, `{\n  "mcpServers": {\n    "other": { "command": "x" }\n  }\n}\n`);
  for (const id of ["codex", "cursor"] as const) assert.ok(applyTarget(byId(detectTargets(probe), id), app, probe.home, io), out.join(""));
  const after = detectTargets(probe);
  assert.equal(byId(after, "codex").command, launcher);
  assert.equal(byId(after, "cursor").command, launcher);
  const cursor = JSON.parse(readFileSync(cursorFile, "utf8")) as { mcpServers: Record<string, { command: string; args?: string[] }> };
  assert.deepEqual(cursor.mcpServers.other, { command: "x" });
  assert.deepEqual(cursor.mcpServers.bao, { command: launcher, args: [] });
  const before = [readFileSync(cursorFile, "utf8"), readFileSync(byId(after, "codex").file, "utf8")];
  for (const id of ["codex", "cursor"] as const) assert.ok(applyTarget(byId(after, id), app, probe.home, io));
  assert.deepEqual([readFileSync(cursorFile, "utf8"), readFileSync(byId(after, "codex").file, "utf8")], before);
});

test("writing Cursor through a linked mcp.json keeps the link and edits the file it names", (t) => {
  const { probe, app, launcher } = lab(t);
  const out: string[] = [];
  const io = { env: probe.env, out: (text: string) => out.push(text), err: (text: string) => out.push(text) };
  const real = path.join(probe.home, "dotfiles", "cursor-mcp.json");
  mkdirSync(path.dirname(real));
  writeFileSync(real, `{ "mcpServers": {} }\n`);
  const link = path.join(probe.home, ".cursor", "mcp.json");
  mkdirSync(path.dirname(link));
  symlinkSync(real, link);
  assert.ok(applyTarget(byId(detectTargets(probe), "cursor"), app, probe.home, io), out.join(""));
  assert.ok(lstatSync(link).isSymbolicLink());
  const cursor = JSON.parse(readFileSync(real, "utf8")) as { mcpServers: Record<string, { command: string }> };
  assert.equal(cursor.mcpServers.bao?.command, launcher);
  assert.ok(readdirSync(path.dirname(link)).some((file) => file.startsWith("mcp.json.bao-backup-")));
});

test("the picker keeps every line inside a narrow terminal, so a redraw moves up over exactly what it drew", async (t) => {
  const { probe, apps, launcher } = lab(t);
  mkdirSync(path.join(apps, "ChatGPT.app"));
  mkdirSync(path.join(apps, "Codex.app"));
  mkdirSync(path.join(probe.home, ".codex"));
  const targets = detectTargets(probe);
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => stdin });
  const written: string[] = [];
  const stdout = { columns: 40, isTTY: true, write: (text: string) => written.push(text) };
  const io = { env: probe.env, out: () => {}, err: () => {}, stdin, stdout } as unknown as SetupIo;
  const picked = pickInTerminal(targets, launcher, io);
  stdin.write("\u001b[B");
  await new Promise((resolve) => setImmediate(resolve));
  stdin.write("\r");
  assert.deepEqual((await picked)?.map((target) => target.id), ["codex"]);
  const screen = written.join("");
  const up = /\u001b\[(\d+)A/.exec(screen);
  assert.ok(up, "the second draw moves up");
  const firstDraw = screen.slice(0, up.index).replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");
  const rows = firstDraw.split("\n").slice(0, -1);
  assert.equal(Number(up[1]), rows.length);
  for (const row of screen.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").split("\n")) assert.ok(row.length < 40, row);
});

test("with no terminal, setup lists a command for each agent it can set up, not one that would fail", async (t) => {
  const { probe, app } = lab(t);
  const out: string[] = [];
  const io = { env: probe.env, out: (text: string) => out.push(text), err: (text: string) => out.push(text), stdin: { isTTY: false }, stdout: { isTTY: false } } as unknown as SetupIo;
  assert.equal(await setupMain(["--app", app], io, probe), 0);
  const bao = path.join(app, "Contents", "MacOS", "bao-cli");
  assert.equal(out.join(""), `No terminal to ask in, so Bao changed no agent config. Run one of these:\n${["codex", "claude-desktop", "cursor"].map((id) => `  ${bao} setup --agents ${id}`).join("\n")}\n${PERMISSION_OPENED}\n`);
});

test("setup with --none names the command that runs setup from this shell", async (t) => {
  const { probe, app, bin } = lab(t);
  const said = async (): Promise<string> => {
    const out: string[] = [];
    const io = { env: probe.env, out: (text: string) => out.push(text), err: (text: string) => out.push(text) } as unknown as SetupIo;
    assert.equal(await setupMain(["--app", app, "--none"], io, probe), 0);
    return out.join("");
  };
  const cli = path.join(app, "Contents", "MacOS", "bao-cli");
  assert.equal(await said(), `No app was changed. Run \`${cli} setup\` any time to add Bao to an agent.\n${PERMISSION_OPENED}\n`);
  writeFileSync(cli, "#!/bin/sh\nexit 0\n");
  chmodSync(cli, 0o755);
  const link = path.join(probe.home, ".local", "bin", "bao");
  mkdirSync(path.dirname(link), { recursive: true });
  symlinkSync(cli, link);
  assert.equal(await said(), `No app was changed. Run \`${link} setup\` any time to add Bao to an agent.\n${PERMISSION_OPENED}\n`);
  tool(bin, "bao");
  assert.equal(await said(), `No app was changed. Run \`${link} setup\` any time to add Bao to an agent.\n${PERMISSION_OPENED}\n`);
  rmSync(path.join(bin, "bao"));
  symlinkSync(link, path.join(bin, "bao"));
  assert.equal(await said(), `No app was changed. Run \`bao setup\` any time to add Bao to an agent.\n${PERMISSION_OPENED}\n`);
});

test("doctor tells the owner what Claude Code is missing instead of a setup command that would fail", async (t) => {
  const { probe, app, launcher } = lab(t);
  writeFileSync(launcher, `#!/bin/sh\nread line\nprintf '%s\\n' '{"jsonrpc":"2.0","id":1,"result":{}}'\nread line\nread line\nprintf '%s\\n' '{"jsonrpc":"2.0","id":2,"result":{"tools":[]}}'\n`);
  mkdirSync(path.join(probe.home, ".claude"));
  const detail = async (): Promise<string | undefined> => (await doctorChecks(app, probe)).find((check) => check.name === "claude-code")?.detail;
  assert.equal(await detail(), "found (~/.claude) but not set up. Claude Code needs the claude command on PATH");
  const servers = path.join(probe.home, ".claude.json");
  writeFileSync(servers, JSON.stringify({ mcpServers: { bao: { command: "/Applications/Other.app/Contents/MacOS/bao-mcp" } } }));
  assert.equal(await detail(), `${servers} starts /Applications/Other.app/Contents/MacOS/bao-mcp. Claude Code needs the claude command on PATH`);
  const cli = path.join(app, "Contents", "MacOS", "bao-cli");
  assert.equal((await doctorChecks(app, probe)).find((check) => check.name === "codex")?.detail, undefined);
  mkdirSync(path.join(probe.home, ".codex"));
  assert.equal((await doctorChecks(app, probe)).find((check) => check.name === "codex")?.detail, `found (~/.codex) but not set up. Run ${cli} setup --agents codex`);
});

test("setup opens the permission window instead of asking in the terminal, and a missing screen prints a line", async (t) => {
  const { probe, app } = lab(t);
  const calls: string[] = [];
  const run = async (line: string): Promise<string> => {
    const out: string[] = [];
    const io = { env: probe.env, out: (text: string) => out.push(text), err: (text: string) => out.push(text), stdin: { isTTY: false }, stdout: { isTTY: false } } as unknown as SetupIo;
    const withWindow: Probe = { ...probe, openPermissions: (target) => { calls.push(target); return line ? { opened: false, line } : { opened: true, line: "" }; } };
    assert.equal(await setupMain(["--app", app], io, withWindow), 0);
    return out.join("");
  };
  const opened = await run("");
  assert.deepEqual(calls, [app]);
  assert.doesNotMatch(opened, /Reply o|o opens System Settings/);
  assert.ok(opened.endsWith(`${PERMISSION_OPENED}\n`), opened);
  const headless = "No screen here, so Bao did not open its permission window. On this Mac, run bao setup.";
  const noScreen = await run(headless);
  assert.match(noScreen, new RegExp(headless));
  assert.doesNotMatch(noScreen, /Bao opened its permission window/);
  assert.equal(calls.length, 2);
});

test("doctor says whether Bao can read Chrome's folder and names the blocked app when it cannot", async (t) => {
  const { probe, app, launcher } = lab(t);
  writeFileSync(launcher, `#!/bin/sh\nread line\nprintf '%s\\n' '{"jsonrpc":"2.0","id":1,"result":{}}'\nread line\nread line\nprintf '%s\\n' '{"jsonrpc":"2.0","id":2,"result":{"tools":[]}}'\n`);
  const chromeRoot = path.join(probe.home, "Chrome");
  mkdirSync(chromeRoot);
  const env = { ...probe.env, BAO_RESPONSIBLE_EXE: "/Applications/Bao.app/Contents/MacOS/bao" };
  const check = async () => (await doctorChecks(app, { ...probe, env, chromeRoot })).find((row) => row.name === "chrome folder");
  assert.deepEqual(await check(), { level: "ok", name: "chrome folder",
    detail: `Bao can read ${chromeRoot}. Agents use the switch of the app that starts them, such as ChatGPT for Codex.` });
  chmodSync(chromeRoot, 0o000);
  try {
    const refused = await check();
    assert.equal(refused?.level, "warn");
    assert.match(refused?.detail ?? "", /^macOS blocked Bao from reading Chrome's data \(EACCES on .+\/Chrome\)\./);
    assert.doesNotMatch(refused?.detail ?? "", /Turn on System Settings/);

  } finally { chmodSync(chromeRoot, 0o700); }
  assert.equal(await doctorChecks(app, { ...probe, env, chromeRoot: path.join(probe.home, "absent") }).then((rows) => rows.find((row) => row.name === "chrome folder")), undefined);
});

test("doctor names a missing Device Control and Data Access grant instead of ok helper", async (t) => {
  const { probe, app, launcher } = lab(t);
  writeFileSync(launcher, `#!/bin/sh\nread line\nprintf '%s\\n' '{"jsonrpc":"2.0","id":1,"result":{}}'\nread line\nread line\nprintf '%s\\n' '{"jsonrpc":"2.0","id":2,"result":{"tools":[]}}'\n`);
  const checks = await doctorChecks(app, probe);
  const missing = checks.find((row) => row.name === "accessibility");
  assert.equal(missing?.level, "warn");
  assert.match(missing?.detail ?? "", /Device Control and Data Access/);
  assert.equal(checks.find((row) => row.name === "helper"), undefined);
  const opened: string[] = [];
  const denied = await doctorChecks(app, { ...probe, macGrants: () => ({ accessibility: false, chromeFolder: "allowed" }), openPermissions: (target) => { opened.push(target); return { opened: true, line: "" }; } });
  const grant = denied.find((row) => row.name === "accessibility");
  assert.match(grant?.detail ?? "", /Device Control and Data Access is not on for Bao/);
  assert.doesNotMatch(denied.map((row) => `${row.level} ${row.name}`).join("\n"), /^ok helper/m);
  assert.deepEqual(opened, [app]);
  const chrome = checks.find((row) => row.name === "chrome");
  assert.equal(chrome?.level, "warn");
  assert.equal(chrome?.detail, "Google Chrome is not installed. Every agent_browser route starts installed Google Chrome. A Bao profile and a copy are not a way around a missing Chrome.");
  const installed = path.join(probe.appDirs[0]!, "Google Chrome.app");
  mkdirSync(installed);
  const found = (await doctorChecks(app, probe)).find((row) => row.name === "chrome");
  assert.deepEqual(found, { level: "ok", name: "chrome", detail: installed });
});

test("a headless permission process returns the line it prints", async (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "bao-perm-headless-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, "Bao.app");
  const bao = path.join(app, "Contents/MacOS/bao");
  mkdirSync(path.dirname(bao), { recursive: true });
  writeFileSync(bao, "#!/bin/sh\nprintf '%s\\n' 'headless-marker-no-window'\n");
  chmodSync(bao, 0o755);
  assert.deepEqual(await openPermissionWindow(app), { opened: false, line: "headless-marker-no-window" });
});

test("a second permission open that finds a window already open reports it open, not headless", async (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "bao-perm-again-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, "Bao.app");
  const bao = path.join(app, "Contents/MacOS/bao");
  mkdirSync(path.dirname(bao), { recursive: true });
  writeFileSync(bao, `#!/bin/sh\nprintf '%s\\n' ${JSON.stringify(PERMISSION_ALREADY_OPEN)}\n`);
  chmodSync(bao, 0o755);
  assert.deepEqual(await openPermissionWindow(app), { opened: true, line: PERMISSION_ALREADY_OPEN });
});

test("a permission process that cannot start does not report the window as open", async (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "bao-perm-spawn-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, "Bao.app");
  const bao = path.join(app, "Contents/MacOS/bao");
  mkdirSync(path.dirname(bao), { recursive: true });
  writeFileSync(bao, "not executable\n");
  chmodSync(bao, 0o644);
  const result = await openPermissionWindow(app);
  assert.equal(result.opened, false);
  assert.notEqual(result.line, "");
});

test("an open permission window returns while that process is still running", async (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "bao-perm-open-")));
  const pidFile = path.join(root, "pid");
  t.after(() => {
    const pid = Number(readFileSync(pidFile, "utf8"));
    if (pid) { try { process.kill(pid, "SIGKILL"); } catch {} }
    rmSync(root, { recursive: true, force: true });
  });
  const app = path.join(root, "Bao.app");
  const bao = path.join(app, "Contents/MacOS/bao");
  mkdirSync(path.dirname(bao), { recursive: true });
  writeFileSync(bao, `#!/bin/sh\necho $$ > ${JSON.stringify(pidFile)}\nsleep 30\n`);
  chmodSync(bao, 0o755);
  assert.deepEqual(await openPermissionWindow(app), { opened: true, line: "" });
  const pid = await until("the window's process to start", () => existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0);
  assert.equal(process.kill(pid, 0), true, "the window's process still runs when the call returns");
});
