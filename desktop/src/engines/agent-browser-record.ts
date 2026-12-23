import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { OwnerPage } from "../cdp-live/owner-wait";
import { commandSentence, refIdentity } from "../v1/caption";
import { fileOperands } from "../v1/file-operands";
import { formatClock } from "../v1/time";
import { AGENT_CLOSED_ASK, AGENT_STEP_FAILED, AGENT_WAIT_ENDED } from "../v1/stop-copy";
import { RUN_SCHEMA_ID, stepTitle, type StepCaption } from "../v1/schema";
import { Library, type RunPlan, type StoredRun } from "../v1/store";
import { shotFile, shotFormat, type ShotBox } from "../v1/shots";
import { describeStep, handedBack, landmarkKeys, sessionEnd, type OwnerWaitPage, type StepSummary } from "./agent-browser-describe";
import type { AgentBrowserCommandResult } from "./agent-browser-proxy";
import type { FileFact, FileTransfer } from "./agent-browser-files";
import type { ScrollMove } from "./scroll-measure";
import type { BrowserPick } from "../profiles/browser-pick";
import type { SignInImport } from "../profiles/bao-profile";
import { assignEntries, parseHar, stepWait, stepWhy, writeRunHar, writeStepRecord, type HarEntry, type HarLog, type StepNetworkRecord, type StepPageLog, type StepTarget } from "../recording/step-har";
import { errorText, writePageState, type PageCapture, type PageStateEntry } from "../recording/step-page";

const stepRuns = new WeakMap<RecordedAgentBrowserCommand, AgentBrowserRun>();

export function noteStepOutput(step: RecordedAgentBrowserCommand, tokens: number): void {
  step.outputTokens = tokens;
  stepRuns.get(step)?.save();
}

type Viewport = { width: number; height: number };

export interface StepContext {
  page?: OwnerPage | undefined;
  previousPage?: OwnerPage | undefined;
  owner?: OwnerWaitPage | undefined;
  current?: boolean;
  moved?: string;
  transfer?: FileTransfer | undefined;
  scrolled?: ScrollMove;
  element?: { role: string; name?: string } | undefined;
}

export interface RecordedAgentBrowserCommand {
  id: string;
  label: string;
  caption: StepCaption;
  status: "pending" | "passed" | "failed";
  startedAt: number;
  endedAt?: number;
  reason?: string;
  beforeShot?: string;
  target?: { rect: ShotBox; viewport: Viewport };
  afterShot?: string;
  afterShotError?: string;
  shotNote?: string;
  failedToStart?: true;
  summary?: StepSummary;
  transfer?: FileTransfer;
  scrolled?: ScrollMove;
  why?: string;
  outputTokens?: number;
  native: {
    command: string;
    args: string[];
    results: AgentBrowserCommandResult[];
    isError: boolean;
    error?: string;
    screenshots: { path: string; file: string }[];
  };
}

export interface AgentBrowserTaskOutcome {
  outcome: "passed" | "failed";
  reason: string;
  task?: string;
  prompts?: string[];
  done?: string[];
  files?: FileFact[];
}

export class AgentBrowserRun {
  private readonly run: Omit<StoredRun, "steps"> & {
    steps: RecordedAgentBrowserCommand[];
  } = {
    id: `run-${randomUUID()}`, schema: RUN_SCHEMA_ID, kind: "capture", pageEngine: "agent-browser", workflowId: "agent-browser",
    status: "recording", at: Date.now(), steps: [],
  };
  private readonly shots: string;
  private snapshot: string | undefined;
  private lastSnapshot = "";
  private readonly landmarks = new Map<string, Set<string>>();
  private ownerWaitAt: number | undefined;
  private harParts: HarLog[] = [];
  private network = new Map<string, HarEntry[]>();
  private pages = new Map<string, { before?: PageStateEntry; after?: PageStateEntry }>();
  private targets = new Map<string, Omit<StepTarget, "box">>();
  private archived = new Set<string>();
  private pageLogs = new Map<string, StepPageLog>();

  constructor(private readonly home: string) {
    this.shots = path.join(home, "shots", "runs", this.run.id);
    this.persist();
  }

