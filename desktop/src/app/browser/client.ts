// Desktop window. Talks only to this machine's bao server.

import { activePolling, createStatePoller } from "./state-poll";
import { shellScreen, shellScreens, type Screen } from "./shell-navigation";
import type { OpenedView } from "../host/deeplink";
import { bindDesktopMcp, desktopMcpSettings } from "./desktop-mcp-view";
import { settingsIndex, settingsScreen } from "./settings-view";
import { agentPrompt, shownTourPages, tourGrants, welcomeTourView } from "./welcome-tour";
import { firstPrompt } from "../first-prompt";
import type { MacGrant } from "../host/mac-permissions";
import type { AgentRow } from "../config/agents";
import { expandControlKey } from "../../v1/visible-copy";
import type { inspectRunView } from "../../mcp/run-view";
import { stepRecordBody } from "./step-record-html";
import { bindReceiptPlayer } from "./receipt-player";
import type { RunRecordIndex, StepRecordView } from "../host/step-record-view";
import type { Settings } from "../../v1/store";
import { livePageFromQuery, liveSessionView, screenFromQuery } from "./live-view";
import type { LiveSessionRecord } from "../../cdp-live/live-record";
import { emptyLogin, loginAct, loginsScreen, preferredDirectory, type LoginForm, type SavedSite } from "./logins-view";
import type { PublicImportResult, PublicPreview } from "../../login-import/types";
import { actBar, commandItems, esc, importCard, consolePane, runConsoleLines, networkPane, paletteList, paletteView, rail, shellList, runsWelcome, connectionError, runReceipt, receiptError, runName, runAttention, shellAttentionCount, runViewer, productWindowTitle, type CommandItem, type ImportPending, type RunSummary, type ShellState } from "./views";

let state: ShellState & {
  settings?: Partial<Settings>;
  opened?: OpenedView | null;
  liveSession?: LiveSessionRecord | null;
  librarySplits?: string[];
  home?: string;
} = {};
let settingsSection = "perm";
let settingsFeedback = "";
let screen: Screen = screenFromQuery(location.search) || "runs";
let openRun = "";
let selectedStep = "";
let renderKey = "";
let stateLoaded = false;
let initialConnectionError = false;
let stateError = "";
let receiptOffset = 0;
const openRecords = new Set<string>();
const recordViews = new Map<string, StepRecordView | "missing">();
let receiptQuery = "";
let receiptSearchSelection: { start: number; end: number } | null = null;
let evidenceOpen = false;
let receiptDetailsOpen = false;
let runRequest = 0;
/** The HTML each run host shows now, so that loadRun redraws only the part that changed. */
const shownRun = new WeakMap<HTMLElement, { receipt: string; evidence: string }>();
let renderedDetail = "";
let railHtmlKey = "";
let listHtmlKey = "";
let paletteOpen = false;
let paletteQuery = "";
let paletteActive = 0;
let theme: "light" | "dark" = "light";
let login: LoginForm = emptyLogin();
let pendingSeek: number | undefined;
let seenOpen = "";
/** The welcome tour page on screen in place of the Runs page, or empty while the tour is closed. */
let tourPage = "";
/** Grants whose Allow the tour sent to System Settings, so the row offers Open Settings next. */
const tourAsked = new Set<MacGrant>();
/** The task the owner is writing on the tour's last page, kept when a state poll redraws the page. */
let tourTask = "";
/** The note under the tour's last Copy, kept when a state poll redraws the page. */
let tourNote: { box: "sample" | "task"; text: string } | undefined;
/** Why the last Update click did not start the update, shown under the footer until the next click. */
let updateNote = "";
/** The agent rows the tour's Connect page and Settings show, read when either opens. */
let agents: AgentRow[] | undefined;
try {
  theme = localStorage.getItem("bao-theme") === "dark" ? "dark" : "light";
} catch { /* private mode */ }
const railEl = () => document.getElementById("rail")!;
const actEl = () => document.getElementById("act")!;
const mainEl = () => document.getElementById("main")!;
let keyboardInput = false;
function focusMain(options?: FocusOptions): void {
  mainEl().dataset.keyboardFocus = String(keyboardInput);
  mainEl().focus(options);
}
document.addEventListener("pointerdown", () => {
  keyboardInput = false;
  mainEl().dataset.keyboardFocus = "false";
}, true);
document.addEventListener("keydown", (event) => {
  if (event.metaKey || event.ctrlKey || (event.altKey && event.key !== "Tab")) return;
  if (!["Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"].includes(event.key)) return;
  keyboardInput = true;
  mainEl().dataset.keyboardFocus = "true";
}, true);

let chromeProfiles: { directory: string; name: string; email: string }[] = [];

async function loadChromeProfiles(): Promise<void> {
  const profiles = await fetch("/api/chrome-profiles").then(async (response) => response.ok ? response.json() as { profiles?: typeof chromeProfiles } : undefined).catch(() => undefined);
  const nextProfiles = profiles?.profiles || [];
  if (JSON.stringify(nextProfiles) === JSON.stringify(chromeProfiles)) return;
  chromeProfiles = nextProfiles;
  renderKey = "";
  await refresh();
}

function refresh(): Promise<void> {
  return statePoller.refresh();
}

async function refreshState(): Promise<void> {
  try {
    await loadState();
  } catch (error) {
    if (!stateLoaded && !initialConnectionError) {
      initialConnectionError = true;
      render();
    }
    throw error;
  }
}

async function loadState(): Promise<void> {
  try {
    const stored = localStorage.getItem("bao-theme");
    if (stored === "dark" || stored === "light") theme = stored;
  } catch { /* private mode */ }
  stateError = "";
  const response = await fetch("/api/state");
  if (!response.ok) {
    const answer = await response.json().catch(() => ({})) as { error?: unknown };
    stateError = typeof answer.error === "string" ? answer.error : "";
    throw new Error(`state request failed: ${response.status}`);
  }
  const recovering = initialConnectionError;
  const firstLoad = !stateLoaded;
  state = (await response.json()) as typeof state;
  stateLoaded = true;
  initialConnectionError = false;
  const opened = state.opened;
  if (opened) {
    const token = `receipt:${opened.id}:${opened.request}`;
    if (token !== seenOpen) {
      seenOpen = token;
      selectRun(opened.id);
    }
  }
  // `/?run=<id>` opens that run's receipt. The trace view links back with it.
  const asked = firstLoad ? new URLSearchParams(location.search).get("run") : null;
  if (asked && state.runs?.some((run) => run.id === asked)) selectRun(asked);
  else if (screen === "runs" && !opened && !tourPage) selectDefaultRun();
  // First open: a Library that never finished or skipped the tour, with no runs yet.
  if (firstLoad && screen === "runs" && !opened && !asked && !state.settings?.welcomeTour && !state.runs?.length) {
    tourPage = shownTourPages(tourGrants(state))[0]!.id;
  }
  const key = JSON.stringify({
    pending: state.pendingImport,
    settings: state.settings,
    runs: (state.runs || []).map((run) => ({
      id: run.id, workflowId: run.workflowId, status: run.status, envelopeStatus: run.envelope?.status,
      at: run.at, kind: run.kind, modelCalls: run.modelCalls,
      envelope: run.envelope, failure: run.failure,
    })),
    day: new Date().toDateString(),
    helper: state.helper,
    chromeAccess: state.chromeAccess?.state,
    tourPage,
    agents,
    live: state.liveSession ? { status: state.liveSession.status, updatedAt: state.liveSession.updatedAt, n: state.liveSession.audit.length } : null,
    update: state.update,
    // Step selection stays out of this key. The run viewer owns it, and a poll rebuild would drop the video seek.
    screen,
    openRun,
    opened: state.opened,
  });
  paintDockBadge();
  if (key === renderKey) return;
  renderKey = key;
  render(!firstLoad);
  if (recovering) focusMain({ preventScroll: true });
}

