import type { PageStateEntry } from "./step-page";

export const STEP_RECORD_SCHEMA = "bao.step-record/v1";

export interface HarLog {
  log: {
    version: string;
    creator: { name: string; version: string };
    entries: HarEntry[];
    [key: string]: unknown;
  };
}

export interface HarEntry {
  startedDateTime?: string;
  [key: string]: unknown;
}

export interface StepWait {
  for: string;
  ms: number;
}

export interface StepTarget {
  ref: string;
  role?: string;
  name?: string;
  box?: { x: number; y: number; width: number; height: number };
}

export interface StepNetworkRecord {
  schema: typeof STEP_RECORD_SCHEMA;
  id: string;
  command: string;
  args: string[];
  why?: string;
  status: "pending" | "passed" | "failed";
  error?: string;
  startedAt: string;
  endedAt?: string;
  waits: StepWait[];
  network: { entries: HarEntry[] };
  target?: StepTarget;
  page?: { before?: PageStateEntry; after?: PageStateEntry };
  console?: unknown;
  errors?: unknown;
}

export interface StepPageLog {
  console: unknown;
  errors: unknown;
}

export function stepWait(command: string, startedAt: number, endedAt: number): StepWait {
  const ms = Math.max(0, endedAt - startedAt);
  if (command === "wait_for_owner") return { for: "owner", ms };
  return { for: command, ms };
}

export function assignEntries<T extends { startedDateTime?: string }>(
  entries: readonly T[],
  steps: readonly { id: string; startedAt: number }[],
): Map<string, T[]> {
  const sorted = [...steps].sort((a, b) => a.startedAt - b.startedAt);
  const out = new Map<string, T[]>(sorted.map((step) => [step.id, []]));
  if (!sorted.length) return out;
  for (const entry of entries) {
    const time = Date.parse(entry.startedDateTime ?? "");
    if (Number.isNaN(time)) continue;
    let chosen = sorted[0]!;
    for (const step of sorted) {
      if (step.startedAt <= time) chosen = step;
      else break;
    }
    out.get(chosen.id)!.push(entry);
  }
  return out;
}

export function mergeHar(parts: readonly HarLog[]): HarLog {
  const first = parts[0];
  if (!first) throw new Error("no HAR to merge");
  return { log: { ...first.log, entries: parts.flatMap((part) => part.log.entries ?? []) } };
}

export function parseHar(raw: Buffer): HarLog {
  const parsed = JSON.parse(raw.toString("utf8")) as HarLog;
  if (!parsed?.log || !Array.isArray(parsed.log.entries)) throw new Error("HAR has no log.entries");
  for (const entry of parsed.log.entries) {
    if (typeof entry?._resourceType === "string") entry._resourceType = entry._resourceType.toLowerCase();
  }
  return parsed;
}
