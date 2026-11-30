import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { OwnerPage } from "../cdp-live/owner-wait";
import type { CdpSocket } from "../cdp-live/socket";
import { commandSentence, refIdentity } from "../v1/caption";
import { fileOperands } from "../v1/file-operands";
import { formatClock } from "../v1/time";
import { AGENT_CLOSED_ASK, AGENT_STEP_FAILED, AGENT_WAIT_ENDED } from "../v1/stop-copy";
import { RUN_SCHEMA_ID, stepTitle, type StepCaption } from "../v1/schema";
import { Library, type RunPlan, type StoredRun } from "../v1/store";
import { shotFile, shotFormat, type ShotBox } from "../v1/shots";
import { handedBack } from "../../../shared/takeover-overlay";
import { describeStep, landmarkKeys, ownerReply, TASK_TAB_CLOSED, type OwnerWaitPage, type StepSummary } from "./agent-browser-describe";
import type { AgentBrowserCommandResult } from "./agent-browser-proxy";
import type { FileFact, FileTransfer } from "./agent-browser-files";
import type { ScrollMove } from "./scroll-measure";
import type { BrowserPick } from "./browser-pick";
import type { SignInImport } from "./bao-profile";
import { startCdpVideo, type CdpVideo } from "./cdp-video";
import { HOST_STOP_VIDEO_UNAVAILABLE } from "./video-handoff";
import { assignEntries, parseHar, stepWait, stepWhy, writeRunHar, writeStepRecord, type HarEntry, type HarLog, type StepNetworkRecord, type StepPageLog, type StepTarget } from "./step-har";
import { errorText, writePageState, type PageCapture, type PageStateEntry } from "./step-page";

const hostStopRuns = new Set<AgentBrowserRun>();
/** The run each agent step belongs to, so the MCP server can note what it returned for a step after the proxy recorded it. */
const stepRuns = new WeakMap<RecordedAgentBrowserCommand, AgentBrowserRun>();

/** Stores how many tokens of text Bao returned to the agent for this step, and saves its run. */
export function noteStepOutput(step: RecordedAgentBrowserCommand, tokens: number): void {
  step.outputTokens = tokens;
  stepRuns.get(step)?.save();
}

/** A host stop is exiting. Keep a finished tab video, or leave an in-progress encode to attach after exit. */
export function abandonVideoOnHostStop(): void {
  for (const run of [...hostStopRuns]) run.abandonOnHostStop();
}

type Viewport = { width: number; height: number };

/** What the proxy learned around a command: Chrome's page metadata. */
export interface StepContext {
  page?: OwnerPage;
  /** Chrome's page just before the command ran. */
  previousPage?: OwnerPage;
  owner?: OwnerWaitPage;
  current?: boolean;
  /** The line that says Bao moved the session to the owner's running Chrome during this step. */
  moved?: string;
  /** The files an upload or download moved, and how. */
  transfer?: FileTransfer;
  /** How far a scroll moved the page or element, as Bao measured it. */
  scrolled?: ScrollMove;
  /** The role and accessible name of the element a click or fill selector matched, read before the command ran. */
  element?: { role: string; name?: string };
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
  /** Why the kept picture is not of the active tab, when Bao fell back to its task tab. */
  shotNote?: string;
  /** The session failed to start, so this step has no separate page picture. */
  failedToStart?: true;
  /** The plain sentence for this step, with the element's own text cited. */
  summary?: StepSummary;
  /** The files an upload or download moved: full paths, sizes, SHA-256, and how Bao moved them. */
  transfer?: FileTransfer;
  /** How far a scroll moved the page or element, as Bao measured it. */
  scrolled?: ScrollMove;
  /** The agent's optional sentence on why this step, at most 500 characters. */
  why?: string;
  /** Tokens of the text Bao returned to the agent for this step, as docs/bao.md#tool-output-tokens counts them. */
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
  /** The user's own messages for the task, word for word, as the agent passed them. They replace any earlier list. */
  prompts?: string[];
  /** What the task did, one short item each, as listed by the agent. */
  done?: string[];
  /** Each file the task made, as the agent listed it, with what Bao read from disk. */
  files?: FileFact[];
}

