import { accessSync, constants, existsSync } from "node:fs";
import path from "node:path";

export function agentBrowserExecutable(override?: string): string {
  const executable = override || process.env.BAO_AGENT_BROWSER
    || path.resolve(__dirname, "../../../agent-browser/agent-browser");
  if (!path.isAbsolute(executable) || !existsSync(executable)) throw new Error("pinned native agent-browser is missing; stage it before selecting this engine");
  try { accessSync(executable, constants.X_OK); }
  catch { throw new Error("pinned native agent-browser is not executable; stage it before selecting this engine"); }
  return executable;
}
