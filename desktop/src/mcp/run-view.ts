import { findNodeAtLocation, parseTree } from "jsonc-parser";
import { STRIPPED_SECRET } from "../../../shared/saved-secrets";
import { readLibraryFile, readLibraryPrefix } from "../v1/library-read";
import { stepTitle } from "../v1/schema";
import type { WorkflowV2 } from "../v1/schema";
import { BROWSER_PICTURE_BYTES, shotFile, shotFormat } from "../v1/shots";
import { Library, secretInputNames, type StoredRun } from "../v1/store";
import type { RecordedAgentBrowserCommand } from "../engines/agent-browser-record";
import { personParts, type SummaryPart } from "../engines/agent-browser-describe";
import { finishCard, latestPicture, stepCard, type BrowserToolCard, type CardPicture } from "./tool-card";

export const VIEW_RECORD_BYTES = 2 * 1024 * 1024;
export const VIEW_PICTURE_BYTES = 512 * 1024;
export { BROWSER_PICTURE_BYTES };
const PAGE_SIZE = 5;
const STEP_PAGE_SIZE = 20;
const bounded = { maxBytes: VIEW_RECORD_BYTES };

export const VIEWER_ID_PATTERN = "^(?![\\s\\S]*\\.\\.)(?!\\.$)[^/\\\\\\u0000]{1,128}$";
const idPattern = new RegExp(VIEWER_ID_PATTERN);

function isViewerId(value: unknown): value is string {
  return typeof value === "string" && value.length <= 128 && idPattern.test(value);
}

export function viewerId(value: unknown): string {
  if (!isViewerId(value)) throw new Error("Invalid viewer id");
  return value;
}

