// Shared by the desktop bridge and the extension. No Node and no DOM.

export const NATIVE_HOST_NAME = "com.bao.desktop";

/** Unpacked extension id. Derived from `key` in extension/manifest.json. The private key is not in the repo. */
export const EXTENSION_ID = "jcjcpblcjaakcmbgljdjkfgmmdfdbnfj";

export interface HelloMessage {
  type: "hello";
  extensionId: string;
  version: string;
  resumed?: boolean;
  /** The extension can open and drive Bao's grouped tabs in the owner's Chrome. */
  agentTabs?: boolean;
}

export function extensionOrigin(id = EXTENSION_ID): string {
  return `chrome-extension://${id}/`;
}
