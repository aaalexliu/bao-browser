import { spawnSync } from "node:child_process";
import { readdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { chromeAccessSwitch, FILES_AND_FOLDERS_PANE } from "./chrome-switch";

export {  FILES_AND_FOLDERS_PANE } from "./chrome-switch";

const DENIED = new Set(["EPERM", "EACCES"]);

export function askedApp(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const exe = env.BAO_RESPONSIBLE_EXE;
  if (!exe) return undefined;
  return /\/([^/]+)\.app\/Contents\/MacOS\/[^/]+$/.exec(exe)?.[1] ?? path.basename(exe);
}

export function agentsNote(env: NodeJS.ProcessEnv = process.env): string {
  if (env.BAO_CERT_SIGNED === "1") return "Agents that start Bao use this switch too.";
  if (askedApp(env) !== "Bao") return "";
  return "Agents use the switch of the app that starts them, such as ChatGPT for Codex.";
}

function chromeFolderDeniedMessage(reason: string, file: string, env: NodeJS.ProcessEnv = process.env): string {
  const app = askedApp(env) ?? "the app that started Bao";
  const blocked = `macOS blocked ${app} from reading Chrome's data (${reason} on ${file}).`;
  if (env.BAO_CERT_SIGNED !== "1") return blocked;
  return `${blocked} Turn on ${chromeAccessSwitch("Bao")}, then try again.`;
}

export type SettingsOpener = (url: string) => void;

function defaultSettingsOpener(url: string): void {
  if (process.env.BAO_TEST_BROWSER) return;
  spawnSync("/usr/bin/open", [url], { stdio: "ignore", timeout: 10_000 });
}

export class ChromeFolderDenied extends Error {
  readonly certSigned: boolean;
  private opened = false;
  constructor(readonly reason: string, readonly file: string, env: NodeJS.ProcessEnv = process.env) {
    super(chromeFolderDeniedMessage(reason, file, env));
    this.name = "ChromeFolderDenied";
    this.certSigned = env.BAO_CERT_SIGNED === "1";
  }

  present(open: SettingsOpener = defaultSettingsOpener): this {
    if (!this.certSigned || this.opened) return this;
    this.opened = true;
    try { open(FILES_AND_FOLDERS_PANE); }
    catch {}
    return this;
  }
}

function inside(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

export function chromeDenied(error: unknown, root: string, env: NodeJS.ProcessEnv = process.env): ChromeFolderDenied | undefined {
  if (error instanceof ChromeFolderDenied) return error;
  const { code, path: file } = (error ?? {}) as NodeJS.ErrnoException;
  if (!code || !DENIED.has(code)) return undefined;
  if (file && !inside(root, file)) return undefined;
  return new ChromeFolderDenied(code, file ?? root, env);
}

export function chromeDataPath(root: string): string {
  const resolved = path.resolve(root);
  try { return realpathSync(resolved); }
  catch (error) {
    if (chromeDenied(error, resolved)) return resolved;
    throw error;
  }
}

export function assertChromeReadable(dir: string, root = dir): void {
  try { readdirSync(dir); }
  catch (error) { throw chromeDenied(error, root) ?? error; }
}

export type ChromeAccess =
  | { state: "allowed"; root: string }
  | { state: "missing"; root: string }
  | { state: "denied"; root: string; message: string }
  | { state: "unreadable"; root: string; message: string };

export function chromeFolderAccess(root: string, env: NodeJS.ProcessEnv = process.env): ChromeAccess {
  try {
    readdirSync(root);
    return { state: "allowed", root };
  } catch (error) {
    const denied = chromeDenied(error, root, env);
    if (denied) return { state: "denied", root, message: denied.message };
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { state: "missing", root };
    return { state: "unreadable", root, message: error instanceof Error ? error.message : String(error) };
  }
}