  get id(): string { return this.run.id; }

  get downloadsDir(): string { return path.join(this.home, "downloads", this.run.id); }

  get steps(): readonly RecordedAgentBrowserCommand[] { return this.run.steps; }

  seenOn(url: string | undefined): ReadonlySet<string> | undefined {
    return url ? this.landmarks.get(pageKey(url)) : undefined;
  }

  get lastPicture(): { stepId: string; phase: "before" | "after" } | undefined {
    for (let i = this.run.steps.length - 1; i >= 0; i--) {
      const step = this.run.steps[i]!;
      if (step.afterShot) return { stepId: step.id, phase: "after" };
      if (step.beforeShot) return { stepId: step.id, phase: "before" };
    }
    return undefined;
  }

  async actionPicture(step: RecordedAgentBrowserCommand, bytes: Buffer, target: NonNullable<RecordedAgentBrowserCommand["target"]>): Promise<void> {
    step.beforeShot = await this.picture(step, bytes, "before");
    step.target = target;
    step.caption = {
      ...step.caption,
      targetBox: { x: target.rect.x, y: target.rect.y, width: target.rect.width, height: target.rect.height, viewport: target.viewport },
    };
    this.persist();
  }

  begin(command: string, args: string[], why?: unknown): RecordedAgentBrowserCommand {
    const spoken = commandSentence(command, args, this.lastSnapshot || latestSnapshot(this.run.steps));
    const caption: StepCaption = { text: spoken.text, ...(spoken.citation ? { citation: spoken.citation } : {}) };
    const storedWhy = stepWhy(why);
    const step: RecordedAgentBrowserCommand = {
      id: `command-${this.run.steps.length + 1}`,
      label: stepTitle({ caption }),
      caption,
      status: "pending", startedAt: Date.now(), native: { command, args: [...args], results: [], isError: false, screenshots: [] },
      ...(storedWhy ? { why: storedWhy } : {}),
    };
    this.run.steps.push(step);
    stepRuns.set(step, this);
    const ref = command === "click" || command === "fill" || command === "type" || command === "upload" || command === "download" ? fileOperands(args).selector : undefined;
    if (ref) this.targets.set(step.id, { ref, ...refIdentity(ref, this.lastSnapshot || latestSnapshot(this.run.steps)) });
    this.persist();
    return step;
  }

  needsArchive(url: string): boolean {
    return !this.archived.has(url);
  }

  async savePage(step: RecordedAgentBrowserCommand, phase: "before" | "after", capture: PageCapture): Promise<void> {
    let entry: PageStateEntry;
    try {
      entry = await writePageState(this.home, this.id, step.id, phase, capture);
    } catch (error) {
      entry = { error: `page state write failed: ${errorText(error)}`, ms: capture.ms };
      this.warn("page state", error);
    }
    if ("state" in capture && "mhtml" in entry && entry.mhtml) this.archived.add(capture.state.url);
    this.pages.set(step.id, { ...this.pages.get(step.id), [phase]: entry });
    await this.saveStep(step);
  }

