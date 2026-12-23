import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { productWindowTitle } from "../../src/app/browser/views";
import { scaledMs } from "../runtime";

function macCompileSkip(): string | false {
  const cc = spawnSync("cc", ["--version"], { encoding: "utf8" });
  if (cc.error || cc.status !== 0) return "mac launch compile needs cc on PATH";
  return false;
}

test("node discovery and the single-instance lock", { skip: macCompileSkip() }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), "bao-launch-"));
  const bin = path.join(dir, "bao-launch-test");
  try {
    execFileSync("cc", [
      "-std=c11",
      "-Wall",
      "-Wextra",
      "-Werror",
      path.join(process.cwd(), "desktop/packaging/macos/bao-launch.c"),
      path.join(process.cwd(), "desktop/packaging/macos/bao-launch-test.c"),
      "-o",
      bin,
    ], { stdio: "inherit", timeout: scaledMs(60_000) });
    const out = execFileSync(bin, { encoding: "utf8", timeout: scaledMs(20_000) });
    assert.match(out, /^ok \d+\n$/);
    const count = Number(out.match(/^ok (\d+)/)?.[1]);
    assert.ok(count >= 40, out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the launcher recovers an orphan server and preserves unrelated listeners", { skip: launcherSkip() }, () => {
  const { NODE_TEST_CONTEXT: _outer, ...env } = process.env;
  const out = execFileSync(process.execPath, ["--test", "desktop/test/native-recovery.test.mjs"], { env, encoding: "utf8", timeout: scaledMs(30_000) });
  assert.match(out, /pass 1\b/);
});

function launcherSkip(): string | false {
  if (process.platform !== "darwin") return "bao-mcp is the Mac app's launcher";
  return macCompileSkip();
}

const MACOS = path.join(process.cwd(), "desktop/packaging/macos");

