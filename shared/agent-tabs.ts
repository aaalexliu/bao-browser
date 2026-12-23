export type RelayEvent =
  | { kind: "cdp"; tabId: number; sessionId?: string; method: string; params?: unknown }
  | { kind: "opened"; tabId: number; openerTabId: number; targetId: string; url: string; title: string }
  | { kind: "info"; tabId: number; url: string; title: string }
  | { kind: "removed"; tabId: number }
  | { kind: "detached"; tabId: number; reason: string };
