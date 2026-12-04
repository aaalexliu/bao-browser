// HTML for the desktop window. The browser script fills these strings in.
// No network, no DOM.

import { importErrorView } from "./import-error";
import type { inspectRunView } from "../../mcp/run-view";

/** The receipt fields Bao desktop draws. The live goal fields are for the MCP run card. */
type ReceiptView = Omit<ReturnType<typeof inspectRunView>, "live" | "latest" | "ask" | "finish">;
import type { BrowserPick, RunRoute } from "../../engines/browser-pick";
import type { FileTransfer } from "../../engines/agent-browser-files";
import type { RunRecordIndex } from "../host/step-record-view";
import type { UpdateView } from "../host/update";
import { ROUTE_LABELS } from "../../engines/route-labels";
import { shellPlaces, shellScreen, shellScreens, type Screen } from "./shell-navigation";
import type { ImportLoginError } from "../../login-import/site-login-error";
import { ownerWaitTimeout } from "../../cdp-live/owner-wait";
import { formatClock, formatTime, formatWhen } from "../../v1/time";
import { runTotals } from "../../v1/run-totals";
import type { RunPlan } from "../../v1/store";
import { stepTitle } from "../../v1/schema";
import { filmstripSpans, idleSkippedMs, idleSkips, skipLabel } from "../../v1/filmstrip";
import { notchCss, notchHtml } from "../../../../shared/takeover-overlay";
import { visibleCopy } from "../../v1/visible-copy";
import { tabSentence } from "../../v1/caption";
import { AGENT_CLOSED_ASK, AGENT_DISCONNECTED, AGENT_IDLE_REASON, AGENT_STEP_FAILED, AGENT_WAIT_ENDED, NEWER_TASK_REASON, agentRunText, ownerStopMessage, ownerStopText } from "../../v1/stop-copy";
import { readBackSentence, receiptOutline, type OutlineRun, type ReceiptChapter, type ReceiptFile, type ReceiptOutline } from "./receipt-outline";
import type { ConsoleLine, IdentityView, NetworkLine, SnapshotNode, StepView } from "./view-types";

/** Chromium app mode uses the document title as the window title. */
export function productWindowTitle(): string {
  return "Bao";
}

export interface RunSummary {
  id: string;
  kind?: "replay" | "capture";
  pageEngine?: "old" | "agent-browser";
  browser?: BrowserPick;
  /** Every route this run used, oldest first. Absent on an older run, which stores only `browser`. */
  routes?: RunRoute[];
  allowCommit?: boolean;
  workflowId: string;
  task?: string;
  /** The user's own messages for this task, word for word, as the agent passed them. */
  prompts?: string[];
  /** The agent's changes against a past run of the same task. */
  plan?: RunPlan;
  status: string;
  at?: number;
  modelCalls?: number;
  steps?: StepView[];
  failure?: FailureView;
  inputs?: Record<string, string>;
  /** Saved values this run used. Secrets are listed as "saved password". */
  savedValues?: string;
  video?: string;
  videoStartedAt?: number;
  traceUnavailable?: string;
  repairs?: { stepId?: string; repair: string; detail?: string }[];
  receipts?: { stepId?: string; source?: string; expected?: string; actual?: string; pass?: boolean }[];
  precondition?: { phase?: string; reason?: string; recovered?: boolean; stepId?: string };
  console?: ConsoleLine[];
  network?: NetworkLine[];
  trail?: { kind?: string; text?: string; ts?: number; phase?: string; stepId?: string }[];
  envelope?: {
    status: string;
    run_id?: string;
    step?: string;
    reason?: string;
    ask?: string;
    deadline?: string | null;
    resume_token?: string;
  };
  pageClasses?: {
    stepId: string;
    class: string;
    reason: string;
    vendor?: string;
    evidence?: { source: string; detail: string }[];
    line?: string;
  }[];
}

export interface FailureView {
  stepId?: string;
  index?: number;
  intent?: string;
  reason?: string;
  phase?: string;
  brokenAttr?: string;
  identity?: IdentityView;
  locators?: { kind: string; label: string; score: number }[];
  beforeShot?: string;
  snapshot?: { screenshot?: string; screenshotRef?: string; dom?: SnapshotNode[]; ax?: string };
}

export interface ImportPending {
  id?: string;
  domain?: string;
  phase?: string;
  message?: string;
  error?: unknown;
  profiles?: { directory: string; name: string }[];
  audit?: { domain?: string; count?: number; at?: number };
}

export interface ShellState {
  helper?: {
    label: string;
    platform?: string;
    accessibility?: boolean;
    screenCapture?: boolean;
    capabilities?: { id: string; status: string; optional?: boolean }[];
  };
  /** Whether the app can read Google Chrome's folder, the app macOS asks, and whether this build is signed with a certificate. */
  chromeAccess?: import("../../chrome-access").ChromeAccess & { app?: string; certSigned?: boolean };
  runs?: RunSummary[];
  pendingImport?: ImportPending | null;
  /** A newer release, downloaded and checked, that Update installs. */
  update?: UpdateView;
}

export interface CommandItem {
  id: string;
  label: string;
  hint?: string;
  kind: "screen" | "theme";
  screen?: string;
}

export function htmlEsc(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch] || ch));
}

/** Visible copy. Loopback addresses read as Fixture, a path, or "the fixture". */
export function esc(value: unknown): string {
  return htmlEsc(visibleCopy(String(value ?? "")));
}

/** A URL for a page PNG or JPEG. Reject paths and other data formats. */
export function imageRef(runId: string, value: string | undefined): string {
  if (!value) return "";
  if (value.startsWith("iVBORw0KGgo") && /^[A-Za-z0-9+/=]+$/.test(value)) return `data:image/png;base64,${value}`;
  if (value.startsWith("/9j/") && /^[A-Za-z0-9+/=]+$/.test(value)) return `data:image/jpeg;base64,${value}`;
  if (/^[\w.-]+\.(png|jpe?g)$/.test(value)) return `/api/runs/${encodeURIComponent(runId)}/shots/${encodeURIComponent(value)}`;
  return "";
}

function placeholder(action: string | undefined, label: string): string {
  return `<div class="ph"><span class="ph-ico">${glyph(action)}</span><span class="ph-label">${esc(label)}</span></div>`;
}

function glyph(action: string | undefined): string {
  const paths: Record<string, string> = {
    type: "M5 5h14v3h-5.5v11h-3V8H5V5z",
    login: "M12 8a3 3 0 110 6 3 3 0 010-6zm-6 11a6 6 0 0112 0H6z",
    confirm: "M5 12l5 5L19 7",
    upload: "M12 4v10m0-10l-3.5 3.5M12 4l3.5 3.5M5 16v3h14v-3",
    drop: "M12 4v10m0-10l-3.5 3.5M12 4l3.5 3.5M5 16v3h14v-3",
    verify: "M5 12l4 4L19 7",
    click: "M7 3l6 14-2.4.7L9 22l-1.5-4.6L3 15.8 7 3z",
  };
  const d = paths[action || ""] || paths.click;
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="${d || ""}"/></svg>`;
}

export function statusLegend(): string {
  const items = [
    ["passed", "Passed"],
    ["healed", "Healed"],
    ["provisional", "Provisional"],
    ["paused", "Needs you"],
    ["failed", "Failed"],
  ];
  return `<div class="legend">${items.map(([kind, label]) => `<span><i class="swatch ${kind}"></i> ${label}</span>`).join("")}</div>`;
}

export function icon(name: string): string {
  if (name === "warning") return `<svg class="ico" viewBox="0 0 14 14" aria-hidden="true"><path d="M6.13 1.5a1 1 0 0 1 1.74 0l5.6 9.95a1 1 0 0 1-.87 1.5H1.4a1 1 0 0 1-.87-1.5Z" fill="currentColor"/><path d="M7 5v3.2" fill="none" stroke="var(--bg)" stroke-width="1.6" stroke-linecap="round"/><circle cx="7" cy="10.4" r=".9" fill="var(--bg)"/></svg>`;
  if (name === "back" || name === "chevron") return `<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${name === "back" ? "M10 3 5 8l5 5" : "m6 3.5 4.5 4.5L6 12.5"}"/></svg>`;
  if (name === "more") return `<svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.5" cy="8" r="1.2" fill="currentColor"/><circle cx="8" cy="8" r="1.2" fill="currentColor"/><circle cx="12.5" cy="8" r="1.2" fill="currentColor"/></svg>`;
  if (name === "search") return `<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.25"/><path d="m10.25 10.25 3.25 3.25"/></svg>`;
  const strokes: Record<string, string> = {
    play: '<path d="m5 2.5 9 5.5-9 5.5Z" fill="currentColor" stroke="none"/>',
    pause: '<path d="M5.5 3.5v9M10.5 3.5v9"/>',
    stop: '<rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor" stroke="none"/>',
    globe: '<circle cx="8" cy="8" r="5.75"/><path d="M2.25 8h11.5M8 2.25c1.6 1.6 2.4 3.5 2.4 5.75S9.6 12.15 8 13.75C6.4 12.15 5.6 10.25 5.6 8S6.4 3.85 8 2.25Z"/>',
    click: '<path d="M4.5 2.5v9.25l2.4-2.3 1.75 4 1.7-.75-1.75-3.95 3.4-.3Z"/>',
    type: '<rect x="1.75" y="4" width="12.5" height="8" rx="1.75"/><path d="M4.5 6.75h.01M7 6.75h.01M9.5 6.75h.01M12 6.75h.01M5.5 9.5h5"/>',
    person: '<circle cx="8" cy="5.25" r="2.5"/><path d="M3 13.5c.55-2.5 2.5-3.9 5-3.9s4.45 1.4 5 3.9"/>',
    table: '<rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.75"/><path d="M1.75 6.25h12.5M1.75 9.75h12.5M6.25 6.25v7"/>',
    lock: '<rect x="3.25" y="7" width="9.5" height="6.75" rx="1.5"/><path d="M5.25 7V5.25a2.75 2.75 0 0 1 5.5 0V7"/>',
    library: '<rect x="2.25" y="2.25" width="11.5" height="4.5" rx="1.25"/><rect x="2.25" y="9.25" width="11.5" height="4.5" rx="1.25"/><path d="M5 4.5h3.5M5 11.5h5"/>',
    runs: '<circle cx="8" cy="8" r="5.75"/><path d="M8 4.75V8l2.25 1.5"/>',
    record: '<circle cx="8" cy="8" r="6.25"/><circle cx="8" cy="8" r="3.6" fill="currentColor" stroke="none"/>',
    sidebar: '<rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2"/><path d="M6 2.75v10.5"/>',
    settings: '<path d="M6.60 2.89L6.90 1.09L9.10 1.09L9.40 2.89L10.63 3.40L12.11 2.34L13.66 3.89L12.60 5.37L13.11 6.60L14.91 6.90L14.91 9.10L13.11 9.40L12.60 10.63L13.66 12.11L12.11 13.66L10.63 12.60L9.40 13.11L9.10 14.91L6.90 14.91L6.60 13.11L5.37 12.60L3.89 13.66L2.34 12.11L3.40 10.63L2.89 9.40L1.09 9.10L1.09 6.90L2.89 6.60L3.40 5.37L2.34 3.89L3.89 2.34L5.37 3.40Z"/><circle cx="8" cy="8" r="2"/>',
  };
  return `<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${strokes[name] || ""}</svg>`;
}

