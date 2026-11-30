import { CARD_WORDS } from "../engines/agent-browser-describe";
import type { inspectRunView, listRunViews, openStepPictures } from "./run-view";
import type { BrowserToolCard } from "./tool-card";

export const VIEWER_URI = "ui://bao/runs/v1.html";
export const VIEWER_MIME = "text/html;profile=mcp-app";
export const UI_EXTENSION = "io.modelcontextprotocol/ui";
export const VIEWER_RESOURCE = { uri: VIEWER_URI, name: "Bao run viewer", mimeType: VIEWER_MIME, description: "Read-only run history and receipts" };

export function supportsViewer(capabilities: unknown): boolean {
  const caps = capabilities as { extensions?: Record<string, { mimeTypes?: unknown }> } | undefined;
  const types = caps?.extensions?.[UI_EXTENSION]?.mimeTypes;
  return Array.isArray(types) && types.includes(VIEWER_MIME);
}

export function viewerResource() {
  return { contents: [{ ...VIEWER_RESOURCE, text: viewerHtml(), _meta: { ui: { prefersBorder: true, csp: { connectDomains: [], resourceDomains: [], frameDomains: [], baseUriDomains: [] } } } }] };
}

type View = ReturnType<typeof inspectRunView> | ReturnType<typeof listRunViews>;
type Pictures = ReturnType<typeof openStepPictures>;
interface HostContext {
  theme?: string;
  locale?: string;
  timeZone?: string;
  displayMode?: string;
  availableDisplayModes?: string[];
  styles?: { variables?: Record<string, string> };
  toolInfo?: { tool?: { name?: string } };
}
interface CardPictures { main?: { mimeType: string; data: string }; lastSeen?: { mimeType: string; data: string } }
interface CardKey { runId: string; stepId: string | null; finish: boolean }
interface ToolReply {
  isError?: boolean;
  content?: { type?: string; text?: string }[];
  _meta?: { baoViewer?: View; baoPictures?: Pictures; baoToolCard?: BrowserToolCard; baoCardPictures?: CardPictures };
}