function render(focusDetail = true): void {
  applyTheme();
  if (screen === "logins") readLoginForm();
  const railHtml = rail(state, screen);
  const focused = document.activeElement as HTMLElement | null;
  // A rebuild refocuses a Settings control by its id, so every focusable Settings control needs one.
  const settingsFocus = screen === "settings" && focused?.closest("#settings") ? focused.id : "";
  const settingsFocusVisible = Boolean(settingsFocus && focused?.matches(":focus-visible"));
  const settingsDetails = screen === "settings" ? [...document.querySelectorAll<HTMLDetailsElement>("#settings details[id][open]")].map((details) => details.id) : [];
  const settingsDrafts = screen === "settings" ? [...document.querySelectorAll<HTMLInputElement | HTMLSelectElement>("#settings [data-settings-draft]")].filter((input) => {
    return input.dataset.settingsEdited === "true" || (input instanceof HTMLSelectElement
      ? input.value !== (([...input.options].find((option) => option.defaultSelected) ?? input.options[0])?.value ?? "")
      : input.type === "checkbox" || input.type === "radio" ? input.checked !== input.defaultChecked : input.value !== input.defaultValue);
  }).map((input) => [input.id, input instanceof HTMLInputElement && (input.type === "checkbox" || input.type === "radio") ? input.checked : input.value, input.dataset.settingsEdited === "true"] as const) : [];
  const focusedNav = focused?.closest("#rail, #screen-list");
  const focusedRun = focused?.dataset.openRun;
  const focusedRunGroup = focused?.closest("section")?.getAttribute("aria-label");
  const focusSelector = !focusedNav ? "" : focused?.id ? `#${focused.id}` : focused?.dataset.screen ? `#${focusedNav.id} button[data-screen="${focused.dataset.screen}"]` : "";
  const runsScroll = document.getElementById("runs")?.scrollTop || 0;
  const runsPlace = shellScreens[shellScreen(screen)].place === "runs";
  const touring = screen === "runs" && Boolean(tourPage) && !initialConnectionError;
  const tourFocus = touring && focused?.closest("#welcome-tour") ? focused.id ? `#${focused.id}` : focused.dataset.tour ? `[data-tour="${focused.dataset.tour}"]` : focused.dataset.tourAllow ? `[data-tour-allow="${focused.dataset.tourAllow}"]` : focused.dataset.tourCopy ? `[data-tour-copy="${focused.dataset.tourCopy}"]` : "" : "";
  document.getElementById("app")!.dataset.tour = String(touring);
  document.getElementById("app")!.dataset.runsDetail = screen === "run" || screen === "live" ? "true" : "false";
  document.getElementById("content")!.classList.toggle("runs-content", runsPlace);
  document.getElementById("content")!.classList.toggle("settings-content", screen === "settings");
  if (railHtmlKey !== railHtml) {
    railEl().innerHTML = railHtml;
    railHtmlKey = railHtml;
  }
  const list = document.getElementById("screen-list")!;
  const listHtml = screen === "settings" ? settingsIndex({ ...state, sites: login.saved, agents }) : shellList(screen, state, screen === "run" ? openRun : "", !initialConnectionError);
  if (listHtmlKey !== listHtml) {
    list.innerHTML = listHtml;
    listHtmlKey = listHtml;
    const runs = document.getElementById("runs");
    if (runs) runs.scrollTop = runsScroll;
    if (focusedRun) {
      const copies = [...list.querySelectorAll<HTMLElement>("[data-open-run]")].filter((row) => row.dataset.openRun === focusedRun);
      const target = copies.find((row) => row.closest("section")?.getAttribute("aria-label") === focusedRunGroup) || copies[0];
      target?.focus();
    }
  }
  if (focusSelector && !focused?.isConnected) document.querySelector<HTMLElement>(focusSelector)?.focus();
  document.getElementById("screen-title")!.textContent = shellScreens[shellScreen(screen)].label;
  const importAsk = screen === "logins" ? loginAct(login) : "";
  actEl().innerHTML = (importAsk || actBar(state)) + importCard(state.pendingImport as ImportPending);
  // The open receipt stays: loadRun redraws it only when what it shows changed.
  const keepRun = screen === "run" && document.getElementById("run-host")?.dataset.run === openRun;
  if (!keepRun) {
    const body = initialConnectionError ? connectionError(stateError)
      : touring ? welcomeTourView(tourPage, { ...tourGrants(state), agents }, tourAsked)
      : screen === "runs" ? runsWelcome(Boolean(state.runs?.length))
      : screen === "live" ? liveSessionView(state.liveSession, livePageFromQuery(location.search))
      : screen === "run" ? `<section id="run-host"><p class="meta">Loading run…</p></section>`
      : screen === "settings" ? settings()
      : loginsScreen(login);
    rememberReceiptSearch();
    mainEl().innerHTML = body;
  }
  for (const id of settingsDetails) document.getElementById(id)?.setAttribute("open", "");
  for (const [id, value, edited] of settingsDrafts) {
    const input = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null;
    if (input instanceof HTMLInputElement && typeof value === "boolean") input.checked = value;
    else if (input && typeof value === "string") input.value = value;
    if (input && edited) input.dataset.settingsEdited = "true";
  }
  bind();
  if (tourFocus && !focused?.isConnected) document.querySelector<HTMLElement>(`#welcome-tour ${tourFocus}`)?.focus({ preventScroll: true });
  if (settingsFocus && !focused?.isConnected) {
    document.getElementById(settingsFocus)?.focus({ preventScroll: true, ...(settingsFocusVisible ? { focusVisible: true } : {}) });
  }
  paintPalette();
  const detail = screen === "run" ? `run:${openRun}` : screen === "live" ? "live" : "";
  if (detail && detail !== renderedDetail) {
    if (focusDetail) focusMain({ preventScroll: true });
    document.getElementById("content")!.scrollTop = 0;
  }
  renderedDetail = detail;
  if (!initialConnectionError && screen === "run" && openRun) void showRun(openRun);
}

