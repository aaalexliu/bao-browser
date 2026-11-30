// get_run: one run's outcome, steps and receipts, read from the Library.

import type { RecordedAgentBrowserCommand } from "../engines/agent-browser-record";
import type { FileFact } from "../engines/agent-browser-files";
import { receiptLink } from "../app/deeplink";
import { scrubSaved } from "../../../shared/outbound-secrets";
import type { ReplayArgs, WorkflowReceipt, WorkflowV2 } from "../v1/schema";
import type { Library } from "../v1/store";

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
  /** Declared workflow outputs filled by this run. */
  outputs?: import("../v1/data-steps").OutputValue[];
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

export function getRun(library: Library, runId: string): Omit<WorkflowOutcome, "outcome" | "status" | "receipts" | "stops"> & {
  outcome: OutcomeName | "recording" | "unknown";
  status?: string;
  stops: { stepId: string; outcome: OutcomeName | "unknown"; reason: string }[];
  nativeOutputNote?: string;
  profileChoice?: { directory: string; reason?: string };
  prompts?: string[];
  files?: FileFact[];
  receipts: (WorkflowReceipt & Partial<Pick<RecordedAgentBrowserCommand, "label" | "target" | "afterShot" | "afterShotError" | "shotNote">> & {
    native?: Omit<RecordedAgentBrowserCommand["native"], "results"> & {
      results: (RecordedAgentBrowserCommand["native"]["results"][number] & {
        stdoutTruncated: boolean; stdoutLength: number; stderrTruncated: boolean; stderrLength: number;
      })[];
    };
  })[];
} {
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
  const receipts = stored.steps.flatMap((item) => {
    const receipt = item as Partial<RecordedAgentBrowserCommand>;
    return receipt?.id && receipt.status ? [{
      id: receipt.id, status: receipt.status, readBack: "",
      ...(stored.kind === "capture" ? {
        ...(receipt.label !== undefined ? { label: receipt.label } : {}),
        ...(receipt.target !== undefined ? { target: receipt.target } : {}),
        ...(receipt.afterShot !== undefined ? { afterShot: receipt.afterShot } : {}),
        ...(receipt.afterShotError !== undefined ? { afterShotError: receipt.afterShotError } : {}),
        ...(receipt.shotNote !== undefined ? { shotNote: receipt.shotNote } : {}),
        ...(receipt.native !== undefined ? { native: {
          ...receipt.native,
          results: receipt.native.results.map((result) => ({
            ...result,
            stdout: result.stdout.slice(0, 1000),
            stderr: result.stderr.slice(0, 1000),
            stdoutTruncated: result.stdout.length > 1000,
            stdoutLength: result.stdout.length,
            stderrTruncated: result.stderr.length > 1000,
            stderrLength: result.stderr.length,
          })),
        } } : {}),
      } : {}),
    }] : [];
  });
  return publicOutcome(library, {
    outcome,
    reason,
    runId: stored.id,
    run_id: stored.id,
    workflowId: stored.workflowId,
    receipts,
    stops: outcome !== "ok" && outcome !== "recording" && step ? [{ stepId: step, outcome, reason: reason || "" }] : [],
    link: stored.kind === "capture" ? receiptLink(stored.id) : linkFor(stored.workflowId),
    outputs: stored.outputs,
    ...(stored.savedValues ? { savedValues: stored.savedValues } : {}),
    ...(stored.profileChoice ? { profileChoice: stored.profileChoice } : {}),
    ...(stored.prompts ? { prompts: stored.prompts } : {}),
    ...(stored.files ? { files: stored.files } : {}),
    pageLeftOpen: stored.pageLeftOpen,
    status,
    ...(stored.kind === "capture" ? { nativeOutputNote: `For full native output, open ${receiptLink(stored.id)}.` } : {}),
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
  }, stored.inputs);
}

function publicOutcome<T extends Pick<WorkflowOutcome, "workflowId">>(library: Library, outcome: T, inputs?: ReplayArgs): T {
  let workflow: WorkflowV2 | undefined;
  try { workflow = library.read(outcome.workflowId); }
  catch { workflow = undefined; }
  return scrubSaved(outcome, { workflow, args: inputs });
}

function linkFor(id: string): string {
  return `bao://workflow/${id}`;
}