/** Self-contained: the compiled function is bundled into the versioned HTML, with CARD_WORDS as its argument. */
function viewerMain(cardWords: typeof CARD_WORDS): void {
  const root = document.querySelector<HTMLElement>("#root")!;
  const LIVE_MS = 3000;
  let current: View | undefined;
  let browserCall: BrowserToolCard | undefined;
  let cardPictures: CardPictures = {};
  let cardKey: CardKey | undefined;
  let toolArgs: Record<string, unknown> | undefined;
  let pictureLoading = false;
  let pictureError = false;
  let context: HostContext = {};
  let canRead = false;
  let nextId = 0;
  let viewRequest = 0;
  let userRequest: number | undefined;
  /** Only for a host with no full screen, or one that kept the card in the chat: the full view opens inline at a capped height. */
  let expanded = false;
  let fromHistory = false;
  let liveTimer: ReturnType<typeof setTimeout> | undefined;
  let tornDown = false;
  /** The run card's picture: the newest step picture it asked for, and the last one it got for this run. */
  let runPicture: { key: string; data?: { mimeType: string; data: string } } | undefined;
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
  const pictures = new Map<string, Pictures>();
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, value?: string, className?: string): HTMLElementTagNameMap[K] => {
    const node = document.createElement(tag);
    if (value !== undefined) node.textContent = value;
    if (className) node.className = className;
    return node;
  };
  const notify = (method: string, params: unknown) => window.parent.postMessage({ jsonrpc: "2.0", method, params }, "*");
  function request(method: string, params: unknown): Promise<unknown> {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error("Bao did not answer. Check that it is running, then refresh.")); }, 30_000);
      pending.set(id, { resolve, reject, timer });
      window.parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
    });
  }
  const alert = document.querySelector<HTMLElement>("#error [role=alert]")!;
  const recovery = document.querySelector<HTMLElement>("#error .muted")!;
  class HostDataError extends Error {}
  function error(cause: unknown): void {
    alert.textContent = cause instanceof Error ? cause.message : String(cause);
    recovery.textContent = cause instanceof HostDataError ? "" : browserCall ? "Try View run again, or open Bao."
      : current && "run" in current && current.live ? "Bao tries again in a few seconds."
      : current && "run" in current ? "Try again, or open Bao."
      : current ? "Try Refresh, or open Bao." : "Reopen this card from the chat, or open Bao.";
    if (!current && !browserCall) root.textContent = "Could not load this card.";
  }
  function clearError(): void { alert.textContent = ""; recovery.textContent = ""; }
  function button(label: string, act: () => Promise<void>, className?: string): HTMLButtonElement {
    const node = el("button", label, className);
    node.type = "button";
    node.onclick = async () => {
      node.disabled = true;
      clearError();
      try { await act(); } catch (err) { error(err); }
      finally { node.disabled = false; }
    };
    return node;
  }
  async function tool(name: string, args: Record<string, unknown>): Promise<ToolReply> {
    if (!canRead) throw new HostDataError("This chat app cannot load more from Bao. Open Bao to see this run.");
    const reply = await request("tools/call", { name, arguments: args }) as ToolReply;
    if (reply.isError) {
      let message = reply.content?.[0]?.text || "Bao could not read this run.";
      try {
        const data = JSON.parse(message) as { error?: unknown } | null;
        if (typeof data?.error === "string") message = data.error;
      } catch {}
      throw new Error(message);
    }
    return reply;
  }
  async function show(name: string, args: Record<string, unknown>, automatic = false): Promise<void> {
    const version = ++viewRequest;
    if (!automatic) userRequest = version;
    try {
      const reply = await tool(name, args);
      if (version !== viewRequest) return;
      if (!reply._meta?.baoViewer) throw new HostDataError("This chat app did not pass on Bao's run. Open Bao to see it.");
      const next = reply._meta.baoViewer;
      const same = automatic && !browserCall && JSON.stringify(next) === JSON.stringify(current);
      browserCall = undefined; cardKey = undefined;
      current = next;
      clearError();
      if (!same) render();
    } catch (err) {
      if (version === viewRequest) throw err;
    } finally {
      if (userRequest === version) userRequest = undefined;
      // Every read that ends, whether it drew, lost to a newer read, or failed, leaves the shown run polling while it records.
      live();
    }
  }
  /** While the run records, read it again every few seconds, so a card left in the chat never shows an old step. */
  function live(): void {
    clearTimeout(liveTimer); liveTimer = undefined;
    const view = current;
    if (tornDown || browserCall || !view || !("run" in view) || !view.live || !canRead) return;
    liveTimer = setTimeout(() => {
      liveTimer = undefined;
      if (current !== view) return;
      if (userRequest !== undefined) { live(); return; }
      void show("inspect_run", { run_id: view.run.id, step_offset: view.stepOffset, workflow_offset: view.workflow?.offset ?? 0 }, true)
        .catch((err: Error) => error(err));
    }, LIVE_MS);
  }
  /** Reads the newest step's picture only when the step changes. The last picture stays on the card until the new one arrives. */
  function loadRunPicture(runId: string, picture: { stepId: string; phase: string } | null | undefined): void {
    if (!picture || !canRead) return;
    const key = `${runId}/${picture.stepId}/${picture.phase}`;
    if (runPicture?.key === key) return;
    runPicture = { key, ...(runPicture?.key.startsWith(`${runId}/`) && runPicture.data ? { data: runPicture.data } : {}) };
    void tool("open_browser_picture", { run_id: runId, step_id: picture.stepId, phase: picture.phase }).then((reply) => {
      const found = reply._meta?.baoPictures?.pictures[0];
      if (runPicture?.key !== key || !found) return;
      runPicture = { key, data: { mimeType: found.mimeType, data: found.data } };
      if (!browserCall && current && "run" in current && current.run.id === runId) render();
    }).catch(() => undefined);
  }
  async function inspect(runId: string, stepOffset = 0, workflowOffset = 0): Promise<void> {
    await show("inspect_run", { run_id: runId, step_offset: stepOffset, workflow_offset: workflowOffset });
  }
  /** Full size shows only in the card's own full-screen window, or capped inline where the host has none. */
  const isFull = () => context.displayMode === "fullscreen" || expanded;
  async function setFull(open: boolean): Promise<void> {
    if (open && context.availableDisplayModes?.includes("fullscreen")) {
      const reply = await request("ui/request-display-mode", { mode: "fullscreen" }) as { mode?: string };
      if (reply.mode) context.displayMode = reply.mode;
      expanded = Boolean(reply.mode) && reply.mode !== "fullscreen";
    } else if (open) expanded = true;
    else {
      expanded = false;
      if (context.displayMode === "fullscreen") {
        const reply = await request("ui/request-display-mode", { mode: "inline" }) as { mode?: string };
        context.displayMode = reply.mode || context.displayMode;
      }
    }
    render();
    root.querySelector<HTMLButtonElement>(".size-toggle")?.focus();
  }
  function applyContext(): void {
    document.documentElement.dataset.theme = context.theme === "dark" ? "dark" : "light";
    document.documentElement.lang = context.locale || "en";
    for (const [key, value] of Object.entries(context.styles?.variables || {})) {
      if (/^--(?:color-|font-|border-radius-)/.test(key) && typeof value === "string") document.documentElement.style.setProperty(key, value);
    }
  }
  function date(value: number | null): string {
    if (value === null) return "Time unknown";
    try { return new Intl.DateTimeFormat(context.locale, { dateStyle: "medium", timeStyle: "short", timeZone: context.timeZone }).format(value); }
    catch { return new Date(value).toISOString(); }
  }
  function parsedBlocks(reply: ToolReply): Record<string, unknown>[] {
    return (reply.content || []).flatMap((block) => {
      try {
        const value = JSON.parse(block.text || "") as unknown;
        return value && typeof value === "object" && !Array.isArray(value) ? [value as Record<string, unknown>] : [];
      } catch { return []; }
    });
  }
  function keyOf(reply: ToolReply): CardKey | undefined {
    const card = reply._meta?.baoToolCard;
    if (card?.runId) return { runId: card.runId, stepId: card.stepId, finish: card.style === "finish" };
    for (const value of parsedBlocks(reply).reverse()) {
      if (typeof value.run_id !== "string" || Object.keys(value).length !== (value.status === "failed" ? 3 : 2)) continue;
      if (value.card === "finish") return { runId: value.run_id, stepId: null, finish: true };
      if (typeof value.step_id === "string" || value.step_id === null) return { runId: value.run_id, stepId: value.step_id, finish: false };
    }
    return undefined;
  }
  function toolKind(): string | undefined {
    const name = context.toolInfo?.tool?.name;
    if (typeof name === "string" && name) return name;
    if (!toolArgs) return undefined;
    if ("url" in toolArgs) return "start_task";
    if ("command" in toolArgs) return "agent_browser";
    if ("outcome" in toolArgs) return "finish_task";
    if ("run_id" in toolArgs) return "get_run";
    return "list_runs";
  }
  /** The card a text-only result supports: Bao's sentence, plus the owner-wait or failed state when the result says so, with or without a run. */
  function textCard(reply: ToolReply, key: CardKey | undefined): BrowserToolCard {
    const blocks = parsedBlocks(reply);
    const own = blocks.find((value) => value.card === "text" && typeof value.text === "string")?.text as string | undefined;
    const first = reply.content?.map((block) => block.text?.trim() || "").find(Boolean);
    const caption = own ?? (first ? cardWords.reduce((words, [model, person]) => words.replace(model, person), first) : "Bao sent no details for this call.");
    const waiting = blocks.some((value) => value.outcome === "halted" || value.outcome === "waiting");
    const failed = reply.isError || blocks.some((value) => value.status === "failed");
    const command = typeof toolArgs?.command === "string" ? toolArgs.command : key?.finish ? "finish_task" : "agent_browser";
    return { command, status: waiting ? "waiting" : failed ? "failed" : "complete", style: waiting ? "wait" : key?.finish ? "finish" : "text",
      caption, parts: [caption], runId: key?.runId ?? null, stepId: key?.stepId ?? null, picture: { kind: "unavailable", reason: "" } };
  }
  function showCard(card: BrowserToolCard, key: CardKey | undefined): void {
    ++viewRequest; fromHistory = false; current = undefined; browserCall = card; cardKey = key; cardPictures = {};
    pictureLoading = false; pictureError = false; expanded = false; clearError(); render();
    if (key && canRead) void loadCard(key);
  }
  /** Route a tool result. A browser step or finished task always draws its own card, never run history. start_task's result names its run, and the card follows that run. */
  function receive(reply: ToolReply): void {
    const data = reply._meta?.baoViewer;
    if (data) { ++viewRequest; fromHistory = false; browserCall = undefined; cardKey = undefined; current = data; clearError(); render(); return; }
    const key = keyOf(reply);
    const kind = toolKind();
    if (reply._meta?.baoToolCard || key || kind === "agent_browser" || kind === "finish_task") {
      showCard(reply._meta?.baoToolCard ?? textCard(reply, key), key);
      return;
    }
    const blocks = parsedBlocks(reply);
    const history = blocks.find((value) => value.view === "history" && Array.isArray(value.runs));
    if (history) { ++viewRequest; browserCall = undefined; cardKey = undefined; current = history as unknown as View; clearError(); render(); return; }
    const runId = typeof toolArgs?.run_id === "string" ? toolArgs.run_id : blocks.map((value) => value.run_id).find((value): value is string => typeof value === "string");
    if (runId && kind !== "list_runs") { void show("inspect_run", { run_id: runId }, true).catch((err: Error) => error(err)); return; }
    if (kind === "list_runs") { void show("list_runs", typeof toolArgs?.offset === "number" ? { offset: toolArgs.offset } : {}, true).catch((err: Error) => error(err)); return; }
    showCard(textCard(reply, undefined), undefined);
  }
  async function loadCard(key: CardKey): Promise<void> {
    if (!key.finish && !key.stepId) return;
    pictureLoading = true; render();
    try {
      const reply = await tool("open_browser_card", key.finish ? { run_id: key.runId } : { run_id: key.runId, step_id: key.stepId });
      if (cardKey !== key) return;
      const card = reply._meta?.baoToolCard;
      if (!card || card.runId !== key.runId || !key.finish && card.stepId !== key.stepId) throw new HostDataError("This chat app did not pass on this step.");
      browserCall = card; cardPictures = reply._meta?.baoCardPictures || {};
      pictureError = card.picture.kind === "captured" && !cardPictures.main;
    } catch {
      if (cardKey !== key) return;
      pictureError = true;
    } finally {
      if (cardKey === key) { pictureLoading = false; render(); }
    }
  }
  function sentence(target: HTMLElement, parts: BrowserToolCard["parts"]): HTMLElement {
    for (const part of parts) {
      if (typeof part === "string") target.append(part);
      else if ("cite" in part) target.append(el("q", part.cite, "cite"));
      else target.append(el("q", part.value, "value"));
    }
    return target;
  }
  /** The same words as `waited` in agent-browser-describe.ts, which this bundled script cannot import. */
  function waited(ms: number): string {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    if (seconds < 60) return `${seconds} s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes} min`;
    return minutes % 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes / 60} h`;
  }
  /** Only the box goes on the page picture, so no label ever covers the text around the target. */
  function mark(target: NonNullable<Extract<BrowserToolCard["picture"], { kind: "captured" }>["target"]>): HTMLElement {
    const { rect, viewport } = target;
    const node = el("div", undefined, "browser-mark");
    node.setAttribute("aria-hidden", "true");
    Object.assign(node.style, { left: `${rect.x / viewport.width * 100}%`, top: `${rect.y / viewport.height * 100}%`, width: `${rect.width / viewport.width * 100}%`, height: `${rect.height / viewport.height * 100}%` });
    return node;
  }
  /** The caption under a picture names what its box marks, after an orange key. */
  function caption(text: string, label?: string): HTMLElement {
    const node = el("figcaption");
    if (label) {
      const key = el("span", undefined, "browser-key"); key.setAttribute("aria-hidden", "true");
      node.append(key, el("strong", label), ` · ${text}`);
    } else node.append(text);
    return node;
  }
  /** Why a picture is missing stays in the tool result for the model; the person sees only that there is none. */
  function emptyPicture(picture: BrowserToolCard["picture"] | undefined, small = false): HTMLElement {
    const empty = el("div", undefined, `browser-empty${small ? " small" : ""}`);
    const outline = el("div", undefined, "browser-outline"); outline.setAttribute("aria-hidden", "true");
    const captured = picture?.kind === "captured";
    const words = !picture ? "No earlier picture" : captured && pictureLoading ? "Loading picture" : captured && (pictureError || !canRead) ? "Could not load the picture" : "No picture of this step";
    empty.append(outline, el("strong", words, "muted"));
    return empty;
  }
  /** Phase words under a step's main picture, such as "Before click" or "After read". */
  function phaseOf(card: BrowserToolCard): string {
    const picture = card.picture;
    if (card.command === "close") return "Last recorded page";
    const words: Record<string, string> = { open: "loading", fill: "typing", press: "key press", scroll: "scroll", tab: "tab change" };
    return `${picture.kind === "captured" && picture.phase === "before" ? "Before" : "After"} ${words[card.command] || card.command}`;
  }
  function boxLabelOf(card: BrowserToolCard): string {
    return card.mark || (card.command === "fill" ? "Typed here" : "Clicked here");
  }
  function figure(data: CardPictures["main"], picture: BrowserToolCard["picture"] | undefined, name: string, boxLabel?: string, alt = name): HTMLElement {
    const node = el("figure");
    if (data && picture?.kind === "captured") {
      const frame = el("div", undefined, "browser-frame");
      const image = el("img"); image.src = `data:${data.mimeType};base64,${data.data}`; image.alt = alt; frame.append(image);
      const target = boxLabel ? picture.target : undefined;
      if (target) frame.append(mark(target));
      node.append(frame, caption(name, target ? boxLabel : undefined));
      return node;
    }
    node.append(emptyPicture(picture, true), caption(name));
    return node;
  }
  /** The step's pictures: the page now, and for a failed step the last page seen before it. */
  function pictureSet(card: BrowserToolCard): HTMLElement {
    if (card.style === "pair") {
      const pair = el("div", undefined, "browser-pair");
      pair.append(figure(cardPictures.lastSeen, card.lastSeen, "Last seen", "Last seen here"), figure(cardPictures.main, card.picture, "Now"));
      return pair;
    }
    const picture = card.picture;
    const data = picture.kind === "captured" ? cardPictures.main : undefined;
    if (!data) return emptyPicture(picture);
    const phase = phaseOf(card);
    const node = figure(data, picture, phase, boxLabelOf(card), `${phase}: ${card.caption}`);
    node.className = "browser-picture";
    return node;
  }
  function hasPicture(card: BrowserToolCard): boolean {
    return Boolean(card.picture.kind === "captured" && cardPictures.main || card.style === "pair" && card.lastSeen?.kind === "captured" && cardPictures.lastSeen);
  }
  /** The chat card: a small picture beside what the step did. The full-size picture opens in the card's own window. */
  function shortBlock(card: BrowserToolCard, actions: HTMLElement): void {
    const row = el("div", undefined, "browser-row");
    const media = pictureSet(card);
    media.classList.add("browser-thumbs");
    const text = el("div");
    text.append(sentence(el("p", undefined, "browser-caption"), card.parts.length ? card.parts : [card.caption]));
    if (card.page?.url) { const url = el("p", card.page.url, "browser-url muted"); url.title = card.page.url; text.append(url); }
    if (card.error) text.append(el("p", card.error.startsWith("✗") ? card.error : `✗ ${card.error}`, "browser-error"));
    if (hasPicture(card)) {
      const open = button("Open picture", () => setFull(true), "size-toggle");
      media.classList.add("opens"); media.onclick = () => open.click();
      actions.prepend(open);
    }
    text.append(actions); row.append(media, text); root.append(row);
  }
  /** The full card in its own window, or at a capped height in a host that has no full screen. */
  function fullBlock(card: BrowserToolCard, actions: HTMLElement): void {
    root.append(sentence(el("p", undefined, "browser-caption"), card.parts.length ? card.parts : [card.caption]));
    const pictures = pictureSet(card);
    if (context.displayMode !== "fullscreen") pictures.classList.add("capped");
    root.append(pictures);
    if (card.error) root.append(el("p", card.error.startsWith("✗") ? card.error : `✗ ${card.error}`, "browser-error"));
    if (card.page?.url) root.append(el("p", card.page.url, "browser-url muted"));
    if (context.displayMode !== "fullscreen") actions.prepend(button("Close picture", () => setFull(false), "size-toggle"));
    else if (context.availableDisplayModes?.includes("inline")) actions.prepend(button("Back to conversation", () => setFull(false), "size-toggle"));
    root.append(actions);
  }
  function waitBlock(card: BrowserToolCard): void {
    const panel = el("section", undefined, `browser-wait ${card.status}`);
    const ring = el("span", card.status === "waiting" ? undefined : "✓", "browser-ring"); ring.setAttribute("aria-hidden", "true");
    const body = el("div");
    body.append(sentence(el("p", undefined, "browser-caption"), card.parts.length ? card.parts : [card.caption]));
    if (card.owner) {
      const line = el("p", undefined, "muted");
      if (card.owner.title) line.append(el("q", card.owner.title, "cite"), " · ");
      line.append(el("span", card.owner.url));
      if (card.owner.waitedMs !== undefined) line.append(` · waiting ${waited(card.owner.waitedMs)}`);
      body.append(line);
    } else if (card.page?.url) body.append(el("p", card.page.url, "muted"));
    if (card.status === "waiting") body.append(el("p", "Bao keeps no picture of this page. It reads only the title and address while waiting.", "muted"));
    panel.append(ring, body); root.append(panel);
  }
  function finishBlock(target: HTMLElement, finish: BrowserToolCard["finish"]): void {
    if (!finish) return;
    if (finish.done.length) {
      const list = el("ul", undefined, "browser-done");
      for (const item of finish.done) list.append(el("li", item));
      target.append(list);
    }
    const count = (n: number, one: string, many: string) => n ? `${n} ${n === 1 ? one : many}` : "";
    target.append(el("p", [count(finish.steps, "step", "steps") || "No steps", finish.duration, count(finish.pageLoads, "page load", "page loads"), count(finish.reads, "read", "reads"),
      count(finish.clicks, "click", "clicks"), count(finish.typed, "field typed", "fields typed"), count(finish.failedSteps, "failed step", "failed steps")].filter(Boolean).join(" · "), "muted"));
  }
  function stepLabel(card: BrowserToolCard): string {
    if (card.style === "finish") return card.finish?.task || "Run finished";
    const verbs: Record<string, string> = { open: "open", snapshot: "read", click: "click", fill: "type", press: "press", scroll: "scroll", tab: "tab", screenshot: "screenshot", wait_for_owner: "wait", close: "close" };
    const verb = verbs[card.command] || "action";
    const number = /^command-(\d+)$/.exec(card.stepId || "")?.[1];
    return number ? `Step ${number} · ${verb}` : `Browser ${verb}`;
  }
  function renderBrowserCall(card: BrowserToolCard): void {
    clearTimeout(liveTimer); liveTimer = undefined;
    applyContext(); root.replaceChildren();
    const header = el("header");
    const state = card.status === "failed" ? "Failed" : card.status === "waiting" ? card.style === "finish" ? "Not finished" : "Waiting for you" : card.style === "finish" ? "Passed" : "Done";
    header.append(el("span", stepLabel(card), "muted"), el("span", state, `status browser-status ${card.status}`));
    root.append(header);
    const actions = el("div", undefined, "actions");
    if (card.runId && canRead) {
      const runId = card.runId;
      actions.append(button("View run", async () => { expanded = false; fromHistory = false; await inspect(runId); }));
    }
    if (card.style === "frame" || card.style === "pair") {
      if (isFull()) fullBlock(card, actions); else shortBlock(card, actions);
    } else {
      if (card.style === "wait") waitBlock(card);
      else root.append(sentence(el("p", undefined, "browser-caption"), card.parts.length ? card.parts : [card.caption]));
      if (card.style === "finish") finishBlock(root, card.finish);
      if (actions.childElementCount) root.append(actions);
    }
    document.title = `${stepLabel(card)} · Bao`;
  }
  function render(): void {
    if (browserCall) { renderBrowserCall(browserCall); return; }
    if (!current) return;
    applyContext();
    // A live read redraws the card; keep keyboard focus on the same button.
    const focused = document.activeElement instanceof HTMLButtonElement && root.contains(document.activeElement) ? document.activeElement.textContent : null;
    root.replaceChildren();
    const header = el("header");
    root.append(header);
    if ("runs" in current) {
      const page = current.offset;
      const nav = el("div", undefined, "actions");
      nav.append(button("Refresh", () => show("list_runs", { offset: page })));
      header.append(nav);
      root.append(el("h1", "Run history"), el("p", "This Mac · Recently updated", "muted"));
      if (!current.runs.length) root.append(el("p", current.skipped ? "No readable runs on this page." : "No runs yet. Run a workflow with Bao to see its receipt here.", "empty"));
      for (const run of current.runs) {
        const row = el("section", undefined, "run-row");
        const label = el("div"); label.append(el("h2", run.name), el("p", `${date(run.at)} · ${run.stepCount} steps`, "muted"));
        row.append(label, el("span", run.status, "status"), button("Inspect run", async () => { expanded = false; fromHistory = true; await inspect(run.id); }));
        root.append(row);
      }
      if (current.skipped) root.append(el("p", `Bao could not read ${current.skipped} ${current.skipped === 1 ? "run" : "runs"} on this page.`, "muted"));
      const paging = el("div", undefined, "actions");
      if (current.offset > 0) paging.append(button("Previous runs", () => show("list_runs", { offset: Math.max(0, (current && "runs" in current ? current.offset : 0) - 5) })));
      if (current.nextOffset !== null) { const page = current.nextOffset; paging.append(button("Next runs", () => show("list_runs", { offset: page }))); }
      root.append(paging);
    } else {
      const view = current;
      const status = view.run.status || "unknown";
      const words: Record<string, string> = { recording: "Recording", needs_human: "Waiting for you", passed: "Passed", failed: "Failed" };
      const word = words[status] || status;
      const tone = status === "failed" ? "failed" : view.live ? "waiting" : "complete";
      header.append(el("h1", view.run.name, "run-title"), el("span", word, `status browser-status ${tone}`));
      if (fromHistory) {
        const nav = el("div", undefined, "actions");
        nav.append(button("Recent runs", async () => { expanded = false; await show("list_runs", {}); }));
        header.append(nav);
      }
      loadRunPicture(view.run.id, view.latest?.picture);
      const shown = view.latest?.picture && runPicture?.key.startsWith(`${view.run.id}/`) ? runPicture.data : undefined;
      if (shown) {
        const figure = el("figure", undefined, "run-picture"); const image = el("img");
        image.src = `data:${shown.mimeType};base64,${shown.data}`; image.alt = `The page after step ${view.latest!.index}`;
        figure.append(image); root.append(figure);
      }
      const summary = el("section", undefined, "summary");
      if (view.live) {
        // During an owner wait, what Bao asks of the owner is the main line.
        const line = view.ask ?? view.latest?.parts;
        summary.append(line ? sentence(el("p", undefined, "browser-caption"), line) : el("p", "Starting. No steps yet.", "browser-caption"));
        if (view.latest) summary.append(el("p", [`Step ${view.latest.index}`, view.finish.duration].filter(Boolean).join(" · "), "muted"));
      } else {
        summary.append(el("p", view.reason ? `${word}: ${view.reason.replace(/\.$/, "")}` : word, "browser-caption"));
        finishBlock(summary, view.finish);
      }
      if (view.handoff?.ask && !view.ask) {
        const handoff = el("aside"); handoff.append(el("strong", "Needs you in Bao"), el("p", view.handoff.ask));
        if (view.handoff.deadline) handoff.append(el("p", `Deadline: ${view.handoff.deadline}`, "muted"));
        summary.append(handoff);
      }
      root.append(summary);
      if (!isFull()) {
        root.append(button("Inspect receipt", () => setFull(true), "size-toggle"));
      } else {
        let body = root;
        if (context.displayMode !== "fullscreen") {
          root.append(button("Close receipt", () => setFull(false), "size-toggle"));
          body = el("section", undefined, "capped");
          body.tabIndex = 0; body.setAttribute("aria-label", "Receipt");
          root.append(body);
        } else if (context.availableDisplayModes?.includes("inline")) root.append(button("Back to conversation", () => setFull(false), "size-toggle"));
        body.append(el("h2", "Step results"));
        if (!view.steps.length) body.append(el("p", "No step results recorded.", "muted"));
        for (const step of view.steps) {
          const section = el("section", undefined, "step");
          section.append(el("h3", `${step.index}. ${step.label || step.id || "Step"}`), el("span", step.status, "status"));
          if (step.reason || step.result) section.append(el("p", step.reason || step.result));
          const key = `${view.run.id}/${step.id}`;
          const opened = step.picturesAllowed ? pictures.get(key) : undefined;
          if (opened) {
            if (!opened.pictures.length) section.append(el("p", "No pictures of this step.", "muted"));
            const pair = el("div", undefined, "pictures");
            for (const picture of opened.pictures) {
              const figure = el("figure"); const image = el("img");
              image.src = `data:${picture.mimeType};base64,${picture.data}`; image.alt = `${step.label || "Step"}: ${picture.phase}`;
              figure.append(image, el("figcaption", picture.phase)); pair.append(figure);
            }
            section.append(pair);
          } else if (step.picturesAllowed && step.id) {
            section.append(button("Open step pictures", async () => {
              let reply: ToolReply;
              try { reply = await tool("open_step_pictures", { run_id: view.run.id, step_id: step.id }); }
              catch (err) { if (!current || !("run" in current) || current.run.id !== view.run.id) return; throw err; }
              if (!current || !("run" in current) || current.run.id !== view.run.id) return;
              if (!reply._meta?.baoPictures) throw new HostDataError("This chat app did not pass on the pictures.");
              pictures.set(key, reply._meta.baoPictures); render();
            }));
          }
          body.append(section);
        }
        const pages = el("div", undefined, "actions");
        if (view.stepOffset) pages.append(button("Previous steps", () => inspect(view.run.id, Math.max(0, view.stepOffset - 20), view.workflow?.offset)));
        if (view.nextStepOffset !== null) pages.append(button("Next steps", () => inspect(view.run.id, view.nextStepOffset!, view.workflow?.offset)));
        body.append(pages);
        const workflow = el("details"); workflow.open = true;
        workflow.append(el("summary", "Workflow steps"));
        if (!view.workflow) workflow.append(el("p", "This run has no saved workflow.", "muted"));
        else {
          const list = el("ol"); list.start = view.workflow.offset + 1;
          for (const step of view.workflow.steps) list.append(el("li", `${step.label || "Step"} · ${step.action}`));
          workflow.append(list);
          if (view.workflow.offset) workflow.append(button("Previous workflow steps", () => inspect(view.run.id, view.stepOffset, Math.max(0, view.workflow!.offset - 20))));
          if (view.workflow.nextOffset !== null) workflow.append(button("Next workflow steps", () => inspect(view.run.id, view.stepOffset, view.workflow!.nextOffset!)));
        }
        body.append(workflow);
      }
    }
    document.title = `${root.querySelector("h1")?.textContent || "Run viewer"} · Bao`;
    if (focused !== null) [...root.querySelectorAll("button")].find((node) => node.textContent === focused)?.focus();
    live();
  }
  window.addEventListener("message", (event: MessageEvent<unknown>) => {
    if (event.source !== window.parent || !event.data || typeof event.data !== "object") return;
    const message = event.data as { jsonrpc?: string; id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { message?: string } };
    if (message.jsonrpc !== "2.0") return;
    if (typeof message.id === "number" && pending.has(message.id)) {
      const callback = pending.get(message.id)!; pending.delete(message.id); clearTimeout(callback.timer);
      if (message.error) callback.reject(new Error(message.error.message || "Host request failed")); else callback.resolve(message.result);
    } else if (message.method === "ui/notifications/tool-input") {
      const params = message.params as { arguments?: unknown } | undefined;
      toolArgs = params?.arguments && typeof params.arguments === "object" ? params.arguments as Record<string, unknown> : {};
      if (!current && !browserCall && typeof toolArgs.command === "string") root.textContent = `Bao is running ${toolArgs.command}…`;
      else if (!current && !browserCall && typeof toolArgs.url === "string") root.textContent = "Bao is opening the page…";
    } else if (message.method === "ui/notifications/tool-result") {
      if (userRequest === undefined && message.params && typeof message.params === "object") receive(message.params as ToolReply);
    } else if (message.method === "ui/notifications/host-context-changed") {
      const changes = message.params as HostContext;
      const contentChanged = (["locale", "timeZone", "displayMode"] as const).some((key) => key in changes && changes[key] !== context[key]);
      // The host may leave full screen by its own close button; any change of mode returns the card to its short form.
      if ("displayMode" in changes && changes.displayMode !== context.displayMode) expanded = false;
      context = { ...context, ...changes }; applyContext();
      if (contentChanged) render();
    } else if (message.id !== undefined && message.method === "ui/resource-teardown") {
      tornDown = true; clearTimeout(liveTimer); liveTimer = undefined;
      window.parent.postMessage({ jsonrpc: "2.0", id: message.id, result: {} }, "*");
    } else if (message.id !== undefined && message.method === "ping") {
      window.parent.postMessage({ jsonrpc: "2.0", id: message.id, result: {} }, "*");
    }
  });
  void (async () => {
    const init = await request("ui/initialize", { protocolVersion: "2026-01-26", appInfo: { name: "Bao run viewer", version: "1.0.0" }, appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] } }) as { hostContext?: HostContext; hostCapabilities?: { serverTools?: unknown } };
    context = init.hostContext || {}; canRead = Boolean(init.hostCapabilities?.serverTools); applyContext();
    notify("ui/notifications/initialized", {});
    if (cardKey) void loadCard(cardKey);
    new ResizeObserver(() => { notify("ui/notifications/size-changed", { height: Math.ceil(document.documentElement.getBoundingClientRect().height) }); }).observe(root.parentElement!);
    // Only a run-history call may fall back to reading run history; a browser step never does.
    setTimeout(() => {
      if (current || browserCall || viewRequest !== 0) return;
      const kind = toolKind();
      if (kind === "list_runs") void show("list_runs", {}, true).catch((err: Error) => error(err));
      else if (kind === "get_run" && typeof toolArgs?.run_id === "string") void show("inspect_run", { run_id: toolArgs.run_id }, true).catch((err: Error) => error(err));
    }, 500);
  })().catch((err: Error) => error(err));
}

export function viewerHtml(): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'"><title>Bao run viewer</title><style>
*{box-sizing:border-box}
html{color-scheme:light;--bg:var(--color-background-primary,#fff);--soft:var(--color-background-secondary,#f5f4ed);--fg:var(--color-text-primary,#141413);--muted:var(--color-text-secondary,#5e5d59);--line:var(--color-border-tertiary,#1f1e1d26);--edge:var(--color-border-secondary,#1f1e1d4d);--danger:var(--color-text-danger,#b3261e);--warn-bg:var(--color-background-warning,#fdf3e1);--warn-line:var(--color-border-warning,#d89b2b);--radius:var(--border-radius-md,8px);--radius-sm:var(--border-radius-sm,6px);--medium:var(--font-weight-medium,500);--semibold:var(--font-weight-semibold,600)}
html[data-theme=dark]{color-scheme:dark;--bg:var(--color-background-primary,#262624);--soft:var(--color-background-secondary,#30302e);--fg:var(--color-text-primary,#faf9f5);--muted:var(--color-text-secondary,#c2c0b6);--line:var(--color-border-tertiary,#faf9f526);--edge:var(--color-border-secondary,#faf9f54d);--danger:var(--color-text-danger,#ff8a80);--warn-bg:var(--color-background-warning,#3a2f1a);--warn-line:var(--color-border-warning,#8a6420)}
body{margin:0;background:var(--bg);color:var(--fg);font:var(--font-weight-normal,400) .875rem/1.5 var(--font-sans,ui-sans-serif,system-ui,-apple-system,sans-serif);-webkit-font-smoothing:antialiased}
main{max-width:900px;margin:auto;padding:16px}
header,.actions,.run-row{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
header .actions{margin-inline-start:auto}
h1,h2,h3{overflow-wrap:anywhere;font-weight:var(--semibold)}
h1{font-size:1.125rem;line-height:1.35;margin:16px 0 4px}
.run-title{font-size:.9375rem;line-height:1.35;margin:0;flex:1;min-width:0}
h2{font-size:.9375rem;margin:0 0 4px}
#root>h2{margin-top:16px}
h3{font-size:.875rem;font-weight:var(--medium);margin:0 0 6px}
p{margin:6px 0;overflow-wrap:anywhere}
.muted,figcaption{color:var(--muted);font-size:.8125rem}
.run-row{padding:12px 0;border-bottom:1px solid var(--line)}
.run-row>div{flex:1;min-width:0}
button{font:inherit;font-size:.8125rem;font-weight:var(--medium);cursor:pointer;background:transparent;color:var(--fg);border:1px solid var(--edge);border-radius:var(--radius);padding:6px 12px;max-width:100%;overflow-wrap:anywhere}
button:hover{background:var(--soft)}
button:disabled{opacity:.5;cursor:wait}
:focus-visible{outline-offset:2px}
.status{display:inline-block;font-size:.75rem;font-weight:var(--medium);padding:2px 8px;border-radius:var(--border-radius-full,999px);background:var(--soft);color:var(--fg);overflow-wrap:anywhere}
.run-picture{margin:12px 0 0}
.run-picture img{width:100%;max-height:320px;object-fit:cover;object-position:top}
.summary,.step{padding:12px 0;border-bottom:1px solid var(--line);margin-bottom:12px}
aside{padding:10px 12px;margin-top:12px;background:var(--soft);border-radius:var(--radius)}
.pictures{display:flex;flex-wrap:wrap;gap:16px;margin-top:12px}
figure{margin:0;max-width:100%}
img{display:block;max-width:100%;height:auto;border:1px solid var(--line);border-radius:var(--radius-sm)}
figcaption{margin-top:4px}
details{margin-top:16px}
summary{font-weight:var(--semibold);cursor:pointer}
li{padding:4px 0;overflow-wrap:anywhere}
[role=alert]{color:var(--danger)}
#error p:empty{margin:0}
.empty{padding:20px 0}
.browser-status{margin-inline-start:auto}
.browser-status.failed{color:var(--danger)}
.browser-picture{position:relative;margin:12px 0 8px}
.browser-row{display:grid;grid-template-columns:auto minmax(0,1fr);gap:14px;align-items:start;margin-top:14px}
.browser-row .browser-caption{margin:0 0 4px}
.browser-row .browser-url{margin:0 0 8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.browser-row .actions{gap:8px}
.browser-thumbs{margin:0}
.browser-thumbs.opens{cursor:zoom-in}
.browser-thumbs figure,figure.browser-thumbs{width:144px}
.browser-pair.browser-thumbs{display:flex;gap:8px}
.browser-pair.browser-thumbs figure{width:104px}
.browser-thumbs .browser-frame,.capped .browser-frame{width:fit-content;max-width:100%}
.browser-thumbs .browser-frame img{width:auto;max-width:100%;max-height:120px}
.browser-thumbs figcaption{overflow-wrap:anywhere}
.browser-empty.browser-thumbs{width:144px;min-height:90px;padding:10px;gap:4px;margin:0}
.browser-empty.browser-thumbs .browser-outline{width:48px;height:32px}
.capped .browser-frame{margin-inline:auto}
.capped .browser-frame img{width:auto;max-height:480px}
.browser-pair.capped .browser-frame img{max-height:360px}
section.capped{max-height:480px;overflow:auto;overscroll-behavior:contain;margin-top:12px;padding:0 12px;border:1px solid var(--line);border-radius:var(--radius)}
section.capped>h2{margin-top:12px}
.browser-frame{position:relative}
.browser-frame img{width:100%;height:auto}
.browser-mark{position:absolute;border:2px solid #ff6a00;box-shadow:0 0 0 1px #fff,0 0 0 3px #ff6a0033;border-radius:4px;pointer-events:none}
.browser-key{display:inline-block;width:12px;height:9px;border:2px solid #ff6a00;border-radius:3px;margin-inline-end:6px;vertical-align:-1px}
figcaption strong{color:var(--fg);font-weight:var(--medium)}
.browser-caption{font-size:.9375rem;font-weight:var(--medium);line-height:1.45;margin:10px 0}
q.cite,q.value{quotes:"\\201C" "\\201D"}
q.value{font-family:var(--font-mono,ui-monospace,monospace);font-size:.9em;background:var(--soft);border-radius:4px;padding:0 3px}
.browser-url{margin:6px 0 10px;overflow-wrap:anywhere}
.browser-pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:12px 0 6px}
.browser-pair figure{margin:0;min-width:0}
.browser-pair .browser-frame img{width:100%}
.browser-error{color:var(--danger);font-weight:var(--medium);overflow-wrap:anywhere}
.browser-empty.small{min-height:120px;padding:12px;margin-top:0;gap:6px}
.browser-wait{display:grid;grid-template-columns:auto minmax(0,1fr);gap:12px;align-items:start;margin:10px 0;padding:12px 14px;border-radius:var(--radius);border:1px solid var(--warn-line);background:var(--warn-bg)}
.browser-wait .browser-caption{margin:0 0 4px}
.browser-wait.complete{border-color:var(--line);background:var(--soft)}
.browser-ring{width:18px;height:18px;margin-top:2px;border-radius:50%;border:2.5px solid var(--warn-line);border-top-color:transparent;animation:spin 1.1s linear infinite}
.browser-wait.complete .browser-ring{animation:none;border:0;color:var(--fg);font-weight:var(--semibold);line-height:18px;text-align:center}
@keyframes spin{to{transform:rotate(360deg)}}
@media(prefers-reduced-motion:reduce){.browser-ring{animation:none;border-top-color:var(--warn-line)}}
.browser-done{list-style:none;margin:4px 0 10px;padding:0;display:grid;gap:5px}
.browser-done li{display:grid;grid-template-columns:18px minmax(0,1fr);gap:6px;overflow-wrap:anywhere}
.browser-done li:before{content:"\\2713";color:var(--muted);font-weight:var(--semibold)}
.browser-empty{display:grid;justify-items:center;align-content:center;gap:12px;min-height:160px;padding:24px;text-align:center;background:var(--soft);margin-top:12px;border-radius:var(--radius)}
.browser-outline{width:88px;height:60px;border:1px solid var(--muted);border-radius:5px;position:relative}
.browser-outline:before{content:"";position:absolute;top:12px;inset-inline:0;border-top:1px solid var(--muted)}
@media(max-width:440px){main{padding:12px}.browser-thumbs figure,figure.browser-thumbs,.browser-empty.browser-thumbs{width:96px}.browser-pair.browser-thumbs figure{width:72px}.browser-pair{grid-template-columns:minmax(0,1fr)}.run-row>div{flex-basis:65%}.run-row>button{margin-inline-start:auto}header{gap:8px}}
</style></head><body><main><div id="root" aria-live="polite">Connecting to Bao…</div><section id="error"><p role="alert"></p><p class="muted"></p></section></main><script>(${viewerMain.toString()})(${JSON.stringify(CARD_WORDS).replace(/</g, "\\u003c")});</script></body></html>`;
}
