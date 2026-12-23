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
  /** How long the run took, such as "1 min 38 s". The card and the text sentence both show this string. */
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
  /** frame: the page with the target boxed. pair: last seen and now, for a failed step. wait: the owner's turn. finish: the run's result. text: the sentence only, as for a read. */
  style: "frame" | "pair" | "wait" | "finish" | "text";
  caption: string;
  parts: SummaryPart[];
  mark?: string;
  page?: OwnerPage;
  runId: string | null;
  stepId: string | null;
  picture: CardPicture;
  /** For a failed step: the latest earlier picture, boxed only when Bao measured the target. */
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

/** The card for one recorded step. The same function serves the tool result and the app's later read. */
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
  // A card shows the address only when it changed since the previous step. The sentence's text keeps it for the model.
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
  // A read, a wait, or a screenshot leaves the page as it was, so its card is the sentence alone. The run receipt keeps its picture.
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

/** The finished-run card: the agent's reason, its optional done list, and what the steps did. */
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

/** The block a host that drops structuredContent and _meta still forwards: which card to read, and that the step failed. */
function cardKey(card: BrowserToolCard): { type: "text"; text: string } {
  return { type: "text", text: JSON.stringify(card.style === "finish" ? { run_id: card.runId, card: "finish" }
    : { run_id: card.runId, step_id: card.stepId, ...(card.status === "failed" ? { status: "failed" } : {}) }) };
}

const textBlock = (text: string) => ({ type: "text" as const, text });

/**
 * The Codex CLI shows 3 lines of each tool result: the last 3 by default, the first 3 in its inline view. A text result longer than
 * that ends with its sentence again, after the lines for the model, so the person reads the sentence in either view.
 */
function endWithSentence(blocks: readonly { type: "text"; text: string }[], sentence: string): { type: "text"; text: string }[] {
  const lines = blocks.reduce((count, block) => count + block.text.replace(/\n+$/, "").split("\n").length, 0);
  return lines > 3 ? [...blocks, textBlock(sentence)] : [...blocks];
}

function nativeBlocks(results: readonly AgentBrowserCommandResult[]): { type: "text"; text: string }[] {
  return results.flatMap((result) => [result.stdout, result.stderr].filter((text) => text.length > 0).map(textBlock));
}

/** The sentence that leads every agent_browser result, in MCP Apps hosts and text-only clients alike. */
export function stepSentence(command: string, results: readonly AgentBrowserCommandResult[], evidence?: StepEvidence, error?: string,
  options: { args?: readonly string[]; owner?: OwnerWaitPage | undefined; current?: boolean } = {}): string {
  return evidence?.step.summary?.text ?? describeStep({ command, args: options.args ?? [], results, error, owner: options.owner, current: options.current }).text;
}

/** Bao's line after a passed scroll's native output: the distance Bao measured, the same number the sentence gives. */
export function scrollMeasureLine(step: Pick<RecordedAgentBrowserCommand, "status" | "native" | "scrolled"> | undefined): string | undefined {
  if (step?.native.command !== "scroll" || step.status !== "passed" || step.native.results.some(handedBack)) return undefined;
  return scrollLine(step.native.args, step.scrolled);
}

/** The line a calling agent reads when this step has no page picture, or kept one of a different tab. A step that failed to start omits the line; the thrown error already names the cause. */
export function pageShotLine(step: { failedToStart?: boolean; afterShotError?: string; shotNote?: string; native?: { command?: string } } | undefined): string | undefined {
  const command = step?.native?.command;
  if (!step || step.failedToStart || command === "close" || command === "wait_for_owner") return undefined;
  const line = step.shotNote || step.afterShotError;
  if (!line || /owner input is private/i.test(line)) return undefined;
  return line;
}