  async complete(step: RecordedAgentBrowserCommand, results: AgentBrowserCommandResult[], stateDir: string,
    screenshot: () => Promise<Buffer | { bytes: Buffer; viewport?: Viewport; note?: string }>, error?: unknown, privatePage = false,
    context: StepContext = {}): Promise<void> {
    step.endedAt = Date.now();
    step.native.results = results;
    if (context.transfer) step.transfer = context.transfer;
    if (context.scrolled) step.scrolled = context.scrolled;
    const target = this.targets.get(step.id);
    if (target && context.element) this.targets.set(step.id, { ...target, ...context.element });
    const snap = step.native.command === "snapshot"
      ? results.map((result) => snapshotText(result.stdout)).find((text) => text.includes("[ref=")) || results.find((result) => result.stderr.includes("[ref="))?.stderr
      : undefined;
    if (snap) this.lastSnapshot = snap;
    step.native.isError = results.some((result) => result.exitCode !== 0) || error !== undefined;
    step.status = step.native.isError ? "failed" : "passed";
    if (error !== undefined) {
      step.native.error = error instanceof Error ? error.message : String(error);
      step.reason = step.native.error;
    } else if (step.native.isError) {
      step.reason = AGENT_STEP_FAILED;
    } else if (step.native.command === "wait_for_owner" && this.run.envelope?.reason === "session_closed") {
      step.status = "failed";
      step.reason = AGENT_WAIT_ENDED;
    }
    const summary = describeStep({
      command: step.native.command, args: step.native.args, results, error: step.native.error,
      snapshot: this.snapshot, element: context.element, seen: this.seenOn(context.page?.url), page: context.page, previousPage: context.previousPage, owner: context.owner, current: context.current, at: step.endedAt,
      ...(step.scrolled ? { scrolled: step.scrolled } : {}),
    });
    step.summary = context.moved ? { ...summary, parts: [`${context.moved} `, ...summary.parts], text: `${context.moved} ${summary.text}` } : summary;
    if (step.native.command === "open" && !step.native.isError && !results.some(handedBack)) this.landmarks.clear();
    const output = step.native.command === "snapshot" && !step.native.isError ? results.find((result) => result.exitCode === 0)?.stdout : undefined;
    const read = output === undefined ? undefined : snapshotText(output);
    if (read) {
      this.snapshot = read;
      if (context.page?.url) {
        const key = pageKey(context.page.url);
        const seen = this.landmarks.get(key) ?? new Set<string>();
        for (const landmark of landmarkKeys(read)) seen.add(landmark);
        this.landmarks.set(key, seen);
      }
    }
    this.persist();
    await this.saveStep(step);
    if (sessionEnd(results) === "task-tab") return;
    if (step.native.command === "screenshot") {
      for (const result of results.filter((item) => item.exitCode === 0)) {
        const original = screenshotPath(result.stdout);
        if (!original) continue;
        try {
          const bytes = await readFile(path.resolve(stateDir, original));
          const file = await this.picture(step, bytes, "requested");
          step.native.screenshots.push({ path: original, file });
        } catch (error) { this.warn("requested screenshot copy", error); }
      }
    }
    if (privatePage) {
      step.afterShotError = "Owner input is private; no page screenshot or snapshot was taken.";
      this.persist();
      return;
    }
    try {
      const shot = await screenshot();
      const frame = Buffer.isBuffer(shot) ? { bytes: shot } : shot;
      step.afterShot = await this.picture(step, frame.bytes, "after");
      if (frame.note) step.shotNote = frame.note;
    } catch (shotError) {
      step.afterShotError = step.native.command === "close" ? "Session closed; no page remains." : pageShotError(shotError);
      if (step.native.command !== "close") this.warn("page screenshot", shotError);
    }
    this.persist();
  }

  pickBrowser(pick: BrowserPick): void {
    const last = this.run.steps.at(-1);
    const fromStep = last?.status === "pending" ? this.run.steps.length : this.run.steps.length + 1;
    this.run.routes = [...this.run.routes ?? [], { fromStep, browser: pick }];
    this.run.browser = pick;
    this.persist();
  }

  noteProfileChoice(directory: string, reason?: string): void {
    const trimmed = reason?.replace(/\s+/g, " ").trim();
    this.run.profileChoice = { directory, ...(trimmed ? { reason: trimmed.slice(0, 200) } : {}) };
    this.persist();
  }

  noteTask(task: string): void {
    const trimmed = task.trim();
    if (!trimmed || trimmed === this.run.task) return;
    this.run.task = trimmed;
    this.persist();
  }

  notePrompts(prompts: readonly string[]): void {
    this.run.prompts = [...prompts];
    this.persist();
  }

  notePlan(plan: RunPlan): void {
    this.run.plan = plan;
    this.persist();
  }

  signInImported(report: SignInImport): void {
    this.run.signInImports = [...this.run.signInImports ?? [], report];
    this.persist();
  }

  cleanupFailed(error: string): void {
    this.run.cleanupError = error;
    this.persist();
  }