test("the native URL handler excludes imports and forwards receipt, workflow and run links", { skip: launcherSkip() }, () => {
  const root = mkdtempSync(path.join(tmpdir(), "bao-native-links-"));
  try {
    const bin = path.join(root, "bao-open-links-test");
    execFileSync("cc", [
      "-fobjc-arc", "-Wall", "-Wextra", "-Werror",
      "-framework", "Foundation", "-framework", "AppKit", "-framework", "WebKit", "-framework", "UserNotifications", "-framework", "QuartzCore",
      path.join(MACOS, "bao-open-links-test.m"), path.join(MACOS, "bao-notify.m"), "-o", bin,
    ], { stdio: "inherit", timeout: scaledMs(60_000) });
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: root, CFFIXED_USER_HOME: root, BAO_HOME: root };
    for (const key of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GROQ_API_KEY", "XAI_API_KEY", "CURSOR_API_KEY"]) delete env[key];
    const out = execFileSync(bin, { env, encoding: "utf8", timeout: scaledMs(20_000) });
    assert.equal(out, "ok native URL import exclusion and receipt, workflow, run forwarding\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the native window shrinks for the tour and grows back, and keeps navigation, reopen, editing, downloads and server lifetime inside Bao", { skip: launcherSkip() }, () => {
  const root = mkdtempSync(path.join(tmpdir(), "bao-native-window-"));
  try {
    const bin = path.join(root, "bao-window-test");
    execFileSync("cc", [
      "-fobjc-arc", "-Wall", "-Wextra", "-Werror",
      "-framework", "Foundation", "-framework", "AppKit", "-framework", "WebKit", "-framework", "UserNotifications", "-framework", "QuartzCore",
      path.join(MACOS, "bao-window-test.m"), path.join(MACOS, "bao-notify.m"), "-o", bin,
    ], { stdio: "inherit", timeout: scaledMs(60_000) });
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: root, CFFIXED_USER_HOME: root, BAO_HOME: root };
    for (const key of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GROQ_API_KEY", "XAI_API_KEY", "CURSOR_API_KEY"]) delete env[key];
    const out = execFileSync(bin, [path.join(process.cwd(), "desktop/src/app/browser/public/index.html")], { env, encoding: "utf8", timeout: scaledMs(20_000) });
    assert.match(out, /^ok native window policy, tour size, reopen, menus, downloads and server cleanup\n$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a drag that starts on the Accessibility guide's text, away from Bao's icon, carries Bao.app; the Files & Folders guide does not drag", { skip: launcherSkip() }, () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "bao-perm-drag-")));
  try {
    const bin = path.join(root, "bao-permissions-test");
    execFileSync("cc", [
      "-fobjc-arc", "-Wall", "-Wextra", "-Werror",
      "-framework", "Foundation", "-framework", "AppKit", "-framework", "ApplicationServices",
      path.join(MACOS, "bao-permissions-test.m"), "-o", bin,
    ], { stdio: "inherit", timeout: scaledMs(60_000) });
    const app = path.join(root, "Bao.app");
    const out = execFileSync(bin, ["drag", app], { encoding: "utf8", timeout: scaledMs(20_000) });
    assert.equal(out, `icon ${app}\ntext ${app}\nfiles none\n`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the guide card sits in System Settings' right pane along its bottom, clear of the sidebar, as Hex's does", { skip: launcherSkip() }, () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "bao-perm-place-")));
  try {
    const bin = path.join(root, "bao-permissions-test");
    execFileSync("cc", [
      "-fobjc-arc", "-Wall", "-Wextra", "-Werror",
      "-framework", "Foundation", "-framework", "AppKit", "-framework", "ApplicationServices",
      path.join(MACOS, "bao-permissions-test.m"), "-o", bin,
    ], { stdio: "inherit", timeout: scaledMs(60_000) });
    const place = (x: number, y: number, w: number, h: number) => {
      const [cx, cy, cw, ch] = execFileSync(bin, ["place", String(x), String(y), String(w), String(h)], { encoding: "utf8" }).trim().split(" ").map(Number);
      return { left: cx!, bottom: cy!, right: cx! + cw!, top: cy! + ch! };
    };
    const card = place(350, 187, 740, 624);
    assert.ok(card.left >= 582 && card.right <= 1090, `the card leaves the right pane: ${JSON.stringify(card)}`);
    assert.ok(card.bottom >= 187 && card.bottom <= 187 + 20, `the card is not along Settings' bottom: ${JSON.stringify(card)}`);
    assert.ok(card.right - card.left >= 440, `the card is narrower than the list: ${JSON.stringify(card)}`);
    const narrow = place(100, 100, 500, 400);
    assert.ok(narrow.left >= 100 && narrow.right <= 600 && narrow.right - narrow.left >= 440, JSON.stringify(narrow));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("after the tour's Allow, Bao's icon flies from the button to its place in the guide card, and with Reduce Motion on the card shows with no flight", { skip: launcherSkip() }, () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "bao-perm-fly-")));
  try {
    const bin = path.join(root, "bao-permissions-test");
    execFileSync("cc", [
      "-fobjc-arc", "-Wall", "-Wextra", "-Werror",
      "-framework", "Foundation", "-framework", "AppKit", "-framework", "ApplicationServices",
      path.join(MACOS, "bao-permissions-test.m"), "-o", bin,
    ], { stdio: "inherit", timeout: scaledMs(60_000) });
    const press = (setting: string) => {
      const lines = execFileSync(bin, ["fly", setting], { encoding: "utf8", timeout: scaledMs(20_000) }).trim().split("\n").map((line) => line.split(" "));
      const [textAlpha, left, bottom] = lines.at(-1)!.slice(1).map(Number);
      return { icons: lines.slice(0, -1).map((line) => line.slice(1).map(Number)), card: { textAlpha, left: left!, bottom: bottom! } };
    };
    const { icons, card } = press("motion");
    const [start, end] = [icons[0]!, icons.at(-1)!];
    assert.ok(icons.length >= 5, `the icon moved in ${icons.length} places`);
    const settingsLeft = 350, baoLeft = 360;
    assert.deepEqual([start[0], start[2]], [baoLeft + 594 + 38, 48], "it takes off from the middle of Allow, at 48 points");
    assert.ok(Math.abs(end[0]! - (card.left + 16 + 12 + 15)) <= 3 && Math.abs(end[1]! - (card.bottom + 16 + 22)) <= 3, `it lands on the card's icon: ${end.join(" ")} on ${JSON.stringify(card)}`);
    assert.ok(Math.abs(end[2]! - 30) <= 1, `it lands at the card's icon size: ${end[2]}`);
    assert.ok(card.left > settingsLeft && card.textAlpha === 1, JSON.stringify(card));

    const reduced = press("reduce");
    assert.deepEqual(reduced, { icons: [], card });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Allow on Device Control and Data Access opens only its Settings pane, with no macOS prompt, after a grant check that lists Bao there", { skip: launcherSkip() }, () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "bao-perm-allow-")));
  try {
    const bin = path.join(root, "bao-permissions-test");
    execFileSync("cc", [
      "-fobjc-arc", "-Wall", "-Wextra", "-Werror",
      "-framework", "Foundation", "-framework", "AppKit", "-framework", "ApplicationServices",
      path.join(MACOS, "bao-permissions-test.m"), "-o", bin,
    ], { stdio: "inherit", timeout: scaledMs(60_000) });
    const asked = execFileSync(bin, ["allow"], { encoding: "utf8", timeout: scaledMs(20_000) }).trim().split("\n");
    assert.equal(asked.includes("prompt"), false, `Allow asked macOS for its prompt: ${asked.join(", ")}`);
    const opened = asked.filter((line) => line.startsWith("open "));
    assert.deepEqual(opened, ["open x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"]);
    assert.ok(asked.indexOf("check") >= 0 && asked.indexOf("check") < asked.indexOf(opened[0]!), asked.join(", "));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a second permission window open brings the first one forward instead of opening another", { skip: launcherSkip(), timeout: scaledMs(90_000) }, async (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "bao-perm-window-")));
  const bin = path.join(root, "bao-permissions-test");
  const children: ChildProcess[] = [];
  t.after(() => {
    for (const child of children) child.kill("SIGKILL");
    rmSync(root, { recursive: true, force: true });
  });
  execFileSync("cc", [
    "-fobjc-arc", "-Wall", "-Wextra", "-Werror",
    "-framework", "Foundation", "-framework", "AppKit", "-framework", "ApplicationServices",
    path.join(MACOS, "bao-permissions-test.m"), "-o", bin,
  ], { stdio: "inherit", timeout: scaledMs(60_000) });
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: root, CFFIXED_USER_HOME: root, TMPDIR: `${root}/` };
  const lock = path.join(root, "dev.bao.permissions.lock");
  const start = (): { child: ChildProcess; output: () => string } => {
    const child = spawn(bin, [], { env, stdio: ["ignore", "pipe", "pipe"] });
    children.push(child);
    let text = "";
    child.stdout?.on("data", (chunk: Buffer) => { text += chunk.toString(); });
    return { child, output: () => text };
  };
  const exited = (child: ChildProcess, ms: number): Promise<number | null | "running"> => new Promise((resolve) => {
    if (child.exitCode !== null) return resolve(child.exitCode);
    const timer = setTimeout(() => resolve("running"), ms);
    child.once("exit", (code) => { clearTimeout(timer); resolve(code); });
  });
  const first = start();
  const early = await exited(first.child, scaledMs(1_500));
  if (early !== "running") {
    assert.match(first.output(), /No screen here/);
    t.skip("no window server");
    return;
  }
  assert.ok(existsSync(lock), "the first window holds its lock file");
  const second = start();
  assert.equal(await exited(second.child, scaledMs(10_000)), 0);
  assert.equal(second.output(), "Bao's permission window is already open, so Bao brought it to the front.\n");
  assert.equal(first.child.exitCode, null, "the first window stays open");
  first.child.kill("SIGKILL");
  await exited(first.child, scaledMs(5_000));
  const third = start();
  assert.equal(await exited(third.child, scaledMs(1_500)), "running", "the lock went with the first window, so a new one opens");
  assert.equal(third.output(), "");
});

function launcherEnv(user: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: user, PATH: "/usr/bin:/bin", BAO_NODE: process.execPath };
  for (const key of Object.keys(env)) {
    if (key.startsWith("BAO_") && key !== "BAO_NODE") delete env[key];
  }
  return env;
}

test("bao-mcp becomes node cli.js mcp inside the bundle, with the app's helper", { skip: launcherSkip() }, () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "bao-mcp-exec-")));
  try {
    const resources = path.join(root, "Bao.app/Contents/Resources");
    const launcher = path.join(root, "Bao.app/Contents/MacOS/bao-mcp");
    const cli = path.join(resources, "bao/src/app/cli.js");
    mkdirSync(path.dirname(launcher), { recursive: true });
    mkdirSync(path.join(resources, "BaoOSHelper.app"), { recursive: true });
    execFileSync("cc", ["-Wall", "-Wextra", "-Werror", path.join(MACOS, "bao-mcp.c"), path.join(MACOS, "bao-launch.c"), "-o", launcher], { stdio: "inherit", timeout: scaledMs(60_000) });

    const missing = spawnSync(launcher, [], { env: launcherEnv(root), encoding: "utf8", timeout: scaledMs(10_000) });
    assert.equal(missing.status, 1);
    assert.equal(missing.stdout, "");
    assert.equal(missing.stderr, `bao-mcp: ${cli} is missing. Install Bao again.\n`);

    mkdirSync(path.dirname(cli), { recursive: true });
    writeFileSync(cli, [
      "const seen = { argv: process.argv.slice(1), cwd: process.cwd(), helper: process.env.BAO_OS_HELPER };",
      "process.stdout.write(JSON.stringify(seen) + '\\n');",
      "process.stdin.pipe(process.stdout);",
    ].join("\n"));
    const agentDir = path.join(root, "agent");
    mkdirSync(agentDir);
    const ran = spawnSync(launcher, ["--home", "/srv/bao lib"], { cwd: agentDir, env: launcherEnv(root), input: "{\"jsonrpc\":\"2.0\"}\n", encoding: "utf8", timeout: scaledMs(10_000) });
    assert.equal(ran.status, 0, ran.stderr);
    assert.equal(ran.stderr, "");
    const [first, echoed] = ran.stdout.split("\n");
    assert.deepEqual(JSON.parse(first || "{}"), {
      argv: [cli, "mcp", "--home", "/srv/bao lib"],
      cwd: path.join(resources, "bao"),
      helper: path.join(resources, "BaoOSHelper.app"),
    });
    assert.equal(echoed, "{\"jsonrpc\":\"2.0\"}");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("bao-mcp built into a Bao.app answers MCP from the app's library, not the agent's directory", { skip: launcherSkip() }, () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "bao-mcp-app-")));
  try {
    const app = path.join(root, "Bao.app");
    mkdirSync(path.join(app, "Contents/Resources"), { recursive: true });
    symlinkSync(path.join(process.cwd(), "desktop/dist/desktop"), path.join(app, "Contents/Resources/bao"));
    const env = { ...launcherEnv(root), PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin` };
    const out = execFileSync("bash", [path.join(MACOS, "build-mcp-launcher.sh"), app], { cwd: root, env, encoding: "utf8", timeout: scaledMs(90_000) });
    assert.match(out, /^MCP_LAUNCHER ok .*Bao\.app\/Contents\/MacOS\/bao-mcp initialize \d+ ms, \d+ tools\n$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the product window title is Bao", () => {
  assert.equal(productWindowTitle(), "Bao");
  const client = readFileSync(path.join(process.cwd(), "desktop/src/app/browser/client.ts"), "utf8");
  assert.match(client, /productWindowTitle\(\)/);
  assert.equal(client.includes("location.origin"), false);
  const html = readFileSync(path.join(process.cwd(), "desktop/src/app/browser/public/index.html"), "utf8");
  assert.match(html, /<title>Bao<\/title>/);
  assert.match(html, /select\s*\{\s*min-height:\s*32px;/);
});

test("the Mac test card does not send anyone to the listen address", () => {
  const card = readFileSync(path.join(process.cwd(), "docs/mac-test.md"), "utf8");
  const lines = card.split("\n");
  const count = lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
  assert.ok(count <= 40, `mac-test.md is ${count} lines`);
  assert.equal(card.includes("127.0.0.1"), false);
  assert.equal(card.includes("4787"), false);
  assert.equal(card.includes("BAO_NODE"), false);
  assert.equal(card.includes("SCContentFilter"), false);
  assert.equal(card.includes("AXSize"), false);
  assert.equal(card.includes("CDP"), false);
  assert.match(card, /mac-build\.md/);
  assert.doesNotMatch(card, /AX press ready|live Chrome ready/);
  assert.equal(card.includes("allow Accessibility and Screen Recording"), false);
  const guide = readFileSync(path.join(process.cwd(), "docs/v1.md"), "utf8");
  assert.equal(guide.includes("Open `http://127.0.0.1:4787`"), false);
});