export class AgentBrowserRun {
  private readonly run: Omit<StoredRun, "steps"> & {
    steps: RecordedAgentBrowserCommand[];
  } = {
    id: `run-${randomUUID()}`, schema: RUN_SCHEMA_ID, kind: "capture", pageEngine: "agent-browser", workflowId: "agent-browser",
    status: "recording", at: Date.now(), steps: [], heals: [],
  };
  private readonly shots: string;
  private snapshot: string | undefined;
  private lastSnapshot = "";
  private readonly landmarks = new Map<string, Set<string>>();
  /** Index of the step current when this owner wait began. Earlier waits stay as they finished. */
  private ownerWaitAt: number | undefined;
  private video: { kind: "unavailable" } | {
    kind: "recording"; capture: CdpVideo; cdp: CdpSocket; targetId: string; sessionId: string; startedAt: number;
  } | {
    kind: "encoding"; capture: CdpVideo; startedAt: number;
  } | undefined;
  private encoding: { capture: CdpVideo; startedAt: number } | undefined;
  private videoAbandoned = false;
  private harParts: HarLog[] = [];
  private network = new Map<string, HarEntry[]>();
  private pages = new Map<string, { before?: PageStateEntry; after?: PageStateEntry }>();
  /** Role and name for the element a step named, read from the snapshot current when the step began. */
  private targets = new Map<string, Omit<StepTarget, "box">>();
  /** Pages that already have an MHTML archive, keyed by the captured URL, fragment included. */
  private archived = new Set<string>();
  private pageLogs = new Map<string, StepPageLog>();

  constructor(private readonly home: string) {
    this.shots = path.join(home, "shots", "runs", this.run.id);
    this.persist();
  }

  get id(): string { return this.run.id; }

  /** Where this run's downloads land. */
  get downloadsDir(): string { return path.join(this.home, "downloads", this.run.id); }

  get steps(): readonly RecordedAgentBrowserCommand[] { return this.run.steps; }