export function baoMark(id = "bao-mark"): string {
  return `<svg class="bao-mark" viewBox="0 0 100 100" aria-hidden="true"><defs><linearGradient id="${id}-bg" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#FFB86B"/><stop offset="1" stop-color="#E8813A"/></linearGradient><radialGradient id="${id}-dough" cx="42%" cy="32%" r="78%"><stop stop-color="#FFFDF8"/><stop offset=".66" stop-color="#FFF1DE"/><stop offset="1" stop-color="#F8DEBE"/></radialGradient></defs><rect x="4" y="4" width="92" height="92" rx="24" fill="url(#${id}-bg)"/><g stroke="#FFE6C4" stroke-width="2" stroke-linecap="round" fill="none" opacity=".6"><path d="M41 27C39.2 24.3 42.8 23 41 20.3M50 26C48.2 23.3 51.8 22 50 19.3M59 27C57.2 24.3 60.8 23 59 20.3"/></g><path d="M50 34C70 34 79 48 79 62C79 78 65 84 50 84C35 84 21 78 21 62C21 48 30 34 50 34Z" fill="url(#${id}-dough)" stroke="#EBD3B2" stroke-width="1.4"/><ellipse cx="50" cy="36.5" rx="6.5" ry="3.9" fill="#FCEED8" stroke="#EBD3B2"/><path d="M36 60Q41 52.5 46 60M54 60Q59 52.5 64 60" stroke="#3A302A" stroke-width="3" fill="none" stroke-linecap="round"/><path d="M44 72Q50 77 56 72" stroke="#3A302A" stroke-width="2.6" fill="none" stroke-linecap="round"/></svg>`;
}

/** Needs-you items: each run attention item, plus a sign-in import that waits on the owner. */
export function attentionCount(input: { runs: number; importPhase?: string | null }): number {
  const phase = input.importPhase;
  return input.runs + (phase === "confirm" || phase === "pick" || phase === "running" || phase === "error" ? 1 : 0);
}

export function shellAttentionCount(state: ShellState): number {
  return attentionCount({
    runs: runAttention(state.runs || []).length,
    importPhase: state.pendingImport?.phase,
  });
}

function needsYouText(count: number, hasRuns: boolean): string {
  return count ? `${count} ${count === 1 ? "needs" : "need"} you` : hasRuns ? "Nothing needs you" : "No runs yet";
}

export function rail(state: ShellState, screen: Screen = "runs"): string {
  const waits = runAttention(state.runs || []).filter((item) => item.kind === "paused");
  const waiting = new Set(waits.map((item) => item.run.id)).size;
  const count = shellAttentionCount(state);
  const imports = attentionCount({ runs: 0, importPhase: state.pendingImport?.phase });
  const footer = [
    waiting ? `${waiting} run${waiting === 1 ? " is" : "s are"} waiting for you` : "",
    imports ? "Sign-in needs you" : "",
  ].filter(Boolean).join(" · ") || "Nothing running";
  const action = waits[0] ? ` data-open-run="${esc(waits[0].run.id)}"` : imports ? ' data-screen="logins"' : ' data-screen="live"';
  const current = shellScreens[shellScreen(screen)].place;
  return `<button id="sidebar-close" type="button" aria-label="Close sidebar">Close</button>
    <nav aria-label="Places">${shellPlaces.map((place) => `<button type="button" data-place="${place.id}" data-screen="${place.screen}"${current === place.id ? ` class="on" aria-current="page"` : ""}>${icon(place.icon)} <span>${place.label}</span>${place.id === "runs" ? `<span class="place-count" id="attention" data-count="${count}" aria-label="${needsYouText(count, Boolean(state.runs?.length))}">${count || ""}</span>` : ""}</button>`).join("")}</nav>
    <div class="rail-foot-row"><button type="button" class="rail-foot"${action}>${baoMark()}<span><strong>Bao</strong><span id="attention-label">${esc(footer)}</span></span></button>${updatePill(state.update)}</div>${state.update ? `<p id="update-note" class="update-note" role="status"></p>` : ""}`;
}

/**
 * The Update pill beside the footer once a newer release is downloaded and checked. While installing it stays
 * focusable, so a keyboard owner keeps their place; the client ignores its clicks.
 */
function updatePill(update: UpdateView | undefined): string {
  if (!update) return "";
  const installing = update.phase === "installing";
  return `<button type="button" id="update-app" class="update-pill" title="Bao ${esc(update.version)} is ready. Bao restarts to install it."${installing ? ' aria-disabled="true"' : ""}>${installing ? "Updating…" : "Update"}</button>`;
}

export function shellList(screen: Screen, state: ShellState, selectedRun = "", available = true): string {
  const current = shellScreen(screen);
  const place = shellPlaces.find((item) => item.id === shellScreens[current].place)!;
  return `<header class="pane-bar">
      <button id="sidebar-toggle" type="button" aria-label="Show sidebar" aria-haspopup="dialog" aria-controls="sidebar-dialog">${icon("sidebar")}</button>
      <div class="pane-title"><h1>${place.label}</h1></div>
    </header>
    ${place.id === "runs" ? available ? runsList(state.runs || [], selectedRun, Date.now(), state.pendingImport?.phase) : `<p class="run-list-note">Run history is unavailable. Use Retry to reconnect.</p>` : `<nav aria-label="${place.label} screens" class="screen-list">${Object.entries(shellScreens).filter(([, item]) => item.place === place.id).map(([id, item]) => `<button type="button" data-screen="${id}"${id === current ? ` class="on" aria-current="page"` : ""}>
        <span class="screen-name">${id === current ? `<span aria-hidden="true">› </span>` : ""}${item.label}</span>
        <span class="screen-description">${item.description}</span>
      </button>`).join("")}</nav>`}`;
}

export function actBar(state: ShellState): string {
  const pending = state.pendingImport;
  if (pending && (pending.phase === "confirm" || pending.phase === "pick" || pending.phase === "running")) {
    const domain = pending.domain || "the site";
    const instruction = pending.phase === "pick"
      ? `Pick a Chrome profile for ${domain} in this window.`
      : pending.phase === "running"
        ? "Approve the macOS Keychain prompt if it appears. Bao does not save that key."
        : `Press Import in this window to copy cookies for ${domain}, or Cancel. Nothing is read until you do.`;
    return `<section id="act-bar" data-ask="import" data-phase="${esc(pending.phase)}">
      <p class="kicker">You need to act · import ${esc(domain)}</p>
      <p class="instruction">${esc(instruction)}</p>
      <p class="timeout" id="act-timeout">Waiting · nothing is read until you choose</p>
    </section>`;
  }
  return "";
}

export function importCard(pending: ImportPending | null | undefined): string {
  if (!pending || pending.phase === "cancelled") return "";
  if (pending.phase === "confirm") {
    return `<section class="card" id="import-confirm">
      <h3>Use your Chrome sign-in for ${esc(pending.domain)}?</h3>
      <p>${esc(pending.message)}</p>
      <p class="quiet">macOS may ask to read Chrome Safe Storage from your Keychain. Click Allow. Bao does not save that key. Nothing is read until you press Import.</p>
      <div class="row"><button class="primary" id="import-yes" type="button">Import</button><button id="import-no" type="button">Cancel</button></div>
    </section>`;
  }
  if (pending.phase === "pick") {
    const buttons = (pending.profiles || []).map((profile) =>
      `<button type="button" data-import-profile="${esc(profile.directory)}">${esc(profile.name)}</button>`).join(" ");
    return `<section class="card" id="import-pick">
      <p>Chrome has more than one profile. Pick one for ${esc(pending.domain)}.</p>
      <div class="row">${buttons}</div>
      <button id="import-no" type="button">Cancel</button>
    </section>`;
  }
  if (pending.phase === "running") {
    return `<section class="card" id="import-running"><p>Approve the macOS Keychain prompt if it appears. Bao does not save that key.</p></section>`;
  }
  if (pending.phase === "error") {
    const view = importErrorView(pending.error);
    return importErrorCard(view);
  }
  if (pending.phase === "done" && pending.audit) {
    const when = typeof pending.audit.at === "number" ? formatClock(pending.audit.at) : "";
    return `<section class="card" id="import-done"><p>Imported ${esc(pending.audit.count)} cookies for ${esc(pending.audit.domain)}${when ? ` at ${esc(when)}` : ""}.</p></section>`;
  }
  return "";
}

export function importErrorCard(view: ImportLoginError): string {
  const detail = view.detail ? `<p class="quiet">Details: ${esc(view.detail)}</p>` : "";
  return `<section class="card" id="import-error" data-error-code="${esc(view.code)}">
    <p><code>${esc(view.code)}</code> ${esc(view.cause)}</p>
    <p>${esc(view.hint)}</p>
    ${detail}
  </section>`;
}

export function stopHeadline(input: {
  stepNumber: number;
  label: string;
  action?: string;
  identity?: IdentityView;
  reason?: string;
  instruction?: string;
  brokenAttr?: string;
}): string {
  const name = input.label || input.action || "step";
  const identity = input.identity;
  const head = `Step ${input.stepNumber}, ${name}`;
  const bits: string[] = [];
  if (identity && identity.candidates.length >= 2 && !identity.accepted) {
    const lead = identity.lead ?? 0;
    bits.push(`${head}: two candidates scored ${identity.candidates[0]!.score} and ${identity.candidates[1]!.score} (lead ${lead} < 25).`);
  } else if (input.reason) {
    bits.push(`${head} stopped. ${ownerStopMessage(input.reason, input.instruction)}`);
  } else {
    bits.push(head);
  }
  if (identity?.changed) bits.push(`What changed since recording: ${identity.changed}.`);
  else if (input.brokenAttr || identity?.brokenAttr) {
    bits.push(`Attribute that changed: ${input.brokenAttr || identity?.brokenAttr}.`);
  }
  return bits.join(" ");
}

function ownerCheckLimit(step: StepView | undefined): string | undefined {
  if (step?.native?.command !== "wait_for_owner") return undefined;
  let ms: number;
  try { ms = ownerWaitTimeout(step.native.args[0] === undefined ? undefined : Number(step.native.args[0])); }
  catch { return undefined; }
  if (ms % 60_000 === 0) return `${ms / 60_000} min`;
  return `${ms / 1000} s`;
}

function stepLabel(step: StepView, workflowSteps: { id: string; caption?: { text: string; citation?: { text: string } }; label?: string; action?: string }[]): string {
  if (step.caption?.text) return stepTitle(step);
  const match = workflowSteps.find((item) => item.id === step.id);
  if (match?.caption?.text) return stepTitle(match);
  return step.label || match?.label || match?.action || step.id;
}

