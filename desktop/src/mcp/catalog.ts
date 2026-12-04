// get_run: one run's outcome, steps and receipts, read from the Library.

import type { RecordedAgentBrowserCommand } from "../engines/agent-browser-record";
import type { FileFact } from "../engines/agent-browser-files";
import { receiptLink } from "../app/host/deeplink";
import { scrubSaved, type Scrubbed } from "../../../shared/outbound-secrets";
import type { WorkflowReceipt } from "../v1/schema";
import type { Library, RunPlan } from "../v1/store";
import { runTotals, type RunTotals } from "../v1/run-totals";

export type OutcomeName = "ok" | "needs_human" | "needs_signin" | "needs_approval" | "failed";

export interface WorkflowOutcome {
  outcome: OutcomeName;
  reason?: string;
  resume?: string;
  runId?: string;
  workflowId: string;
  receipts: WorkflowReceipt[];
  stops: { stepId: string; outcome: OutcomeName; reason: string }[];
  link: string;
  source?: string;
  lastGreen?: string;
  /** Saved status spelling; may differ from the normalized outcome. `completed` follows resume. */
  status?: OutcomeName | "completed" | "timed-out" | "timeout" | "stopped" | "passed" | "paused" | "running" | "idle" | "needs-sign-in" | "waiting-for-sign-in";
  run_id?: string;
  step?: string;
  ask?: string;
  /** Local-zone clock, or "No timeout". */
  deadline?: string | null;
  resume_token?: string;
  /** Saved values this run used. A secret is "saved password", never the value. */
  savedValues?: string;
  pageLeftOpen?: boolean;
  /** The page class that stopped this run, with the evidence that named it. */
  pageClass?: {
    class: string;
    reason: string;
    vendor?: string;
    stepId: string;
    evidence: { source: string; detail: string }[];
    line?: string;
  };
  /**
   * What the run's browser runs on and why: on a run that opened one, the route, Chrome app, user data, and Chrome profile, and each
   * sign-in import; on a resumed held run, the route and profile in one line; on an open that failed, what Bao tried. A sign-in or
   * check stop in a Bao profile or copy adds the calls that fall back to the owner's running Chrome on the same profile.
   */
  browser?: string[];
}

const runOutcomes = {
  recording: "recording",
  passed: "ok", ok: "ok", completed: "ok",
  "needs-sign-in": "needs_signin", needs_signin: "needs_signin", "waiting-for-sign-in": "needs_signin",
  needs_approval: "needs_approval", needs_human: "needs_human",
  paused: "needs_human", running: "needs_human", idle: "needs_human",
  failed: "failed", "timed-out": "failed", timeout: "failed", stopped: "failed",
} as const satisfies Record<NonNullable<WorkflowOutcome["status"]> | "recording", OutcomeName | "recording">;

/** Steps per get_run page. A row is short, so a 255-step run takes six reads. */
export const RUN_STEP_PAGE = 50;

/** One step as get_run lists it: what it did, where, how it ended, how long it took, and how much text Bao returned for it. */
export interface RunStepRow {
  number: number;
  id: string;
  /** The step's sentence, the same words that led its result, such as Clicked "Save" (button). */
  action: string;
  command?: string;
  args?: string[];
  url?: string;
  status: string;
  durationMs?: number;
  error?: string;
  why?: string;
  outputTokens?: number;
}

function stepRow(item: unknown, index: number): RunStepRow {
  const step = (item && typeof item === "object" ? item : {}) as Partial<RecordedAgentBrowserCommand> & { label?: string; reason?: string };
  const native = step.native;
  const failed = step.status === "failed";
  const stderr = native?.results?.map((result) => result.stderr.trim()).find(Boolean);
  const error = failed ? native?.error || stderr || step.reason : undefined;
  return {
    number: index + 1,
    id: String(step.id ?? ""),
    action: (step.summary?.text || step.caption?.text || step.label || native?.command || "Step").slice(0, 300),
    ...(native ? { command: native.command, args: native.args } : {}),
    ...(step.summary?.page?.url ? { url: step.summary.page.url } : {}),
    status: String(step.status ?? "unknown"),
    ...(typeof step.startedAt === "number" && typeof step.endedAt === "number" ? { durationMs: Math.max(0, step.endedAt - step.startedAt) } : {}),
    ...(error ? { error: error.slice(0, 500) } : {}),
    ...(step.why ? { why: step.why } : {}),
    ...(typeof step.outputTokens === "number" ? { outputTokens: step.outputTokens } : {}),
  };
}

