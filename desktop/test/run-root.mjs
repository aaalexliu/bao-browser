// A timed-out or killed test never runs its finally, so the run cleans up from outside. See desktop/test/README.md.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const self = fileURLToPath(import.meta.url);

function parentOf(pid) {
  const listed = spawnSync("ps", ["-o", "ppid=", "-p", String(pid)], { encoding: "utf8" });
  const ppid = Number(listed.stdout.trim());
  return ppid > 1 ? ppid : undefined;
}

export function openRunRoot() {
  const root = mkdtempSync(path.join(tmpdir(), "bao-run-"));
  // npm runs a script as npm -> sh -> node, so a kill of npm leaves this runner's parent alive. Watch the grandparent too.
  const callers = [process.ppid, parentOf(process.ppid)].filter((pid) => pid !== undefined && pid > 1);
  const watcher = spawn(process.execPath, [self, root, ...callers.map(String)], { detached: true, stdio: ["pipe", "ignore", "inherit"] });
  watcher.unref();
  process.env.TMPDIR = root;
  return {
    root,
    spawn(command, args, options) {
      const child = spawn(command, args, { ...options, detached: true });
      if (child.pid) watcher.stdin.write(`${child.pid}\n`);
      return child;
    },
    async close() {
      const exited = watcher.exitCode === null && watcher.signalCode === null ? once(watcher, "exit") : undefined;
      watcher.ref();
      watcher.stdin.end();
      await exited;
    },
  };
}

function inside(dir, roots) {
  return roots.some((root) => dir.startsWith(root + path.sep));
}

/** Processes whose --user-data-dir is inside the run root, such as a Chrome Playwright or a detached launch started in its own group. */
function browsersInRoot(roots) {
  const listed = spawnSync("ps", ["-A", "-ww", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (listed.error) throw listed.error;
  return listed.stdout.split("\n").flatMap((line) => {
    const match = line.match(/^\s*(\d+)\s(.*)$/);
    const dir = match?.[2].match(/--user-data-dir(?:=|\s+)(.*?)(?:\s+--|$)/)?.[1]?.trim();
    return dir && inside(path.resolve(dir), roots) ? [Number(match[1])] : [];
  });
}

function kill(target) {
  try {
    process.kill(target, "SIGKILL");
    return true;
  } catch { return false; }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) { return error.code === "EPERM"; }
}

function reap(root, roots, groups) {
  for (let pass = 0; pass < 50; pass++) {
    for (const group of groups) if (!kill(-group)) groups.delete(group);
    const browsers = browsersInRoot(roots).filter(kill);
    if (!groups.size && !browsers.length) break;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  process.exit(0);
}

if (process.argv[1] === self) {
  const [root = "", ...callers] = process.argv.slice(2);
  if (!path.isAbsolute(root) || !path.basename(root).startsWith("bao-run-")) throw new Error(`not a run root: ${root}`);
  const roots = [root, realpathSync(root)];
  const runner = process.ppid;
  const groups = new Set();
  let pending = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    const lines = (pending + chunk).split("\n");
    pending = lines.pop();
    for (const line of lines) if (/^\d+$/.test(line)) groups.add(Number(line));
  });
  process.stdin.on("error", () => {});
  process.stdin.on("close", () => reap(root, roots, groups));
  setInterval(() => {
    if (callers.map(Number).every(alive)) return;
    kill(runner);
    reap(root, roots, groups);
  }, 1000);
}