export function runViewer(
  run: RunSummary,
  workflow: {
    name: string;
    recordedOnly?: boolean;
    inputs?: { name: string; type?: string; choices?: string[] }[];
    steps: { id: string; label?: string; action?: string; index?: number; when?: { input?: string; value?: string; present?: string } }[];
  },
  selectedId?: string,
): string {
  const steps = (run.steps || []).map((step) => {
    const ownerWait = run.pageEngine === "agent-browser" && step.native?.command === "wait_for_owner";
    const limit = ownerWait ? ownerCheckLimit(step) : undefined;
    return {
      ...step,
      label: ownerWait
        ? `Wait for you to sign in or clear a check${limit ? ` (up to ${limit} per check)` : ""}`
        : stepLabel(step, workflow.steps),
      action: step.action || workflow.steps.find((item) => item.id === step.id)?.action,
    };
  });
  const finishedPass = run.status === "passed" || run.status === "ok" || run.status === "completed";
  const failed = finishedPass ? undefined : steps.find((step) => step.status === "failed" || step.status === "paused");
  const selected = steps.find((step) => step.id === selectedId) || failed || steps[steps.length - 1];
  const selectedIndex = Math.max(0, selected ? steps.indexOf(selected) : 0);
  const modelCalls = countedModelCalls(run);
  const passed = steps.filter((step) => step.status === "passed").length;
  const stopped = failed ? steps.indexOf(failed) + 1 : steps.length;
  const failure = run.failure;
  const identity = selected?.identity || (failure && failure.stepId === selected?.id ? failure.identity : undefined);
  const wall = (run.pageClasses || []).find((item) =>
    (item.class === "bot_wall" || item.class === "login_wall") && (!failed || item.stepId === failed.id),
  );
  const wallLine = failed && wall
    ? wallStopLine((failure?.index ?? steps.indexOf(failed)) + 1, failed.label || failure?.intent || failed.id, wall)
    : "";
  const agentBrowser = run.pageEngine === "agent-browser";
  const ownerCheck = agentBrowser && steps.at(-1)?.native?.command === "wait_for_owner" ? steps.at(-1) : undefined;
  const envelopeWait = failed ? ownerCheck || failed : undefined;
  const nativeRecording = agentBrowser && workflow.recordedOnly;
  const headline = failed && nativeRecording
    ? `Step ${stopped} ${failed.label || failed.id} failed${failed.reason ? `: ${agentRunText(failed.reason)}` : "."}`
    : wallLine
    ? wallLine
    : failed
      ? stopHeadline({
        stepNumber: (failure?.index ?? steps.indexOf(failed)) + 1,
        label: failed.label || failure?.intent || failed.id,
        action: failed.action,
        identity: failed.identity || failure?.identity,
        reason: failed.reason || failure?.reason,
        instruction: run.envelope?.ask,
        brokenAttr: failure?.brokenAttr,
      })
      : `${esc(workflow.name)} ${run.kind === "capture" ? "recorded" : "passed"}`;
  const statusWord = statusLabel(runKind(run));
  const badge = modelCalls === undefined ? "" : modelCalls === 0
    ? `<span class="badge quiet-badge" id="model-calls">0 model calls</span>`
    : `<span class="badge" id="model-calls">${modelCalls} model call${modelCalls === 1 ? "" : "s"}</span>`;
  const segs = steps.map((step) => `<span class="seg ${esc(step.status)}" data-step="${esc(step.id)}" title="${esc(step.label || step.id)}"></span>`).join("");
  const list = steps.map((step) => {
    const mark = step.status === "passed" ? "✓" : step.status === "failed" ? "✗" : step.status === "paused" ? "⏸" : "·";
    const dur = duration(step);
    const recoveredMark = step.reason?.startsWith("recovered:") ? `<em class="recovered">${esc(ownerStopText(step.reason))}</em>` : "";
    const askMark = step.reason === "always ask" ? `<em class="ask">always ask</em>` : "";
    const spec = workflow.steps.find((item) => item.id === step.id);
    const routeMark = step.reason === "other branch"
      ? `<em class="route">other branch</em>`
      : spec?.when?.value
        ? `<em class="route">${esc(spec.when.value)}</em>`
        : "";
    return `<button type="button" class="step ${esc(step.status)} ${selected && step.id === selected.id ? "on" : ""}" data-select-step="${esc(step.id)}" data-at="${step.startedAt ?? ""}"><span>${mark}</span><span class="step-label">${esc(step.label || step.id)}</span><em class="step-duration">${esc(dur)}</em>${routeMark}${recoveredMark}${askMark}</button>`;
  }).join("");
  const before = selected ? frameUrl(run.id, selected, failure, "before") : "";
  const after = selected ? frameUrl(run.id, selected, failure, "after") : "";
  const shot = shotPane(before, after, selected?.action, stepLabel(selected || { id: "" }, workflow.steps), selected?.beforeShotError, selected?.afterShotError, selected?.target);
  const table = identityTable(identity);
  const panel = failurePanel(selected, failure, identity);
  const video = videoBar(run, steps);
  const safeHeadline = agentBrowser && run.status === "recording" && !failed
    ? `${esc(workflow.name)} recording`
    : failed ? esc(headline) : headline;
  const phase = selected?.phase || (failure && failure.stepId === selected?.id ? failure.phase : undefined) || run.precondition?.phase;
  const recoveredRow = selected?.reason?.startsWith("recovered:")
    ? `<p id="recovered-row">${esc(ownerStopText(selected.reason))}</p>`
    : "";
  const stepRepairs = (run.repairs || []).filter((item) => !selected || item.stepId === selected.id);
  const stepReceipts = (run.receipts || []).filter((item) => !selected || item.stepId === selected.id);
  const snapDom = selected?.snapshot?.dom || (failure && failure.stepId === selected?.id ? failure.snapshot?.dom : undefined);
  const snapAx = selected?.snapshot?.ax || (failure && failure.stepId === selected?.id ? failure.snapshot?.ax : undefined);
  const showPlain = !nativeRecording && !wallLine && (!!failed || phase === "auth");
  const words = showPlain ? plainFailure({
    phase,
    changed: identity?.changed || (failure && failure.stepId === selected?.id ? failure.identity?.changed : undefined),
    reason: selected?.reason || failure?.reason,
    instruction: selected?.id === failed?.id ? run.envelope?.ask : undefined,
    repairs: stepRepairs.length ? stepRepairs : (run.repairs || []),
    authRecovered: run.precondition?.recovered,
  }) : "";
  const spans = filmstripSpans(steps);
  const skipped = idleSkippedMs(steps);
  const film = spans.map((span) => {
    const step = steps.find((item) => item.id === span.id)!;
    const face = frameFace(run.id, step, failure);
    const marker = span.skippedMs > 0 ? skipMark(span.skippedMs) : "";
    const shotClass = face.src ? " has-shot" : "";
    return `${marker}<button type="button" class="frame${shotClass} ${selected && step.id === selected.id ? "on" : ""}" data-select-step="${esc(step.id)}" data-at="${step.startedAt ?? ""}" data-skipped="${span.skippedMs}" aria-label="${esc(step.label || step.id)}" title="${esc(step.label || step.id)}" style="flex:${span.flex} 1 72px">${face.body}</button>`;
  }).join("");
  const idleNote = skipped > 0 ? `<p class="quiet" id="idle-note" data-idle-skipped="${skipped}">Idle longer than 3s is collapsed.</p>` : "";
  return `<section id="run-viewer" data-run="${esc(run.id)}" data-status="${esc(run.status)}">
    <header class="run-head">
      <h2>${esc(workflow.name)} · ${esc(run.id)}</h2>
      <p class="${esc(run.status)}" id="run-status"><strong>${esc(statusWord)}</strong> ${failed ? `at step ${stopped}` : ""} ${badge}</p>
      ${run.allowCommit ? `<p class="quiet" id="commit-opt-in">Experian commit opt-in was on for this recording. It does not authorize a replay.</p>` : ""}
      ${run.traceUnavailable ? `<p class="quiet" id="trace-unavailable">${esc(ownerStopText(run.traceUnavailable))}</p>` : ""}
    </header>
    ${video}
    ${pageClassPane(run)}
    ${envelopePane(run.envelope, envelopeWait ? { stepNumber: steps.indexOf(envelopeWait) + 1, label: envelopeWait.label || envelopeWait.id } : undefined, ownerCheckLimit(ownerCheck))}
    ${handoffPane(run.trail)}
    <div class="why" id="why-stopped"><p>${safeHeadline}</p>${words ? `<p id="plain-failure">${esc(words)}</p>` : ""}${failed && !workflow.recordedOnly ? `<p class="quiet">${stopped <= 1 ? "No steps ran." : `Nothing after step ${stopped - 1} ran.`}</p>` : ""}${failed ? `<button type="button" class="link" id="open-failed-step" data-select-step="${esc(failed.id)}">Open this step</button>` : ""}</div>
    <div class="bar" id="step-bar" data-steps="${steps.length}" aria-label="${passed}/${steps.length}">${segs}<span class="bar-count">${passed}/${steps.length}</span></div>
    ${idleNote}
    <div class="filmstrip" id="filmstrip" data-idle-skipped="${skipped}">${film}</div>
    <input id="scrubber" type="range" min="0" max="${Math.max(0, steps.length - 1)}" value="${selectedIndex}" aria-label="Step timeline">
    <div class="split${(agentBrowser ? !!panel : selected?.status === "failed") ? " with-failure" : ""}">
      <div class="step-list" id="step-list">${list}</div>
      <div class="step-detail" id="step-detail">
        <div class="row"><strong>${esc(selected?.label || "")}</strong></div>
        ${recoveredRow}
        ${shot}
        ${stepRepairs.length ? repairLines(stepRepairs) : ""}
        ${stepReceipts.length ? receiptLines(stepReceipts) : ""}
        ${nativeRecording ? "" : `<h3 class="section">Identity</h3>
        ${table}
        ${snapshotPane(snapDom, snapAx)}`}
      </div>
      ${panel}
    </div>
    <div class="tabs" id="run-tabs">
      <button type="button" data-run-tab="console">Console</button>
      <button type="button" data-run-tab="network">Network</button>
    </div>
    <div id="run-extra"></div>
  </section>`;
}

function pageClassPane(run: RunSummary): string {
  const items = run.pageClasses || [];
  if (!items.length) return "";
  const rows = items.map((item) => {
    const evidence = (item.evidence || []).map((bit) => `${bit.source}: ${ownerStopText(bit.detail)}`).join(" · ");
    const label = classLabel(item.class);
    const detail = evidence || ownerStopMessage(item.reason);
    const note = detail?.trim().toLowerCase() === label.toLowerCase() ? "" : detail;
    return `<li data-class="${esc(item.class)}"><strong>${esc(label)}</strong>${item.vendor ? ` · ${esc(item.vendor)}` : ""}${note ? ` <span class="quiet">${esc(note)}</span>` : ""}</li>`;
  }).join("");
  const calls = countedModelCalls(run);
  return `<section id="page-class" data-class="${esc(items[items.length - 1]?.class || "")}">
    <h3>Page</h3>
    <ul id="page-class-list">${rows}</ul>
    ${calls === undefined ? "" : `<p id="page-class-calls">${calls} model calls</p>`}
  </section>`;
}

function classLabel(name: string): string {
  if (name === "bot_wall") return "bot check";
  if (name === "login_wall") return "sign-in needed";
  if (name === "clutter") return "popup";
  if (name === "changed") return "page changed";
  return ownerStopText(name);
}

function wallStopLine(stepNumber: number, label: string, item: { class: string; vendor?: string }): string {
  const name = label || "this step";
  if (item.class === "login_wall") {
    return `Step ${stepNumber} '${name}' stopped because a sign-in is needed. bao didn't try to fix it, since signing in needs a person.`;
  }
  const vendor = (item.vendor || "").trim();
  const check = !vendor || vendor.toLowerCase() === "captcha"
    ? "a bot check"
    : `${/^[aeiou]/i.test(vendor) ? "an" : "a"} ${vendor} bot check`;
  return `Step ${stepNumber} '${name}' stopped at ${check}. bao didn't try to fix it, since bot checks need a person.`;
}

function envelopePane(
  envelope: RunSummary["envelope"],
  wait?: { stepNumber: number; label: string },
  checkLimit?: string,
): string {
  if (!envelope || (envelope.status !== "needs_human" && envelope.status !== "needs_signin" && envelope.status !== "timed-out" && envelope.status !== "stopped" && envelope.status !== "completed")) return "";
  const heading = envelope.status === "completed" ? "Completed" : envelope.status === "timed-out" ? "Stopped, timed out" : envelope.status === "stopped" ? "Stopped" : "Needs you";
  if (envelope.status === "needs_human" || envelope.status === "needs_signin") {
    const message = ownerStopMessage(envelope.reason || "", envelope.ask);
    const where = wait
      ? `waiting on step ${wait.stepNumber}, ${wait.label}`
      : envelope.step
        ? `waiting on step ${envelope.step}`
        : "waiting";
    const deadline = (envelope.deadline || "").trim();
    const limit = !deadline || deadline === "No timeout"
      ? checkLimit ? `${wait ? "" : `up to ${checkLimit} per check; `}no overall timeout` : "no timeout"
      : deadline;
    const bits = [
      `<p id="envelope-status"><strong>${esc(heading)}</strong></p>`,
      envelope.run_id ? `<p class="mono" id="envelope-run">${esc(envelope.run_id)}</p>` : "",
      envelope.resume_token ? `<p class="mono" id="envelope-token">${esc(envelope.resume_token)}</p>` : "",
    ].filter(Boolean);
    return `<section id="run-envelope" data-status="${esc(envelope.status)}">
      <h3>${heading}</h3>
      ${message ? `<p id="envelope-ask">${esc(message)}</p>` : ""}
      <p id="envelope-wait">${esc(`${where} · ${limit}`)}</p>
      <details id="envelope-details"><summary>Details</summary>${bits.join("")}</details>
    </section>`;
  }
  return `<section id="run-envelope" data-status="${esc(envelope.status)}">
    <h3>${heading}</h3>
    <p id="envelope-status"><strong>${esc(heading)}</strong></p>
    ${envelope.ask ? `<p id="envelope-ask">${esc(ownerStopMessage(envelope.reason || "", envelope.ask))}</p>` : ""}
    ${envelope.reason && envelope.reason !== envelope.ask ? `<p id="envelope-reason">${esc(ownerStopMessage(envelope.reason))}</p>` : ""}
    ${envelope.deadline ? `<p id="envelope-deadline">${esc(envelope.deadline)}</p>` : ""}
    ${envelope.step ? `<p id="envelope-step">Step ${esc(envelope.step)}</p>` : ""}
    ${envelope.run_id ? `<p class="mono" id="envelope-run">${esc(envelope.run_id)}</p>` : ""}
    ${envelope.resume_token ? `<p class="mono" id="envelope-token">${esc(envelope.resume_token)}</p>` : ""}
  </section>`;
}