function settings(): string {
  const libraryHome = state.home ? `<p class="meta" id="settings-home">Library: ${esc(state.home)}</p>` : "";
  return settingsScreen({ ...state, sites: login.saved, agents }, `${libraryHome}
    ${desktopMcpSettings()}
    <div class="card" id="chrome-profile-settings">
      <h3>Chrome profile</h3>
      <label>Chrome profile <select id="chrome-profile" data-settings-draft aria-describedby="chrome-profile-help">
        <option value="">Choose a Chrome profile</option>
        ${chromeProfiles.map((profile) => `<option value="${esc(profile.directory)}" ${state.settings?.chromeProfile === profile.directory ? "selected" : ""}>${esc(profile.name)}${profile.email ? ` - ${esc(profile.email)}` : ""} (${esc(profile.directory)})</option>`).join("")}
      </select></label>
      <p class="quiet" id="chrome-profile-help">An agent that names no Chrome profile on agent_browser uses this one.</p>
      <p class="quiet" id="agent-browser-route">The default route is Running Chrome. An agent-browser run uses your own Google Chrome in a new task tab, unless the agent names Bao profile or Fresh Chrome copy. Running Chrome needs Bao's Device Control and Data Access permission, not Automation or Screen Recording. A Fresh Chrome copy run leaves your original Chrome untouched, turns sync off in the copy, and deletes the copy when the session ends unless you keep the window open after the agent disconnects or Bao MCP stops. A kept copy stays on disk until the next agent session cleans it up, even if you close its window by hand. A Fresh Chrome copy needs no remote-debugging switch, Accessibility, or Automation. When no browser is named and Running Chrome cannot be used, for example without Device Control and Data Access, the run uses the Bao profile.</p>
      <button id="save-chrome-profile" type="button">Save profile choice</button>
      <p id="chrome-profile-feedback" role="status"></p>
    </div>
    <div class="card" id="agent-window-settings">
      <h3>Agent window</h3>
      <label><input id="keep-agent-browser-open" data-settings-draft type="checkbox" aria-describedby="agent-browser-lifetime-help" ${state.settings?.keepAgentBrowserOpen === true ? "checked" : ""}> Keep window open after agent finishes</label>
      <p class="quiet" id="agent-browser-lifetime-help">Bao closes the marked Chrome window and deletes its private profile copy when the agent disconnects or Bao MCP stops. Turn this on to finish a task by hand. The next agent session closes the kept window and deletes its copy before opening a fresh one. The agent's close command, or closing the window by hand during a live session, still closes Chrome and deletes its copy. Kept Chrome has no Bao owner and keeps a local debugging port open, even after you close its window, until you quit that Chrome or the next agent session reclaims its copy. Other local processes can use that port to read the copy's cookies or control its signed-in pages. Your original Chrome stays untouched. With this on, Bao also keeps its own task tab open in your running Chrome when the agent finishes, and only disconnects.</p>
      <button id="save-agent-browser-lifetime" type="button">Save window choice</button>
      <p id="agent-browser-lifetime-feedback" role="status"></p>
    </div>
    <h3>Appearance</h3>
    <label>Theme <select id="theme">
      <option value="light" ${theme === "light" ? "selected" : ""}>Light</option>
      <option value="dark" ${theme === "dark" ? "selected" : ""}>Dark</option>
    </select></label>
    <p id="settings-helper">${state.helper?.platform === "darwin" ? `${state.helper?.label === "helper available" ? "Mac helper available" : "Mac helper unavailable"}.` : "The Mac helper is only available on macOS. Chrome agents do not need it."}</p>`);
}

function navigate(next: Screen): void {
  screen = next;
  if (screen === "runs" && !tourPage) selectDefaultRun();
  renderKey = "";
  if (screen === "logins") void loadSaved();
  if (screen === "settings") {
    settingsSection = "perm";
    settingsFeedback = "";
    void loadChromeProfiles();
    void loadSaved();
    void loadAgents();
  }
  render();
  const sidebar = document.getElementById("sidebar-dialog") as HTMLDialogElement;
  if (sidebar.open) sidebar.close("navigate");
  focusMain();
  document.getElementById("content")!.scrollTop = 0;
}

function bindSettings(): void {
  document.querySelectorAll<HTMLButtonElement>(".mac-permissions-setup").forEach((button) => {
    button.onclick = async () => {
      button.disabled = true;
      try {
        await fetch("/api/mac-permissions", { method: "POST" });
      } finally {
        button.disabled = false;
      }
    };
  });
  const jumps = [...document.querySelectorAll<HTMLAnchorElement>("[data-settings-jump]")];
  if (jumps[0] && !jumps.some((link) => link.dataset.settingsJump === settingsSection)) settingsSection = jumps[0].dataset.settingsJump || "perm";
  jumps.forEach((link) => {
    if (link.dataset.settingsJump === settingsSection) link.setAttribute("aria-current", "true");
    else link.removeAttribute("aria-current");
    link.onclick = (event) => {
      event.preventDefault();
      settingsSection = link.dataset.settingsJump || "perm";
      document.querySelectorAll("[data-settings-jump]").forEach((item) => item.removeAttribute("aria-current"));
      link.setAttribute("aria-current", "true");
      document.getElementById(`set-${settingsSection}`)?.focus({ preventScroll: true });
      document.getElementById(`set-${settingsSection}`)?.scrollIntoView({ block: "start" });
    };
  });
  const feedback = document.getElementById("settings-feedback");
  if (feedback) feedback.textContent = settingsFeedback;
}

/** Shows a tour page and moves focus to its title, so a screen reader reads the new page. */
function showTourPage(id: string): void {
  tourPage = id;
  if (id === "agents") void loadAgents();
  renderKey = "";
  render();
  document.getElementById("tour-title")?.focus({ preventScroll: true });
}

/** Reads the agent rows, and redraws only when they changed, so a Settings visit keeps its focused control. */
async function loadAgents(): Promise<void> {
  const body = await fetch("/api/agents").then((response) => response.json() as Promise<{ agents?: AgentRow[] }>).catch(() => undefined);
  if (!body?.agents || JSON.stringify(body.agents) === JSON.stringify(agents)) return;
  agents = body.agents;
  if (!stateLoaded) return;
  renderKey = "";
  render();
}

/** Connect writes the agent's config. The row then reads Connected, or says why it could not. */
function bindAgents(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-agent-connect]").forEach((button) => {
    button.onclick = async () => {
      const id = button.dataset.agentConnect || "";
      button.disabled = true;
      button.textContent = "Connecting…";
      const body = await fetch("/api/agents/connect", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) })
        .then((response) => response.json() as Promise<{ agents?: AgentRow[] }>).catch(() => undefined);
      if (body?.agents) agents = body.agents;
      renderKey = "";
      render();
      document.getElementById(`agent-${id}-status`)?.focus({ preventScroll: true });
    };
  });
}