function offset(value: unknown): number {
  if (value === undefined) return 0;
  if (!Number.isSafeInteger(value) || typeof value !== "number" || value < 0 || value > 1_000_000) throw new Error("Invalid viewer page");
  return value;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function text(value: unknown, limit = 500): string | undefined {
  return typeof value === "string" ? value.slice(0, limit) : undefined;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function order(value: unknown): "oldest" | "newest" {
  if (value === undefined || value === "oldest") return "oldest";
  if (value === "newest") return "newest";
  throw new Error("Invalid step order");
}

/** The picture a step list shows for a step: the one its card shows, so a click or a fill keeps its boxed before picture, else the page after it. */
function stepPicture(step: Record<string, unknown>): { stepId: string; phase: "before" | "after"; target?: RecordedAgentBrowserCommand["target"] } | null {
  if (!isViewerId(step.id)) return null;
  const command = record(step.native).command;
  const target = step.target as RecordedAgentBrowserCommand["target"] | undefined;
  if ((command === "click" || command === "fill") && step.status !== "failed" && step.beforeShot && target) return { stepId: step.id, phase: "before", target };
  if (step.afterShot) return { stepId: step.id, phase: "after" };
  if (step.beforeShot) return { stepId: step.id, phase: "before" };
  return null;
}

function workflowFor(library: Library, run: StoredRun): WorkflowV2 | undefined {
  if (run.kind === "capture") return undefined;
  try { return library.readWorkflowSnapshot(viewerId(run.workflowId), bounded).workflow; }
  catch { return undefined; }
}

function summary(run: StoredRun, workflow?: WorkflowV2) {
  return {
    id: viewerId(run.id), workflowId: text(run.workflowId, 128),
    name: text(run.task?.trim(), 120) || text(run.done?.join("; "), 120) || text(workflow?.name, 120) || (run.kind === "capture" ? "Browser task" : "Workflow unavailable"),
    status: text(run.envelope?.status || run.status, 60),
    at: Number.isFinite(run.at) ? run.at : null, kind: run.kind === "capture" ? "capture" : "replay",
    stepCount: run.steps.length, modelCalls: count(run.modelCalls), healCount: run.heals.length,
  };
}

export function listRunViews(library: Library, args: Record<string, unknown>) {
  const page = offset(args.offset);
  const { runs, nextOffset, skipped } = library.readRunPage(page, PAGE_SIZE, bounded);
  return { view: "history", runs: runs.map((run) => summary(run, workflowFor(library, run))), offset: page, nextOffset, skipped, order: "recently updated" };
}

function readViewerRun(library: Library, runId: string): StoredRun {
  const header = parseTree(readLibraryPrefix(library.root, ["runs", `${runId}.json`], 4096).toString("utf8"));
  const capture = header !== undefined && findNodeAtLocation(header, ["kind"])?.value === "capture";
  return library.readRun(runId, capture ? { maxBytes: Number.MAX_SAFE_INTEGER } : bounded);
}

export function inspectRunView(library: Library, args: Record<string, unknown>) {
  const run = readViewerRun(library, viewerId(args.run_id));
  return runView(run, workflowFor(library, run), args, text);
}

export function inspectMcpRunView(library: Library, args: Record<string, unknown>) {
  const run = readViewerRun(library, viewerId(args.run_id));
  const workflow = workflowFor(library, run);
  const names = run.secretInputNames ?? (workflow ? secretInputNames(workflow) : []);
  const secrets = new Set(names.map((name) => run.inputs?.[name]).filter((value): value is string => typeof value === "string" && value.length > 0));
  return runView(run, workflow, args, (value) => text(typeof value === "string" && secrets.has(value) ? STRIPPED_SECRET : value));
}

function runView(
  run: StoredRun,
  workflow: WorkflowV2 | undefined,
  args: Record<string, unknown>,
  readBackText: (value: unknown) => string | undefined,
) {
  const stepOffset = offset(args.step_offset);
  const stepOrder = order(args.step_order);
  const workflowOffset = offset(args.workflow_offset);
  const recording = run.kind === "capture" && (run.envelope?.status || run.status) === "recording";
  const failure = record(recording ? undefined : run.failure);
  const stopped = recording ? undefined : run.steps.map(record).find((step) => ["paused", "failed", "timeout", "timed-out"].includes(String(step.status)));
  const results = (run.receipts || []).map(record);
  const stepView = (item: unknown, index: number) => {
    const step = record(item);
    const definition = workflow?.steps.find((candidate) => candidate.id === step.id);
    const native = record(step.native);
    const stepSummary = record(step.summary);
    const ended = typeof step.endedAt === "number" ? step.endedAt : step.startedAt;
    const readBacks = results.filter((result) => result.stepId === step.id).map((receipt) =>
      `Read back ${text(receipt.source, 60) || "value"}: expected ${readBackText(receipt.expected) || ""}, saw ${readBackText(receipt.actual) || ""}. ${receipt.pass ? "matches" : "does not match"}.`);
    return {
      id: text(step.id, 128), index: index + 1,
      label: text(definition ? stepTitle(definition) : undefined, 160) || text(record(step.caption).text, 160) || text(step.label, 160) || (run.kind === "capture" ? text(native.command, 40) || "Captured command" : text(step.id, 128)),
      action: text(definition?.action, 40), status: text(step.status, 60) || "unknown",
      reason: text(step.reason),
      result: readBacks.length ? readBacks.join("\n") : readBackText(step.readBack),
      durationMs: typeof step.startedAt === "number" && typeof step.endedAt === "number" ? Math.max(0, step.endedAt - step.startedAt) : null,
      picturesAllowed: isViewerId(step.id),
      command: text(native.command, 40),
      /** The step's sentence, the same words its card leads with, when the step recorded one. */
      parts: Array.isArray(stepSummary.parts) && stepSummary.parts.length ? personParts(stepSummary.parts as SummaryPart[]) : null,
      /** When the step ended, in ms after the run started. */
      atMs: typeof ended === "number" && Number.isFinite(run.at) ? Math.max(0, ended - run.at) : null,
      url: text(record(stepSummary.page).url, 2000),
      picture: stepPicture(step),
    };
  };
  const total = run.steps.length;
  const pageIndexes = stepOrder === "newest"
    ? Array.from({ length: Math.max(0, Math.min(STEP_PAGE_SIZE, total - stepOffset)) }, (_, i) => total - 1 - stepOffset - i)
    : Array.from({ length: Math.max(0, Math.min(STEP_PAGE_SIZE, total - stepOffset)) }, (_, i) => stepOffset + i);
  const steps = pageIndexes.map((index) => stepView(run.steps[index], index));
  // A command still running has no sentence or picture yet, so a live card shows the newest step that ended.
  let lastAt = run.steps.length - 1;
  while (lastAt >= 0 && run.kind === "capture" && record(run.steps[lastAt]).status === "pending") lastAt--;
  const last = lastAt < 0 ? undefined : run.steps[lastAt];
  const lastView = last === undefined ? undefined : stepView(last, lastAt);
  const summaryOf = record(record(last).summary);
  const parts = summaryOf.parts;
  const picture = latestPicture(run.steps.map(record) as Partial<RecordedAgentBrowserCommand>[], lastAt + 1);
  const latest = lastView && {
    index: lastView.index, status: lastView.status,
    parts: Array.isArray(parts) && parts.length ? parts as SummaryPart[] : [lastView.label || "Step"],
    /** The newest page picture at or before this step. The app reads it again only when this changes. */
    picture: picture?.kind === "captured" && isViewerId(picture.stepId) ? { stepId: picture.stepId, phase: picture.phase } : null,
  };
  const waiting = run.kind === "capture" && run.status === "needs_human";
  const ownerAsk = summaryOf.owner && Array.isArray(parts) && parts.length ? parts as SummaryPart[] : undefined;
  const envelopeAsk = text(run.envelope?.ask);
  return {
    view: "receipt", run: summary(run, workflow),
    /** True while a browser session still records into this run. The app reads the run again until it ends. */
    live: run.kind === "capture" && ["recording", "needs_human"].includes(run.status),
    latest: latest ?? null,
    /** While the owner has the turn, what Bao asks of him: the card's main line. */
    ask: waiting ? ownerAsk ?? (envelopeAsk ? [envelopeAsk] : null) : null,
    /** The outcome, done list, step counts and duration, the same summary the finish_task card shows. */
    finish: finishCard(run).finish!,
    reason: recording ? undefined : text(run.envelope?.reason) || text(failure.reason) || text(stopped?.reason),
    handoff: !recording && run.envelope ? { status: text(run.envelope.status, 60), ask: text(run.envelope.ask), reason: text(run.envelope.reason), deadline: text(run.envelope.deadline, 80) } : null,
    steps, stepOffset, nextStepOffset: stepOffset + STEP_PAGE_SIZE < run.steps.length ? stepOffset + STEP_PAGE_SIZE : null,
    workflow: workflow ? {
      id: viewerId(workflow.id), name: text(workflow.name, 120), stepCount: workflow.steps.length,
      steps: workflow.steps.slice(workflowOffset, workflowOffset + STEP_PAGE_SIZE).map((step, index) => ({
        index: workflowOffset + index + 1, action: text(step.action, 40),
        label: text(stepTitle(step), 160),
      })),
      offset: workflowOffset, nextOffset: workflowOffset + STEP_PAGE_SIZE < workflow.steps.length ? workflowOffset + STEP_PAGE_SIZE : null,
    } : null,
  };
}

function readPicture(library: Library, runId: string, name: string, maxBytes: number) {
  try {
    const bytes = readLibraryFile(library.root, ["shots", "runs", runId, name], maxBytes);
    const format = shotFormat(bytes);
    if (format) return { mimeType: format === "png" ? "image/png" : "image/jpeg", data: bytes.toString("base64") };
  } catch {}
  return undefined;
}

/** CSS pixels a step list row gives its picture, times two for a Retina display. */
export const THUMBNAIL_WIDTH = 192;

/** Small JPEGs of the pictures a step list shows, for at most one page of steps. A step with no readable picture has none. */
export async function openStepThumbnails(library: Library, args: Record<string, unknown>) {
  const runId = viewerId(args.run_id);
  if (!Array.isArray(args.step_ids) || args.step_ids.length > STEP_PAGE_SIZE) throw new Error("Invalid step ids");
  const ids = args.step_ids.map(viewerId);
  const run = readViewerRun(library, runId);
  const steps = new Map(run.steps.map(record).map((step) => [step.id, step]));
  const { default: sharp } = await import("sharp");
  const thumbnails: { stepId: string; mimeType: string; data: string }[] = [];
  for (const id of ids) {
    const step = steps.get(id);
    const picture = step && stepPicture(step);
    if (!picture) continue;
    for (const format of ["jpg", "png"] as const) {
      let bytes: Buffer;
      try { bytes = readLibraryFile(library.root, ["shots", "runs", runId, shotFile(picture.stepId, picture.phase, format)], BROWSER_PICTURE_BYTES); }
      catch { continue; }
      try {
        const small = await sharp(bytes, { limitInputPixels: 40_000_000 }).resize({ width: THUMBNAIL_WIDTH, withoutEnlargement: true }).jpeg({ quality: 70 }).toBuffer();
        thumbnails.push({ stepId: id, mimeType: "image/jpeg", data: small.toString("base64") });
      } catch {}
      break;
    }
  }
  return { runId, thumbnails };
}

export function openBrowserPicture(library: Library, args: Record<string, unknown>) {
  const runId = viewerId(args.run_id);
  const stepId = viewerId(args.step_id);
  const phase = args.phase;
  if (phase !== "before" && phase !== "after") throw new Error("Invalid picture phase");
  for (const format of ["jpg", "png"] as const) {
    const picture = readPicture(library, runId, shotFile(stepId, phase, format), BROWSER_PICTURE_BYTES);
    if (picture) return { runId, stepId, pictures: [{ phase, ...picture }] };
  }
  return { runId, stepId, pictures: [] };
}

function cardPicture(library: Library, runId: string, stepId: string | null, picture: CardPicture | undefined) {
  if (picture?.kind !== "captured") return undefined;
  const id = picture.stepId ?? stepId;
  if (!isViewerId(id)) return undefined;
  for (const format of ["jpg", "png"] as const) {
    const data = readPicture(library, runId, shotFile(id, picture.phase, format), BROWSER_PICTURE_BYTES);
    if (data) return data;
  }
  return undefined;
}

export function finishCardFor(library: Library, runId: string): BrowserToolCard {
  return finishCard(readViewerRun(library, viewerId(runId)));
}

/** A browser card and its pictures, read from the stored run. The app calls this when the host forwards only the text result. */
export function openBrowserCard(library: Library, args: Record<string, unknown>): { card: BrowserToolCard; pictures: { main?: { mimeType: string; data: string }; lastSeen?: { mimeType: string; data: string } } } {
  const runId = viewerId(args.run_id);
  const run = readViewerRun(library, runId);
  if (args.step_id === undefined) return { card: finishCard(run), pictures: {} };
  const stepId = viewerId(args.step_id);
  const steps = run.steps.map(record) as Partial<RecordedAgentBrowserCommand>[];
  const step = steps.find((item) => item.id === stepId);
  if (!step?.native) throw new Error("Step not found in this run");
  const recorded = step as RecordedAgentBrowserCommand;
  const card = stepCard(runId, recorded, { command: recorded.native.command, results: recorded.native.results, error: recorded.native.error, steps });
  const main = cardPicture(library, runId, card.stepId, card.picture);
  const lastSeen = cardPicture(library, runId, card.stepId, card.lastSeen);
  return { card, pictures: { ...(main ? { main } : {}), ...(lastSeen ? { lastSeen } : {}) } };
}

export function openStepPictures(library: Library, args: Record<string, unknown>) {
  const runId = viewerId(args.run_id);
  const stepId = viewerId(args.step_id);
  const run = readViewerRun(library, runId);
  const recorded = run.steps.map(record).find((item) => item.id === stepId);
  if (!recorded) throw new Error("Step not found in this run");
  const pictures: { phase: string; mimeType: string; data: string }[] = [];
  for (const phase of ["before", "after"] as const) {
    const names = [recorded[`${phase}Shot`], shotFile(stepId, phase, "png"), shotFile(stepId, phase, "jpg")];
    for (const name of names) {
      if (typeof name !== "string") continue;
      const picture = readPicture(library, runId, name, run.kind === "capture" ? BROWSER_PICTURE_BYTES : VIEW_PICTURE_BYTES);
      if (picture) { pictures.push({ phase, ...picture }); break; }
    }
  }
  return { runId, stepId, pictures };
}