function handoffPane(trail: RunSummary["trail"]): string {
  const rows = (trail || []).filter((event) => event.kind === "handoff" && event.text);
  if (!rows.length) return "";
  return `<ol id="handoff-trail">${rows.map((event) => `<li>${esc(ownerStopMessage(event.text || ""))}</li>`).join("")}</ol>`;
}

function duration(step: StepView): string {
  if (typeof step.startedAt !== "number" || typeof step.endedAt !== "number" || step.endedAt < step.startedAt) return "";
  const ms = step.endedAt - step.startedAt;
  if (ms < 1000) {
    const tenths = Math.max(1, Math.round(ms / 100));
    return `${(tenths / 10).toFixed(1)}s`;
  }
  return `${(ms / 1000).toFixed(1)}s`;
}

function frameFace(runId: string, step: StepView, failure: FailureView | undefined): { src: string; body: string } {
  const before = frameUrl(runId, step, failure, "before");
  const after = frameUrl(runId, step, failure, "after");
  const src = step.target && before ? before : after || before;
  const hold = placeholder(step.action, step.label || step.id);
  if (!src) return { src: "", body: hold };
  return {
    src,
    body: `<img src="${esc(src)}" alt="" data-before="${esc(before)}" data-after="${esc(after)}">${hold}`,
  };
}

function failurePanel(step: StepView | undefined, failure: FailureView | undefined, identity: IdentityView | undefined): string {
  if (!step || step.status !== "failed") return "";
  const phase = step.phase || (failure && failure.stepId === step.id ? failure.phase : "") || "";
  if (!phase) return "";
  const fromFailure = failure && failure.stepId === step.id ? failure.locators : undefined;
  const fromIdentity = (identity?.candidates || []).map((candidate) => ({
    kind: "identity",
    label: candidate.label,
    score: candidate.score,
  }));
  const rows = fromFailure && fromFailure.length ? fromFailure : fromIdentity;
  const list = rows.length
    ? `<ol id="locator-tries">${rows.map((row) => `<li data-kind="${esc(row.kind)}" data-score="${row.score}"><span>${esc(row.label)}</span> <em>${row.score}</em></li>`).join("")}</ol>`
    : `<p class="quiet" id="locator-tries">No locator was tried.</p>`;
  return `<aside id="failure-panel" data-phase="${esc(phase)}">
    <h3>Failure</h3>
    <p id="failure-phase">Phase <strong>${esc(phase)}</strong></p>
    <h4>Locators tried</h4>
    ${list}
  </aside>`;
}

function frameUrl(runId: string, step: StepView, failure: FailureView | undefined, which: "before" | "after"): string {
  if (which === "before") return imageRef(runId, step.beforeShot);
  const own = imageRef(runId, step.afterShot);
  if (own) return own;
  if (!failure || failure.stepId !== step.id) return "";
  return imageRef(runId, failure.snapshot?.screenshot)
    || imageRef(runId, failure.snapshot?.screenshotRef)
    || imageRef(runId, failure.beforeShot);
}

function shotPane(before: string, after: string, action?: string, label?: string, beforeError?: string, afterError?: string, target?: StepView["target"]): string {
  const which = target && before ? "before" : after || afterError ? "after" : "before";
  const missing = "No picture was saved for this step.";
  const box = target ? `${target.rect.x},${target.rect.y},${target.rect.width},${target.rect.height},${target.viewport.width},${target.viewport.height}` : "";
  return `<div class="shots" id="shots">
    <div class="row">
      <button type="button" class="toggle ${which === "before" ? "on" : ""}" data-frame="before">Before</button>
      <button type="button" class="toggle ${which === "after" ? "on" : ""}" data-frame="after">After</button>
    </div>
    <div class="shot-stage" id="shot-stage" data-before="${esc(before)}" data-after="${esc(after)}" data-before-error="${esc(beforeError || missing)}" data-after-error="${esc(afterError || missing)}" data-which="${which}" data-box="${esc(box)}">${placeholder(action, label || "This step")}<p class="quiet" data-shot-error hidden></p></div>
  </div>`;
}

export function identityTable(identity: IdentityView | undefined): string {
  if (!identity || identity.candidates.length === 0) {
    return `<p class="quiet" id="identity-table">No identity scores for this step.</p>`;
  }
  const heads = identity.candidates.map((candidate, index) => `<th>#${index + 1} ${esc(candidate.label)}</th>`).join("");
  const scores = identity.candidates.map((candidate) => `<td>${candidate.score}</td>`).join("");
  const lead = `<tr><th>lead</th><td>${identity.lead ?? ""}</td>${identity.candidates.slice(1).map(() => "<td></td>").join("")}</tr>`;
  const attrs = new Map<string, { recorded: string; cells: string[] }>();
  for (const candidate of identity.candidates) {
    for (const attr of candidate.attrs) {
      const row = attrs.get(attr.attr) || { recorded: attr.recorded, cells: [] };
      row.cells.push(`<td>${esc(attr.live || "—")} ${attr.points ?? ""} ${attr.matched ? "✓" : "≠"}</td>`);
      attrs.set(attr.attr, row);
    }
  }
  const body = [...attrs.entries()].map(([attr, row]) =>
    `<tr><th>${esc(attr)}</th>${row.cells.join("")}</tr>`).join("");
  return `<table class="identity" id="identity-table">
    <tr><th></th>${heads}</tr>
    <tr><th>score</th>${scores}</tr>
    ${lead}
    ${body}
  </table>`;
}

export function videoBar(run: RunSummary, steps: StepView[]): string {
  const timed = steps.filter((step) => typeof step.startedAt === "number");
  if (timed.length === 0 && !run.video) return `<div id="video-bar" hidden></div>`;
  const origin = run.videoStartedAt || timed[0]?.startedAt || 0;
  const spans = filmstripSpans(steps);
  const total = spans.reduce((sum, span) => sum + span.flex, 0) || 1;
  let cursor = 0;
  const markers = spans.map((span) => {
    const step = steps.find((item) => item.id === span.id);
    const at = (cursor / total) * 100;
    cursor += span.flex;
    if (!step || typeof step.startedAt !== "number") return "";
    const index = steps.indexOf(step);
    const mark = step.status === "failed" ? "✗" : String(index + 1);
    const gap = span.skippedMs > 0 ? skipMark(span.skippedMs, `${at}%`) : "";
    return `${gap}<button type="button" class="marker ${esc(step.status)}" data-marker="${esc(step.id)}" data-at="${step.startedAt}" style="left:${at}%">${mark}</button>`;
  }).join("");
  const src = run.video ? `/api/runs/${encodeURIComponent(run.id)}/video` : "";
  const skipData = esc(JSON.stringify(idleSkips(steps, origin).map((item) => ({ from: item.from, to: item.to, label: item.label }))));
  if (!src) return `<div id="video-bar" hidden data-origin="${origin}">${markers}</div>`;
  return `<div id="video-bar" data-origin="${origin}">
    <video id="run-video" src="${esc(src)}" poster="/api/runs/${encodeURIComponent(run.id)}/poster" data-skips="${skipData}" controls preload="auto" style="display:block;width:100%;height:240px;object-fit:contain;background:#1c1915"></video>
    <div class="timeline">${markers}</div>
    <p id="skip-live" class="quiet"></p>
    <div class="row"><button type="button" data-speed="1">1×</button><button type="button" data-speed="2">2×</button><button type="button" data-speed="4">4×</button></div>
  </div>`;
}

function skipMark(ms: number, left?: string): string {
  const style = left ? ` style="left:${left}"` : "";
  return `<span class="skip-marker" data-skipped="${ms}"${style}>${esc(skipLabel(ms))}</span>`;
}

export function snapshotPane(dom: SnapshotNode[] | undefined, ax: string | undefined): string {
  const nodes = dom || [];
  const list = nodes.length
    ? `<ol id="dom-snapshot">${nodes.slice(0, 40).map((node) => `<li><code>${esc(node.role || "node")}</code> ${esc(node.name || node.text || "")}${node.testId ? ` <span class="quiet">testId=${esc(node.testId)}</span>` : ""}${node.id ? ` <span class="quiet">id=${esc(node.id)}</span>` : ""}</li>`).join("")}</ol>`
    : `<p class="quiet" id="dom-snapshot">No DOM snapshot for this step.</p>`;
  const axBlock = ax
    ? `<pre id="ax-snapshot">${esc(ax)}</pre>`
    : `<p class="quiet" id="ax-snapshot">No accessibility snapshot for this step.</p>`;
  return `<div id="snapshot-inspector"><h3 class="section">Snapshot</h3><h4>DOM</h4>${list}<h4>Accessibility</h4>${axBlock}</div>`;
}

export function runConsoleLines(run: RunSummary): ConsoleLine[] | undefined {
  if (run.kind !== "capture" || run.pageEngine !== "agent-browser") return run.console;
  return (run.steps || []).flatMap((step) => (step.native?.results || []).flatMap((result) =>
    (["stdout", "stderr"] as const).filter((type) => result[type].length > 0).map((type) => ({
      stepId: step.id, type, text: result[type], ts: step.endedAt,
    }))));
}

export function consolePane(lines: ConsoleLine[] | undefined, stepId?: string): string {
  const all = lines || [];
  const mine = stepId ? all.filter((line) => line.stepId === stepId) : all;
  const shown = mine.length ? mine : all;
  const note = mine.length || !all.length ? "" : `<p class="quiet">No console lines on this step. Showing the page load.</p>`;
  if (!shown.length) return `<p class="quiet" id="console-log">No console lines were captured.</p>`;
  const rows = shown.map((line) => {
    const when = typeof line.ts === "number" ? formatClock(line.ts) : "";
    return `<li><span class="quiet">${esc([when, line.type || "log"].filter(Boolean).join(" "))}</span> ${esc(ownerStopText(line.text))}</li>`;
  }).join("");
  return `${note}<ol id="console-log">${rows}</ol>`;
}

export function networkPane(lines: NetworkLine[] | undefined, stepId?: string): string {
  const all = lines || [];
  const mine = stepId ? all.filter((line) => line.stepId === stepId) : all;
  const shown = mine.length ? mine : all;
  const note = mine.length || !all.length ? "" : `<p class="quiet">No network lines on this step. Showing the page load.</p>`;
  if (!shown.length) return `<p class="quiet" id="network-log">No network requests were captured.</p>`;
  const rows = shown.map((line) => {
    const when = typeof line.ts === "number" ? formatClock(line.ts) : "";
    return `<li>${esc([when, line.status ?? "", line.method || ""].filter((part) => part !== "").join(" "))} ${esc(line.url)}</li>`;
  }).join("");
  return `${note}<ol id="network-log">${rows}</ol>`;
}

export function notices(items: { id?: string; title?: string; body?: string }[]): string {
  return items.map((item) => `<div class="toast" data-notice="${esc(item.id || item.title || "")}"><div><strong>${esc(ownerStopText(item.title || ""))}</strong><div>${esc(ownerStopText(item.body || ""))}</div></div><button type="button" data-dismiss="${esc(item.id || item.title || "")}" aria-label="Dismiss">Close</button></div>`).join("");
}

