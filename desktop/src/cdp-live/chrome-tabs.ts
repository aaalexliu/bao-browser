import type { CdpSocket } from "./socket";

export interface ChromeTarget { targetId: string; type: string; url: string; openerId?: string }

export async function isChromeTab(
  cdp: Pick<CdpSocket, "send"> & Partial<Pick<CdpSocket, "sendUntilProgress">>,
  target: ChromeTarget,
  signal?: AbortSignal,
): Promise<boolean> {
  if (target.type !== "page") return false;
  const check = signal && cdp.sendUntilProgress
    ? cdp.sendUntilProgress("Browser.getWindowForTarget", { targetId: target.targetId }, undefined, { signal })
    : cdp.send("Browser.getWindowForTarget", { targetId: target.targetId }, undefined, 2000);
  return check.then(() => true, () => false);
}
