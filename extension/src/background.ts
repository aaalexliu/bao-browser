// Manifest V3 service worker. An open native port keeps it alive.
// The desktop relay drives Bao's own tabs through it for a CDP client: Running Chrome through the extension.

import { performRelay, releaseAll, startAgentTabs } from "./agent-tabs";

const HOST = "com.bao.desktop";

export {};

let port: chrome.runtime.Port | null = null;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function post(message: unknown): void {
  try {
    port?.postMessage(message);
  } catch {
    /* the host is gone; the desktop sees the drop */
  }
}

function connect(resumed: boolean): void {
  if (port) return;
  try {
    port = chrome.runtime.connectNative(HOST);
  } catch (err) {
    void chrome.storage.local.set({ baoLinkError: err instanceof Error ? err.message : String(err) });
    return;
  }
  port.onMessage.addListener((message) => {
    const body = message as { type?: string; id?: string };
    // Relay calls drive Bao's own tabs for a CDP client. They are not stored: a lost call fails with its client.
    if (body?.type === "relay" && body.id) {
      const id = body.id;
      performRelay(body as Record<string, unknown>).then(
        (value) => post({ type: "result", id, ok: true, value }),
        (err: unknown) => post({ type: "result", id, ok: false, error: err instanceof Error ? err.message : String(err) }),
      );
    }
  });
  port.onDisconnect.addListener(() => {
    const message = chrome.runtime.lastError?.message || "";
    void chrome.storage.local.set({ baoLinkError: message });
    port = null;
    void releaseAll();
  });
  post({ type: "hello", extensionId: chrome.runtime.id, version: chrome.runtime.getManifest().version, resumed, agentTabs: true });
}

let booting = false;

async function boot(resumed: boolean): Promise<void> {
  if (booting || port) return;
  booting = true;
  try {
    await agentTabs;
    for (let attempt = 0; attempt < 25 && !port; attempt++) {
      connect(resumed);
      await delay(200);
      if (port) break;
    }
  } finally {
    booting = false;
  }
}

const agentTabs = startAgentTabs((event) => post({ type: "relay-event", ...event }));

chrome.runtime.onInstalled.addListener(() => { void boot(false); });
chrome.runtime.onStartup.addListener(() => { void boot(true); });
chrome.alarms.create("bao-link", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(() => { if (!port) void boot(true); });

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const body = message as { op?: string };
  if (body?.op === "popup-status") {
    sendResponse({ ok: true, linked: !!port, error: "", extensionId: chrome.runtime.id });
  }
  return;
});

void boot(false);