/** Finish or Skip: hide the tour and save how it ended, so the next open goes straight to Runs. */
async function endTour(how: "finished" | "skipped"): Promise<void> {
  tourPage = "";
  if (screen === "runs") selectDefaultRun();
  renderKey = "";
  render();
  focusMain();
  await fetch("/api/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ welcomeTour: how }) }).catch(() => undefined);
  await refresh().catch(() => undefined);
}

function bindTour(): void {
  const tour = document.getElementById("welcome-tour");
  const show = document.getElementById("show-welcome-tour");
  if (show) show.onclick = () => {
    tourPage = shownTourPages(tourGrants(state))[0]!.id;
    navigate("runs");
    document.getElementById("tour-title")?.focus({ preventScroll: true });
  };
  if (!tour) return;
  const pages = shownTourPages(tourGrants(state));
  const at = Math.max(0, pages.findIndex((page) => page.id === tourPage));
  tour.querySelectorAll<HTMLButtonElement>("[data-tour]").forEach((button) => {
    button.onclick = () => {
      const action = button.dataset.tour;
      if (action === "skip") void endTour("skipped");
      else if (action === "back") showTourPage(pages[at - 1]?.id ?? pages[0]!.id);
      else if (at === pages.length - 1) void endTour("finished");
      else showTourPage(pages[at + 1]!.id);
    };
  });
  tour.querySelectorAll<HTMLButtonElement>("[data-tour-allow]").forEach((button) => {
    button.onclick = async () => {
      const grant = button.dataset.tourAllow as MacGrant;
      tourAsked.add(grant);
      await fetch("/api/mac-permissions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ grant }) }).catch(() => undefined);
      renderKey = "";
      render();
    };
  });
  const task = document.getElementById("tour-task") as HTMLTextAreaElement | null;
  if (task) {
    task.value = tourTask;
    task.oninput = () => { tourTask = task.value; };
  }
  // Each Copy's note shows under its own box, and only the last one shows. A redraw keeps it.
  const showNote = () => {
    for (const box of ["sample", "task"] as const) {
      const note = document.getElementById(`tour-${box}-copied`);
      if (note) note.textContent = tourNote?.box === box ? tourNote.text : "";
    }
  };
  showNote();
  tour.querySelectorAll<HTMLButtonElement>("[data-tour-copy]").forEach((button) => {
    button.onclick = async () => {
      const box = button.dataset.tourCopy === "sample" ? "sample" : "task";
      const prompt = box === "sample" ? firstPrompt : agentPrompt(tourTask);
      if (!prompt) {
        tourNote = { box, text: "Write a task first." };
        showNote();
        task?.focus();
        return;
      }
      const text = await navigator.clipboard.writeText(prompt).then(
        () => "Copied. Paste it in your agent.",
        () => "Bao couldn't copy. Select the text and press ⌘C.",
      );
      tourNote = { box, text };
      showNote();
    };
  });
}

function bind(): void {
  bindDesktopMcp();
  bindAgents();
  bindSettings();
  bindTour();
  const retry = document.getElementById("retry-state");
  if (retry) retry.onclick = () => { void refresh().catch(() => document.getElementById("retry-state")?.focus()); };
  const sidebar = document.getElementById("sidebar-dialog") as HTMLDialogElement;
  bindSidebarToggle();
  const close = document.getElementById("sidebar-close");
  if (close) close.onclick = () => sidebar.close();
  document.querySelectorAll("#rail [data-screen], #screen-list [data-screen]").forEach((btn) => {
    (btn as HTMLButtonElement).onclick = () => {
      navigate((btn as HTMLButtonElement).dataset.screen as Screen);
    };
  });
  const update = document.getElementById("update-app") as HTMLButtonElement | null;
  const note = document.getElementById("update-note");
  if (note) note.textContent = updateNote;
  if (update) update.onclick = async () => {
    if (update.getAttribute("aria-disabled") === "true") return;
    updateNote = "";
    if (note) note.textContent = "";
    const response = await fetch("/api/update", { method: "POST" }).catch(() => null);
    if (!response?.ok) {
      const body = await response?.json().catch(() => null) as { error?: string } | null;
      updateNote = body?.error || "Bao could not start the update. Try again.";
      if (note) note.textContent = updateNote;
    }
    // The server's state says Updating… once it starts, and drops a pill whose update is gone.
    renderKey = "";
    await refresh().catch(() => undefined);
  };
  const importLogin = document.querySelector<HTMLButtonElement>('#settings [data-screen="logins"]');
  if (importLogin) importLogin.onclick = () => navigate("logins");
  document.querySelectorAll("[data-open-run]").forEach((btn) => {
    (btn as HTMLButtonElement).onclick = () => {
      const sidebar = document.getElementById("sidebar-dialog") as HTMLDialogElement;
      if (sidebar.open) sidebar.close("navigate");
      selectRun((btn as HTMLButtonElement).dataset.openRun || "");
      renderKey = "";
      render();
    };
  });
  const saveLifetime = document.getElementById("save-agent-browser-lifetime");
  if (saveLifetime) saveLifetime.onclick = async () => {
    const response = await fetch("/api/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({
      keepAgentBrowserOpen: (document.getElementById("keep-agent-browser-open") as HTMLInputElement).checked,
    }) });
    const body = await response.json() as { error?: string };
    if (response.ok) { renderKey = ""; await refresh(); }
    const feedback = document.getElementById("agent-browser-lifetime-feedback");
    if (feedback) feedback.textContent = response.ok ? "Window choice saved." : body.error || "Could not save window choice.";
  };
  const saveProfile = document.getElementById("save-chrome-profile");
  if (saveProfile) saveProfile.onclick = async () => {
    const response = await fetch("/api/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({
      chromeProfile: (document.getElementById("chrome-profile") as HTMLSelectElement | null)?.value || "",
    }) });
    const body = await response.json() as { error?: string };
    if (response.ok) { renderKey = ""; await refresh(); }
    const feedback = document.getElementById("chrome-profile-feedback");
    if (feedback) feedback.textContent = response.ok ? "Profile choice saved. It applies to the next agent session." : body.error || "Could not save profile choice.";
  };
  const themeSel = document.getElementById("theme") as HTMLSelectElement | null;
  if (themeSel) themeSel.onchange = () => {
    theme = themeSel.value === "dark" ? "dark" : "light";
    applyTheme();
  };
  bindLogins();
  const yes = document.getElementById("import-yes");
  if (yes) yes.onclick = () => void answerImport({ accept: true });
  const no = document.getElementById("import-no");
  if (no) no.onclick = () => void answerImport({ accept: false });
  document.querySelectorAll("#act #import-pick [data-import-profile]").forEach((btn) => {
    (btn as HTMLButtonElement).onclick = () => void answerImport({ accept: true, profile: (btn as HTMLButtonElement).dataset.importProfile });
  });
}

function rememberReceiptSearch(): void {
  const active = document.activeElement;
  if (!(active instanceof HTMLInputElement) || active.id !== "receipt-search") return;
  receiptSearchSelection = {
    start: active.selectionStart ?? active.value.length,
    end: active.selectionEnd ?? active.value.length,
  };
}

function restoreReceiptSearch(host: ParentNode): void {
  const selection = receiptSearchSelection;
  receiptSearchSelection = null;
  if (!selection) return;
  const search = host.querySelector<HTMLInputElement>("#receipt-search");
  if (!search) return;
  search.focus({ preventScroll: true });
  search.setSelectionRange(selection.start, selection.end);
}

function bindReceipt(host: HTMLElement): void {
  const search = host.querySelector<HTMLInputElement>("#receipt-search");
  const rows = () => [...host.querySelectorAll<HTMLElement>(".receipt-steps li")];
  const applySearch = () => {
    const query = receiptQuery.trim().toLowerCase();
    rows().forEach((row) => {
      row.hidden = query.length > 0 && !(row.dataset.search || "").toLowerCase().includes(query);
    });
  };
  if (search) {
    search.value = receiptQuery;
    search.oninput = () => {
      receiptQuery = search.value;
      applySearch();
    };
    applySearch();
  }
}

