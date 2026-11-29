// A timed-out or killed test never runs its finally, so the run cleans up from outside. See desktop/test/README.md.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const self = fileURLToPath(import.meta.url);

export function openRunRoot() {
  const root = mkdtempSync(path.join(tmpdir(), "bao-run-"));
  const watcher = spawn(process.execPath, [self, root], { detached: true, stdio: ["pipe", "ignore", "inherit"] });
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

function namingRoot(root) {
  const listed = spawnSync("ps", ["-A", "-ww", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (listed.error) throw listed.error;
  return listed.stdout.split("\n").flatMap((line) => {
    const match = line.match(/^\s*(\d+)\s(.*)$/);
    return match && Number(match[1]) !== process.pid && match[2].includes(root) ? [Number(match[1])] : [];
  });
}

function kill(target) {
  try {
    process.kill(target, "SIGKILL");
    return true;
  } catch { return false; }
}

function reap(root, groups) {
  for (let pass = 0; pass < 50; pass++) {
    for (const group of groups) if (!kill(-group)) groups.delete(group);
    const named = namingRoot(root).filter(kill);
    if (!groups.size && !named.length) break;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}

if (process.argv[1] === self) {
  const root = process.argv[2] ?? "";
  if (!path.isAbsolute(root) || !path.basename(root).startsWith("bao-run-")) throw new Error(`not a run root: ${root}`);
  const groups = new Set();
  let pending = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    const lines = (pending + chunk).split("\n");
    pending = lines.pop();
    for (const line of lines) if (/^\d+$/.test(line)) groups.add(Number(line));
  });
  process.stdin.on("error", () => {});
  process.stdin.on("close", () => reap(root, groups));
}
