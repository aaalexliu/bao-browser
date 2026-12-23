import type { OwnerPage } from "../cdp-live/owner-wait";
import { describeStep, handedBack, ownerOutcome, ownerReply, personParts, scrollLine, type OwnerHandoff, type OwnerWaitPage, type StepSummary, type SummaryPart } from "../engines/agent-browser-describe";
import type { AgentBrowserCommandResult } from "../engines/agent-browser-proxy";
import type { RecordedAgentBrowserCommand } from "../engines/agent-browser-record";
import type { ChromeProfileQuestion } from "../profiles/browser-pick";
import { agentProfileRetry, agentProfileText } from "../profiles/profile-tabs";
import { isActing } from "../../../shared/takeover-overlay";
import type { StoredRun } from "../v1/store";
import { runTotals } from "../v1/run-totals";

type Target = NonNullable<RecordedAgentBrowserCommand["target"]>;

export type CardPicture = { kind: "captured"; stepId?: string; phase: "before" | "after"; target?: Target }
  | { kind: "unavailable"; reason: string };

interface FinishSummary {
  outcome: string;
  reason: string;
  task?: string;
  done: string[];
  steps: number;
  duration?: string;
  pageLoads: number;
  reads: number;
  clicks: number;
  typed: number;
  failedSteps: number;
}

export interface BrowserToolCard {
  command: string;
  status: "complete" | "failed" | "waiting";
  style: "frame" | "pair" | "wait" | "finish" | "text";
  caption: string;
  parts: SummaryPart[];
  mark?: string;
  page?: OwnerPage;
  runId: string | null;
  stepId: string | null;
  picture: CardPicture;
  lastSeen?: CardPicture;
  error?: string | undefined;
  owner?: OwnerHandoff;
  finish?: FinishSummary;
}

export interface StepEvidence {
  runId: string;
  step: RecordedAgentBrowserCommand;
  steps?: readonly RecordedAgentBrowserCommand[];
  lastPicture?: { stepId: string; phase: "before" | "after" } | undefined;
}

const unavailable = (reason: string): CardPicture => ({ kind: "unavailable", reason });

export function latestPicture(steps: readonly Partial<RecordedAgentBrowserCommand>[], end: number): CardPicture | undefined {
  for (let i = Math.min(end, steps.length) - 1; i >= 0; i--) {
    const step = steps[i]!;
    if (!step.id) continue;
    if (step.afterShot) return { kind: "captured", stepId: step.id, phase: "after" };
    if (step.beforeShot) return { kind: "captured", stepId: step.id, phase: "before" };
  }
  return undefined;
}

export function stepCard(runId: string | null, step: RecordedAgentBrowserCommand | undefined, options: {
  command: string; args?: readonly string[] | undefined; results: readonly AgentBrowserCommandResult[]; error?: string | undefined; owner?: OwnerWaitPage | undefined; current?: boolean | undefined;
  steps?: readonly Partial<RecordedAgentBrowserCommand>[] | undefined; lastPicture?: StepEvidence["lastPicture"] | undefined;
}): BrowserToolCard {
  const { command, results } = options;
  const failed = options.error !== undefined || results.some((result) => result.exitCode !== 0);
  const outcome = ownerOutcome(results);
  const summary: StepSummary = step?.summary ?? describeStep({ command, args: options.args ?? step?.native.args ?? [], results, error: options.error, owner: options.owner, current: options.current });
  const status = outcome === "halted" || outcome === "waiting" ? "waiting" : failed ? "failed" : "complete";
  const steps = options.steps ?? [];
  const index = step ? steps.findIndex((candidate) => candidate.id === step.id) : -1;
  const before = index >= 0 ? index : steps.length;
  const page = summary.page && summary.page.url !== (index > 0 ? steps[index - 1]?.summary?.page?.url : undefined) ? summary.page : undefined;
  const base = { command, status, caption: summary.text, parts: personParts(summary.parts), runId, stepId: step?.id ?? null,
    ...(summary.mark ? { mark: summary.mark } : {}), ...(page ? { page } : {}) } as const;
  if (outcome) {
    return { ...base, style: outcome === "closed" ? "text" : "wait", picture: unavailable("Bao keeps no picture of sign-in and check pages."), ...(summary.owner ? { owner: summary.owner } : {}) };
  }
  if (command === "close") {
    const last = latestPicture(steps, steps.length) ?? (options.lastPicture ? { kind: "captured" as const, ...options.lastPicture } : undefined);
    return { ...base, style: last ? "frame" : "text", picture: last ?? unavailable(step?.afterShotError || "No page picture is available for this call.") };
  }
  if (!step) return { ...base, style: "text", picture: unavailable("No page picture is available for this call."), ...(failed ? { error: summary.error } : {}) };
  if (failed) {
    const now: CardPicture = step.afterShot ? { kind: "captured", phase: "after" } : unavailable(step.afterShotError || "No picture was taken after the failure.");
    const lastSeen = step.beforeShot && step.target ? { kind: "captured" as const, phase: "before" as const, target: step.target } : latestPicture(steps, before);
    return { ...base, style: "pair", picture: now, ...(lastSeen ? { lastSeen } : {}), error: summary.error ?? "The command failed." };
  }
  if (command === "snapshot" || command === "screenshot" || command === "wait" || command === "get" || (command === "find" && !isActing(command, step.native.args))) {
    return { ...base, style: "text", picture: unavailable("A read leaves the page as it was.") };
  }
  if ((command === "click" || command === "fill" || command === "type") && step.beforeShot && step.target) {
    return { ...base, style: "frame", picture: { kind: "captured", phase: "before", target: step.target } };
  }
  if (step.afterShot) {
    return { ...base, style: "frame", picture: { kind: "captured", phase: "after" } };
  }
  return { ...base, style: "frame", picture: unavailable(step.afterShotError || "No page picture is available for this call.") };
}

