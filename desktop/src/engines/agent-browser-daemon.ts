import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { accessSync, constants, existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DAEMON_BEHIND_QUERY } from "../cdp-live/shared-connection";
import type { StepPageLog } from "../recording/step-har";
import { createSocketSession } from "../home/unix-socket";
import { openWhenUsable } from "./agent-browser-open";
import type { AgentBrowserCommandResult } from "./command-result";

const PAGE_LOG_BATCH = ["--json", "console", "console --clear", "errors", "errors --clear"];

function parsePageLog(stdout: string): StepPageLog {
  const results = JSON.parse(stdout) as unknown;
  if (!Array.isArray(results) || results.length !== 4) throw new Error("batch did not return four results");
  return { console: results[0], errors: results[2] };
}

export function agentBrowserExecutable(override?: string): string {
  const executable = override || process.env.BAO_AGENT_BROWSER
    || path.resolve(__dirname, "../../../agent-browser/agent-browser");
  if (!path.isAbsolute(executable) || !existsSync(executable)) throw new Error("pinned native agent-browser is missing; stage it before selecting this engine");
  try { accessSync(executable, constants.X_OK); }
  catch { throw new Error("pinned native agent-browser is not executable; stage it before selecting this engine"); }
  return executable;
}

export interface DaemonOptions {
  home: string;
  executable: string;
  signal: AbortSignal;
  endpoint: { port: number; browserPath: string };
  targetId: string | undefined;
  sharesOwnerChrome: boolean;
  started?: boolean;
}

export async function prepareDaemon(options: DaemonOptions): Promise<AgentBrowserDaemon> {
  const { endpoint, targetId, sharesOwnerChrome } = options;
  const stateDir = createSocketSession(options.home);
  try {
    const config = path.join(stateDir, "config.json");
    await writeFile(config, "{}", { mode: 0o600 });
    if (targetId) await writeFile(path.join(stateDir, "bao.target"), JSON.stringify({ targetId, url: "about:blank" }), { mode: 0o600 });
    const pin = sharesOwnerChrome ? ["--pin-tab"] : [];
    const behind = sharesOwnerChrome ? `?${DAEMON_BEHIND_QUERY}` : "";
    return new AgentBrowserDaemon({
      executable: options.executable,
      signal: options.signal,
      stateDir,
      flags: ["--session", "bao", "--config", config, ...pin, "--cdp", `ws://127.0.0.1:${endpoint.port}${endpoint.browserPath}${behind}`, "--idle-timeout", "0"],
      env: {
        HOME: stateDir, TMPDIR: stateDir, PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8",
        AGENT_BROWSER_SOCKET_DIR: stateDir, AGENT_BROWSER_AUTOSAVE_INTERVAL_MS: "0", AGENT_BROWSER_NO_VERSION_CHECK: "1",
        ...(process.env.DISPLAY ? { DISPLAY: process.env.DISPLAY } : {}),
      },
    }, options.started);
  } catch (error) {
    await rm(stateDir, { recursive: true, force: true });
    throw error;
  }
}

export class AgentBrowserDaemon {
  private har: "off" | "recording" | "failed" = "off";

  constructor(private readonly cli: { executable: string; flags: string[]; env: NodeJS.ProcessEnv; stateDir: string; signal: AbortSignal }, private begun = false) {}

  get stateDir(): string { return this.cli.stateDir; }

  get started(): boolean { return this.begun; }

  get recordingHar(): boolean { return this.har === "recording"; }

  run(command: string, args: string[], timeoutMs?: number, ceiling?: AbortSignal): Promise<AgentBrowserCommandResult> {
    const first = !this.begun;
    this.begun = true;
    return first ? this.exec(command, args) : this.exec(command, args, timeoutMs, ceiling);
  }

  async startHar(): Promise<void> {
    if (this.har !== "off") return;
    try {
      const started = await this.exec("network", ["har", "start", "--content", "text"], this.begun ? 15_000 : undefined);
      this.har = started.exitCode === 0 ? "recording" : "failed";
      if (started.exitCode === 0) this.begun = true;
      else process.stderr.write(`Bao step record: network har start failed: ${started.stderr || started.stdout}\n`);
    } catch (error) {
      this.har = "failed";
      process.stderr.write(`Bao step record: network har start failed: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  }

  dropHar(why: string): void {
    if (this.har !== "recording") return;
    this.har = "off";
    process.stderr.write(`Bao step record: network har not saved: ${why}\n`);
  }

  async exportHar(adopt: (file: string) => Promise<void>): Promise<void> {
    if (this.har !== "recording") return;
    this.har = "off";
    const dest = path.join(tmpdir(), `bao-har-${randomUUID()}.har`);
    try {
      const stopped = await this.exec("network", ["har", "stop", dest], 15_000, undefined, true);
      if (stopped.exitCode !== 0) {
        process.stderr.write(`Bao step record: network har stop failed: ${stopped.stderr || stopped.stdout}\n`);
        return;
      }
      await adopt(dest);
    } catch (error) {
      process.stderr.write(`Bao step record: network har stop failed: ${error instanceof Error ? error.message : String(error)}\n`);
    } finally {
      await rm(dest, { force: true }).catch(() => undefined);
    }
  }

  async readPageLog(): Promise<StepPageLog | undefined> {
    if (!this.begun) return undefined;
    try {
      const read = await this.exec("batch", PAGE_LOG_BATCH, 5000);
      if (read.exitCode !== 0) throw new Error(read.stderr || read.stdout || `exit ${read.exitCode}`);
      return parsePageLog(read.stdout);
    } catch (error) {
      process.stderr.write(`Bao step record: console and errors read failed: ${error instanceof Error ? error.message : String(error)}\n`);
      return undefined;
    }
  }

  async stop(): Promise<void> {
    try {
      const pid = Number((await readFile(path.join(this.stateDir, "bao.pid"), "utf8")).trim());
      if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) return;
      const running = () => {
        try { process.kill(pid, 0); return true; }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
          throw error;
        }
      };
      for (const signal of ["SIGTERM", "SIGTERM", "SIGKILL"] as const) {
        process.kill(pid, signal);
        const deadline = performance.now() + 1000;
        while (running() && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
        if (!running()) break;
      }
      if (running()) throw new Error(`agent-browser daemon ${pid} did not exit during bounded shutdown`);
    } catch (error) {
      if (!["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
  }

  async removeFiles(): Promise<void> {
    await rm(this.stateDir, { recursive: true, force: true });
  }

  private async exec(command: string, args: string[], timeoutMs?: number, ceiling?: AbortSignal, detached = false): Promise<AgentBrowserCommandResult> {
    const { executable, flags, env, stateDir, signal } = this.cli;
    const childSignal = detached
      ? AbortSignal.timeout(timeoutMs ?? 15_000)
      : ceiling
        ? AbortSignal.any([signal, ceiling])
        : timeoutMs === undefined ? signal : AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    if (command === "open" && args.length === 1 && !args[0]!.startsWith("-")) {
      const opened = await openWhenUsable(path.join(stateDir, "bao.sock"), args[0]!, childSignal);
      if (opened) return opened;
    }
    return new Promise((resolve, reject) => {
      execFile(executable, [...flags, command, ...args], {
        cwd: stateDir, env, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, signal: childSignal,
      }, (error, stdout, stderr) => {
        if (error && typeof error.code !== "number") { reject(error); return; }
        resolve({ stdout, stderr, exitCode: typeof error?.code === "number" ? error.code : 0 });
      });
    });
  }
}
