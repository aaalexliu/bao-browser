// Append-only trail of what `bao mcp-ax` read and did. Each event is one read
// or one act with the agent's payload and the accessibility element it hit.

import type { AxSnap, DomSnap } from "./neutral";

export interface AuditSource {
  agent: string;
  vendor: string;
  adapter: string;
}

/** What the adapter hands the executor with each call. */
export interface AuditOrigin {
  source: AuditSource;
  raw: unknown;
}

interface AuditSnapshot {
  /** sha256 of the PNG. The bytes live in the transcript, not in the trail. */
  screenshot: string;
  url: string;
  dom: DomSnap[];
  ax: AxSnap[];
}

export interface AuditEvent {
  id: string;
  ts: number;
  kind: "read" | "act";
  op: string;
  source: AuditSource;
  raw: unknown;
  before?: AuditSnapshot;
  after?: AuditSnapshot;
  unresolved?: { reason: string };
  sensitive?: boolean | undefined;
  provenance?: { x: number; y: number; space: "viewport" | "image" | "screen" } | undefined;
  /** Set when the act resolved against an OS accessibility element. */
  os?: {
    platform?: "linux" | "macos";
    app: string;
    role: string;
    subrole?: string | undefined;
    name: string;
    title?: string | undefined;
    description?: string | undefined;
    identifier?: string | undefined;
    path: { role: string; name?: string }[];
    value?: string;
    key?: string;
  } | undefined;
}

export class AuditTrail {
  readonly events: AuditEvent[] = [];
  private seq = 0;

  append(partial: Omit<AuditEvent, "id" | "ts">): AuditEvent {
    const ev: AuditEvent = { id: `evt-${this.seq++}`, ts: Date.now(), ...partial };
    this.events.push(ev);
    return ev;
  }
}
