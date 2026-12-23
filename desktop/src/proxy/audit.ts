import type { AxSnap, DomSnap } from "./neutral";

export interface AuditSource {
  agent: string;
  vendor: string;
  adapter: string;
}

export interface AuditOrigin {
  source: AuditSource;
  raw: unknown;
}

interface AuditSnapshot {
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
