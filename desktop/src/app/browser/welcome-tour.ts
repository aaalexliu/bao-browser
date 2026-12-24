import type { AgentRow } from "../config/agents";
import { agentControl, agentIcon, agentName, agentStatus } from "./agents-view";
import type { MacGrant } from "../../mac/mac-permissions";
import { baoMark, esc, type ShellState } from "./views";
import { firstPrompt } from "../first-prompt";

export interface TourGrants {
  mac: boolean;
  accessibility: boolean;
  chrome?: boolean | undefined;
  agents?: readonly AgentRow[] | undefined;
}

export function tourGrants(state: Pick<ShellState, "helper" | "chromeAccess">): TourGrants {
  const mac = state.helper?.platform === "darwin";
  const folder = state.chromeAccess?.state;
  return {
    mac,
    accessibility: mac && state.helper?.accessibility === true,
    chrome: !mac || !folder || folder === "missing" ? undefined : folder === "allowed",
  };
}

export interface TourPage {
  id: string;
  next: string;
  body(grants: TourGrants, asked: ReadonlySet<MacGrant>): string;
  shown?(grants: TourGrants): boolean;
  ready?(grants: TourGrants): boolean;
  locked?: string;
}

const glyphs: Record<string, string> = {
  agent: '<path d="M3 4.5A1.5 1.5 0 0 1 4.5 3h11A1.5 1.5 0 0 1 17 4.5v7a1.5 1.5 0 0 1-1.5 1.5H9l-3.5 3v-3h-1A1.5 1.5 0 0 1 3 11.5Z"/><path d="M7 7.25h6M7 9.75h4"/>',
  chrome: '<rect x="2.5" y="3.5" width="15" height="13" rx="2"/><path d="M2.5 7h15"/><circle cx="5" cy="5.25" r=".4" fill="currentColor"/><circle cx="6.75" cy="5.25" r=".4" fill="currentColor"/><path d="m8 10.5 1.5 4 .9-1.6 1.6 1.6.9-.9-1.6-1.6 1.6-.9Z"/>',
  receipt: '<path d="M5 2.5h10v15l-1.67-1.25L11.67 17.5 10 16.25 8.33 17.5 6.67 16.25 5 17.5Z"/><path d="M7.5 6.5h5M7.5 9.5h5M7.5 12.5h3"/>',
  hand: '<path d="M6.5 10.5V4.75a1.25 1.25 0 0 1 2.5 0V9.5M9 9V3.5a1.25 1.25 0 0 1 2.5 0V9M11.5 9V4.75a1.25 1.25 0 0 1 2.5 0v5.5M14 8.5a1.25 1.25 0 0 1 2.5 0V12a5.75 5.75 0 0 1-5.75 5.75h-.5a5 5 0 0 1-4-2L3.6 12.6a1.25 1.25 0 0 1 1.9-1.6l1 1.1"/>',
  folder: '<path d="M2.75 5.5a1.25 1.25 0 0 1 1.25-1.25h3.75l1.75 1.75h6.5a1.25 1.25 0 0 1 1.25 1.25v7.5a1.25 1.25 0 0 1-1.25 1.25H4a1.25 1.25 0 0 1-1.25-1.25Z"/>',
};

function glyph(name: string): string {
  return `<span class="tour-glyph"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${glyphs[name]}</svg></span>`;
}

const nextSteps: Record<MacGrant, string> = {
  accessibility: "Turn on Bao in System Settings, then come back here.",
  chrome: "Under Bao, turn on Google Chrome in System Settings, then come back here.",
};

function grantRow(grant: MacGrant, name: string, tag: string, purpose: string, allowed: boolean, asked: boolean): string {
  const control = allowed
    ? `<span class="tour-allowed">✓ Allowed</span>`
    : `<button type="button"${grant === "accessibility" && !asked ? ' class="primary"' : ""} data-tour-allow="${grant}" aria-describedby="tour-${grant}-name">${asked ? "Open Settings" : "Allow"}</button>`;
  return `<li class="tour-row" data-grant="${grant}">${glyph(grant === "accessibility" ? "hand" : "folder")}<div><b id="tour-${grant}-name">${esc(name)}</b> <span class="tour-tag">${tag}</span><p>${esc(asked && !allowed ? nextSteps[grant] : purpose)}</p></div>${control}</li>`;
}

export function agentPrompt(task: string): string {
  const text = task.trim().replace(/^use bao to\s+/i, "");
  if (!text) return "";
  const lead = /^[A-Z][a-z]/.test(text) ? text[0]!.toLowerCase() + text.slice(1) : text;
  return `Use Bao to ${lead}${/[.!?]$/.test(lead) ? "" : "."}`;
}

