import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

export function devToolsActivePortFile(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.BAO_CHROME_USER_DATA?.trim();
  const root = override ? path.resolve(override) : path.join(homedir(), "Library", "Application Support", "Google", "Chrome");
  return path.join(root, "DevToolsActivePort");
}

export interface DevToolsEndpoint {
  port: number;
  browserPath: string;
}

export function assertActivePortFile(file: string): void {
  if (path.basename(file) !== "DevToolsActivePort") {
    throw new Error("refusing to read anything except DevToolsActivePort");
  }
}

export function parseDevToolsActivePort(text: string): DevToolsEndpoint {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const port = Number(lines[0]);
  const browserPath = lines[1] || "";
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("DevToolsActivePort has no port");
  }
  if (!browserPath.startsWith("/devtools/browser")) {
    throw new Error("DevToolsActivePort path is not the browser target");
  }
  return { port, browserPath };
}

export async function readDevToolsActivePort(file = devToolsActivePortFile()): Promise<DevToolsEndpoint> {
  assertActivePortFile(file);
  const text = await readFile(file, "utf8");
  return parseDevToolsActivePort(text);
}

export function parseListenPid(text: string, port: number): number | null {
  for (const line of text.split("\n")) {
    if (!line.includes(`127.0.0.1:${port}`) || !line.includes("(LISTEN)")) continue;
    const parts = line.trim().split(/\s+/);
    const name = parts[0] || "";
    if (!/^Google/i.test(name) && !/chrome/i.test(name)) continue;
    const pid = Number(parts[1]);
    if (Number.isInteger(pid) && pid > 0) return pid;
  }
  return null;
}

function lsofPath(platform: string): string {
  return platform === "darwin" ? "/usr/sbin/lsof" : "lsof";
}

export function parseListenPorts(text: string, pid: number): number[] {
  const ports: number[] = [];
  for (const line of text.split("\n")) {
    if (!line.includes("(LISTEN)")) continue;
    const parts = line.trim().split(/\s+/);
    if (Number(parts[1]) !== pid) continue;
    const match = /127\.0\.0\.1:(\d+)/.exec(line);
    if (!match) continue;
    const port = Number(match[1]);
    if (port >= 1 && port <= 65535) ports.push(port);
  }
  return ports;
}

export function listenPorts(pid: number, platform = process.platform): Promise<number[]> {
  return new Promise((resolve, reject) => {
    execFile(lsofPath(platform), ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN"], { timeout: 5000 }, (err, stdout) => {
      if (err && (err as { code?: unknown }).code !== 1) {
        reject(new Error(`Bao could not check which ports process ${pid} listens on: ${err.message}`));
        return;
      }
      resolve(parseListenPorts(stdout, pid));
    });
  });
}

export interface VersionProbe {
  status: number;
  body: string;
}

function browserPathFromVersion(body: string): string | undefined {
  let parsed: unknown;
  try { parsed = JSON.parse(body); }
  catch { return undefined; }
  const url = parsed && typeof parsed === "object" && "webSocketDebuggerUrl" in parsed ? parsed.webSocketDebuggerUrl : undefined;
  if (typeof url !== "string") return undefined;
  try {
    const browserPath = new URL(url).pathname;
    return browserPath.startsWith("/devtools/browser") ? browserPath : undefined;
  } catch { return undefined; }
}

export async function endpointOnPid(
  pid: number,
  probe: (port: number) => Promise<VersionProbe | undefined> = probeDevToolsVersion,
  ports: (pid: number) => Promise<number[]> = listenPorts,
  listener: (port: number) => Promise<number | undefined> = listenPid,
): Promise<DevToolsEndpoint | undefined> {
  let open: number[];
  try { open = await ports(pid); }
  catch { return undefined; }
  for (const port of open) {
    const version = await probe(port);
    if (!version) continue;
    const found = endpointFromVersion(port, version.status, version.body);
    if (found && await listener(found.port) === pid) return found;
  }
  return undefined;
}

export function endpointFromVersion(port: number, status: number, body: string): DevToolsEndpoint | undefined {
  if (status === 200) {
    const browserPath = browserPathFromVersion(body);
    return browserPath ? { port, browserPath } : undefined;
  }
  if (status === 404 && body === "") return { port, browserPath: "/devtools/browser" };
  return undefined;
}

export async function probeDevToolsVersion(port: number): Promise<VersionProbe | undefined> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(2000),
      redirect: "manual",
    });
    return { status: response.status, body: (await response.text()).slice(0, 4096) };
  } catch {
    return undefined;
  }
}

export function listenPid(port: number, platform = process.platform): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    execFile(lsofPath(platform), ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN"], { timeout: 5000 }, (err, stdout) => {
      if (err && (err as { code?: unknown }).code !== 1) {
        reject(new Error(`Bao could not check which process listens on port ${port}: ${err.message}`));
        return;
      }
      const pid = parseListenPid(stdout, port);
      resolve(pid ?? undefined);
    });
  });
}
