// The popup says whether the extension's native link to the Bao app is open.

export {};

const statusEl = document.getElementById("status");

async function refresh(): Promise<void> {
  const response = await chrome.runtime.sendMessage({ op: "popup-status" });
  const body = response as { linked?: boolean };
  if (statusEl) statusEl.textContent = body.linked ? "Linked to Bao." : "Bao isn't running.";
}

void refresh();
