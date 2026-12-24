import type { CdpSocket } from "../../cdp/socket";

const STYLE = "position:fixed;bottom:16px;left:16px;right:16px;padding:16px 20px;background:#fff3dd;color:#492800;border:2px solid #e88600;border-radius:12px;font:600 15px/1.5 system-ui;box-shadow:0 4px 20px #0003;z-index:2147483647;pointer-events:none";
const CANCEL = "baoOwnerWaitCancel";

function ownerBannerScript(text: string): string {
  const handle = JSON.stringify(CANCEL);
  return `(() => {
    try { if (window.top !== window) return; } catch { return; }
    const place = () => {
      const root = document.documentElement;
      if (!root) return;
      document.getElementById("bao-owner-wait")?.remove();
      const banner = document.createElement("div");
      banner.id = "bao-owner-wait";
      banner.setAttribute("role", "status");
      banner.textContent = ${JSON.stringify(text)};
      banner.style.cssText = ${JSON.stringify(STYLE)};
      root.append(banner);
    };
    const handle = ${handle};
    const prior = window[handle];
    window[handle] = () => {
      document.removeEventListener("DOMContentLoaded", place);
      try { if (typeof prior === "function") prior(); } catch {}
    };
    // A new document is still loading when Chrome runs this. Placing now loses the node to the parser.
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", place, { once: true });
    else place();
  })()`;
}

function ownerBannerGone(): string {
  const handle = JSON.stringify(CANCEL);
  return `(() => {
    const handle = ${handle};
    const cancel = window[handle];
    window[handle] = undefined;
    try { if (typeof cancel === "function") cancel(); } catch {}
    document.getElementById("bao-owner-wait")?.remove();
  })()`;
}

export async function paintOwnerBanner(cdp: CdpSocket, sessionId: string, text: string | undefined): Promise<void> {
  const expression = text === undefined ? ownerBannerGone() : ownerBannerScript(text);
  await cdp.send("Runtime.evaluate", { expression, returnByValue: true }, sessionId, 2000);
}

export class ReloadBanner {
  private armed: {
    targetId: string;
    source: string;
    cdp: CdpSocket;
    sessionId: string;
    identifier: string;
    ownSocket: boolean;
  } | undefined;

  async arm(targetId: string, text: string, ownSocket: boolean, connect: () => Promise<CdpSocket>): Promise<void> {
    const source = ownerBannerScript(text);
    const armed = this.armed;
    if (armed?.targetId === targetId && armed.source === source && armed.cdp.isOpen) return;
    if (armed?.targetId === targetId && armed.cdp.isOpen) {
      try {
        await armed.cdp.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: armed.identifier }, armed.sessionId, 2000);
        const { identifier } = await armed.cdp.send<{ identifier: string }>("Page.addScriptToEvaluateOnNewDocument", { source }, armed.sessionId, 2000);
        armed.identifier = identifier;
        armed.source = source;
        return;
      } catch {
        await this.disarm();
      }
    } else if (armed) await this.disarm();
    let cdp: CdpSocket | undefined;
    let sessionId: string | undefined;
    try {
      cdp = await connect();
      if (!cdp.isOpen) return;
      ({ sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true }, undefined, 2000));
      await cdp.send("Page.enable", {}, sessionId, 2000);
      const { identifier } = await cdp.send<{ identifier: string }>("Page.addScriptToEvaluateOnNewDocument", { source }, sessionId, 2000);
      this.armed = { targetId, source, cdp, sessionId, identifier, ownSocket };
    } catch (error) {
      if (cdp?.isOpen && sessionId) await cdp.send("Target.detachFromTarget", { sessionId }, undefined, 2000).catch(() => undefined);
      if (ownSocket) cdp?.close();
      throw error;
    }
  }

  async disarm(): Promise<void> {
    const armed = this.armed;
    this.armed = undefined;
    if (!armed) return;
    try {
      if (armed.cdp.isOpen) {
        await paintOwnerBanner(armed.cdp, armed.sessionId, undefined).catch(() => undefined);
        await armed.cdp.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: armed.identifier }, armed.sessionId, 2000).catch(() => undefined);
        await armed.cdp.send("Target.detachFromTarget", { sessionId: armed.sessionId }, undefined, 2000).catch(() => undefined);
      }
    } finally {
      if (armed.ownSocket) armed.cdp.close();
    }
  }
}