function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes ? `${minutes} min ${seconds % 60} s` : `${seconds} s`;
}

export function finishCard(run: StoredRun): BrowserToolCard {
  const steps = run.steps.filter((step): step is Partial<RecordedAgentBrowserCommand> => !!step && typeof step === "object");
  const commands = steps.map((step) => step.native?.command);
  const tally = (name: string) => commands.filter((command) => command === name).length;
  const took = runTotals(run).durationMs;
  const status = run.envelope?.status || run.status;
  const reason = (run.envelope?.reason || "").trim();
  const done = Array.isArray(run.done) ? run.done.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : [];
  const finish: FinishSummary = {
    outcome: status, reason, ...(run.task ? { task: run.task } : {}), done, steps: steps.length,
    ...(took !== null ? { duration: duration(took) } : {}),
    pageLoads: tally("open"), reads: tally("snapshot"), clicks: tally("click"), typed: tally("fill") + tally("type"),
    failedSteps: steps.filter((step) => step.status === "failed").length,
  };
  const word = status === "passed" ? "Passed" : status === "failed" ? "Failed" : status === "recording" ? "Still recording" : status;
  const lead = reason ? `${word}: ${reason.replace(/\.$/, "")}` : word;
  const list = done.length ? ` Done: ${done.join("; ")}.` : "";
  const inTime = finish.duration ? ` in ${finish.duration}` : "";
  const caption = `${lead}.${list} ${finish.steps} ${finish.steps === 1 ? "step" : "steps"}${inTime}.`;
  return {
    command: "finish_task", status: status === "passed" ? "complete" : status === "failed" ? "failed" : "waiting", style: "finish",
    caption, parts: [reason ? `${word}: ${reason.replace(/\.$/, "")}` : word], runId: run.id, stepId: null,
    picture: unavailable("A finished run has no single page picture."), finish,
  };
}

function cardKey(card: BrowserToolCard): { type: "text"; text: string } {
  return { type: "text", text: JSON.stringify(card.style === "finish" ? { run_id: card.runId, card: "finish" }
    : { run_id: card.runId, step_id: card.stepId, ...(card.status === "failed" ? { status: "failed" } : {}) }) };
}

const textBlock = (text: string) => ({ type: "text" as const, text });

function endWithSentence(blocks: readonly { type: "text"; text: string }[], sentence: string): { type: "text"; text: string }[] {
  const lines = blocks.reduce((count, block) => count + block.text.replace(/\n+$/, "").split("\n").length, 0);
  return lines > 3 ? [...blocks, textBlock(sentence)] : [...blocks];
}

function nativeBlocks(results: readonly AgentBrowserCommandResult[]): { type: "text"; text: string }[] {
  return results.flatMap((result) => [result.stdout, result.stderr].filter((text) => text.length > 0).map(textBlock));
}

export function stepSentence(command: string, results: readonly AgentBrowserCommandResult[], evidence?: StepEvidence, error?: string,
  options: { args?: readonly string[]; owner?: OwnerWaitPage | undefined; current?: boolean } = {}): string {
  return evidence?.step.summary?.text ?? describeStep({ command, args: options.args ?? [], results, error, owner: options.owner, current: options.current }).text;
}