/** Fills each open "Network, page, and console" section. It shows the last copy at once and reads the step record again, which a live run can still rewrite. */
function bindStepRecords(host: HTMLElement, runId: string): void {
  host.querySelectorAll<HTMLDetailsElement>("details[data-record-step]").forEach((details) => {
    const stepId = details.dataset.recordStep || "";
    const key = `${runId}/${stepId}`;
    const body = details.querySelector<HTMLElement>(".record-body")!;
    const fill = () => {
      body.innerHTML = stepRecordBody(runId, stepId, recordViews.get(key) ?? "loading");
      void fetch(`/api/runs/${encodeURIComponent(runId)}/steps/${encodeURIComponent(stepId)}/record`)
        .then(async (response) => response.status === 404 ? "missing" as const : response.ok ? await response.json() as StepRecordView : "error" as const)
        .catch(() => "error" as const)
        .then((view) => {
          if (view !== "error") recordViews.set(key, view);
          if (details.isConnected && details.open) body.innerHTML = stepRecordBody(runId, stepId, view === "error" ? recordViews.get(key) ?? view : view);
        });
    };
    if (details.open) fill();
    details.ontoggle = () => {
      if (!details.isConnected) return;
      if (!details.open) {
        openRecords.delete(key);
        body.replaceChildren();
        return;
      }
      openRecords.add(key);
      if (!body.hasChildNodes()) fill();
    };
  });
}

async function showRun(id: string): Promise<void> {
  const request = ++runRequest;
  try {
    await loadRun(id, request);
  } catch {
    const host = document.getElementById("run-host");
    if (!host || screen !== "run" || openRun !== id || request !== runRequest) return;
    receiptSearchSelection = null;
    shownRun.delete(host);
    host.innerHTML = receiptError();
    document.getElementById("retry-run")!.onclick = () => { void showRun(id).then(() => focusMain({ preventScroll: true })); };
  }
}

async function loadRun(id: string, request: number): Promise<void> {
  const [runResponse, receiptResponse, recordResponse, filesResponse] = await Promise.all([
    fetch("/api/runs/" + encodeURIComponent(id)),
    fetch("/api/runs/" + encodeURIComponent(id) + "/receipt?step_offset=" + receiptOffset).catch(() => null),
    fetch("/api/runs/" + encodeURIComponent(id) + "/record").catch(() => null),
    fetch("/api/runs/" + encodeURIComponent(id) + "/files").catch(() => null),
  ]);
  const onDisk = filesResponse?.ok ? await filesResponse.json().catch(() => undefined) as boolean[] | undefined : undefined;
  if (!runResponse.ok) throw new Error("Run unavailable");
  const run = await runResponse.json() as RunSummary;
  // A run whose agent named a past run shows that run's steps and numbers beside its own; null when Bao cannot read it now.
  const past = run.plan ? await fetch("/api/runs/" + encodeURIComponent(run.plan.pastRunId))
    .then((response) => response.ok ? response.json() as Promise<RunSummary> : null).catch(() => null) : undefined;
  const receipt = receiptResponse?.ok ? await receiptResponse.json().catch(() => null) as ReturnType<typeof inspectRunView> | null : null;
  const recordIndex = recordResponse?.ok ? await recordResponse.json().catch(() => null) as RunRecordIndex | null : null;
  const workflow = { name: runName(run), steps: run.steps || [], recordedOnly: true };
  const host = document.getElementById("run-host");
  if (!host || screen !== "run" || openRun !== id || request !== runRequest) {
    if (screen !== "run" || openRun !== id) receiptSearchSelection = null;
    return;
  }
  const record = recordIndex ? { index: recordIndex, open: new Set([...openRecords].flatMap((key) => key.startsWith(`${id}/`) ? [key.slice(id.length + 1)] : [])) } : undefined;
  const html = {
    receipt: receipt ? runReceipt(receipt, workflow.name, run, record, { onDisk, detailsOpen: receiptDetailsOpen, past }) : receiptError(),
    evidence: `<details id="run-evidence"${evidenceOpen ? " open" : ""}><summary>Detailed evidence</summary>${runViewer(run, workflow, selectedStep)}</details>`,
  };
  // A poll that changes only the evidence viewer redraws that part and leaves the receipt as it is.
  const shown = host.dataset.run === id ? shownRun.get(host) : undefined;
  const evidence = host.querySelector<HTMLElement>("#run-evidence");
  if (shown?.receipt !== html.receipt || !evidence) {
    rememberReceiptSearch();
    host.innerHTML = html.receipt;
    // The evidence viewer sits inside the receipt's closed Details row; a receipt that could not load has none, so it follows the error.
    const slot = host.querySelector("#run-evidence-slot");
    if (slot) slot.outerHTML = html.evidence;
    else host.insertAdjacentHTML("beforeend", html.evidence);
    if (!receipt) receiptSearchSelection = null;
    bindRunReceipt(host, id);
    bindRunEvidence(host, run);
  } else if (shown.evidence !== html.evidence) {
    evidence.outerHTML = html.evidence;
    bindRunEvidence(host, run);
  }
  host.dataset.run = id;
  shownRun.set(host, html);
  seekPending();
}

function bindRunReceipt(host: HTMLElement, id: string): void {
  const retry = document.getElementById("retry-run");
  if (retry) retry.onclick = () => { void showRun(id).then(() => focusMain({ preventScroll: true })); };
  host.querySelectorAll<HTMLElement>("[data-receipt-offset]").forEach((button) => {
    button.onclick = () => {
      receiptOffset = Number(button.dataset.receiptOffset);
      void showRun(id).then(() => document.querySelector<HTMLElement>("#receipt-step-heading")?.focus());
    };
  });
  const details = host.querySelector<HTMLDetailsElement>("#receipt-details");
  if (details) details.ontoggle = () => { if (details.isConnected) receiptDetailsOpen = details.open; };
  const dialog = host.querySelector<HTMLDialogElement>("#receipt-picture");
  if (dialog) {
    const full = dialog.querySelector("img")!;
    host.querySelectorAll<HTMLButtonElement>("[data-full-picture]").forEach((button) => {
      button.onclick = () => {
        full.src = button.dataset.fullPicture!;
        full.alt = button.dataset.fullLabel || "";
        dialog.setAttribute("aria-label", button.dataset.fullLabel || "Picture");
        dialog.showModal();
      };
    });
    // A click on the backdrop lands on the dialog itself and closes it.
    dialog.onclick = (event) => { if (event.target === dialog) dialog.close(); };
  }
  host.querySelectorAll<HTMLImageElement>(".receipt-thumb img").forEach((img) => {
    img.addEventListener("error", () => {
      const thumb = img.parentElement!;
      thumb.replaceWith(Object.assign(document.createElement("span"), { className: "receipt-thumb", innerHTML: thumb.querySelector(".receipt-thumb-icon")!.outerHTML }));
    }, { once: true });
  });
  host.querySelectorAll<HTMLButtonElement>("[data-reveal-file]").forEach((button) => {
    button.onclick = async () => {
      const response = await fetch(`/api/runs/${encodeURIComponent(id)}/files/${button.dataset.revealFile}/reveal`, { method: "POST" }).catch(() => null);
      if (response?.ok) return;
      const note = document.createElement("span");
      note.className = "receipt-file-missing";
      note.setAttribute("role", "status");
      note.textContent = "Not on this Mac now";
      button.replaceWith(note);
    };
  });
  bindReceipt(host);
  bindReceiptPlayer(host, id);
  bindStepRecords(host, id);
  restoreReceiptSearch(host);
}

