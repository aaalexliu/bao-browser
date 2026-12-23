export const NATIVE_HOST_NAME = "com.bao.desktop";

export const EXTENSION_ID = "jcjcpblcjaakcmbgljdjkfgmmdfdbnfj";

export interface HelloMessage {
  type: "hello";
  extensionId: string;
  version: string;
  resumed?: boolean;
  agentTabs?: boolean;
}

export function extensionOrigin(id = EXTENSION_ID): string {
  return `chrome-extension://${id}/`;
}
