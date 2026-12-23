import type { Settings } from "../../v1/store";
import type { UpdateOff, UpdateStatus } from "../host/update";
import { controlKey } from "../../v1/visible-copy";
import type { AgentRow } from "../config/agents";
import { agentControl, agentName, agentStatus } from "./agents-view";
import type { SavedSite } from "./logins-view";
import { esc, htmlEsc, icon as shellIcon, type ShellState } from "./views";

interface SettingsView {
  settings?: Pick<Partial<Settings>, "welcomeTour">;
  helper?: ShellState["helper"];
  chromeAccess?: ShellState["chromeAccess"];
  sites: SavedSite[];
  /** From /api/agents. Undefined until it answers. */
  agents?: readonly AgentRow[] | undefined;
  update?: UpdateStatus;
}

const sections = [
  ["perm", "hand", "Mac permissions"],
  ["agents", "agent", "Agents"],
  ["logins", "key", "Logins"],
  ["updates", "update", "Updates"],
  ["tour", "flag", "Welcome tour"],
] as const;

function icon(name: string): string {
  const shapes: Record<string, string> = {
    agent: '<path d="M2.5 3.75a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7l-2.75 2.5v-2.5h-.75a1 1 0 0 1-1-1Z"/><path d="M5.5 5.75h5M5.5 7.75h3"/>',
    hand: '<path d="M5.25 8.5V3.75a1 1 0 0 1 2 0V7.5M7.25 7V2.75a1 1 0 0 1 2 0V7M9.25 7V3.75a1 1 0 0 1 2 0v4.5M11.25 6.5a1 1 0 0 1 2 0v2.75a4.75 4.75 0 0 1-4.75 4.75h-.4a4.1 4.1 0 0 1-3.3-1.66L2.9 9.85a1 1 0 0 1 1.5-1.3l.85.95"/>',
    eye: '<path d="M1.75 8s2.25-4.25 6.25-4.25S14.25 8 14.25 8 12 12.25 8 12.25 1.75 8 1.75 8Z"/><circle cx="8" cy="8" r="1.75"/>',
    key: '<circle cx="5.25" cy="10.75" r="2.5"/><path d="m7 9 6-6M11 5l1.5 1.5M9.5 6.5 11 8"/>',
    folder: '<path d="M2.25 4.75a1 1 0 0 1 1-1h3l1.5 1.5h5a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1h-9.5a1 1 0 0 1-1-1Z"/>',
    flag: '<path d="M3.75 14V2.75M3.75 3h8.5l-1.75 3 1.75 3h-8.5"/>',
    update: '<circle cx="8" cy="8" r="5.75"/><path d="M8 5v5.5M5.75 8.5 8 10.75l2.25-2.25"/>',
    globe: '<circle cx="8" cy="8" r="5.75"/><path d="M2.25 8h11.5M8 2.25c1.6 1.6 2.4 3.5 2.4 5.75S9.6 12.15 8 13.75C6.4 12.15 5.6 10.25 5.6 8S6.4 3.85 8 2.25Z"/>',
  };
  return `<span class="settings-icon"><svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${shapes[name]}</svg></span>`;
}

export function settingsIndex(view: SettingsView): string {
  const mac = view.helper?.platform === "darwin";
  const summaries = [
    !mac ? "Mac only" : chromeDenied(view) ? "Chrome's folder not allowed" : view.helper?.accessibility ? "Device Control and Data Access allowed" : "Optional for Running Chrome and native apps",
    agentsSummary(view.agents),
    `${view.sites.length} ${view.sites.length === 1 ? "site" : "sites"} from your Chrome`,
    updateSummary(view.update),
    view.settings?.welcomeTour === "finished" ? "Finished" : view.settings?.welcomeTour === "skipped" ? "Skipped" : "Not finished",
  ];
  const shown = sections.map((section, i) => [...section, summaries[i]] as const);
  return `<header class="pane-bar"><button id="sidebar-toggle" type="button" aria-label="Show sidebar" aria-haspopup="dialog" aria-controls="sidebar-dialog">${shellIcon("sidebar")}</button><h1>Settings</h1></header>
    <nav class="settings-index" aria-label="Settings sections">${shown.map(([id, glyph, title, summary], i) => `<a href="#set-${id}" data-settings-jump="${id}"${i === 0 ? ' aria-current="true"' : ""}>${icon(glyph)}<span><b>${title}</b><span class="settings-subtitle">${esc(summary)}</span></span></a>`).join("")}</nav>`;
}