  noteHandoff(startedAt: number, endedAt: number): void {
    const text = "You took control of this tab and handed it back.";
    const step: RecordedAgentBrowserCommand = {
      id: `handoff-${this.run.steps.length + 1}`,
      label: "You took control",
      caption: { text: "You took control" },
      status: "passed",
      startedAt,
      endedAt,
      summary: { parts: ["You took control of this tab and handed it back"], text },
      native: { command: "handoff", args: [], results: [{ stdout: text, stderr: "", exitCode: 0 }], isError: false, screenshots: [] },
    };
    this.run.steps.push(step);
    const trail = Array.isArray(this.run.trail) ? this.run.trail : [];
    this.run.trail = [
      ...trail,
      { kind: "handoff", phase: "start", ts: startedAt, text: `Handoff started ${formatClock(startedAt)}`, stepId: step.id },
      { kind: "handoff", phase: "end", ts: endedAt, text: `Handoff ended ${formatClock(endedAt)}`, stepId: step.id },
    ];
    this.persist();
  }

  ownerWaiting(waiting: boolean): void {
    this.run.status = waiting ? "needs_human" : "recording";
    if (waiting) {
      const last = this.run.steps.at(-1);
      this.ownerWaitAt ??= last?.status === "pending" ? this.run.steps.length - 1 : this.run.steps.length;
      this.run.envelope = { status: "needs_human", run_id: this.run.id, reason: "owner_signin", ask: "Bao is waiting for you to sign in or clear the check in its browser window. The agent will continue here." };
    } else {
      this.ownerWaitAt = undefined;
      delete this.run.envelope;
    }
    this.persist();
  }

  async finish(result?: "session_closed" | AgentBrowserTaskOutcome): Promise<void> {
    if (this.run.status !== "recording" && this.run.status !== "needs_human"
      && (typeof result !== "object" || this.run.envelope)) return;
    const changed = result === "session_closed" || this.run.status === "needs_human" ? this.cutOffOwnerWait() : undefined;
    if (result === "session_closed" || this.run.status === "needs_human") {
      this.run.envelope = { status: "failed", run_id: this.run.id, reason: "session_closed", ask: AGENT_CLOSED_ASK };
      this.run.status = "failed";
    } else if (result) {
      this.run.status = result.outcome;
      this.run.envelope = { status: result.outcome, run_id: this.run.id, reason: result.reason };
      const task = result.task?.trim();
      if (task) this.run.task = task;
      if (result.prompts?.length) this.run.prompts = result.prompts;
      if (result.done?.length) this.run.done = result.done;
      if (result.files?.length) this.run.files = result.files;
    } else this.run.status = this.run.steps.some((step) => step.status === "failed") ? "failed"
      : this.run.steps.some((step) => step.status === "pending") ? "paused" : "passed";
    this.persist();
    if (changed) await this.saveStep(changed);
  }

  agentOpenPending(): boolean {
    const last = this.run.steps.at(-1);
    return last?.status === "pending" && last.native.command === "open";
  }

  private cutOffOwnerWait(): RecordedAgentBrowserCommand | undefined {
    if (this.ownerWaitAt === undefined) return;
    for (let i = this.run.steps.length - 1; i >= this.ownerWaitAt; i--) {
      const step = this.run.steps[i]!;
      if (step.native.command !== "wait_for_owner") continue;
      if (step.status === "failed") return;
      step.status = "failed";
      step.reason = AGENT_WAIT_ENDED;
      return step;
    }
    return;
  }

  private async picture(step: RecordedAgentBrowserCommand, bytes: Buffer, which: "requested" | "before" | "after"): Promise<string> {
    const format = shotFormat(bytes);
    if (!format) throw new Error("not a page screenshot");
    const file = which === "requested" ? `${step.id}-requested.${format}` : shotFile(step.id, which, format);
    await mkdir(this.shots, { recursive: true });
    await writeFile(path.join(this.shots, file), bytes);
    return file;
  }

  save(): void { this.persist(); }

  private persist(): void {
    try {
      new Library(this.home).saveRun({
        ...this.run,
        steps: this.run.steps.map((step) => ({
          ...step,
          native: {
            ...step.native,
            results: step.native.command === "ax"
              ? step.native.results.map((result) => ({ ...result, stdout: "", stderr: "" }))
              : step.native.results,
          },
        })),
      });
    }
    catch (error) { this.warn("run write", error); }
  }

