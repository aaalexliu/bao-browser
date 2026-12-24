import { ownerWall } from "../../cdp-live/owner-wait";
import type { CdpSocket } from "../../cdp/socket";
import type { Frame } from "../../recording/step-evidence";

export const OWNER_PRIVATE = "owner input is private";
const TASK_TAB_PICTURE = "The active tab could not be pictured, so Bao kept a picture of its task tab.";

export type Picture = Frame & { note?: string };
type TakeFrame = (targetId: string) => Promise<Frame>;

export function uncapturablePage(url: string | undefined, type: string | undefined): boolean {
  if (type && type !== "page") return true;
  if (!url) return false;
  let parsed: URL;
  try { parsed = new URL(url); } catch { return true; }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return true;
  return parsed.pathname === "/glic" || parsed.pathname.startsWith("/glic/");
}

async function pictureTarget(cdp: CdpSocket, signal: AbortSignal, activeId: string, taskId: string): Promise<string> {
  if (!taskId || taskId === activeId) return activeId;
  try {
    const { targetInfo } = await cdp.send<{ targetInfo: { url?: string; type?: string } }>("Target.getTargetInfo", { targetId: activeId }, undefined, 500);
    return uncapturablePage(targetInfo.url, targetInfo.type) ? taskId : activeId;
  } catch (error) {
    if (signal.aborted) throw error;
    return taskId;
  }
}

async function refusePrivateTarget(cdp: CdpSocket, signal: AbortSignal, targetId: string): Promise<void> {
  const { targetInfo } = await cdp.send<{ targetInfo: { url?: string; title?: string } }>("Target.getTargetInfo", { targetId }, undefined, 2000);
  if (signal.aborted) throw new Error("page closed");
  if (ownerWall({ url: targetInfo.url ?? "", title: targetInfo.title ?? "" })) throw new Error(OWNER_PRIVATE);
}

export async function taskTabPicture(cdp: CdpSocket, signal: AbortSignal, taskId: string, frame: TakeFrame): Promise<Picture> {
  await refusePrivateTarget(cdp, signal, taskId);
  return { ...await frame(taskId), note: TASK_TAB_PICTURE };
}

export async function activeTabPicture(cdp: CdpSocket, signal: AbortSignal, tabs: { activeId: string; taskId: string; fallbackId: string }, frame: TakeFrame): Promise<Picture> {
  const { activeId, taskId, fallbackId } = tabs;
  const preferred = await pictureTarget(cdp, signal, activeId, taskId);
  try {
    if (preferred !== activeId) await refusePrivateTarget(cdp, signal, preferred);
    const picture = await frame(preferred);
    return preferred === activeId ? picture : { ...picture, note: TASK_TAB_PICTURE };
  } catch (error) {
    const isPrivate = error instanceof Error && error.message === OWNER_PRIVATE;
    if (isPrivate || preferred === taskId || signal.aborted) throw error;
    return taskTabPicture(cdp, signal, fallbackId, frame);
  }
}