  /** Headings and dialogs earlier reads saw on a page since the last open, kept in memory so captions never depend on stored snapshot text. */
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
    const ref = command === "click" || command === "fill" || command === "upload" || command === "download" ? fileOperands(args).selector : undefined;
    if (ref) this.targets.set(step.id, { ref, ...refIdentity(ref, this.lastSnapshot || latestSnapshot(this.run.steps)) });
    this.persist();
    return step;
  }

  /** True when no earlier read of this page kept an MHTML archive. */
  needsArchive(url: string): boolean {
    return !this.archived.has(url);
  }

  /** Writes one page read beside the step record and rewrites that record to name it. A write failure is kept as the read's error. */
  async savePage(step: RecordedAgentBrowserCommand, phase: "before" | "after", capture: PageCapture): Promise<void> {
    let entry: PageStateEntry;
    try {
      entry = await writePageState(this.home, this.id, step.id, phase, capture);
    } catch (error) {
      entry = { error: `page state write failed: ${errorText(error)}`, ms: capture.ms };
      this.warn("page state");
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
    // The session already ended. A picture error would sit next to the closed result and hide the cause.
    if (ownerReply(results)?.instruction === TASK_TAB_CLOSED) return;
    if (step.native.command === "screenshot") {
      for (const result of results.filter((item) => item.exitCode === 0)) {
        const original = screenshotPath(result.stdout);
        if (!original) continue;
        try {
          const bytes = await readFile(path.resolve(stateDir, original));
          const file = await this.picture(step, bytes, "requested");
          step.native.screenshots.push({ path: original, file });
        } catch { this.warn("requested screenshot copy"); }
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
      if (step.native.command !== "close") this.warn("page screenshot");
    }
    this.persist();
  }

  /** Records this route beside any earlier one, with the step it started at. `browser` stays the latest. */
  pickBrowser(pick: BrowserPick): void {
    const last = this.run.steps.at(-1);
    const fromStep = last?.status === "pending" ? this.run.steps.length : this.run.steps.length + 1;
    this.run.routes = [...this.run.routes ?? [], { fromStep, browser: pick }];
    this.run.browser = pick;
    this.persist();
  }

  /** The folder this opening call named, and the model's reason when it sent one. Stored on the run, not a new screen. */
  noteProfileChoice(directory: string, reason?: string): void {
    const trimmed = reason?.replace(/\s+/g, " ").trim();
    this.run.profileChoice = { directory, ...(trimmed ? { reason: trimmed.slice(0, 200) } : {}) };
    this.persist();
  }

  /** The agent's short name for the task, from an open. finish_task's task replaces it. A blank name changes nothing. */
  noteTask(task: string): void {
    const trimmed = task.trim();
    if (!trimmed || trimmed === this.run.task) return;
    this.run.task = trimmed;
    this.persist();
  }

  /** The user's own messages for the task, from an open. A later open's or finish_task's list replaces them. */
  notePrompts(prompts: readonly string[]): void {
    this.run.prompts = [...prompts];
    this.persist();
  }

  /** The agent's changes against a past run, from start_task. */
  notePlan(plan: RunPlan): void {
    this.run.plan = plan;
    this.persist();
  }

  async recordTab(cdp: CdpSocket, targetId: string): Promise<void> {
    if (this.video && this.video.kind !== "recording") return;
    if (this.video?.targetId === targetId) return;
    let sessionId: string | undefined;
    try {
      ({ sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true }, undefined, 5000));
      if (this.video?.kind === "recording") {
        const previous = this.video;
        await previous.capture.switchSession(sessionId);
        this.video = { ...previous, targetId, sessionId };
        await cdp.send("Target.detachFromTarget", { sessionId: previous.sessionId }, undefined, 2000).catch(() => undefined);
      } else {
        const startedAt = Date.now();
        const capture = await startCdpVideo(cdp, sessionId, path.join(this.home, "videos", `${this.id}.mp4`), { noBlur: true });
        if (this.run.status === "needs_human") capture.pause();
        this.video = { kind: "recording", capture, cdp, targetId, sessionId, startedAt };
        hostStopRuns.add(this);
      }
    } catch {
      if (this.video?.kind === "recording") this.video.capture.pause();
      if (sessionId) await cdp.send("Target.detachFromTarget", { sessionId }, undefined, 2000).catch(() => undefined);
      await this.endVideoCapture();
      this.warn("tab video");
    }
  }

  async endVideoCapture(): Promise<void> {
    const video = this.video;
    if (video?.kind === "encoding") return;
    if (video?.kind !== "recording") {
      this.video = { kind: "unavailable" };
      return;
    }
    this.video = { kind: "encoding", capture: video.capture, startedAt: video.startedAt };
    try {
      try {
        const { targetInfos } = await video.cdp.send<{ targetInfos: { targetId: string }[] }>("Target.getTargets", {}, undefined, 2000);
        if (!targetInfos.some((target) => target.targetId === video.targetId)) video.capture.pause();
      } catch { video.capture.pause(); }
      await video.capture.endCapture();
    } finally {
      await video.cdp.send("Target.detachFromTarget", { sessionId: video.sessionId }, undefined, 2000).catch(() => undefined);
    }
  }

  async encodeVideo(): Promise<void> {
    const video = this.video;
    this.video = { kind: "unavailable" };
    if (video?.kind !== "encoding") return;
    this.encoding = video;
    try {
      const result = await video.capture.stop();
      if (result.wrote && !this.videoAbandoned) {
        this.run.video = `${this.id}.mp4`;
        this.run.videoStartedAt = video.startedAt;
        this.run.videoTruncated = result.truncated;
        delete this.run.videoUnavailable;
        this.persist();
      }
    } catch (error) {
      if (!this.videoAbandoned) this.warn(error instanceof Error && error.message ? error.message : "tab video encoding");
    } finally {
      if (!this.videoAbandoned) {
        hostStopRuns.delete(this);
        this.encoding = undefined;
      }
    }
  }

  abandonOnHostStop(): void {
    if (this.videoAbandoned) return;
    this.videoAbandoned = true;
    const active = this.encoding ?? (this.video && this.video.kind !== "unavailable" ? this.video : undefined);
    const outcome = active?.capture.releaseEncode({
      runFile: path.join(this.home, "runs", `${this.id}.json`),
      videoName: `${this.id}.mp4`,
      startedAt: active.startedAt,
    }) ?? { kind: "none" as const };
    this.video = { kind: "unavailable" };
    this.encoding = undefined;
    hostStopRuns.delete(this);
    if (outcome.kind === "released") return;
    if (outcome.kind === "finished") {
      this.run.video = `${this.id}.mp4`;
      this.run.videoStartedAt = active!.startedAt;
      this.run.videoTruncated = outcome.truncated;
      delete this.run.videoUnavailable;
      this.persist();
      return;
    }
    active?.capture.abandonEncode();
    delete this.run.video;
    delete this.run.videoStartedAt;
    delete this.run.videoTruncated;
    this.run.videoUnavailable = HOST_STOP_VIDEO_UNAVAILABLE;
    this.persist();
    this.warn(HOST_STOP_VIDEO_UNAVAILABLE);
  }

  signInImported(report: SignInImport): void {
    this.run.signInImports = [...this.run.signInImports ?? [], report];
    this.persist();
  }

  /** The session's cleanup failed after its outcome was recorded. */
  cleanupFailed(error: string): void {
    this.run.cleanupError = error;
    this.persist();
  }

  /** A take-over the receipt already knows how to show: start, end, and the clock. */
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
    const wasWaiting = this.run.status === "needs_human";
    this.run.status = waiting ? "needs_human" : "recording";
    if (this.video?.kind === "recording") {
      if (waiting && !wasWaiting) this.video.capture.pause();
      else if (!waiting && wasWaiting) this.video.capture.resume();
    }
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

  /** True while the agent's own open is pending: its command completes the open a route move runs, so the move begins no step. */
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

  /** Writes the run as it stands now. */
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
    catch { this.warn("run write"); }
  }

  /** Reads one agent-browser HAR and assigns its entries onto the steps. A later file, from a route move, is concatenated. */
  async adoptHar(file: string): Promise<void> {
    try {
      const raw = await readFile(file);
      this.harParts.push(parseHar(raw));
      this.network = assignEntries(this.harParts.flatMap((part) => part.log.entries), this.run.steps.map((step) => ({ id: step.id, startedAt: step.startedAt })));
      await writeRunHar(this.home, this.id, this.harParts);
      for (const step of this.run.steps) if (step.endedAt) await this.saveStep(step);
    } catch {
      this.warn("step record HAR");
    }
  }

  /** Keeps agent-browser's console and errors read for this step. complete() writes them to the step file. */
  notePageLog(step: RecordedAgentBrowserCommand, log: StepPageLog): void {
    this.pageLogs.set(step.id, log);
  }

  private async saveStep(step: RecordedAgentBrowserCommand): Promise<void> {
    try {
      await writeStepRecord(this.home, this.id, stepNetworkRecord(step, this.network.get(step.id) ?? [], this.pageLogs.get(step.id), this.targets.get(step.id), this.pages.get(step.id)));
    } catch {
      this.warn("step record");
    }
  }

  private warn(operation: string): void {
    process.stderr.write(`Bao recording unavailable: ${operation}. Command forwarding continues.\n`);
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

/** The snapshot tree in agent-browser's output: the text itself, or `data.snapshot` of `snapshot --json`. */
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
