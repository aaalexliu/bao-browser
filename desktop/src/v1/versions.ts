// Drafts sit beside the live workflow file. Replay reads the live file.
// A heal, an edit, or a restore adds a draft. Promote is what replaces the live file.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { targetElementId } from "../../../shared/step-read";
import { locatorValue, targetName, stepHistory, stepTarget, stepTitle, targetRole, validateWorkflow, type Target, type WorkflowStep, type WorkflowV2 } from "./schema";
import { Library } from "./store";

export type VersionRole = "live" | "draft" | "past";
export type VersionSource = "saved" | "heal" | "edit" | "restore";

export interface WorkflowVersion {
  n: number;
  role: VersionRole;
  source: VersionSource;
  createdAt: number;
  document: WorkflowV2;
}

/** The locator this workflow version holds. Recorded, heal, revert, or rollback. */
export interface HeldLocator {
  stepId: string;
  source: string;
  at: number;
  runId?: string;
  score?: number;
  changed: string[];
}

export interface VersionStepChange {
  id: string;
  label: string;
  before: string;
  after: string;
  changed: boolean;
}

export interface VersionSummary {
  n: number;
  role: VersionRole;
  source: VersionSource;
  createdAt: number;
  locator?: HeldLocator;
  /** Every locator row on this snapshot, oldest first. Times are formatted in the viewer's zone. */
  history: HeldLocator[];
  /** One line, such as `Click signed in: testId signed-in → role button "Signed in"`. */
  diff: string;
  steps: VersionStepChange[];
}

function bookPath(library: Library, id: string): string {
  return path.join(library.root, "versions", `${safeId(id)}.json`);
}

function safeId(id: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error("bad workflow id");
  return id;
}

function readBook(library: Library, id: string): WorkflowVersion[] {
  try {
    const parsed = JSON.parse(readFileSync(bookPath(library, id), "utf8")) as unknown;
    return Array.isArray(parsed) ? parsed as WorkflowVersion[] : [];
  } catch {
    return [];
  }
}

function writeBook(library: Library, id: string, versions: WorkflowVersion[]): void {
  mkdirSync(path.join(library.root, "versions"), { recursive: true });
  writeFileSync(bookPath(library, id), JSON.stringify(versions, null, 2));
}

/** A missing or epoch timestamp is not a save. Wall times are milliseconds. */
const WALL_MS = 1_000_000_000_000;

function savedAt(at: number | undefined, now = Date.now()): number {
  if (typeof at === "number" && Number.isFinite(at) && at >= WALL_MS) return at;
  return now;
}

function seed(library: Library, id: string): WorkflowVersion[] {
  const existing = readBook(library, id);
  if (existing.length) return existing;
  const document = library.read(id);
  const row: WorkflowVersion = {
    n: 1,
    role: "live",
    source: "saved",
    createdAt: savedAt(document.updatedAt || document.createdAt),
    document,
  };
  writeBook(library, id, [row]);
  return [row];
}

export function summarize(row: WorkflowVersion, previous?: WorkflowV2): VersionSummary {
  const change = versionChange(previous, row.document);
  const history = workflowHistory(row.document);
  return {
    n: row.n,
    role: row.role,
    source: row.source,
    createdAt: row.createdAt,
    locator: history[history.length - 1],
    history,
    diff: change.line,
    steps: change.steps,
  };
}

function targetWords(target: Target | undefined): string {
  return targetName(target) || locatorValue(target, "text") || target?.hint?.label || "";
}

/** How a step is found, in one phrase. A test id wins, then an id, then the role and its name. */
function targetPhrase(target: Target | undefined): string {
  if (!target) return "no target";
  const testId = locatorValue(target, "testid");
  if (testId) return `testId ${testId}`;
  const id = targetElementId(target);
  if (id) return `id ${id}`;
  const quoted = targetWords(target);
  const role = targetRole(target) || "unknown";
  return quoted ? `role ${role} "${quoted}"` : `role ${role}`;
}

function phrasePair(before: Target | undefined, after: Target | undefined): { before: string; after: string } {
  const left = targetPhrase(before);
  const right = targetPhrase(after);
  if (left !== right) return { before: left, after: right };
  const leftQuote = targetWords(before);
  const rightQuote = targetWords(after);
  if (leftQuote === rightQuote) return { before: left, after: right };
  return {
    before: leftQuote ? `${left} "${leftQuote}"` : left,
    after: rightQuote ? `${right} "${rightQuote}"` : right,
  };
}

function stepLabel(step: WorkflowStep | undefined, fallback: string): string {
  return (step ? stepTitle(step) : undefined) || step?.action || fallback;
}