function countedModelCalls(run: RunSummary): number | undefined {
  // A live capture records an outside agent, whose model calls Bao does not count.
  if (run.kind === "capture") return undefined;
  return typeof run.modelCalls === "number" && Number.isSafeInteger(run.modelCalls) && run.modelCalls >= 0 ? run.modelCalls : undefined;
}

export function runKind(run: RunSummary): string {
  if (run.status === "timed-out" || run.status === "timeout") return "timed-out";
  if (run.status === "waiting-for-sign-in" || run.status === "needs-sign-in" || run.status === "needs_signin") return "waiting-for-sign-in";
  if (run.kind === "capture") return run.status === "needs_human" ? "paused" : run.status;
  if (run.status === "needs_human" || run.status === "paused") return "paused";
  if (run.status === "failed") return "failed";
  return "passed";
}

export function statusLabel(kind: string): string {
  if (kind === "timed-out") return "stopped, timed out";
  if (kind === "waiting-for-sign-in") return "waiting for sign-in";
  if (kind === "paused") return "needs you";
  if (kind === "failed") return "failed";
  if (kind === "passed") return "passed";
  return kind || "never run";
}

export function plainFailure(input: {
  phase?: string;
  changed?: string;
  reason?: string;
  instruction?: string;
  repairs?: { repair: string; detail?: string }[];
  authRecovered?: boolean;
}): string {
  const phase = input.phase || "";
  if (phase === "auth") {
    return input.authRecovered
      ? "Phase auth. The page redirected to a login. Bao waited and continued. It did not heal the redirect."
      : "Phase auth. The page redirected to a login. Bao stopped and did not heal the redirect.";
  }
  const bits = [`Phase ${phase || "the step"}.`];
  if (input.changed) bits.push(`What changed: ${input.changed}.`);
  else if (input.reason) bits.push(ownerStopMessage(input.reason, input.instruction));
  const repairs = input.repairs || [];
  if (repairs.length === 0) bits.push("Bao did not try a cheap repair.");
  else bits.push(`Bao tried ${repairs.map((item) => `${item.repair}${item.detail ? ` (${item.detail})` : ""}`).join(", then ")}.`);
  return bits.join(" ");
}

export function repairLines(repairs: { repair: string; detail?: string }[]): string {
  if (!repairs.length) return `<p class="quiet" id="repairs">No cheap repair ran on this step.</p>`;
  return `<ul id="repairs">${repairs.map((item) => `<li><span class="chip">${esc(item.repair)}</span> ${esc(item.detail || "")}</li>`).join("")}</ul>`;
}

export function receiptLines(receipts: { source?: string; expected?: string; actual?: string; pass?: boolean }[]): string {
  if (!receipts.length) return `<p class="quiet" id="receipts">No read-back on this step.</p>`;
  return `<ul id="receipts">${receipts.map((item) => {
    const word = item.pass ? "matches" : "does not match";
    return `<li class="${item.pass ? "passed" : "failed"}">Read back ${esc(item.source || "value")}: expected ${esc(item.expected || "")}, saw ${esc(item.actual || "")}. ${word}.</li>`;
  }).join("")}</ul>`;
}

function isAgentBrowserSession(run: { workflowId?: string; kind?: string }): boolean {
  return run.kind === "capture" && run.workflowId === "agent-browser";
}

function sentence(value: string | undefined): string | undefined {
  const text = value?.trim();
  return text && /\s|[.!?]$/.test(text) ? text : undefined;
}

function openHost(value: string): string | undefined {
  try {
    const url = new URL(value.includes("://") || /^(about|file|data|chrome|javascript):/i.test(value) ? value : `https://${value}`);
    return url.protocol === "http:" || url.protocol === "https:" ? url.hostname : undefined;
  } catch {
    return undefined;
  }
}

function firstOpenHost(run: RunSummary): string | undefined {
  for (const step of run.steps || []) {
    if (step.native?.command !== "open") continue;
    for (const arg of step.native.args || []) {
      const host = openHost(arg);
      if (host) return host;
    }
  }
  return undefined;
}

function agentSessionTitle(run: RunSummary): string {
  const task = run.task?.trim();
  if (task) return task;
  return firstOpenHost(run) || "Browser session";
}

function agentOwnerWait(run: RunSummary): boolean {
  const status = run.envelope?.status || run.status;
  return status === "needs_human" || status === "needs_signin";
}

function agentSessionBlocked(run: RunSummary): boolean {
  if (!isAgentBrowserSession(run) || agentOwnerWait(run)) return false;
  return (run.envelope?.status || run.status) === "failed";
}

const BAO_AUTHORED_REASON = new Set<string>([
  AGENT_IDLE_REASON,
  AGENT_CLOSED_ASK,
  AGENT_DISCONNECTED,
  AGENT_STEP_FAILED,
  AGENT_WAIT_ENDED,
  NEWER_TASK_REASON,
  "Bao's task tab was closed",
  "owner_signin",
]);

function agentReport(run: RunSummary): string | undefined {
  if (!isAgentBrowserSession(run)) return undefined;
  const reason = run.envelope?.reason?.trim();
  if (!reason || BAO_AUTHORED_REASON.has(reason) || agentRunText(reason) !== reason) return undefined;
  return reason;
}

function summaryFromAgent(run: RunSummary, spoken: string | undefined, detail: string | undefined): boolean {
  const report = agentReport(run);
  if (!report) return false;
  return spoken ? spoken === report || spoken === agentRunText(report) : detail?.trim() === report;
}

function plainAgentReason(run: RunSummary): string | undefined {
  if (!agentSessionBlocked(run)) return undefined;
  const reason = run.envelope?.reason?.trim();
  const ask = run.envelope?.ask?.trim();
  const failure = run.failure?.reason?.trim();
  const step = (run.steps || []).find((item) => item.status === "failed" && item.reason)?.reason?.trim();
  const spoken = sentence(reason) || sentence(ask) || sentence(failure) || sentence(step);
  return (spoken ? agentRunText(spoken) : undefined)
    || (reason ? ownerStopText(reason) : undefined)
    || (failure ? ownerStopText(failure) : undefined);
}

/** A run's name in Runs. A run of a saved workflow, from before replay was removed, has no name Bao still reads. */
export function runName(run: RunSummary): string {
  if (isAgentBrowserSession(run)) return agentSessionTitle(run);
  return run.workflowId === "agent-browser" ? "Browser session" : run.kind === "capture" ? "Browser capture" : "Saved workflow run";
}

function runTime(run: RunSummary): number | undefined {
  return typeof run.at === "number" && Number.isFinite(run.at) && !Number.isNaN(new Date(run.at).getTime()) ? run.at : undefined;
}

function runWaiting(run: RunSummary): boolean {
  return ["paused", "needs_human", "needs_signin", "waiting-for-sign-in", "needs-sign-in"].includes(run.envelope?.status || run.status);
}

type RunAttentionItem = { run: RunSummary; label: string; kind: "paused" | "failed" };

export function runAttention(runs: RunSummary[]): RunAttentionItem[] {
  return [...runs].sort((a, b) => (runTime(b) ?? -Infinity) - (runTime(a) ?? -Infinity)).flatMap((run) => {
    const items: RunAttentionItem[] = [];
    const agent = isAgentBrowserSession(run);
    if (agent ? agentOwnerWait(run) : runWaiting(run)) {
      const signIn = runKind(run) === "waiting-for-sign-in";
      items.push({ run, label: signIn ? "Waiting for sign-in" : "Needs you", kind: "paused" });
    }
    if (agent) return items;
    if (["failed", "timed-out", "timeout"].includes(run.status)) items.push({ run, label: run.status === "failed" ? "Failed" : "Timed out", kind: "failed" });
    return items;
  }).sort((a, b) => ["paused", "failed"].indexOf(a.kind) - ["paused", "failed"].indexOf(b.kind));
}

function runListKind(run: RunSummary): string {
  if (runKind(run) === "waiting-for-sign-in") return "waiting-for-sign-in";
  if (runWaiting(run)) return "paused";
  if (run.status === "timeout") return "timed-out";
  if (!["passed", "ok", "completed", "failed", "timed-out"].includes(run.status)) return run.status;
  return runKind(run);
}

export function runStatusGlyph(kind: string): string {
  const mark = kind === "paused" || kind === "waiting-for-sign-in" ? '<path d="M5.4 4.4v5.2M8.6 4.4v5.2"/>'
    : kind === "healed" ? '<path d="M7 3.9v6.2M3.9 7h6.2"/>'
    : ["failed", "timed-out"].includes(kind) ? '<path d="m4.6 4.6 4.8 4.8M9.4 4.6 4.6 9.4"/>'
    : kind === "recorded" ? '<path d="M4.5 5.2h5M4.5 7h5M4.5 8.8H8"/>'
    : kind === "passed" ? '<path d="m4 7.2 2 2 4-4.4"/>'
    : '<path d="M7 3.8V7l2.2 1.4"/>';
  if (kind === "warning") return `<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M6.13 1.5a1 1 0 0 1 1.74 0l5.6 9.95a1 1 0 0 1-.87 1.5H1.4a1 1 0 0 1-.87-1.5Z" fill="currentColor"/><path class="run-glyph-mark" d="M7 5v3.2"/><circle cx="7" cy="10.4" r=".9" fill="var(--glyph-mark)"/></svg>`;
  if (kind === "provisional") return `<svg viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="6.2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M7 .8a6.2 6.2 0 0 1 0 12.4Z" fill="currentColor"/></svg>`;
  return `<svg viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="7" fill="currentColor"/><g class="run-glyph-mark">${mark}</g></svg>`;
}

