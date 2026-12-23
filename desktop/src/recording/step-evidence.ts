import { BROWSER_PICTURE_BYTES } from "../v1/shots";
import type { CdpSend } from "./step-page";

export interface Frame {
  bytes: Buffer;
  viewport?: { width: number; height: number };
}

export async function readFrame(send: CdpSend, visual: boolean): Promise<Frame> {
  if (!visual) {
    const { data } = await send<{ data: string }>("Page.captureScreenshot", { format: "png" });
    return { bytes: Buffer.from(data, "base64") };
  }
  const metrics = await send<{ cssLayoutViewport: { pageX: number; pageY: number; clientWidth: number; clientHeight: number } }>("Page.getLayoutMetrics");
  const { result } = await send<{ result: { value: number } }>("Runtime.evaluate", { expression: "window.devicePixelRatio", returnByValue: true });
  const ratio = result.value > 0 ? result.value : 1;
  const view = metrics.cssLayoutViewport;
  const tries = [{ scale: Math.min(2, ratio) / ratio, quality: 85 }, { scale: 1 / ratio, quality: 80 }, { scale: 1 / ratio, quality: 65 }];
  let bytes = Buffer.alloc(0);
  for (const shot of tries) {
    const { data } = await send<{ data: string }>("Page.captureScreenshot", { format: "jpeg", quality: shot.quality,
      clip: { x: view.pageX, y: view.pageY, width: view.clientWidth, height: view.clientHeight, scale: shot.scale } });
    bytes = Buffer.from(data, "base64");
    if (bytes.length <= BROWSER_PICTURE_BYTES) break;
  }
  return { bytes, viewport: { width: view.clientWidth, height: view.clientHeight } };
}

export async function readElement(send: CdpSend, selector: string): Promise<{ role: string; name?: string } | undefined> {
  const { result } = await send<{ result: { objectId?: string } }>("Runtime.evaluate", {
    expression: `((selector) => { try { const found = document.querySelector(selector); if (found) return found; } catch {} return selector.trim() === ":focus" ? document.activeElement : null; })(${JSON.stringify(selector)})`,
  });
  if (!result.objectId) return undefined;
  const { nodes } = await send<{ nodes: { ignored?: boolean; role?: { value?: unknown }; name?: { value?: unknown } }[] }>(
    "Accessibility.getPartialAXTree", { objectId: result.objectId, fetchRelatives: false });
  const node = nodes.find((item) => !item.ignored);
  const role = typeof node?.role?.value === "string" ? node.role.value : undefined;
  const name = typeof node?.name?.value === "string" ? node.name.value.trim() : "";
  return role && (name || role !== "generic") ? { role, ...(name ? { name } : {}) } : undefined;
}