function bindRunEvidence(host: HTMLElement, run: RunSummary): void {
  const id = run.id;
  const evidence = document.getElementById("run-evidence") as HTMLDetailsElement;
  evidence.ontoggle = () => { if (evidence.isConnected) evidenceOpen = evidence.open; };
  host.querySelectorAll("[data-select-step]").forEach((btn) => {
    (btn as HTMLButtonElement).onclick = () => {
      const stepId = (btn as HTMLButtonElement).dataset.selectStep || "";
      const step = (run.steps || []).find((item) => item.id === stepId);
      selectedStep = stepId;
      pendingSeek = stepMoment(step);
      void showRun(id);
    };
  });
  host.querySelectorAll("#filmstrip img").forEach((node) => {
    const img = node as HTMLImageElement;
    const drop = () => {
      const frame = img.parentElement;
      img.remove();
      frame?.classList.remove("has-shot");
    };
    img.addEventListener("error", drop);
    img.addEventListener("load", () => {
      if (img.naturalWidth === 96 && img.naturalHeight === 54) drop();
    });
  });
  host.querySelectorAll("[data-frame]").forEach((btn) => {
    (btn as HTMLButtonElement).onclick = () => {
      const stage = document.getElementById("shot-stage");
      if (!stage) return;
      const which = (btn as HTMLButtonElement).dataset.frame || "after";
      if ((btn as HTMLButtonElement).disabled) return;
      stage.dataset.which = which;
      host.querySelectorAll("[data-frame]").forEach((el) => el.classList.toggle("on", (el as HTMLElement).dataset.frame === which));
      mountStage(stage);
      const thumb = host.querySelector("#filmstrip .frame.on img") as HTMLImageElement | null;
      const next = which === "before" ? thumb?.dataset.before : thumb?.dataset.after;
      if (thumb && next) thumb.src = next;
    };
  });
  const stage = document.getElementById("shot-stage");
  if (stage) mountStage(stage);
  const scrub = host.querySelector("#scrubber") as HTMLInputElement | null;
  if (scrub) scrub.onchange = () => {
    const index = Number(scrub.value);
    const step = (run.steps || [])[index];
    if (!step) return;
    selectedStep = step.id;
    pendingSeek = stepMoment(step);
    void showRun(id);
  };
  host.querySelectorAll("[data-marker]").forEach((btn) => {
    (btn as HTMLButtonElement).onclick = () => {
      const stepId = (btn as HTMLButtonElement).dataset.marker || "";
      const step = (run.steps || []).find((item) => item.id === stepId);
      selectedStep = stepId;
      pendingSeek = stepMoment(step) ?? Number((btn as HTMLButtonElement).dataset.at || 0);
      void showRun(id);
    };
  });
  host.querySelectorAll("[data-speed]").forEach((btn) => {
    (btn as HTMLButtonElement).onclick = () => {
      const video = document.getElementById("run-video") as HTMLVideoElement | null;
      if (video) video.playbackRate = Number((btn as HTMLButtonElement).dataset.speed || 1);
    };
  });
  const consoleTab = host.querySelector("[data-run-tab=console]");
  if (consoleTab) (consoleTab as HTMLButtonElement).onclick = () => {
    const extra = document.getElementById("run-extra");
    if (extra) extra.innerHTML = consolePane(runConsoleLines(run), selectedStep);
  };
  const networkTab = host.querySelector("[data-run-tab=network]");
  if (networkTab) (networkTab as HTMLButtonElement).onclick = () => {
    const extra = document.getElementById("run-extra");
    if (extra) extra.innerHTML = networkPane(run.network, selectedStep);
  };
  bindVideoSkip();
}

function seekPending(): void {
  if (typeof pendingSeek !== "number") return;
  const at = pendingSeek;
  pendingSeek = undefined;
  seekVideo(at);
}

function bindVideoSkip(): void {
  const video = document.getElementById("run-video") as HTMLVideoElement | null;
  if (!video) return;
  let skips: { from: number; to: number; label: string }[] = [];
  try { skips = JSON.parse(video.dataset.skips || "[]") as { from: number; to: number; label: string }[]; } catch { skips = []; }
  const follow = () => highlightStepAt(video.currentTime);
  video.ontimeupdate = () => {
    if (!video.paused) {
      const hit = skips.find((item) => video.currentTime >= item.from && video.currentTime < item.to - 0.05);
      if (hit) {
        video.currentTime = hit.to;
        const live = document.getElementById("skip-live");
        if (live) live.textContent = hit.label;
        return;
      }
    }
    follow();
  };
  video.onseeked = follow;
}

/** The step whose start is at or before the video time stays highlighted. */
function highlightStepAt(time: number): void {
  const origin = Number((document.getElementById("video-bar") as HTMLElement | null)?.dataset.origin || 0);
  const frames = [...document.querySelectorAll<HTMLElement>("#filmstrip [data-select-step]")];
  let chosen = "";
  let best = -Infinity;
  for (const frame of frames) {
    const at = Number(frame.dataset.at);
    if (!Number.isFinite(at)) continue;
    const start = (at - origin) / 1000;
    if (start <= time + 0.04 && start >= best) {
      best = start;
      chosen = frame.dataset.selectStep || "";
    }
  }
  if (!chosen) return;
  selectedStep = chosen;
  document.querySelectorAll<HTMLElement>("[data-select-step], [data-marker]").forEach((el) => {
    const id = el.dataset.selectStep || el.dataset.marker || "";
    el.classList.toggle("on", id === chosen);
  });
  const listed = [...document.querySelectorAll<HTMLElement>("#step-list [data-select-step]")];
  const index = listed.findIndex((el) => el.dataset.selectStep === chosen);
  const scrub = document.getElementById("scrubber") as HTMLInputElement | null;
  if (scrub && index >= 0) scrub.value = String(index);
}

function bindSidebarToggle(): void {
  const toggle = document.getElementById("sidebar-toggle");
  if (toggle) toggle.onclick = () => {
    const sidebar = document.getElementById("sidebar-dialog") as HTMLDialogElement;
    sidebar.returnValue = "";
    sidebar.append(railEl());
    sidebar.showModal();
  };
}

function selectDefaultRun(): void {
  const first = runAttention(state.runs || [])[0];
  const id = first?.run.id || [...(state.runs || [])].sort((a, b) => (b.at || 0) - (a.at || 0))[0]?.id;
  if (id) selectRun(id);
}