type RunView = Omit<WorkflowOutcome, "outcome" | "status" | "receipts" | "stops"> & {
  outcome: OutcomeName | "recording" | "unknown";
  status?: string;
  stops: { stepId: string; outcome: OutcomeName | "unknown"; reason: string }[];
  nativeOutputNote?: string;
  profileChoice?: { directory: string; reason?: string };
  task?: string;
  prompts?: string[];
  done?: string[];
  plan?: RunPlan;
  files?: FileFact[];
  totals: RunTotals;
  steps: RunStepRow[];
  stepOffset: number;
  nextStepOffset: number | null;
};

/** One run as get_run sends it. Saved secrets come back as STRIPPED_SECRET, so a field may hold that string instead of its type. */
export function getRun(library: Library, runId: string, stepOffset = 0): Scrubbed<RunView> {
  if (!Number.isSafeInteger(stepOffset) || stepOffset < 0) throw new Error("step_offset must be a whole number from 0");
  const stored = library.readRun(runId);
  const envelope = stored.envelope;
  const status = envelope?.status ?? stored.status;
  const outcome = Object.hasOwn(runOutcomes, status) ? runOutcomes[status as keyof typeof runOutcomes] : "unknown";
  const recording = stored.kind === "capture" && status === "recording";
  const failure = recording ? undefined : stored.failure as { stepId?: string; reason?: string } | undefined;
  const steps = stored.steps as { id?: string; status?: string; reason?: string }[];
  const passed = outcome === "ok";
  const stoppedStep = passed ? undefined : steps
    .find((item) => item?.status === "paused" || item?.status === "failed" || item?.status === "timeout");
  const lastStep = passed ? [...steps].reverse().find((item) => item?.id) : undefined;
  const reason = recording ? undefined : envelope?.reason || failure?.reason || stoppedStep?.reason;
  const step = recording ? stoppedStep?.id : envelope?.step || failure?.stepId || stoppedStep?.id || lastStep?.id;
  const lastClass = stored.pageClasses?.[stored.pageClasses.length - 1];
  const page = stored.steps.slice(stepOffset, stepOffset + RUN_STEP_PAGE).map((item, index) => stepRow(item, stepOffset + index));
  return scrubSaved<RunView>({
    outcome,
    reason,
    runId: stored.id,
    run_id: stored.id,
    workflowId: stored.workflowId,
    ...(stored.task ? { task: stored.task } : {}),
    stops: outcome !== "ok" && outcome !== "recording" && step ? [{ stepId: step, outcome, reason: reason || "" }] : [],
    link: receiptLink(stored.id),
    ...(stored.savedValues ? { savedValues: stored.savedValues } : {}),
    ...(stored.profileChoice ? { profileChoice: stored.profileChoice } : {}),
    ...(stored.prompts ? { prompts: stored.prompts } : {}),
    ...(stored.done ? { done: stored.done } : {}),
    ...(stored.plan ? { plan: stored.plan } : {}),
    ...(stored.files ? { files: stored.files } : {}),
    totals: runTotals(stored),
    steps: page,
    stepOffset,
    nextStepOffset: stepOffset + RUN_STEP_PAGE < stored.steps.length ? stepOffset + RUN_STEP_PAGE : null,
    pageLeftOpen: stored.pageLeftOpen,
    status,
    ...(stored.kind === "capture" ? { nativeOutputNote: `get_run leaves out native output. For it, open ${receiptLink(stored.id)}.` } : {}),
    step,
    ask: recording ? undefined : envelope?.ask || (outcome !== "ok" ? reason : undefined),
    deadline: envelope?.deadline,
    resume: envelope?.resume_token,
    resume_token: envelope?.resume_token,
    ...(lastClass && (lastClass.class === "bot_wall" || lastClass.class === "login_wall") ? {
      pageClass: {
        class: lastClass.class,
        reason: lastClass.reason,
        vendor: lastClass.vendor,
        stepId: lastClass.stepId,
        evidence: lastClass.evidence ?? [],
        line: lastClass.line,
      },
    } : {}),
  }, { args: stored.inputs });
}
