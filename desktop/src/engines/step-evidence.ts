import { BROWSER_PICTURE_BYTES } from "../v1/shots";
import type { CdpSend } from "./step-page";

export interface Frame {
  bytes: Buffer;
  viewport?: { width: number; height: number };
}

/**
 * Pictures the attached page. A plain picture is a PNG of the page as Chrome draws it.
 * A visual one is a JPEG of the viewport with its size in CSS pixels, for a card to draw.
 */
export async function readFrame(send: CdpSend, visual: boolean): Promise<Frame> {
  if (!visual) {
    const { data } = await send<{ data: string }>("Page.captureScreenshot", { format: "png" });
    return { bytes: Buffer.from(data, "base64") };
  }
  const metrics = await send<{ cssLayoutViewport: { pageX: number; pageY: number; clientWidth: number; clientHeight: number } }>("Page.getLayoutMetrics");
  const { result } = await send<{ result: { value: number } }>("Runtime.evaluate", { expression: "window.devicePixelRatio", returnByValue: true });
  const ratio = result.value > 0 ? result.value : 1;
  const view = metrics.cssLayoutViewport;
  // Cards show the viewport about 480 CSS pixels wide, so up to 2 device pixels per CSS pixel keeps text sharp on a 2x screen.
  // A picture over the card reader's limit falls back to CSS-pixel size, then to the older quality.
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

/**
 * The role and accessible name of the element a CSS selector such as `:focus` matches in the attached page, from Chrome's accessibility tree.
 * An element with no name and a generic role has nothing to name, so it comes back undefined.
 */
export async function readElement(send: CdpSend, selector: string): Promise<{ role: string; name?: string } | undefined> {
  // A window behind other apps can match no `:focus`, so that selector falls back to the page's focused element.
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
