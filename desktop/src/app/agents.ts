// Connect your agent: the rows the welcome tour and Settings show, one per agent `bao setup` knows,
// and Connect, which writes that agent's config through `applyTarget`, the writer `bao setup` uses.

import { execFile } from "node:child_process";
import { userInfo } from "node:os";
import path from "node:path";
import { mcpLauncher } from "./bundle";
import { applyTarget, defaultProbe, detectTargets, RESTART, type Probe, type TargetId } from "./setup";

export type AgentState = "connected" | "found" | "missing";

export interface AgentRow {
  id: TargetId;
  state: AgentState;
  /** Why Connect cannot run here, such as Claude Code without its claude command, or "". */
  blocked: string;
  /** What to restart, once Connect wrote this agent's config while this Bao runs, or "". */
  restart: string;
  /** Why the last Connect failed, or "". */
  error: string;
}

export class AgentConnector {
  private readonly connected = new Set<TargetId>();
  private readonly errors = new Map<TargetId, string>();

  /** `probe` says where to look. Bao's window runs from Finder, so the default asks the login shell for PATH. */
  constructor(private readonly app: string, private readonly probe: () => Promise<Probe>) {}

  async rows(): Promise<AgentRow[]> {
    const launcher = mcpLauncher(this.app);
    return detectTargets(await this.probe()).map((target) => {
      const state: AgentState = target.command === launcher ? "connected" : target.found || target.command ? "found" : "missing";
      return {
        id: target.id,
        state,
        blocked: state === "found" ? target.blocked : "",
        restart: state === "connected" && this.connected.has(target.id) ? RESTART[target.id] : "",
        error: state === "connected" ? "" : this.errors.get(target.id) ?? "",
      };
    });
  }

  /** Writes the agent's config. A failure shows on its row, so this resolves with the rows either way. */
  async connect(id: string): Promise<AgentRow[]> {
    const probe = await this.probe();
    const target = detectTargets(probe).find((item) => item.id === id);
    if (!target) throw new Error(`unknown agent: ${id}`);
    let said = "";
    const io = { env: probe.env, out: () => undefined, err: (text: string) => { said += text; } };
    if (target.blocked) this.errors.set(target.id, `It ${target.blocked}.`);
    else if (applyTarget(target, this.app, probe.home, io)) {
      this.errors.delete(target.id);
      this.connected.add(target.id);
    } else this.errors.set(target.id, said.split("\n").find((line) => line.trim())?.trim() || "Bao could not write the config.");
    return this.rows();
  }
}

/** Where agents live on this Mac, with the PATH a Terminal window gets. It asks the login shell once. */
export function windowProbe(env: NodeJS.ProcessEnv = process.env): () => Promise<Probe> {
  let probe: Promise<Probe> | undefined;
  return () => probe ??= loginShellPath(env).then((login) => {
    const dirs = [...new Set([...login.split(path.delimiter), ...(env.PATH || "").split(path.delimiter)].filter(Boolean))];
    return defaultProbe({ ...env, PATH: dirs.join(path.delimiter) });
  });
}

/**
 * Finder starts Bao with PATH=/usr/bin:/bin:/usr/sbin:/sbin, which misses Homebrew and ~/.local/bin, where the
 * claude and codex commands usually are. An interactive login shell reads the files that set PATH in Terminal.
 * Resolves "" when the shell fails or takes over 5 s.
 */
function loginShellPath(env: NodeJS.ProcessEnv): Promise<string> {
  const mark = "__BAO_PATH__";
  return new Promise((resolve) => {
    execFile(env.SHELL || userInfo().shell || "/bin/zsh", ["-ilc", `printf '\\n${mark}%s\\n' "$PATH"`], { env, timeout: 5_000, encoding: "utf8" }, (error, stdout) => {
      const found = new RegExp(`${mark}(.*)`).exec(stdout || "")?.[1] || "";
      if (!found) console.error(`bao: could not read PATH from the login shell${error ? `: ${error.message}` : ""}. Agents on PATH may show as not found.`);
      resolve(found);
    });
  });
}