/** The run a start_task result's run-card block names, the block the app reads in a host that drops _meta. */
export function runCardId(content: readonly { type: string; text?: string }[]): string | undefined {
  for (const block of content) {
    const key = block.text?.match(/^\{"run_id":("(?:[^"\\]|\\.)*"),"card":"run"\}$/);
    if (key) return JSON.parse(key[1]!) as string;
  }
  return undefined;
}

/** card "run": start_task's result, whose key names the run so the app draws the live run card, not this step's card. */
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
    // No structuredContent: Codex and Claude Code, which runs third-party Claude Desktop's chat, hand the model structuredContent
    // in place of these blocks, and the app reads the card from _meta or the run_id and step_id block.
    _meta: { baoToolCard: card },
    // Claude Desktop draws no app for an error result, only the raw text. A failed step says so in its sentence, native error, and status.
    isError: false,
  };
}

/** One command a batch ran: what a lone call would have returned, and the step it recorded. */
export interface BatchRan {
  command: string;
  args: readonly string[];
  results: AgentBrowserCommandResult[];
  evidence?: StepEvidence | undefined;
  error?: string | undefined;
  owner?: OwnerWaitPage | undefined;
  current?: boolean;
}

/**
 * A batch result: a lead sentence, then each command's numbered sentence, native output, scroll distance, picture line and
 * error, in the order a lone call gives them, then the commands left unrun, the run line, and the session notices. A batch that
 * stopped says so; one that ran on after a failure says it ran only the reads after it.
 * The run line follows the output, not "1. ...": a model read "Run <id>" then "1." as one id ending in 1.
 */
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
    // A text-only client marks a failed batch as an error, as it does a failed lone call; an MCP Apps host gets status instead.
    isError: !ui && failed,
  };
}

/** One command's part of a batch result: its numbered sentence, native output, scroll distance, picture line and error. */
export function batchItemBlocks(item: BatchRan, index: number): { type: "text"; text: string }[] {
  const summary = item.evidence?.step.summary
    ?? describeStep({ command: item.command, args: item.args, results: item.results, error: item.error, owner: item.owner, current: item.current });
  const shot = pageShotLine(item.evidence?.step);
  const measured = scrollMeasureLine(item.evidence?.step);
  return [textBlock(`${index + 1}. ${summary.text}`), ...nativeBlocks(item.results), ...(measured ? [textBlock(measured)] : []),
    ...(shot ? [textBlock(shot)] : []), ...(item.error ? [textBlock(item.error)] : [])];
}

/** The line that names the run a text result acted on. The chat sends that id back as run_id on its next command. */
export const runLine = (runId: string, outcome?: string) => outcome ? `Run ${runId} · ${outcome}` : `Run ${runId}`;

/**
 * The result for a client without MCP Apps: words only. An owner wait gives its outcome, instruction, run id, and browser lines as
 * structuredContent, which Codex and Claude Code hand the model in place of the text blocks, and the same in words for clients that read text.
 */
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

/**
 * What the model reads. Codex and Claude Code hand structuredContent back in place of the text blocks.
 * Those blocks are the sentence, the run line, the ended-wait line when present, and the browser lines.
 * The card holds a FinishSummary. Only get_run keeps the full receipt.
 */
function modelReceipt(sentence: string, receipt: Record<string, unknown>, browser: readonly string[]): Record<string, unknown> {
  const short: Record<string, unknown> = { summary: sentence };
  for (const key of MODEL_RECEIPT_KEYS) {
    if (receipt[key] !== undefined) short[key] = receipt[key];
  }
  if (browser.length) short.browser = browser;
  return short;
}

/**
 * finish_task: the sentence, the run line, the ended-wait line when present, and the session's browser lines that the text shows
 * (`shown`, all of `browser` unless the caller drops a repeat). structuredContent is the short model receipt, with every browser line.
 */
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

/**
 * Chrome has more than one profile and the open named none. Bao opened nothing. The list tells the model to pick, and the next block is a call shape, not the answer.
 * structuredContent carries both, with status needs_profile, so an agent that reads only it does not take this for an owner wait.
 */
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
    // Claude Desktop drops _meta, so the card reads its sentence from the last block. It names no run.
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