/** The first changed step is the line. Every step is in `steps` for the before/after list. */
export function versionChange(previous: WorkflowV2 | undefined, next: WorkflowV2): { line: string; steps: VersionStepChange[] } {
  const prior = previous?.steps ?? [];
  const used = new Set<string>();
  const steps: VersionStepChange[] = [];
  for (const step of next.steps) {
    const before = prior.find((item) => item.id === step.id);
    if (before) used.add(before.id);
    const pair = phrasePair(before ? stepTarget(before) : undefined, stepTarget(step));
    const label = stepLabel(step, step.id);
    const changed = Boolean(previous) && (
      !before
      || pair.before !== pair.after
      || stepTitle(before) !== stepTitle(step)
      || before.action !== step.action
    );
    steps.push({
      id: step.id,
      label,
      before: before ? pair.before : previous ? "—" : "",
      after: pair.after,
      changed,
    });
  }
  for (const step of prior) {
    if (used.has(step.id)) continue;
    steps.push({
      id: step.id,
      label: stepLabel(step, step.id),
      before: targetPhrase(stepTarget(step)),
      after: "removed",
      changed: true,
    });
  }
  const changed = steps.filter((step) => step.changed);
  let line: string;
  if (!previous) {
    const first = steps[0];
    line = first ? `${first.label}: ${first.after}` : "Recorded";
  } else if (!changed.length && previous.name !== next.name) {
    line = `Name: ${previous.name} → ${next.name}`;
  } else if (!changed.length) {
    line = "No step changes";
  } else {
    const first = changed[0]!;
    const arrow = first.before && first.before !== "—" ? `${first.before} → ${first.after}` : first.after;
    const extra = changed.length > 1 ? ` · ${changed.length - 1} more` : "";
    line = `${first.label}: ${arrow}${extra}`;
  }
  return { line, steps };
}

/** Every locator row on the step that holds the newest one. */
function workflowHistory(document: WorkflowV2): HeldLocator[] {
  let rows: HeldLocator[] | undefined;
  let tip = -1;
  for (const step of document.steps) {
    const history = stepHistory(step);
    if (!history?.length) continue;
    const last = history[history.length - 1];
    if (!last || last.at < tip) continue;
    tip = last.at;
    rows = history.map((row) => ({
      stepId: step.id,
      source: row.source,
      at: row.at,
      runId: row.runId,
      score: row.score,
      changed: row.changed || [],
    }));
  }
  if (rows?.length) return rows;
  const one = locatorHeld(document);
  return one ? [one] : [];
}

/** The locator version stored on this workflow snapshot. One row, not a second history. */
function locatorHeld(document: WorkflowV2): HeldLocator | undefined {
  let tip: HeldLocator | undefined;
  for (const step of document.steps) {
    const history = stepHistory(step);
    const last = history?.[history.length - 1];
    if (!last) continue;
    if (!tip || last.at >= tip.at) {
      tip = {
        stepId: step.id,
        source: last.source,
        at: last.at,
        runId: last.runId,
        score: last.score,
        changed: last.changed || [],
      };
    }
  }
  if (tip) return tip;
  const step = document.steps.find((item) => stepTarget(item));
  if (!step) return undefined;
  return {
    stepId: step.id,
    source: "recorded",
    at: savedAt(document.updatedAt || document.createdAt),
    score: 100,
    changed: [],
  };
}

export function listVersions(library: Library, id: string): VersionSummary[] {
  const rows = seed(library, id).slice().sort((a, b) => a.n - b.n);
  return rows.map((row, index) => summarize(row, index > 0 ? rows[index - 1]!.document : undefined));
}

export function versionDocument(library: Library, id: string, n: number): WorkflowV2 {
  const row = seed(library, id).find((item) => item.n === n);
  if (!row) throw new Error("no version");
  return row.document;
}

export function draftVersion(library: Library, document: WorkflowV2, source: Exclude<VersionSource, "saved">): WorkflowVersion {
  document = structuredClone(document);
  const errors = validateWorkflow(document);
  if (errors.length) throw new Error(errors.join(", "));
  const versions = seed(library, document.id);
  const row: WorkflowVersion = {
    n: versions.reduce((max, item) => Math.max(max, item.n), 0) + 1,
    role: "draft",
    source,
    createdAt: Date.now(),
    document,
  };
  versions.push(row);
  writeBook(library, document.id, versions);
  return row;
}

/** The live file changes here, and only here. */
export function promoteVersion(library: Library, id: string, n: number): WorkflowVersion {
  const versions = seed(library, id);
  const row = versions.find((item) => item.n === n);
  if (!row) throw new Error("no version");
  library.save({ ...row.document, id, updatedAt: Date.now() });
  const document = library.read(id);
  for (const item of versions) {
    if (item.n === n) {
      item.role = "live";
      item.document = document;
    } else if (item.role === "live") {
      item.role = "past";
    }
  }
  writeBook(library, id, versions);
  return { ...row, role: "live", document };
}

/** A past or live version becomes a new draft. The live file stays. */
export function restoreVersion(library: Library, id: string, n: number): WorkflowVersion {
  const source = versionDocument(library, id, n);
  const document = { ...source, id, updatedAt: Date.now() };
  return draftVersion(library, document, "restore");
}