function selectRun(id: string, stepId = ""): void {
  openRun = id;
  selectedStep = stepId;
  receiptOffset = 0;
  receiptQuery = "";
  evidenceOpen = Boolean(stepId);
  // A debug result shows its step in the evidence viewer, which sits inside Details.
  if (stepId) receiptDetailsOpen = true;
  screen = "run";
}

async function answerImport(body: { accept: boolean; profile?: string }): Promise<void> {
  const pending = state.pendingImport;
  if (!pending?.id) return;
  renderKey = "";
  await fetch("/api/import-login/answer", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: pending.id, ...body }),
  });
  await refresh();
}

function paintDockBadge(): void {
  const count = shellAttentionCount(state);
  document.title = productWindowTitle();
  const nav = navigator as Navigator & { setAppBadge?: (value: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
  if (count > 0) void nav.setAppBadge?.(count).catch(() => undefined);
  else void nav.clearAppBadge?.().catch(() => undefined);
}

function applyTheme(): void {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem("bao-theme", theme); } catch { /* ignore */ }
}

function readLoginForm(): void {
  const site = document.getElementById("login-site") as HTMLInputElement | null;
  if (!site) return;
  login.site = site.value.trim();
  const advanced = document.getElementById("login-advanced") as HTMLDetailsElement | null;
  login.advancedOpen = Boolean(advanced && advanced.open);
  login.probeUrl = (document.getElementById("login-probe") as HTMLInputElement).value.trim();
  login.selector = (document.getElementById("login-selector") as HTMLInputElement).value.trim();
  login.text = (document.getElementById("login-text") as HTMLInputElement).value.trim();
  login.origins = (document.getElementById("login-origins") as HTMLInputElement).value.trim();
  login.botCookies = (document.getElementById("login-bots") as HTMLSelectElement).value === "include" ? "include" : "skip";
}

function loginPayload(): Record<string, unknown> {
  return {
    site: login.site,
    consent: true,
    probeUrl: login.probeUrl,
    signedInSelector: login.selector,
    signedInText: login.text,
    origins: login.origins,
    botCookies: login.botCookies,
  };
}

async function loadSaved(): Promise<void> {
  const listed = await (await fetch("/api/login-sites")).json() as { sites?: SavedSite[] };
  const saved = listed.sites || [];
  if (JSON.stringify(saved) === JSON.stringify(login.saved)) return;
  login.saved = saved;
  renderKey = "";
  render();
}

function bindLogins(): void {
  if (screen !== "logins" && screen !== "settings") return;
  const show = document.getElementById("show-profiles");
  if (show) show.onclick = async () => {
    readLoginForm();
    login.error = "";
    login.report = null;
    login.settled = false;
    const res = await fetch("/api/login-import/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(loginPayload()),
    });
    const body = await res.json() as PublicPreview & { error?: string };
    if (!res.ok) {
      login.error = body.error || "Import failed";
      login.preview = null;
      login.selected = "";
      renderKey = "";
      render();
      return;
    }
    login.preview = body;
    const profiles = body.profiles || [];
    login.selected = profiles.some((profile) => profile.directory === body.preferred) ? (body.preferred || "") : preferredDirectory(profiles);
    await loadSaved();
  };
  document.querySelectorAll<HTMLButtonElement>("#main [data-import-profile]").forEach((btn) => {
    btn.onclick = () => {
      readLoginForm();
      login.selected = btn.dataset.importProfile || "";
      login.settled = false;
      renderKey = "";
      render();
    };
  });
  const go = document.getElementById("import-selected");
  if (go) go.onclick = async () => {
    readLoginForm();
    if (!login.selected) return;
    login.error = "";
    (go as HTMLButtonElement).disabled = true;
    const res = await fetch("/api/login-import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...loginPayload(), profile: login.selected }),
    });
    const body = await res.json() as PublicImportResult & { error?: string };
    if (!res.ok) {
      login.error = body.error || "Import failed";
      renderKey = "";
      render();
      return;
    }
    login.report = body;
    login.settled = true;
    await loadSaved();
  };
  const decline = document.getElementById("import-decline");
  if (decline) decline.onclick = () => {
    readLoginForm();
    login.settled = true;
    renderKey = "";
    render();
  };
  document.querySelectorAll<HTMLButtonElement>("#main [data-recheck]").forEach((btn) => {
    btn.onclick = async () => {
      readLoginForm();
      btn.disabled = true;
      btn.textContent = "Checking…";
      const res = await fetch("/api/login-sites/recheck", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ origin: expandControlKey(btn.dataset.recheck || "") }),
      });
      const body = await res.json() as { error?: string };
      if (!res.ok) login.error = body.error || "Re-check failed";
      await loadSaved();
    };
  });
  document.querySelectorAll<HTMLButtonElement>("#main [data-remove]").forEach((btn) => {
    btn.onclick = async () => {
      const origin = expandControlKey(btn.dataset.remove || "");
      if (!window.confirm(`Remove the saved login for ${origin}?`)) return;
      readLoginForm();
      await fetch("/api/login-sites", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ origin }),
      });
      await loadSaved();
    };
  });
  const once = document.getElementById("sign-in-once");
  if (once) once.onclick = () => void signInOnce(login.report?.signInUrl);
}

async function signInOnce(url?: string): Promise<void> {
  if (document.getElementById("login-site")) readLoginForm();
  const payload = url ? { site: url, consent: true, probeUrl: url } : loginPayload();
  const res = await fetch("/api/login-import/sign-in", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await res.json() as { error?: string };
  if (!res.ok) {
    login.error = body.error || "Could not open Bao's window";
    renderKey = "";
    render();
  }
}

function filteredCommands(): CommandItem[] {
  const q = paletteQuery.trim().toLowerCase();
  return commandItems().filter((item) => !q || item.label.toLowerCase().includes(q));
}

let paletteHoldToken = 0;
let releasePaletteHold: (() => void) | undefined;

function claimPaletteInput(): void {
  if (!paletteOpen) return;
  const input = document.getElementById("palette-input");
  if (input && document.activeElement !== input) input.focus();
}

// A modal close focuses the pre-dialog control, and that focus can be queued
// until the close event's animation frame. Hold the palette input across that frame.
function holdPaletteFocus(): void {
  const token = ++paletteHoldToken;
  if (!releasePaletteHold) {
    const onFocus = (event: FocusEvent) => {
      if (event.target instanceof Element && event.target.id === "palette-input") return;
      claimPaletteInput();
    };
    document.addEventListener("focusin", onFocus, true);
    releasePaletteHold = () => {
      document.removeEventListener("focusin", onFocus, true);
      releasePaletteHold = undefined;
    };
  }
  claimPaletteInput();
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (token !== paletteHoldToken) return;
    releasePaletteHold?.();
    claimPaletteInput();
  }));
}

function openPalette(): void {
  const sidebar = document.getElementById("sidebar-dialog") as HTMLDialogElement;
  if (sidebar.open) {
    holdPaletteFocus();
    sidebar.close("palette");
  }
  paletteOpen = true;
  paletteQuery = "";
  paletteActive = 0;
  paintPalette();
  claimPaletteInput();
}