function runDuration(run: RunSummary): string {
  const start = run.steps?.[0]?.startedAt;
  const end = run.steps?.at(-1)?.endedAt;
  if (typeof start !== "number" || !Number.isFinite(start) || typeof end !== "number" || !Number.isFinite(end)) return "";
  const ms = end - start;
  if (ms < 0) return "";
  if (ms < 1000) return ms === 0 ? "" : "under 1 s";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} min${seconds % 60 ? ` ${seconds % 60} s` : ""}`;
}

export function runsList(runs: RunSummary[], selectedRun = "", now = Date.now(), importPhase?: string): string {
  const attention = runAttention(runs);
  const imports = attentionCount({ runs: 0, importPhase });
  const count = shellAttentionCount({ runs, pendingImport: { phase: importPhase } });
  let selectionShown = false;
  const row = (run: RunSummary, attentionLabel?: string, kind = runListKind(run)) => {
    const selected = !selectionShown && selectedRun === run.id;
    if (selected) selectionShown = true;
    const at = runTime(run);
    const name = runName(run);
    const word = statusLabel(kind);
    const label = attentionLabel || word.charAt(0).toUpperCase() + word.slice(1);
    const when = at === undefined ? "Time unknown" : formatTime(at);
    const reason = (runWaiting(run) ? run.envelope?.ask : undefined) || run.envelope?.reason || run.failure?.reason;
    const stoppedAt = run.failure?.index === undefined ? "" : `Stopped at step ${run.failure.index + 1}${attentionLabel ? "." : ""}`;
    const spoken = plainAgentReason(run);
    const detail = spoken || (kind === "paused" ? reason : kind === "failed" ? stoppedAt || reason : reason || runDuration(run));
    const report = agentReport(run);
    const fromAgent = summaryFromAgent(run, spoken, detail);
    const shown = fromAgent && report ? report : spoken || (detail ? ownerStopText(detail) : "");
    const agentLine = fromAgent && report ? `Agent said: ${report}` : "";
    const extra = attentionLabel && kind === "failed" && stoppedAt ? reason : attentionLabel && kind === "paused" && run.envelope?.deadline ? `Waits until ${run.envelope.deadline}` : "";
    const recorded = kind === "passed" && !attentionLabel;
    const failedSteps = recorded ? (run.steps || []).filter((step) => step.status === "failed").length : 0;
    const statusKind = recorded ? "recorded" : kind;
    const glyphKind = run.steps?.some((step) => step.status === "failed") ? "failed" : statusKind;
    const statusText = recorded ? "Recorded as passed" : label;
    const failedNote = failedSteps ? ` <span class="run-state failed">${failedSteps} failed</span>` : "";
    const description = `${recorded ? `Recorded as passed${failedSteps ? `, ${failedSteps} failed` : ""}` : label}${shown ? ` · ${agentLine || shown}` : ""}`;
    return `<li><button type="button" class="run-row${attentionLabel ? " run-pinned" : ""}${selected ? " selected" : ""}" data-open-run="${esc(run.id)}" aria-label="${esc(name)}" aria-description="${esc(description)} · ${esc(when)}"${selected ? ` aria-current="true"` : ""}>
      <span class="run-glyph ${esc(glyphKind)}" aria-hidden="true">${runStatusGlyph(glyphKind)}</span>
      <span class="run-name" title="${esc(name)}">${esc(name)}</span><time${at === undefined ? "" : ` title="${esc(formatClock(at))}"`}>${esc(when)}</time>
      <span class="run-meta"><span class="run-state ${esc(statusKind)}">${esc(statusText)}</span>${failedNote}${agentLine ? `<span class="run-agent">${esc(agentLine)}</span>` : shown ? ` · ${esc(shown)}` : ""}</span>
      ${extra ? `<span class="run-extra">${esc(ownerStopText(extra))}</span>` : ""}
    </button></li>`;
  };
  const day = (value: number) => new Date(value).toDateString();
  const yesterday = new Date(now); yesterday.setDate(yesterday.getDate() - 1);
  const groups = new Map<string, RunSummary[]>();
  for (const run of [...runs].sort((a, b) => (runTime(b) ?? -Infinity) - (runTime(a) ?? -Infinity))) {
    const at = runTime(run);
    const label = at === undefined ? "Date unknown" : day(at) === day(now) ? "Today" : day(at) === day(+yesterday) ? "Yesterday" : new Intl.DateTimeFormat(undefined, { weekday: "long", month: "short", day: "numeric", ...(new Date(at).getFullYear() !== new Date(now).getFullYear() ? { year: "numeric" } : {}) }).format(at);
    const entries = groups.get(label);
    if (entries) entries.push(run);
    else groups.set(label, [run]);
  }
  return `<div id="runs" class="runs-list" tabindex="0" aria-label="Run history, newest first">
    <section aria-labelledby="needs-you-heading"><h2 id="needs-you-heading" class="run-group-heading">Needs you <span class="run-count" aria-label="${count} items">${count}</span></h2>
      ${count ? `<ul aria-label="Needs you">${attention.map((item) => row(item.run, item.label, item.kind)).join("")}${imports ? `<li><button type="button" class="run-row" data-screen="logins"><span class="run-glyph paused" aria-hidden="true">${runStatusGlyph("paused")}</span><span class="run-name">Sign-in needs you</span><span class="run-meta">Review the login import</span></button></li>` : ""}</ul>` : `<p class="run-list-note">Nothing needs you.</p>`}</section>
    ${groups.size ? [...groups].map(([label, entries]) => `<section aria-label="${esc(label)}"><h2 class="run-group-heading">${esc(label)}</h2><ul>${entries.map((run) => row(run)).join("")}</ul></section>`).join("") : `<h2 class="run-group-heading">History</h2><p class="run-list-note"><strong>No runs yet</strong><br>When an agent finishes a browser task with Bao, it shows up here, newest first.</p>`}
  </div>`;
}

export function runsWelcome(hasRuns: boolean): string {
  return `<section id="runs-welcome"><h2>Runs</h2>${hasRuns ? `<h3>Every run leaves a receipt.</h3><p>Select a run to see what happened, what needs you, and the steps Bao took.</p>` : `<h3>No runs yet.</h3><p>When an agent finishes a browser task with Bao, its receipt shows here. Bao keeps runs that need you above your history.</p>`}</section>`;
}

/** `reason` is the error Bao's server answered with. Without one, the server did not answer. */
export function connectionError(reason = ""): string {
  const body = reason
    ? `<h2 id="connection-heading">Can’t load Bao</h2><p role="alert">${esc(reason)}</p><p>Your saved work stays on this Mac.</p>`
    : `<h2 id="connection-heading">Can’t connect to Bao</h2><p role="alert">Bao couldn’t load this Mac’s runs and workflows.</p><p>Check that Bao is running, then try again. Your saved work stays on this Mac.</p>`;
  return `<section id="connection-error" class="connection-card" aria-labelledby="connection-heading">${body}<button id="retry-state" type="button">Retry</button></section>`;
}

export function receiptError(): string {
  return `<section class="connection-card"><h2>Can’t open this receipt</h2><p role="alert">Bao couldn’t load the receipt summary. Try again, choose another run, or open any detailed evidence below.</p><button id="retry-run" type="button">Retry</button></section>`;
}

function receiptRouteLabel(route: BrowserPick["route"]): string {
  // Receipt keeps the shorter "Running Chrome". MCP lines keep the longer remote-debugging name in ROUTE_LABELS.
  return { ...ROUTE_LABELS, current: "Running Chrome" }[route];
}

function receiptBrowserLine(browser: BrowserPick, fromStep?: number): string {
  const step = fromStep === undefined ? "" : `<br><strong>From step:</strong> ${esc(String(fromStep))}`;
  return `<p class="receipt-browser"><strong>Browser:</strong> ${esc(receiptRouteLabel(browser.route))}<br><strong>Why:</strong> ${esc(browser.why)}.${step}</p>`;
}

/** A route history names each route and the step it started at. An older run with only `browser` keeps the single line. */
export function receiptBrowsers(run: RunSummary): string {
  if (run.routes?.length) return run.routes.map((route) => receiptBrowserLine(route.browser, route.fromStep)).join("");
  return run.browser ? receiptBrowserLine(run.browser) : "";
}

function receiptStepStatus(status: string, id: string | undefined, run: RunSummary): string {
  if (status !== "pending" || ["recording", "running"].includes(run.status) || runWaiting(run)) return status;
  return typeof run.steps?.find((step) => step.id === id)?.startedAt === "number" ? "did not finish" : "not reached";
}

export function receiptClock(ms: number): string {
  const abs = Math.max(0, Math.round(ms));
  const minutes = Math.floor(abs / 60000);
  const seconds = ((abs % 60000) / 1000).toFixed(1).padStart(4, "0");
  return `${minutes}:${seconds}`;
}

function receiptDuration(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)} s`;
}

function privateReceiptField(label: string): boolean {
  return /password|e-?mail|secret|ssn|social security|card number|cvv|cvc|\bpin\b|token/i.test(label);
}

/** A command's arguments as a receipt prints them: the value typed into a field whose label names a secret reads Hidden. */
export function shownArgs(label: string, native: StepView["native"]): string[] {
  const args = native?.args || [];
  const secretIndex = native?.command === "fill" ? 1 : args.length - 1;
  return privateReceiptField(label) ? args.map((arg, index) => index === secretIndex ? "Hidden" : arg) : args;
}

function keepStreet(text: string): string {
  return text.replace(/(\d+)-(\d+)/g, "$1\u2011$2");
}

const TASK_TAB_PICTURE = "The active tab could not be pictured, so Bao kept a picture of its task tab.";
const PLAIN_TASK_TAB_PICTURE = "The active tab could not be pictured, so Bao kept a picture of another tab.";

function plainPictureNote(note: string): string {
  return note === TASK_TAB_PICTURE ? PLAIN_TASK_TAB_PICTURE : note;
}

function receiptStatusWord(status: string): string {
  if (status === "passed") return "Passed";
  if (status === "failed") return "Failed";
  return status;
}

function receiptStatusHtml(status: string): string {
  const failed = status === "failed";
  return `<span class="receipt-status${failed ? " run-state failed" : ""}">${esc(receiptStatusWord(status))}</span>`;
}

function receiptPageSentence(title: string): string {
  const text = title.trimEnd();
  return /[.!?\u2026]$/.test(text) ? text : `${text}.`;
}

/** The last recorded page, smaller than the receipt. A click opens it full size in a dialog. */
function receiptProofHtml(runId: string, outline: ReceiptOutline): string {
  const line = outline.pageTitle ? keepStreet(`Last recorded page: ${receiptPageSentence(outline.pageTitle)}`) : "";
  const shot = outline.shot;
  const src = shot ? imageRef(runId, shot.file) : "";
  // With no picture of it, the last page is still named.
  if (!shot || !src) return line ? `<p class="receipt-recorded">${esc(line)}</p>` : "";
  const alt = keepStreet(plainPictureNote(shot.label));
  const page = line ? `<span class="receipt-proof-page">${esc(line)}</span>` : "";
  const note = shot.note ? `<span class="receipt-proof-note">${esc(keepStreet(plainPictureNote(shot.note)))}</span>` : "";
  return `<figure class="receipt-proof"><button type="button" class="receipt-proof-open" data-full-picture="${src}" data-full-label="Last recorded page" aria-label="${esc(`Open the last recorded page full size: ${alt}`)}"><img src="${src}" alt="${esc(alt)}"></button><figcaption>${page}${note}</figcaption></figure>`;
}

const FILES_SHOWN = 8;

function fileName(file: string): string {
  return file.split("/").filter(Boolean).pop() || file;
}

/** The folder as Finder's path bar reads it, with the home folder as `~`. */
function fileFolder(file: string): string {
  const folder = file.slice(0, Math.max(0, file.lastIndexOf("/"))) || "/";
  return folder.replace(/^\/Users\/[^/]+(?=\/|$)/, "~");
}

/** How the record holds a file, in one line: who wrote it, at which step, and the size Bao read. */
function fileHow(file: ReceiptFile): string {
  const made = file.how === "screenshot" ? `Page screenshot, step ${file.step}`
    : file.how === "download" ? `Downloaded, step ${file.step}`
      : "Listed by the agent when it finished";
  if (file.unread) return `${made}. ${/ENOENT/.test(file.unread) ? "No file was there then" : /EACCES|EPERM/.test(file.unread) ? "macOS did not let Bao read it then" : "Bao could not read it then"}`;
  return file.bytes === undefined ? made : `${made} · ${byteSize(file.bytes)}`;
}

const FILE_ICON = `<svg viewBox="0 0 24 30" aria-hidden="true"><path d="M3 1.5h12l7.5 7.5v18a1.5 1.5 0 0 1-1.5 1.5H3A1.5 1.5 0 0 1 1.5 27V3A1.5 1.5 0 0 1 3 1.5z" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M15 1.5V9h7.5" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>`;

/** One file. `onDisk` is false when it is not on this Mac now; `allMissing` says so once for the list instead of on every row. */
function receiptFileHtml(runId: string, file: ReceiptFile, index: number, onDisk: boolean | undefined, allMissing: boolean): string {
  const name = fileName(file.path);
  const missing = onDisk === false;
  const copy = file.copy ? imageRef(runId, file.copy) : "";
  // Bao's copy of a screenshot opens full size: on another Mac it is the only picture of the file.
  const thumb = copy
    ? `<button type="button" class="receipt-thumb has-picture" data-full-picture="${copy}" data-full-label="${esc(name)}" aria-label="${esc(`Open Bao's copy of ${name}`)}"><img src="${copy}" alt="" loading="lazy"><span class="receipt-thumb-icon">${FILE_ICON}</span></button>`
    : `<span class="receipt-thumb"><span class="receipt-thumb-icon">${FILE_ICON}</span></span>`;
  const action = allMissing ? ""
    : missing ? `<span class="receipt-file-missing">Not on this Mac now</span>`
    : `<button type="button" class="receipt-reveal" data-reveal-file="${index}" aria-describedby="receipt-file-${index}">Reveal in Finder</button>`;
  return `<li class="receipt-output${missing ? " missing" : ""}">${thumb}<span class="receipt-output-text"><span class="receipt-output-name" id="receipt-file-${index}">${esc(name)}</span><span class="receipt-output-how">${esc(`${fileFolder(file.path)} · ${fileHow(file)}`)}</span></span>${action}</li>`;
}

