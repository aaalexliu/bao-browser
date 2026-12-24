import { execFile } from "node:child_process";
import type { CdpSocket } from "../../cdp/socket";

export function parseFrontPid(text: string): number | undefined {
  const match = text.match(/(?:^|\s)pid\s*=\s*(\d+)\b/);
  if (!match) return undefined;
  const pid = Number(match[1]);
  return Number.isInteger(pid) && pid > 0 ? pid : undefined;
}

function execText(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 2000, encoding: "utf8" }, (error, stdout) => error ? reject(error) : resolve(String(stdout)));
  });
}

export const frontApplication = {
  async pid(): Promise<number | undefined> {
    if (process.platform !== "darwin") return undefined;
    const asn = (await execText("/usr/bin/lsappinfo", ["front"])).trim();
    if (!asn) return undefined;
    return parseFrontPid(await execText("/usr/bin/lsappinfo", ["info", "-only", "pid", asn]));
  },
};

export async function chromeIsFront(pid: number | undefined): Promise<boolean> {
  if (process.platform !== "darwin" || pid === undefined) return false;
  try { return await frontApplication.pid() === pid; }
  catch { return false; }
}

export async function windowOnTop(cdp: CdpSocket, targetId: string, options?: { leaveFullscreen?: boolean }): Promise<boolean> {
  const { windowId } = await cdp.send<{ windowId: number }>("Browser.getWindowForTarget", { targetId }, undefined, 2000);
  const { bounds: { windowState } } = await cdp.send<{ bounds: { windowState: string } }>("Browser.getWindowBounds", { windowId }, undefined, 2000);
  if (windowState === "fullscreen" && !options?.leaveFullscreen) return false;
  const set = (state: string) => cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: state } }, undefined, 2000);
  if (windowState === "fullscreen") await set("normal");
  if (windowState !== "minimized") await set("minimized");
  await set("normal");
  if (windowState === "maximized") {
    try { await set("maximized"); }
    catch (error) { if (!options?.leaveFullscreen) throw error; }
  }
  return true;
}

export async function uncoverCopyWindow(cdp: CdpSocket, targetId: string): Promise<void> {
  const once = async () => {
    const { windowId } = await cdp.send<{ windowId: number }>("Browser.getWindowForTarget", { targetId }, undefined, 2000);
    const { bounds } = await cdp.send<{ bounds?: { windowState?: string } }>("Browser.getWindowBounds", { windowId }, undefined, 2000);
    if (bounds?.windowState !== "fullscreen" && bounds?.windowState !== "minimized") return;
    await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } }, undefined, 2000);
  };
  try {
    await once();
  } catch (first) {
    try {
      await once();
    } catch (retry) {
      const detail = retry instanceof Error ? retry.message : String(retry);
      const prior = first instanceof Error ? first.message : String(first);
      console.error(`bao copy handoff did not uncover the window: ${detail}${detail === prior ? "" : `; first try: ${prior}`}`);
    }
  }
}