function agentsSummary(agents: SettingsView["agents"]): string {
  if (!agents) return "Connect your agent";
  const connected = agents.filter((agent) => agent.state === "connected").length;
  return connected ? `${connected} connected` : "None connected";
}

const updateOff: Record<UpdateOff, string> = {
  "no-app": "This copy runs outside Bao.app, so it gets no in-app updates.",
  unsigned: "This build is not a signed Bao release, so it gets no in-app updates.",
  "read-only": "Bao can't replace itself in this folder, so it gets no in-app updates. Move Bao.app to Applications.",
  "no-window": "This copy runs outside Bao's window, so it gets no in-app updates.",
};

function updateSummary(update: UpdateStatus | undefined): string {
  if (!update) return "";
  const version = update.version ? `Bao ${update.version}` : "Bao";
  if (update.off !== null) return `${version}, no in-app updates`;
  if (update.ready) return `Bao ${update.ready.version} is ready`;
  if (update.checking) return `${version}, checking…`;
  if (update.last?.error) return `${version}, last check failed`;
  return update.last ? `${version}, up to date` : version;
}

/** 5:40 PM today, or Dec 6, 5:40 PM on another day. */
function checkedAt(at: number): string {
  const when = new Date(at);
  const time = when.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return when.toDateString() === new Date().toDateString() ? time : `${when.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
}

/**
 * The installed version, what the last check found, and Check for updates, like a Mac app's Check for Updates. A ready
 * release gets the same Update action as the sidebar pill. A build that never updates itself says why and has no button.
 */
function updateRow(update: UpdateStatus | undefined): string {
  if (!update) return "";
  const title = `<b id="update-version">${update.version ? `Bao ${esc(update.version)}` : "Bao"}</b>`;
  if (update.off !== null) return row(`${title}<p id="update-result">${updateOff[update.off]}</p>`, "", "update");
  const { checking, last, ready } = update;
  // A ready release stays after a later check, so its line carries that check's time and any failure too.
  const lastLine = !last ? "" : last.error ? `The last check failed at ${checkedAt(last.at)}: ${esc(last.error)}.` : `Checked at ${checkedAt(last.at)}.`;
  const result = ready?.phase === "installing" ? `Installing Bao ${esc(ready.version)}…`
    : checking ? checking.downloading ? `Downloading Bao ${esc(checking.downloading)}…` : "Checking for updates…"
    : ready ? `Bao ${esc(ready.version)} is ready. Bao restarts to install it. ${lastLine}`.trimEnd()
    : last?.error ? lastLine
    : last ? `Bao is up to date. ${lastLine}`
    : "Bao has not checked for updates yet.";
  // aria-disabled, not disabled, so a click keeps keyboard focus on the button while the check runs.
  const busy = Boolean(checking) || ready?.phase === "installing";
  const install = ready?.phase === "ready" ? '<button id="settings-update" type="button">Update</button>' : "";
  return row(`${title}<p id="update-result">${result}</p>`,
    `${install}<button id="check-updates" type="button"${busy ? ' aria-disabled="true"' : ""}>Check for updates</button>`, "update");
}

function chromeDenied(view: SettingsView): boolean {
  return view.chromeAccess?.state === "denied" || view.chromeAccess?.state === "unreadable";
}

/** Files & Folders > Bao > Google Chrome: why Bao asks, whether it can read the folder now, and the pane that turns it on. */
function chromeFolderRow(view: SettingsView): string {
  const access = view.chromeAccess;
  if (view.helper?.platform !== "darwin" || !access || access.state === "missing") return "";
  const allowed = access.state === "allowed";
  const app = access.app ?? "Bao";
  // An ad-hoc grant names one build, so after an update the switch can look on and not apply.
  const again = app === "Bao" && !access.certSigned ? " If it is on, turn it off and on again: macOS ties it to one build of Bao." : "";
  const fix = allowed ? "" : `<p>Turn on ${esc(app)} &gt; Google Chrome in Files &amp; Folders.${again}</p>`;
  const agents = access.certSigned ? "Agents that start Bao use this switch too." : app === "Bao" ? "Agents use their own app's switch, such as ChatGPT for Codex." : "";
  return row(
    `<b>Google Chrome's folder</b><p>Optional. Lets Bao import a site's sign-in from Chrome and use Running Chrome. macOS 27 and later ask first.${agents ? ` ${agents}` : ""}</p>${fix}`,
    `<span class="settings-permission${allowed ? " allowed" : ""}">${allowed ? "✓ Allowed" : "Not allowed"}</span><button id="chrome-folder-setup" type="button" class="mac-permissions-setup">Set up</button>`, "folder");
}

function row(copy: string, control: string, glyph = ""): string {
  return `<div class="settings-row">${glyph ? icon(glyph) : ""}<div class="settings-copy">${copy}</div><div class="settings-control">${control}</div></div>`;
}

function group(id: string, title: string, rows: string): string {
  return `<h3 class="settings-heading" id="set-${id}" tabindex="-1">${title}</h3><div class="settings-group">${rows}</div>`;
}

export function settingsScreen(view: SettingsView, advanced: string): string {
  const mac = view.helper?.platform === "darwin";
  const helper = view.helper?.label === "helper available";
  const accessibility = mac && helper ? view.helper?.accessibility ? "Allowed" : "Not allowed" : mac ? "Helper unavailable" : "Mac only";
  const sites = view.sites.map((site) => row(
    `<b>${esc(site.origin.replace(/^https?:\/\//, ""))}</b><p>${site.signedIn === false ? "Needs sign-in." : site.lastProbeLabel ? `Last checked ${esc(site.lastProbeLabel)}.` : "Saved login."} Bao reads this site's login only.</p>`,
    `<button id="remove-login-${htmlEsc(controlKey(site.origin))}" type="button" data-remove="${htmlEsc(controlKey(site.origin))}" aria-label="Remove the ${esc(site.origin)} login">Remove…</button>`, "globe")).join("");
  return `<section id="settings" aria-label="Settings">
    ${group("perm", "Mac permissions", chromeFolderRow(view) + row(
      `<b>Device Control and Data Access</b><p>${mac ? "Ticks Chrome's remote-debugging box and presses Chrome's Allow, so agents can use the Chrome you're signed in to. Bao profiles and Chrome copies do not need it." : "Native Mac app control uses this permission on macOS. It does not apply on Linux."}</p>`,
      `<span class="settings-permission${view.helper?.accessibility && mac ? " allowed" : ""}">${view.helper?.accessibility && mac ? "✓ " : ""}${accessibility}</span>${mac ? '<button id="device-control-setup" type="button" class="mac-permissions-setup">Set up</button>' : ''}`, "hand")
      + row(`<b>Screen Recording</b><p>${mac ? "Lets Bao's helper capture app windows for pictures and native-app control. Chrome screenshots do not need it." : "Mac window capture uses this permission on macOS. It does not apply on Linux."}</p>`,
        `<span class="settings-permission">${mac ? "Not checked" : "Mac only"}</span>${mac ? '<a id="screen-recording-settings" class="button" href="x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture">Open System Settings</a>' : ""}`, "eye"))}
    ${group("agents", "Agents", view.agents
      ? view.agents.map((agent) => row(`${agentName(agent)}${agentStatus(agent)}`, agentControl(agent), "agent")).join("")
      : row(`<p role="status">Looking for agents on this Mac…</p>`, ""))}
    ${group("logins", "Logins", sites + row(`<p>Bring in one site's login from your Chrome, so runs start signed in.</p>`, `<button id="import-login" type="button" data-screen="logins">Import a login…</button>`))}
    ${group("updates", "Updates", updateRow(view.update))}
    ${group("tour", "Welcome tour", row(
      `<p>What Bao does, the Mac permissions it needs, and connecting your agent.</p>`,
      `<button id="show-welcome-tour" type="button">Show the welcome tour</button>`, "flag"))}
    <p id="settings-feedback" role="status"></p>
    <details class="settings-advanced" id="settings-advanced"><summary id="settings-advanced-summary">Technical details</summary>${advanced}</details>
  </section>`;
}