/** Every file the record holds, then the agent's own list, kept apart: Bao checked the files, not the list. */
function receiptDoneHtml(run: RunSummary, outline: ReceiptOutline, onDisk: readonly boolean[] | undefined): string {
  const count = outline.files.length;
  const allMissing = count > 1 && onDisk?.length === count && onDisk.every((found) => !found);
  const rows = outline.files.map((file, index) => receiptFileHtml(run.id, file, index, onDisk?.[index], allMissing));
  const more = rows.length > FILES_SHOWN
    ? `<details class="receipt-more-files"><summary>Show ${rows.length - FILES_SHOWN} more files</summary><ul class="receipt-outputs">${rows.slice(FILES_SHOWN).join("")}</ul></details>`
    : "";
  const files = count
    ? `<h4>${count === 1 ? "1 file" : `${count} files`} in the record</h4>${allMissing ? `<p class="receipt-quiet">None of them are on this Mac now.</p>` : ""}<ul class="receipt-outputs">${rows.slice(0, FILES_SHOWN).join("")}</ul>${more}`
    : "";
  const read = outline.readBack.map((line) => `<p class="receipt-recorded">${esc(keepStreet(line))}</p>`).join("");
  const listed = outline.listed.length
    ? `<h4>Agent listed</h4><p class="receipt-quiet">The agent's own list. Bao did not check it.</p><ul class="receipt-listed">${outline.listed.map((item) => `<li>${esc(keepStreet(item))}</li>`).join("")}</ul>`
    : "";
  // A run that changed pages rather than saving files leads with the agent's list; the missing files get one quiet line after it.
  const none = count ? "" : `<p class="receipt-quiet receipt-no-files">The record holds no files from this run.</p>`;
  return `<section class="receipt-done" aria-labelledby="receipt-done-heading"><h3 id="receipt-done-heading">What got done</h3>${files}${read}${listed}${none}</section>`;
}

function chapterRange(chapter: ReceiptChapter): string {
  return chapter.start === chapter.end ? `Step ${chapter.start}` : `Steps ${chapter.start}-${chapter.end}`;
}

/** The step's picture and the note kept with it, as the player reads them from the step's row. */
function stepPicture(run: RunSummary, step: number): { src: string; note: string } {
  const stored = run.steps?.[step - 1] as InspectorStep | undefined;
  const src = imageRef(run.id, stored?.afterShot);
  return { src, note: src && stored?.shotNote?.trim() ? plainPictureNote(stored.shotNote.trim()) : "" };
}

/** A run plays when it has more than one step and a picture of at least one step. */
function receiptPlays(run: RunSummary): boolean {
  const steps = run.steps || [];
  return steps.length > 1 && steps.some((step) => imageRef(run.id, step.afterShot));
}

/** Every step in order, each under the page it ran on. Steps before the first recorded page have no heading. With a player, a row or a chapter title is a button that shows that step there. */
function receiptStepsHtml(run: RunSummary, outline: ReceiptOutline): string {
  if (!outline.chapters.length) return "";
  const plays = receiptPlays(run);
  const chapters = outline.chapters.map((chapter) => {
    const title = `<span class="receipt-chapter-title">${esc(chapter.title)}</span><span class="receipt-range">${chapterRange(chapter)}</span>`;
    const head = !chapter.title ? "" : plays ? `<button type="button" class="receipt-chapter-head" data-receipt-step="${chapter.start}">${title}</button>` : `<div class="receipt-chapter-head">${title}</div>`;
    const items = chapter.rows.map((row) => {
      const status = receiptStepStatus(row.status, run.steps?.[row.step - 1]?.id, run);
      const picture = stepPicture(run, row.step);
      const cells = `<span class="receipt-step-number">${row.step}</span><span class="receipt-step-line">${esc(keepStreet(row.line))}</span>${receiptStatusHtml(status)}`;
      const data = plays ? `${picture.src ? ` data-picture="${picture.src}"` : ""}${picture.note ? ` data-picture-note="${esc(picture.note)}"` : ""}` : "";
      return `<li data-step="${row.step}"${status === "failed" ? " class=\"failed\"" : ""}${data}>${plays ? `<button type="button" class="receipt-step" data-receipt-step="${row.step}">${cells}</button>` : `<div class="receipt-step">${cells}</div>`}</li>`;
    }).join("");
    return `<section class="receipt-chapter">${head}<ol class="receipt-items">${items}</ol></section>`;
  }).join("");
  return `<div class="receipt-chapters"><div class="receipt-list">${chapters}</div></div>`;
}

/**
 * The step player: one step's picture at a time, with a mark on the bar where each chapter starts. receipt-player.ts runs it and reads each step from its row in the step list.
 * A step with no picture shows the last one before it, dimmed, under the notch Bao shows in Chrome.
 */
function receiptPlayerHtml(run: RunSummary, outline: ReceiptOutline): string {
  if (!receiptPlays(run)) return "";
  const total = run.steps!.length;
  const marks = outline.chapters.filter((chapter) => chapter.title).map((chapter) =>
    `<button type="button" class="player-mark" data-receipt-step="${chapter.start}" style="left:${(((chapter.start - 1) / (total - 1)) * 100).toFixed(2)}%" title="${esc(chapter.title)}" aria-label="${esc(`${chapter.title}, from step ${chapter.start}`)}"></button>`).join("");
  return `<section class="receipt-player" id="receipt-player" aria-label="Step player" data-steps="${total}">
    <style>${notchCss("#receipt-player")}</style>
    <div class="player-stage"><img id="player-picture" alt="" hidden><div id="player-notch" hidden>${notchHtml(`<span class="activity" id="player-notch-line"></span><span id="player-notch-note"></span>`)}</div></div>
    <p class="player-caption"><span id="player-chapter"></span><span id="player-line"></span></p>
    <div class="player-controls">
      <button type="button" id="player-toggle" aria-label="Play"><svg class="player-play" viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 2.5v11l9-5.5z"/></svg><svg class="player-pause" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 2.5h3.2v11H3.5zM9.3 2.5h3.2v11H9.3z"/></svg></button>
      <div class="player-track"><div class="player-marks">${marks}</div><input id="player-seek" type="range" min="1" max="${total}" step="1" value="1" aria-label="Step"></div>
      <span id="player-count">1 / ${total}</span>
      <button type="button" id="player-speed" aria-label="Speed 1×">1×</button>
    </div>
  </section>`;
}

interface InspectorStep {
  id?: string;
  status?: string;
  label?: string;
  reason?: string;
  startedAt?: number;
  endedAt?: number;
  afterShot?: string;
  shotNote?: string;
  caption?: { text?: string };
  native?: StepView["native"];
  transfer?: FileTransfer;
  why?: string;
}

/** Which steps of a run have a stored step record, and which of those sections the owner has open. */
export interface ReceiptRecord {
  index: RunRecordIndex;
  open: ReadonlySet<string>;
}

/** Decimal units, as Finder shows a file: a KB is 1,000 bytes and an MB 1,000,000. */
export function byteSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} bytes`;
  if (bytes < 999_500) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/** The run.har download, and one note on what the step records cannot hold, so no step repeats it. */
function receiptHar(runId: string, record: ReceiptRecord | undefined): string {
  if (!record) return "";
  const trace = record.index.steps.length
    ? `<p><a href="/trace?run=${esc(encodeURIComponent(runId))}">Open trace</a></p>`
    : "";
  const har = record.index.harBytes === undefined ? ""
    : `<p><a href="/api/runs/${esc(encodeURIComponent(runId))}/run.har" download="${esc(runId)}.har">Download run.har</a> <span class="record-quiet">${esc(byteSize(record.index.harBytes))}. To open it in Chrome, open DevTools, choose Network, and drop the file there.</span></p>`;
  const limits = record.index.steps.length
    ? `<p class="record-quiet">The HAR leaves out cookies, request initiators, redirect targets, and multipart form bodies; each upload step lists its files' paths and SHA-256 instead. Not recorded: the accessibility tree before a step, and a stable selector or frame for a step's target.</p>`
    : "";
  return trace || har || limits ? `<div class="receipt-har">${trace}${har}${limits}</div>` : "";
}

function receiptStepRecord(stepId: string | undefined, record: ReceiptRecord | undefined): string {
  if (!stepId || !record?.index.steps.includes(stepId)) return "";
  return `<details class="receipt-record" data-record-step="${esc(stepId)}"${record.open.has(stepId) ? " open" : ""}><summary>Network, page, and console</summary><div class="record-body"></div></details>`;
}

/** A download's address without its query, which on a signed link runs to many lines. The run file keeps the whole URL. */
function fileAddress(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { return value; }
  return url.search ? `${url.origin}${url.pathname}?… (query left out)` : value;
}

/** The files an upload or download moved, each with its full path, size, and SHA-256, and how Bao moved them. */
export function receiptFiles(transfer: FileTransfer | undefined): string {
  if (!transfer) return "";
  const how = transfer.source === "download" ? `Chrome downloaded it${transfer.url ? ` from ${fileAddress(transfer.url)}` : ""}.`
    : transfer.source === "link" ? `Bao fetched the link from ${fileAddress(transfer.url)} with the page's sign-in and did not open a tab.`
    : transfer.source === "pdf-viewer" ? `Chrome showed it as a PDF instead of downloading it, so Bao fetched it from ${fileAddress(transfer.url)} with the page's sign-in.`
      : transfer.source === "file-input" ? "Bao set it on the page's file input."
        : "Bao clicked the target, caught the file chooser it opened, and set it there. No file panel opened.";
  const count = transfer.files.length;
  const verb = transfer.command === "download" ? "Saved" : "Attached";
  // Rows are divs: the step list styles every nested li and every direct div of a step.
  const rows = transfer.files.map((file) => `<div class="receipt-file"><span class="receipt-file-path">${esc(file.path)}</span><span class="receipt-file-facts">${"sha256" in file
    ? `${esc(file.bytes.toLocaleString("en-US"))} bytes · SHA-256 <code>${esc(file.sha256)}</code>`
    : `Bao could not read it after the step: ${esc(file.unread)}`}</span></div>`).join("");
  return `<section class="receipt-files" aria-label="Files"><p>${verb} ${count === 1 ? "1 file" : `${count} files`}. ${esc(how)}</p>${rows}</section>`;
}

function receiptReadBack(run: RunSummary, stepId: string | undefined): string | undefined {
  if (!stepId) return undefined;
  const lines = (run.receipts || []).filter((item) => item.stepId === stepId).map((item) => readBackSentence(item, "compare"));
  return lines.length ? lines.join("\n") : undefined;
}