function paintPalette(): void {
  const host = document.getElementById("palette");
  if (!host) return;
  host.toggleAttribute("hidden", !paletteOpen);
  if (!paletteOpen) {
    host.innerHTML = "";
    return;
  }
  const items = commandItems();
  const current = host.querySelector<HTMLInputElement>("#palette-input");
  const list = host.querySelector("#palette-list");
  const had = current !== null && document.activeElement === current;
  const pos = had && current ? current.selectionStart : null;
  if (!current || !list) host.innerHTML = paletteView(items, paletteQuery, paletteActive);
  else list.innerHTML = paletteList(items, paletteQuery, paletteActive);
  const input = host.querySelector<HTMLInputElement>("#palette-input");
  if (input) input.oninput = () => {
    paletteQuery = input.value;
    paletteActive = 0;
    paintPalette();
  };
  host.querySelectorAll("[data-command]").forEach((btn) => {
    (btn as HTMLButtonElement).onclick = () => {
      const id = (btn as HTMLButtonElement).dataset.command || "";
      runCommand(filteredCommands().find((item) => item.id === id));
    };
  });
  if (input && document.activeElement !== input) input.focus();
  if (had && input && pos != null) input.setSelectionRange(pos, pos);
}

function runCommand(item?: CommandItem): void {
  if (!item) return;
  paletteOpen = false;
  if (item.kind === "theme") theme = theme === "dark" ? "light" : "dark";
  else if (item.screen) {
    navigate(item.screen as Screen);
    return;
  }
  renderKey = "";
  render();
}

function stepMoment(step: { startedAt?: number; endedAt?: number } | undefined): number | undefined {
  if (!step) return undefined;
  if (typeof step.endedAt === "number") return step.endedAt;
  return step.startedAt;
}

function seekVideo(at: number | undefined): void {
  const video = document.getElementById("run-video") as HTMLVideoElement | null;
  const origin = Number((document.getElementById("video-bar") as HTMLElement | null)?.dataset.origin || 0);
  if (!video || typeof at !== "number" || !Number.isFinite(at)) return;
  const target = Math.max(0, (at - origin) / 1000);
  const apply = () => {
    if (video.seekable.length === 0) return false;
    const end = video.seekable.end(video.seekable.length - 1);
    if (!(end > 0)) return false;
    const clamped = Math.min(target, Math.max(0, end - 0.001));
    if (Math.abs(video.currentTime - clamped) > 0.05) video.currentTime = clamped;
    video.pause();
    return true;
  };
  if (apply()) return;
  const retry = () => {
    if (!apply()) return;
    video.removeEventListener("loadedmetadata", retry);
    video.removeEventListener("progress", retry);
    video.removeEventListener("canplay", retry);
  };
  video.addEventListener("loadedmetadata", retry);
  video.addEventListener("progress", retry);
  video.addEventListener("canplay", retry);
}

function placeShotBox(host: HTMLElement, box: string): void {
  host.querySelectorAll(".shot-box").forEach((mark) => mark.remove());
  if (!box) return;
  const [x, y, width, height, viewW, viewH] = box.split(",").map(Number);
  if (![x, y, width, height, viewW, viewH].every((n) => Number.isFinite(n)) || viewW <= 0 || viewH <= 0 || width <= 0 || height <= 0) return;
  const mark = document.createElement("div");
  mark.className = "shot-box";
  mark.setAttribute("aria-hidden", "true");
  mark.style.left = `${x / viewW * 100}%`;
  mark.style.top = `${y / viewH * 100}%`;
  mark.style.width = `${width / viewW * 100}%`;
  mark.style.height = `${height / viewH * 100}%`;
  host.append(mark);
}

function mountStage(stage: HTMLElement): void {
  const which = stage.dataset.which || (stage.dataset.after ? "after" : "before");
  const url = which === "before" ? stage.dataset.before || "" : stage.dataset.after || "";
  stage.querySelectorAll("img").forEach((img) => img.remove());
  stage.classList.remove("has-shot");
  const reason = stage.querySelector<HTMLElement>("[data-shot-error]");
  const placeholder = stage.querySelector<HTMLElement>(".ph");
  const showError = (message: string) => {
    if (placeholder) placeholder.hidden = true;
    if (reason) { reason.textContent = message; reason.hidden = false; }
  };
  if (reason) reason.hidden = true;
  if (placeholder) placeholder.hidden = false;
  if (!url) {
    showError((which === "before" ? stage.dataset.beforeError : stage.dataset.afterError) || "No picture was saved for this step.");
    return;
  }
  const img = new Image();
  img.alt = "";
  img.onload = () => {
    if (!stage.isConnected || img.parentElement !== stage) return;
    stage.classList.add("has-shot");
  };
  img.onerror = () => {
    if (!stage.isConnected || img.parentElement !== stage) return;
    img.remove();
    showError("The saved picture could not be loaded.");
  };
  stage.prepend(img);
  img.src = url;
  stage.querySelectorAll(".browser-mark").forEach((mark) => mark.remove());
  placeShotBox(stage, which === "before" ? stage.dataset.box || "" : "");
}

document.addEventListener("keydown", (event) => {
  const meta = event.metaKey || event.ctrlKey;
  if (meta && event.key.toLowerCase() === "k") {
    event.preventDefault();
    if (paletteOpen) {
      paletteOpen = false;
      paintPalette();
    } else openPalette();
    return;
  }
  if (!paletteOpen) return;
  const items = filteredCommands();
  if (event.key === "Escape") {
    paletteOpen = false;
    paintPalette();
  } else if (event.key === "ArrowDown") {
    event.preventDefault();
    paletteActive = Math.min(Math.max(0, items.length - 1), paletteActive + 1);
    paintPalette();
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    paletteActive = Math.max(0, paletteActive - 1);
    paintPalette();
  } else if (event.key === "Enter") {
    event.preventDefault();
    runCommand(items[paletteActive]);
  }
});

const sidebarDialog = document.getElementById("sidebar-dialog") as HTMLDialogElement;
sidebarDialog.addEventListener("close", () => {
  if (sidebarDialog.open) return;
  document.getElementById("app")!.prepend(railEl());
  if (paletteOpen || sidebarDialog.returnValue === "palette") {
    if (paletteOpen) holdPaletteFocus();
    return;
  }
  if (sidebarDialog.returnValue === "navigate") focusMain();
  else document.getElementById("sidebar-toggle")?.focus();
});
window.matchMedia("(max-width: 1060px)").addEventListener("change", (event) => {
  if (!event.matches && sidebarDialog.open) sidebarDialog.close("navigate");
});
const statePoller = createStatePoller({
  poll: refreshState,
  active: () => activePolling(state),
  visible: () => document.visibilityState === "visible",
});
document.addEventListener("visibilitychange", statePoller.visibilityChanged);
/** The window came to the front: the server looks for a newer release, at most once every five minutes. */
function windowShown(): void {
  if (document.visibilityState === "visible") void fetch("/api/update/check", { method: "POST" }).catch(() => undefined);
}
window.addEventListener("focus", windowShown);
document.addEventListener("visibilitychange", windowShown);
void refresh().catch(() => undefined);
// Read the agents once at open, so the Connect page and Settings draw with them.
void loadAgents();