const welcomeTourPages: readonly TourPage[] = [
  {
    id: "welcome",
    next: "Get started",
    body: () => `${baoMark("tour-mark")}<h2 id="tour-title" tabindex="-1">Welcome to Bao</h2>
      <p class="tour-lede">Bao lets your AI agent use your own Chrome, and keeps a receipt of what it did.</p>`,
  },
  {
    id: "how",
    next: "Continue",
    body: () => `<h2 id="tour-title" tabindex="-1">How Bao works</h2>
      <ol class="tour-steps">
        <li>${glyph("agent")}<div><b>Your agent asks</b><p>Ask Claude, Codex or another agent to do something on the web.</p></div></li>
        <li>${glyph("chrome")}<div><b>Bao drives your Chrome</b><p>It works in tabs of its own, in the Chrome you're signed in to.</p></div></li>
        <li>${glyph("receipt")}<div><b>Each run leaves a receipt</b><p>Runs shows every step with pictures, so you can check the work.</p></div></li>
      </ol>`,
  },
  {
    id: "permissions",
    next: "Continue",
    shown: (grants) => grants.mac,
    ready: (grants) => grants.accessibility,
    locked: "Allow Device Control and Data Access to continue.",
    body: (grants, asked) => `<h2 id="tour-title" tabindex="-1">Allow Bao to use your Chrome</h2>
      <p class="tour-lede">System Settings asks you to turn these on. Each row turns to Allowed by itself.</p>
      <ul class="tour-rows">
        ${grantRow("accessibility", "Device Control and Data Access", "Required", "Ticks Chrome's remote-debugging box and presses Chrome's Allow, so your agent can use the Chrome you're signed in to.", grants.accessibility, asked.has("accessibility"))}
        ${grants.chrome === undefined ? "" : grantRow("chrome", "Google Chrome's data", "Optional", "Finds your Chrome profiles, and copies a site's sign-in into Bao's own browser when you ask.", grants.chrome, asked.has("chrome"))}
      </ul>`,
  },
  {
    id: "agents",
    next: "Continue",
    body: (grants) => `<h2 id="tour-title" tabindex="-1">Connect your agent</h2>
      <p class="tour-lede">Connect lets that agent use Bao. Connect the ones you use, now or later in Settings.</p>
      ${grants.agents
        ? `<ul class="tour-rows" id="tour-agents">${grants.agents.map((row) => `<li class="tour-row" data-agent="${row.id}">${agentIcon(row)}<div>${agentName(row)}${agentStatus(row)}</div>${agentControl(row)}</li>`).join("")}</ul>`
        : `<p class="tour-note" role="status">Looking for agents on this Mac…</p>`}`,
  },
  {
    id: "try",
    next: "Done",
    body: () => `<h2 id="tour-title" tabindex="-1">Try your own workflow</h2>
      <p class="tour-lede">Ask your agent for something you do in Chrome.</p>
      <ul class="tour-steps">
        <li>${glyph("agent")}<div><b>Say "use Bao"</b><p>Then your agent uses Bao, not a browser of its own.</p></div></li>
        <li>${glyph("chrome")}<div><b>You stay signed in</b><p>Bao uses the Chrome you're signed in to.</p></div></li>
        <li>${glyph("receipt")}<div><b>Check the receipt</b><p>Each run's receipt is in Runs.</p></div></li>
      </ul>
      <div class="tour-try">
        <p class="tour-try-label">Start with this one</p>
        <div class="tour-prompt"><code id="tour-sample">${esc(firstPrompt)}</code><button type="button" data-tour-copy="sample" aria-describedby="tour-sample">Copy</button></div>
        <p class="tour-note" id="tour-sample-copied" role="status"></p>
        <label class="tour-try-label" for="tour-task">Or write your own</label>
        <div class="tour-prompt"><textarea id="tour-task" rows="2" placeholder="check my order status on amazon.com" aria-describedby="tour-task-help"></textarea><button type="button" data-tour-copy="task">Copy for your agent</button></div>
        <p class="tour-note" id="tour-task-help">Bao adds "Use Bao to" at the start.</p>
        <p class="tour-note" id="tour-task-copied" role="status"></p>
      </div>`,
  },
];

export function shownTourPages(grants: TourGrants, pages: readonly TourPage[] = welcomeTourPages): TourPage[] {
  return pages.filter((page) => page.shown?.(grants) ?? true);
}

export function welcomeTourView(id: string, grants: TourGrants, asked: ReadonlySet<MacGrant>, pages: readonly TourPage[] = welcomeTourPages): string {
  const shown = shownTourPages(grants, pages);
  const index = Math.max(0, shown.findIndex((page) => page.id === id));
  const page = shown[index]!;
  const last = index === shown.length - 1;
  const ready = page.ready?.(grants) ?? true;
  const dots = shown.map((item) => `<i${item === page ? ' class="on"' : ""}></i>`).join("");
  return `<section id="welcome-tour" data-tour-page="${esc(page.id)}" aria-labelledby="tour-title">
    <div class="tour-card">
      <div class="tour-body">${page.body(grants, asked)}</div>
      <div class="tour-actions">
        <button type="button" data-tour="next"${ready ? ' class="primary"' : ' disabled aria-describedby="tour-locked"'}>${last ? "Done" : esc(page.next)}</button>
        <p id="tour-locked" class="tour-note">${ready || !page.locked ? "" : esc(page.locked)}</p>
      </div>
      <div class="tour-foot">
        ${index ? '<button type="button" class="link" data-tour="back">Back</button>' : "<span></span>"}
        <div class="tour-dots" role="img" aria-label="Page ${index + 1} of ${shown.length}">${dots}</div>
        <button type="button" class="link" data-tour="skip">Skip</button>
      </div>
    </div>
  </section>`;
}