function receiptInspector(view: ReceiptView, run: RunSummary, record?: ReceiptRecord): string {
  const labels = new Map(view.steps.flatMap((step) => step.id ? [[step.id, step]] as const : []));
  const stored = (run.steps || []) as InspectorStep[];
  if (!stored.length && !view.steps.length) return `<p class="quiet">No step results recorded.</p>`;
  const source: InspectorStep[] = stored.length ? stored : view.steps.map((step) => ({ id: step.id, status: step.status, label: step.label, reason: step.reason }));
  const rows = source.map((step, index) => {
    const viewed = step.id ? labels.get(step.id) : view.steps[index];
    const label = step.native?.command === "tab" ? tabSentence(step.native?.args) : step.label || step.caption?.text || viewed?.label || (run.kind === "capture" ? step.native?.command : undefined) || step.id || "Step";
    const status = receiptStepStatus(step.status || viewed?.status || "unknown", step.id, run);
    const reason = step.reason || receiptReadBack(run, step.id) || viewed?.result;
    const native = step.native;
    const args = shownArgs(label, native);
    const timing = typeof step.startedAt === "number" && typeof run.at === "number" ? receiptClock(step.startedAt - run.at) : "";
    const duration = typeof step.startedAt === "number" && typeof step.endedAt === "number" ? receiptDuration(step.endedAt - step.startedAt) : "";
    const command = [native?.command, ...args, timing, duration].filter(Boolean).join(" · ");
    const search = [label, native?.command, ...args, status, receiptReadBack(run, step.id), step.why].filter(Boolean).join(" ");
    const shot = imageRef(run.id, step.afterShot);
    const shotNote = step.shotNote?.trim() ? plainPictureNote(step.shotNote.trim()) : "";
    const shotAlt = shotNote || label;
    const shotHtml = shot ? shotNote ? `<figure><img src="${shot}" alt="${esc(shotAlt)}"><figcaption>${esc(shotNote)}</figcaption></figure>` : `<img src="${shot}" alt="${esc(label)}">` : "";
    const stderr = (native?.results || []).map((result) => result.stderr?.replace(/^[✗✓]\s*/, "").trim()).find(Boolean);
    const evidenceLine = [native?.command, ...args].filter(Boolean).join(" ");
    const evidence = command || shot || stderr
      ? `<details><summary>Evidence</summary>${evidenceLine ? `<p class="receipt-command">${esc(evidenceLine)}</p>` : ""}${stderr ? `<p>${esc(stderr)}</p>` : ""}${shotHtml}</details>`
      : "";
    return `<li id="receipt-step-${index + 1}" value="${index + 1}" data-step="${index + 1}" data-search="${esc(search)}"${status === "failed" ? " class=\"failed\"" : ""}><div><strong>${esc(label)}</strong>${receiptStatusHtml(status)}</div>${reason ? `<p>${esc(ownerStopText(reason))}</p>` : ""}${command ? `<p class="receipt-command">${esc(command)}</p>` : ""}${step.why ? `<p class="receipt-why"><strong>Why:</strong> ${esc(step.why)}</p>` : ""}${receiptFiles(step.transfer)}${evidence}${receiptStepRecord(step.id, record)}</li>`;
  }).join("");
  return `<h3 id="receipt-step-heading" tabindex="-1">Command inspector</h3><input id="receipt-search" type="search" aria-label="Search commands" placeholder="Search commands, targets, and values"><ol class="receipt-steps" start="1">${rows}</ol>`;
}

/** "10 min 32 s", or "4 s" under a minute. */
function spanWords(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes ? `${minutes} min ${seconds % 60} s` : `${seconds} s`;
}

/** 310k, 1.2k, or 940. */
function tokenWords(count: number): string {
  if (count >= 9_950) return `${Math.round(count / 1000)}k`;
  if (count >= 1000) return `${(count / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(count);
}

/** One measured row: the past run's number, this run's, and how far apart, in the same words. A number Bao does not have reads "not counted". */
function compareRow(label: string, past: number | null, now: number | null, words: (value: number) => string, unit = ""): string {
  const shown = (value: number | null) => value === null ? "not counted" : `${words(value)}${unit}`;
  const apart = past === null || now === null ? "" : past === now ? "same" : `${words(Math.abs(past - now))}${unit} ${now < past ? (label === "Time" ? "less" : "fewer") : "more"}`;
  return `<tr><th scope="row">${esc(label)}</th><td>${esc(shown(past))}</td><td aria-hidden="true">→</td><td>${esc(shown(now))}</td><td class="receipt-apart">${esc(apart)}</td></tr>`;
}

/**
 * The agent's changes against a past run of the same task, sent before it started, under a heading that links that run. Each
 * change opens to its detail and the past steps it names, with their pictures; above them, time, steps and tool output of both runs.
 */
function receiptPlanHtml(run: RunSummary, past: RunSummary | null | undefined): string {
  const plan = run.plan;
  if (!plan?.changes.length) return "";
  const pastName = past ? runName(past) : plan.pastRunId;
  const link = past
    ? `<a href="/?run=${esc(encodeURIComponent(past.id))}">${esc(pastName)}</a>`
    : esc(pastName);
  // The clock alone: "that run from 6 min ago · Nov 30 at 8:55 PM" reads as two times.
  const when = past && typeof past.at === "number" ? `, from ${esc(formatClock(past.at))},` : "";
  const before = past ? runTotals(past) : undefined;
  const now = runTotals(run);
  const compare = before
    ? `<table class="receipt-compare"><caption>Measured by Bao: the past run, then this one</caption><tbody>${compareRow("Time", before.durationMs, now.durationMs, spanWords)}${compareRow("Steps", before.steps, now.steps, String)}${compareRow("Tool output", before.outputTokens, now.outputTokens, tokenWords, " tokens")}</tbody></table>`
    : `<p class="receipt-quiet">The past run is no longer in this Library, so Bao cannot compare the two runs.</p>`;
  const rows = new Map(past ? receiptOutline(past as OutlineRun).chapters.flatMap((chapter) => chapter.rows.map((row) => [row.step, row] as const)) : []);
  const changes = plan.changes.map((change, index) => {
    const steps = !past ? "" : change.steps.map((number) => {
      const row = rows.get(number);
      const picture = imageRef(past.id, past.steps?.[number - 1]?.afterShot);
      const thumb = picture
        ? `<button type="button" class="receipt-thumb has-picture" data-full-picture="${picture}" data-full-label="${esc(`Past run, step ${number}`)}" aria-label="${esc(`Open the picture of past step ${number}`)}"><img src="${picture}" alt="" loading="lazy"></button>`
        : `<span class="receipt-thumb"></span>`;
      return `<li class="receipt-past-step${row?.status === "failed" ? " failed" : ""}">${thumb}<span class="receipt-step-number">${number}</span><span class="receipt-step-line">${esc(keepStreet(row?.line ?? "Not in the past run's record"))}</span>${row ? receiptStatusHtml(row.status) : ""}</li>`;
    }).join("");
    const named = change.steps.length === 1 ? "1 past step" : `${change.steps.length} past steps`;
    const list = past
      ? `<ol class="receipt-past-steps" aria-label="${esc(`Past steps for change ${index + 1}`)}">${steps}</ol>`
      : `<p class="receipt-quiet">${esc(`Past ${change.steps.length === 1 ? "step" : "steps"} ${change.steps.join(", ")}`)}</p>`;
    return `<li><details class="receipt-change" data-change="${index + 1}"><summary><span class="receipt-change-line">${esc(keepStreet(change.summary))}</span><span class="receipt-change-count">${named}</span></summary><p>${esc(change.detail)}</p>${list}</details></li>`;
  }).join("");
  return `<section class="receipt-plan" aria-labelledby="receipt-plan-heading">
    <h3 id="receipt-plan-heading">Changes from ${link}</h3>
    <p class="receipt-quiet">The agent read that run${when} and said what it would do differently before it started.</p>
    ${compare}
    <h4>Agent's changes</h4><ul class="receipt-changes">${changes}</ul>
  </section>`;
}

/** What the receipt shows beside the run itself: which saved files are on this Mac now, and whether Details is open. */
export interface ReceiptShown {
  /** The past run the agent's plan names, when it has one: the stored run, or null when Bao could not read it. */
  past?: RunSummary | null;
  /** By file, in the order the outline lists them. Absent when Bao could not check. */
  onDisk?: readonly boolean[];
  /** Whether the details under the steps are open. */
  detailsOpen?: boolean;
}

/**
 * A run's receipt, in reading order: the goal, what got done, the last recorded page, the step player and list, then
 * the closed Details row after the receipt section, which also takes the evidence viewer.
 * The agent's words are labelled as its words, apart from the files the record holds.
 */
export function runReceipt(view: ReceiptView, name: string, run: RunSummary, record?: ReceiptRecord, shown: ReceiptShown = {}): string {
  const kind = runListKind(run);
  const at = view.run.at === null ? "Time unknown" : formatWhen(view.run.at);
  const calls = view.run.modelCalls;
  const spoken = plainAgentReason(run);
  const ask = spoken ? undefined : view.handoff?.ask || run.envelope?.ask;
  const outline = receiptOutline(run as OutlineRun);
  const unlabeled = view.reason || run.failure?.reason || "";
  const skipUnlabeled = Boolean(outline.claim);
  const recordedKind = kind === "failed" || kind === "timed-out" ? kind : "";
  // The step count lives in the step list; the kicker names model calls only when Bao counted some.
  const meta = calls === null ? "" : ` · ${calls} model call${calls === 1 ? "" : "s"}`;
  const said = outline.claim ? `<p class="receipt-claim"><span class="receipt-label">Agent said</span> ${esc(keepStreet(outline.claim))}</p>` : "";
  // Shown as recorded, word for word. A message of only spaces has nothing to show.
  const prompts = (run.prompts || []).filter((item) => item.trim());
  const asked = prompts.length
    ? `<details class="receipt-asked"><summary>What you asked</summary><p class="receipt-quiet">Your messages, as the agent passed them to Bao.</p>${prompts.map((item) => `<blockquote>${esc(item)}</blockquote>`).join("")}</details>`
    : "";
  const named = isAgentBrowserSession(run) && run.task?.trim()
    ? `<p class="receipt-goal-note">${prompts.length ? "The agent's name for this task." : "The agent's name for this task. Bao has no copy of your own request."}</p>`
    : "";
  const details = receiptBrowsers(run) + receiptHar(run.id, record) + receiptInspector(view, run, record);
  return `<section id="run-receipt" aria-label="Run receipt">
    <header class="receipt-goal"><p class="receipt-kicker"><span class="receipt-recorded-status${recordedKind ? ` run-state ${esc(recordedKind)}` : ""}">Recorded as ${esc(statusLabel(kind))}</span> · ${esc(at)}${meta}</p><h2>${esc(name)}</h2>${named}${said}${asked}
    ${spoken ? `<p class="receipt-reason">${summaryFromAgent(run, spoken, undefined) ? `<span class="receipt-label">Agent said</span> ` : ""}${esc(spoken)}</p>` : ask ? runWaiting(run) ? `<aside class="receipt-handoff"><h3>Needs you</h3><p>${esc(ownerStopText(ask))}</p>${view.handoff?.deadline ? `<p>Deadline: ${esc(view.handoff.deadline)}</p>` : ""}</aside>` : `<h3>${esc(statusLabel(kind))}</h3><p class="receipt-reason">${esc(ownerStopText(ask))}</p>` : ""}
    ${spoken || (isAgentBrowserSession(run) && ask && runWaiting(run)) || skipUnlabeled ? "" : unlabeled ? `<p class="receipt-reason">${esc(ownerStopText(unlabeled))}</p>` : ""}</header>
    ${receiptPlanHtml(run, shown.past)}
    <div class="receipt-top">${receiptDoneHtml(run, outline, shown.onDisk)}${receiptProofHtml(run.id, outline)}</div>
    ${outline.chapters.length ? `<section class="receipt-run" aria-labelledby="receipt-steps-heading"><h3 id="receipt-steps-heading">Steps</h3>${receiptPlayerHtml(run, outline)}${receiptStepsHtml(run, outline)}</section>` : ""}
    <dialog id="receipt-picture" aria-label="Picture"><form method="dialog"><button type="submit">Close</button></form><img alt=""></dialog>
  </section>
  <details class="receipt-details" id="receipt-details"${shown.detailsOpen ? " open" : ""}><summary>Details: browser, trace, and every command</summary><div class="receipt-more">${details}</div><div id="run-evidence-slot"></div></details>`;
}

export function commandItems(): CommandItem[] {
  return [
    ...Object.entries(shellScreens).map(([id, item]) => ({ id, label: item.label, kind: "screen" as const, screen: id, hint: "Go" })),
    { id: "theme", label: "Toggle appearance", kind: "theme", hint: "Light or dark" },
  ];
}

export function paletteList(items: CommandItem[], query: string, active: number): string {
  const q = query.trim().toLowerCase();
  const shown = items.filter((item) => !q || item.label.toLowerCase().includes(q));
  const rows = shown.map((item, index) =>
    `<button type="button" class="hit ${index === active ? "on" : ""}" data-command="${esc(item.id)}">${esc(item.label)} <span class="quiet">${esc(item.hint || "")}</span></button>`).join("");
  return rows || `<p class="quiet">No matches.</p>`;
}

export function paletteView(items: CommandItem[], query: string, active: number): string {
  return `<div class="panel" role="dialog" aria-label="Commands">
    <input id="palette-input" placeholder="Jump to a screen" value="${esc(query)}" aria-label="Command">
    <div id="palette-list">${paletteList(items, query, active)}</div>
  </div>`;
}
