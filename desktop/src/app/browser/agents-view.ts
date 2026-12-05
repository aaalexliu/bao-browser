// The copy for each agent row, shared by the welcome tour's Connect page and Settings > Agents.

import type { AgentRow } from "../config/agents";
import type { TargetId } from "../config/setup";
import { esc } from "./views";

const NAMES: Record<TargetId, string> = {
  "claude-code": "Claude Code",
  codex: "Codex and ChatGPT",
  "claude-desktop": "Claude Desktop",
  cursor: "Cursor",
};

function capital(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

function sentence(text: string): string {
  return capital(text.trim()).replace(/(?<![.!?])$/, ".");
}

/** The agent's name, with an id the Connect button names itself by. */
export function agentName(row: AgentRow): string {
  return `<b id="agent-${row.id}-name">${NAMES[row.id]}</b>`;
}

/** One line under the name: what Bao found, what to restart, or why Connect failed. */
export function agentStatus(row: AgentRow): string {
  const text = row.error ? sentence(row.error)
    : row.state === "connected" ? row.restart ? `${capital(row.restart)} to use Bao.` : "Bao is set up here."
    : row.state === "missing" ? "Not found on this Mac."
    : row.state === "other" ? "Set up for another copy of Bao."
    : row.blocked ? `Found, but it ${row.blocked}.`
    : "Found on this Mac.";
  return `<p id="agent-${row.id}-status" tabindex="-1"${row.error ? ' class="agent-error"' : ""}>${esc(text)}</p>`;
}

/** ✓ Connected, or Connect for an agent Bao found. The status line says the rest. */
export function agentControl(row: AgentRow): string {
  if (row.state === "connected") return `<span class="tour-allowed">✓ Connected</span>`;
  if (row.state === "missing" || row.blocked) return "";
  return `<button id="agent-connect-${row.id}" type="button" data-agent-connect="${row.id}" aria-describedby="agent-${row.id}-name agent-${row.id}-status">Connect</button>`;
}