export function scrollMeasureLine(step: Pick<RecordedAgentBrowserCommand, "status" | "native" | "scrolled"> | undefined): string | undefined {
  if (step?.native.command !== "scroll" || step.status !== "passed" || step.native.results.some(handedBack)) return undefined;
  return scrollLine(step.native.args, step.scrolled);
}

export function pageShotLine(step: { failedToStart?: boolean; afterShotError?: string; shotNote?: string; native?: { command?: string } } | undefined): string | undefined {
  const command = step?.native?.command;
  if (!step || step.failedToStart || command === "close" || command === "wait_for_owner") return undefined;
  const line = step.shotNote || step.afterShotError;
  if (!line || /owner input is private/i.test(line)) return undefined;
  return line;
}

export function runCardId(content: readonly { type: string; text?: string }[]): string | undefined {
  for (const block of content) {
    const key = block.text?.match(/^\{"run_id":("(?:[^"\\]|\\.)*"),"card":"run"\}$/);
    if (key) return JSON.parse(key[1]!) as string;
  }
  return undefined;
}

export function browserToolResult(command: string, results: AgentBrowserCommandResult[],
  evidence?: StepEvidence, activeRunId?: string, error?: string, options: { args?: readonly string[]; owner?: OwnerWaitPage | undefined; current?: boolean; card?: "step" | "run" } = {}) {
  const runId = evidence?.runId ?? activeRunId ?? null;
  const card = stepCard(runId, evidence?.step, { command, args: options.args, results, error, owner: options.owner, current: options.current, steps: evidence?.steps, lastPicture: evidence?.lastPicture });
  const shot = pageShotLine(evidence?.step);
  const measured = scrollMeasureLine(evidence?.step);
  const runCard = options.card === "run" && runId !== null;
  return {
    content: [
      { type: "text", text: card.caption },
      ...nativeBlocks(results),
      ...(measured === undefined ? [] : [{ type: "text", text: measured }]),
      ...(shot === undefined ? [] : [{ type: "text", text: shot }]),
      ...(error === undefined ? [] : [{ type: "text", text: error }]),
      runCard ? { type: "text", text: JSON.stringify({ run_id: runId, card: "run" }) } : cardKey(card),
    ],
    _meta: { baoToolCard: card },
    isError: false,
  };
}

export interface BatchRan {
  command: string;
  args: readonly string[];
  results: AgentBrowserCommandResult[];
  evidence?: StepEvidence | undefined;
  error?: string | undefined;
  owner?: OwnerWaitPage | undefined;
  current?: boolean;
}

export function batchToolResult(ran: readonly BatchRan[], { notRun, stopped }: { notRun: readonly string[]; stopped: boolean }, runId: string | null, notices: readonly string[], ui = false) {
  const failed = ran.some((item) => item.error !== undefined || item.results.some((result) => result.exitCode !== 0));
  const total = ran.length + notRun.length;
  const lead = !notRun.length ? `Ran ${total} ${total === 1 ? "command" : "commands"} in one call.`
    : `Ran ${ran.length} of ${total} commands in one call${stopped ? ", then stopped." : ". A command failed, so Bao ran only the reads after it."}`;
  const body = ran.flatMap(batchItemBlocks);
  const content = [textBlock(lead), ...body, ...(notRun.length ? [textBlock(`Not run: ${notRun.join("; ")}.`)] : []),
    ...(runId ? [textBlock(runLine(runId))] : []), ...notices.map(textBlock)];
  return {
    content: ui ? content : endWithSentence(content, lead),
    isError: !ui && failed,
  };
}

export function batchItemBlocks(item: BatchRan, index: number): { type: "text"; text: string }[] {
  const summary = item.evidence?.step.summary
    ?? describeStep({ command: item.command, args: item.args, results: item.results, error: item.error, owner: item.owner, current: item.current });
  const shot = pageShotLine(item.evidence?.step);
  const measured = scrollMeasureLine(item.evidence?.step);
  return [textBlock(`${index + 1}. ${summary.text}`), ...nativeBlocks(item.results), ...(measured ? [textBlock(measured)] : []),
    ...(shot ? [textBlock(shot)] : []), ...(item.error ? [textBlock(item.error)] : [])];
}

export const runLine = (runId: string, outcome?: string) => outcome ? `Run ${runId} · ${outcome}` : `Run ${runId}`;

export function textToolResult(results: readonly AgentBrowserCommandResult[], sentence: string, notices: readonly string[], browser: readonly string[], runId?: string) {
  const reply = ownerReply(results);
  return {
    content: endWithSentence([textBlock(sentence), ...(runId ? [textBlock(runLine(runId, reply?.outcome))] : []),
      ...(reply ? [textBlock(reply.instruction)] : nativeBlocks(results)),
      ...notices.map(textBlock)], sentence),
    ...(reply ? { structuredContent: { summary: sentence, outcome: reply.outcome, instruction: reply.instruction, ...runId ? { run_id: runId } : {}, ...browser.length ? { browser } : {} } } : {}),
    isError: results.some((result) => result.exitCode !== 0),
  };
}

const MODEL_RECEIPT_KEYS = ["run_id", "outcome", "status", "reason", "link", "endedWait"] as const;

function modelReceipt(sentence: string, receipt: Record<string, unknown>, browser: readonly string[]): Record<string, unknown> {
  const short: Record<string, unknown> = { summary: sentence };
  for (const key of MODEL_RECEIPT_KEYS) {
    if (receipt[key] !== undefined) short[key] = receipt[key];
  }
  if (browser.length) short.browser = browser;
  return short;
}

export function finishToolResult(card: BrowserToolCard | undefined, receipt: Record<string, unknown>, ui: boolean, browser: readonly string[] = [], shown = browser) {
  const sentence = card?.caption ?? (receipt.outcome === "no_session" && typeof receipt.reason === "string" ? receipt.reason : "No browser task was open.");
  const run = typeof receipt.run_id === "string"
    ? [textBlock([`Run ${receipt.run_id}`, receipt.status, receipt.link].filter((part) => typeof part === "string" && part.length > 0).join(" · "))] : [];
  const content = [textBlock(sentence), ...run, ...(typeof receipt.endedWait === "string" ? [textBlock(receipt.endedWait)] : []), ...shown.map(textBlock)];
  return {
    content: ui ? [...content, ...(card ? [cardKey(card)] : [])] : endWithSentence(content, sentence),
    structuredContent: modelReceipt(sentence, receipt, browser),
    isError: false,
  };
}

export function profileQuestionResult(question: ChromeProfileQuestion, call: Record<string, unknown>, ui: boolean) {
  const listing = question.listing ?? { byDirectory: {}, unread: "remote debugging is off" };
  const sites = question.sites;
  const summary = agentProfileText(question.root, question.profiles, question.settings, listing, sites);
  const example = question.settings && question.profiles.some((profile) => profile.directory === question.settings)
    ? question.settings : question.profiles[0]!.directory;
  const retry = agentProfileRetry(call, example);
  const person = `Chrome has ${question.profiles.length} profiles, so Bao opened nothing until one is picked`;
  const card: BrowserToolCard = { command: "open", status: "waiting", style: "text", caption: summary, parts: [person],
    runId: null, stepId: null, picture: unavailable("Bao opened nothing.") };
  return {
    content: [textBlock(summary), textBlock(retry), ...(ui ? [textBlock(JSON.stringify({ card: "text", text: person }))] : [])],
    structuredContent: { command: "open", status: "needs_profile", run_id: null, step_id: null, summary, retry,
      ...(listing?.unread ? { tabsUnread: listing.unread } : {}),
      ...(listing?.unmatched ? { tabsUnmatched: listing.unmatched } : {}),
      ...(sites ? { site: sites.site } : {}),
      profiles: question.profiles.map((profile) => {
        const siteRead = sites?.byDirectory[profile.directory];
        const siteUnread = sites?.unread[profile.directory];
        const site = siteRead ? { siteCookies: siteRead } : siteUnread ? { siteCookiesUnread: siteUnread } : {};
        const group = listing.byDirectory[profile.directory];
        const failed = listing.unread ? undefined : listing.unavailable?.[profile.directory];
        const matched = group
          ? { tabs: group.tabs, ...(group.omitted ? { tabsOmitted: group.omitted } : {}) }
          : listing.unmatched ? {} : { tabs: [] };
        return {
          ...profile,
          ...(profile.directory === question.settings ? { pickedInSettings: true } : {}),
          ...site,
          ...(listing.unread || failed ? (failed ? { tabsUnread: failed } : {}) : matched),
        };
      }) },
    ...(ui ? { _meta: { baoToolCard: card } } : {}),
    isError: false,
  };
}