  async adoptHar(file: string): Promise<void> {
    let stage = "read";
    try {
      const raw = await readFile(file);
      stage = "parse";
      this.harParts.push(parseHar(raw));
      this.network = assignEntries(this.harParts.flatMap((part) => part.log.entries), this.run.steps.map((step) => ({ id: step.id, startedAt: step.startedAt })));
      stage = "write";
      await writeRunHar(this.home, this.id, this.harParts);
      for (const step of this.run.steps) if (step.endedAt) await this.saveStep(step);
    } catch (error) {
      this.warn(`step record HAR ${stage}`, error);
    }
  }

  notePageLog(step: RecordedAgentBrowserCommand, log: StepPageLog): void {
    this.pageLogs.set(step.id, log);
  }

  private async saveStep(step: RecordedAgentBrowserCommand): Promise<void> {
    try {
      await writeStepRecord(this.home, this.id, stepNetworkRecord(step, this.network.get(step.id) ?? [], this.pageLogs.get(step.id), this.targets.get(step.id), this.pages.get(step.id)));
    } catch (error) {
      this.warn("step record", error);
    }
  }

  private warn(operation: string, error: unknown): void {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    const cause = typeof code === "string" ? code : error instanceof Error ? error.name : typeof error;
    process.stderr.write(`Bao recording unavailable: ${operation} (${cause}). Command forwarding continues.\n`);
  }
}

function stepNetworkRecord(step: RecordedAgentBrowserCommand, entries: HarEntry[], log: StepPageLog | undefined, target: Omit<StepTarget, "box"> | undefined,
  page: StepNetworkRecord["page"]): StepNetworkRecord {
  const box = step.target?.rect;
  const error = step.native.error ?? failedOutput(step);
  return {
    schema: "bao.step-record/v1",
    id: step.id,
    command: step.native.command,
    args: step.native.args,
    ...(step.why ? { why: step.why } : {}),
    status: step.status,
    ...(error ? { error } : {}),
    startedAt: new Date(step.startedAt).toISOString(),
    ...(step.endedAt ? { endedAt: new Date(step.endedAt).toISOString() } : {}),
    waits: step.endedAt ? [stepWait(step.native.command, step.startedAt, step.endedAt)] : [],
    network: { entries },
    ...log,
    ...(target ? { target: { ...target, ...(box ? { box: { x: box.x, y: box.y, width: box.width, height: box.height } } : {}) } } : {}),
    ...(page ? { page } : {}),
  };
}

function failedOutput(step: RecordedAgentBrowserCommand): string | undefined {
  if (step.status !== "failed") return undefined;
  const result = step.native.results.find((item) => item.exitCode !== 0);
  const text = (result?.stderr || result?.stdout || "").replace(/\s+/g, " ").trim();
  return text || step.reason;
}

function pageShotError(error: unknown): string {
  const detail = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim();
  if (!detail) return "Page screenshot unavailable.";
  return `Page screenshot unavailable: ${detail.endsWith(".") ? detail : `${detail}.`}`;
}

function pageKey(url: string): string {
  return url.replace(/#.*$/, "");
}

function latestSnapshot(steps: RecordedAgentBrowserCommand[]): string | undefined {
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i]!;
    if (step.native.command !== "snapshot") continue;
    const text = step.native.results.map((result) => result.exitCode === 0 ? snapshotText(result.stdout) : "").find((item) => item.includes("[ref="));
    if (text) return text;
  }
  return undefined;
}

function snapshotText(stdout: string): string {
  try {
    const parsed = JSON.parse(stdout) as { data?: { snapshot?: unknown } } | null;
    if (typeof parsed?.data?.snapshot === "string") return parsed.data.snapshot;
  } catch {}
  return stdout;
}

function screenshotPath(stdout: string): string | undefined {
  try {
    const parsed = JSON.parse(stdout) as { data?: { path?: unknown } };
    if (typeof parsed.data?.path === "string") return parsed.data.path;
  } catch {}
  return /Screenshot saved to (.+)(?:\r?\n|$)/.exec(stdout)?.[1]?.replace(/\r$/, "");
}
