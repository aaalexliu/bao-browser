import { CARD_WORDS } from "../engines/agent-browser-describe";
import type { inspectRunView, listRunViews, openBrowserPicture, openStepThumbnails } from "./run-view";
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

type Receipt = ReturnType<typeof inspectRunView>;
type View = Receipt | ReturnType<typeof listRunViews>;
type StepRow = Receipt["steps"][number];
type Pictures = ReturnType<typeof openBrowserPicture>;
/** The full-screen step list: rows stay contiguous from the newest step, or from step 1 when oldest first. */
interface StepList { runId: string; order: "newest" | "oldest"; rows: StepRow[]; selected: string | null; follow: boolean; fresh: number; loading: boolean; stalled: boolean }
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
  _meta?: { baoViewer?: View; baoPictures?: Pictures; baoToolCard?: BrowserToolCard; baoCardPictures?: CardPictures; baoThumbnails?: Awaited<ReturnType<typeof openStepThumbnails>> };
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
  let steps: StepList | undefined;
  /** Reads and changes to the step list run one at a time, so a live read and a page read never interleave. */
  let stepChain: Promise<void> = Promise.resolve();
  const thumbs = new Map<string, string>();
  const askedThumbs = new Set<string>();
  /** The selected steps' full pictures, the last few kept. */
  const fullPictures = new Map<string, string>();
  let stepObserver: IntersectionObserver | undefined;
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
  /** The host's own connection to Bao is closed: the server crashed, or Bao 0.3.14 or older stopped it for an update (newer builds keep it open, desktop/src/mcp/relay.ts). Claude Desktop never reopens it, in this chat or a new one, until its window reloads. */
  class HostLinkError extends Error {}
  function error(cause: unknown): void {
    alert.textContent = cause instanceof Error ? cause.message : String(cause);
    recovery.textContent = cause instanceof HostDataError ? ""
      : cause instanceof HostLinkError ? "This happens after Bao updates. Reload the chat app (in Claude, View > Reload), then try again. A new chat does not help."
      : browserCall ? "Try View run again, or open Bao."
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
      const list = listOf(view);
      if (list) { void refreshSteps(list).catch((err: Error) => error(err)).finally(() => live()); return; }
      void show("inspect_run", { run_id: view.run.id, step_offset: view.stepOffset }, true)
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
  async function inspect(runId: string): Promise<void> {
    await show("inspect_run", { run_id: runId, step_offset: 0 });
  }
  /** The step list, when it is open on the run shown. */
  function listOf(view: View | undefined): StepList | undefined {
    return view && "run" in view && steps?.runId === view.run.id && isFull() ? steps : undefined;
  }
  function queueSteps(work: () => Promise<void>): Promise<void> {
    const next = stepChain.catch(() => undefined).then(work);
    stepChain = next;
    return next;
  }
  const stepTotal = () => current && "run" in current ? current.run.stepCount : 0;
  function moreSteps(list: StepList): boolean {
    const last = list.rows.at(-1);
    return Boolean(last) && (list.order === "newest" ? last!.index > 1 : last!.index < stepTotal());
  }
  /** A page read that the list or the shown run changed under returns nothing. */
  async function readSteps(list: StepList, offset: number): Promise<Receipt | undefined> {
    const stale = () => steps !== list || Boolean(browserCall) || !current || !("run" in current) || current.run.id !== list.runId;
    let reply: ToolReply;
    try { reply = await tool("inspect_run", { run_id: list.runId, step_order: list.order, step_offset: offset }); }
    catch (err) { if (stale()) return undefined; throw err; }
    if (stale()) return undefined;
    const view = reply._meta?.baoViewer;
    if (!view || !("run" in view)) throw new HostDataError("This chat app did not pass on Bao's run. Open Bao to see it.");
    current = view;
    return view;
  }
  const stepList = () => root.querySelector<HTMLElement>(".steps-items");
  /** Opens the list newest first with the newest step selected. */
  async function openSteps(runId: string, order: StepList["order"] = "newest"): Promise<void> {
    const previous = steps?.runId === runId ? steps : undefined;
    const list: StepList = { runId, order, rows: [], selected: null, follow: order === "newest", fresh: 0, loading: true, stalled: false };
    steps = list;
    if (!isFull()) await setFull(true); else render();
    await queueSteps(async () => {
      try {
        const view = await readSteps(list, 0);
        if (!view) return;
        list.rows = view.steps;
        list.selected = view.steps[0]?.id ?? null;
      } catch (err) {
        // A failed switch of order keeps the list as it was; a failed first read goes back to the card.
        if (steps === list) { steps = previous; if (previous) render(); else void setFull(false).catch(() => undefined); }
        throw err;
      } finally { list.loading = false; }
      render();
      const node = stepList(); if (node) node.scrollTop = 0;
      void loadThumbs(list);
    });
  }
  /** Newest first, a step's offset is the run's step count minus its number; the count only grows, so an old count can only repeat a row. */
  const newestOffset = (index: number) => stepTotal() - index;
  /** The next page as the end of the list scrolls into view. After a failed read only the button loads again, so a lasting error does not repeat. */
  async function moreStepsPage(list: StepList, asked = false): Promise<void> {
    await queueSteps(async () => {
      if (steps !== list || list.loading || !moreSteps(list) || list.stalled && !asked) return;
      list.loading = true; list.stalled = false; render();
      try {
        const last = list.rows.at(-1)!.index;
        const view = await readSteps(list, list.order === "newest" ? newestOffset(last - 1) : list.rows.length);
        if (view) list.rows.push(...view.steps.filter((row) => list.order === "newest" ? row.index < last : row.index > last));
      } catch (err) {
        list.stalled = true;
        throw err;
      } finally {
        list.loading = false;
        if (steps === list) render();
      }
      void loadThumbs(list);
    });
  }
  /**
   * The live read while the list is open. Newest first, new steps join the top only when the list is scrolled to the top;
   * otherwise a "N new steps" line waits above it, so the rows never move under the person. Oldest first, new steps join the end.
   */
  async function refreshSteps(list: StepList, toTop = false): Promise<void> {
    await queueSteps(async () => {
      if (steps !== list) return;
      const before = JSON.stringify([list.rows, list.fresh, current]);
      const view = await readSteps(list, list.order === "newest" || moreSteps(list) ? 0 : Math.max(0, list.rows.length - 1));
      if (!view) return;
      const updated = new Map(view.steps.map((row) => [row.id, row]));
      list.rows = list.rows.map((row) => updated.get(row.id) ?? row);
      const max = list.rows.reduce((top, row) => Math.max(top, row.index), 0);
      let added = view.steps.filter((row) => row.index > max);
      if (list.order === "oldest") list.rows.push(...added);
      else if (added.length) {
        const node = stepList();
        if (toTop || !node || node.scrollTop <= 4) {
          // More new steps than one page arrived: read the pages between, so no step goes missing and the selection stays.
          while (added.at(-1)!.index > max + 1) {
            const low = added.at(-1)!.index;
            const more = await readSteps(list, newestOffset(low - 1));
            if (!more) return;
            const between = more.steps.filter((row) => row.index < low && row.index > max);
            if (!between.length) break;
            added = [...added, ...between];
          }
          list.rows = [...added, ...list.rows];
          if (list.follow) list.selected = list.rows[0]!.id ?? null;
          list.fresh = 0;
        } else list.fresh = stepTotal() - max;
      }
      if (toTop) list.fresh = 0;
      if (JSON.stringify([list.rows, list.fresh, current]) !== before) render();
      if (toTop) { const node = stepList(); if (node) node.scrollTop = 0; }
      void loadThumbs(list);
    });
  }
  /** Small pictures for loaded rows, a page at a time. Rows whose read failed are asked again after the next live read or page. */
  async function loadThumbs(list: StepList): Promise<void> {
    const want = list.rows.filter((row) => row.picture && row.id && !askedThumbs.has(`${list.runId}/${row.id}`)).slice(0, 20);
    if (!want.length || !canRead) return;
    for (const row of want) askedThumbs.add(`${list.runId}/${row.id}`);
    try {
      const reply = await tool("open_step_thumbnails", { run_id: list.runId, step_ids: want.map((row) => row.id) });
      for (const item of reply._meta?.baoThumbnails?.thumbnails ?? []) thumbs.set(`${list.runId}/${item.stepId}`, `data:${item.mimeType};base64,${item.data}`);
    } catch {
      for (const row of want) askedThumbs.delete(`${list.runId}/${row.id}`);
      return;
    }
    if (steps !== list) return;
    render();
    void loadThumbs(list);
  }
  async function loadFullPicture(list: StepList, picture: NonNullable<StepRow["picture"]>): Promise<void> {
    const key = `${list.runId}/${picture.stepId}/${picture.phase}`;
    if (fullPictures.has(key)) return;
    fullPictures.set(key, "loading");
    try {
      const reply = await tool("open_browser_picture", { run_id: list.runId, step_id: picture.stepId, phase: picture.phase });
      const found = reply._meta?.baoPictures?.pictures[0];
      fullPictures.set(key, found ? `data:${found.mimeType};base64,${found.data}` : "missing");
      for (const old of [...fullPictures.keys()].slice(0, -8)) fullPictures.delete(old);
    } catch { fullPictures.set(key, "missing"); }
    if (steps === list) render();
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
    // A new result from the chat draws the card in its short form.
    if (data) { ++viewRequest; fromHistory = false; browserCall = undefined; cardKey = undefined; current = data; expanded = false; steps = undefined; clearError(); render(); return; }
    const key = keyOf(reply);
    const kind = toolKind();
    if (reply._meta?.baoToolCard || key || kind === "agent_browser" || kind === "finish_task") {
      showCard(reply._meta?.baoToolCard ?? textCard(reply, key), key);
      return;
    }
    const blocks = parsedBlocks(reply);
    const history = blocks.find((value) => value.view === "history" && Array.isArray(value.runs));
    if (history) { ++viewRequest; browserCall = undefined; cardKey = undefined; current = history as unknown as View; expanded = false; steps = undefined; clearError(); render(); return; }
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
  const PHASE_WORDS: Record<string, string> = { open: "loading", fill: "typing", type: "typing", press: "key press", scroll: "scroll", tab: "tab change", snapshot: "read" };
  /** Phase words under a step's main picture, such as "Before click" or "After read". */
  function phaseOf(card: BrowserToolCard): string {
    const picture = card.picture;
    if (card.command === "close") return "Last recorded page";
    return `${picture.kind === "captured" && picture.phase === "before" ? "Before" : "After"} ${PHASE_WORDS[card.command] || card.command}`;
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
  function verbOf(command: string | undefined): string {
    const verbs: Record<string, string> = { open: "open", snapshot: "read", click: "click", fill: "type", type: "type", press: "press", scroll: "scroll", tab: "tab", screenshot: "screenshot", wait_for_owner: "wait", close: "close" };
    return command && verbs[command] || command || "action";
  }
  function stepLabel(card: BrowserToolCard): string {
    if (card.style === "finish") return card.finish?.task || "Run finished";
    const number = /^command-(\d+)$/.exec(card.stepId || "")?.[1];
    return number ? `Step ${number} · ${verbOf(card.command)}` : `Browser ${verbOf(card.command)}`;
  }
  /** A redraw finds the focused button again by its key, or by its words when it has none. */
  const focusKey = (node: HTMLElement) => node.dataset.key ?? node.textContent;
  /** Time after the run started, as on a clock: 6:54, or 1:02:09 past an hour. */
  function clock(ms: number): string {
    const seconds = Math.floor(ms / 1000);
    const two = (n: number) => String(n).padStart(2, "0");
    const hours = Math.floor(seconds / 3600);
    return hours ? `${hours}:${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}` : `${Math.floor(seconds / 60)}:${two(seconds % 60)}`;
  }
  function rowMeta(row: StepRow): string {
    const when = row.status === "pending" ? "running" : row.atMs === null ? undefined : clock(row.atMs);
    return [`Step ${row.index}`, verbOf(row.command), when, row.status === "failed" ? "failed" : undefined].filter(Boolean).join(" · ");
  }
  const rowParts = (row: StepRow): BrowserToolCard["parts"] => row.parts ?? [row.status === "pending" ? "Running…" : row.label || "Step"];
  function emptyBox(words: string): HTMLElement {
    const empty = el("div", undefined, "browser-empty");
    const outline = el("div", undefined, "browser-outline"); outline.setAttribute("aria-hidden", "true");
    empty.append(outline, el("strong", words, "muted"));
    return empty;
  }
  function selectStep(list: StepList, id: string | undefined): void {
    if (!id) return;
    list.selected = id;
    // Picking the newest step newest first keeps it following new steps; picking any other stops that.
    list.follow = list.order === "newest" && list.rows[0]?.id === id;
    render();
    root.querySelector<HTMLButtonElement>(`.step-row[data-key="step:${CSS.escape(id)}"]`)?.focus();
  }
  /** The step list: rows on the left, newest or oldest first, and the selected step's picture, sentence and time on the right. */
  function renderSteps(view: Receipt, list: StepList, header: HTMLElement, word: string, tone: string): void {
    const screen = context.displayMode === "fullscreen";
    if (screen) document.documentElement.dataset.steps = "screen";
    header.className = "steps-bar";
    if (!screen) header.append(button("Close steps", () => setFull(false), "size-toggle"));
    else if (context.availableDisplayModes?.includes("inline")) header.append(button("Back to conversation", () => setFull(false), "size-toggle"));
    const total = view.run.stepCount;
    header.append(el("h1", view.run.name, "run-title"), el("span", word, `status browser-status ${tone}`),
      el("span", [`${total} ${total === 1 ? "step" : "steps"}`, view.finish.duration].filter(Boolean).join(" · "), "muted"));
    const panel = el("section", undefined, `steps-panel${screen ? "" : " capped"}`);
    panel.setAttribute("aria-label", "Steps");
    const side = el("div", undefined, "steps-side");
    const tools = el("div", undefined, "steps-tools");
    tools.append(el("span", list.rows.length ? `Showing ${list.rows.length} of ${total}` : "", "muted"));
    const order = el("div", undefined, "seg");
    order.setAttribute("role", "group"); order.setAttribute("aria-label", "Order");
    for (const [value, label] of [["newest", "Newest first"], ["oldest", "Oldest first"]] as const) {
      const pick = button(label, async () => { if (list.order !== value) await openSteps(list.runId, value); });
      pick.setAttribute("aria-pressed", String(list.order === value));
      order.append(pick);
    }
    tools.append(order);
    side.append(tools);
    if (list.fresh > 0) {
      const fresh = button(`↑ ${list.fresh} new ${list.fresh === 1 ? "step" : "steps"}`, () => refreshSteps(list, true), "steps-fresh");
      fresh.dataset.key = "fresh";
      side.append(fresh);
    }
    const items = el("ol", undefined, "steps-items");
    items.setAttribute("aria-label", list.order === "newest" ? "Steps, newest first" : "Steps, oldest first");
    for (const row of list.rows) {
      const item = el("li");
      const pick = el("button", undefined, "step-row");
      pick.type = "button"; pick.dataset.key = `step:${row.id}`;
      if (row.id === list.selected) pick.setAttribute("aria-current", "true");
      const thumb = thumbs.get(`${list.runId}/${row.id}`);
      if (thumb) { const image = el("img", undefined, "step-thumb"); image.src = thumb; image.alt = ""; pick.append(image); }
      else { const box = el("span", undefined, "step-thumb"); box.setAttribute("aria-hidden", "true"); pick.append(box); }
      const words = el("span");
      words.append(el("span", rowMeta(row), `step-meta${row.status === "failed" ? " failed" : ""}`), sentence(el("span", undefined, "step-sentence"), rowParts(row)));
      pick.append(words);
      pick.onclick = () => selectStep(list, row.id);
      item.append(pick); items.append(item);
    }
    stepObserver?.disconnect(); stepObserver = undefined;
    if (list.loading) items.append(el("li", "Loading steps…", "steps-note muted"));
    else if (!list.rows.length) items.append(el("li", "No steps yet.", "steps-note muted"));
    else if (moreSteps(list)) {
      const item = el("li", undefined, "steps-note");
      const more = button(list.order === "newest" ? "Load older steps" : "Load newer steps", () => moreStepsPage(list, true));
      more.dataset.key = "more";
      item.append(more); items.append(item);
      // The next page loads as the end of the list scrolls into view; the button stays for the keyboard.
      stepObserver = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) void moreStepsPage(list).catch((err: Error) => error(err)); }, { root: items, rootMargin: "200px" });
      stepObserver.observe(item);
    }
    items.onkeydown = (event) => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const at = list.rows.findIndex((row) => row.id === list.selected);
      const next = list.rows[Math.max(0, Math.min(list.rows.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)))];
      event.preventDefault();
      selectStep(list, next?.id);
    };
    side.append(items);
    const detail = el("div", undefined, "steps-detail");
    const row = list.rows.find((candidate) => candidate.id === list.selected);
    if (row) stepDetail(list, row, detail);
    panel.append(side, detail);
    root.append(panel);
  }
  function stepDetail(list: StepList, row: StepRow, detail: HTMLElement): void {
    detail.append(el("p", rowMeta(row), "muted step-meta"));
    const said = sentence(el("p", undefined, "browser-caption"), rowParts(row));
    detail.append(said);
    const picture = row.picture;
    const data = picture ? fullPictures.get(`${list.runId}/${picture.stepId}/${picture.phase}`) : undefined;
    if (picture && data === undefined) void loadFullPicture(list, picture);
    if (!picture) detail.append(emptyBox(row.status === "pending" ? "Running" : "No picture of this step"));
    else if (!data || data === "loading") detail.append(emptyBox("Loading picture"));
    else if (data === "missing") detail.append(emptyBox("Could not load the picture"));
    else {
      const phase = `${picture.phase === "before" ? "Before" : "After"} ${PHASE_WORDS[row.command || ""] || verbOf(row.command)}`;
      const figure = el("figure", undefined, "browser-picture");
      const frame = el("div", undefined, "browser-frame");
      const image = el("img"); image.src = data; image.alt = `${phase}: ${said.textContent}`;
      frame.append(image);
      if (picture.target) frame.append(mark(picture.target));
      figure.append(frame, caption(phase, picture.target ? row.command === "fill" || row.command === "type" ? "Typed here" : "Clicked here" : undefined));
      detail.append(figure);
    }
    if (row.status === "failed" && row.reason) detail.append(el("p", row.reason.startsWith("✗") ? row.reason : `✗ ${row.reason}`, "browser-error"));
    if (row.url) detail.append(el("p", row.url, "browser-url muted"));
  }
  function renderBrowserCall(card: BrowserToolCard): void {
    clearTimeout(liveTimer); liveTimer = undefined;
    delete document.documentElement.dataset.steps;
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
    const focused = document.activeElement instanceof HTMLButtonElement && root.contains(document.activeElement) ? focusKey(document.activeElement) : null;
    // A redraw must not move the step list or the picture under the person.
    const scrolled = [...root.querySelectorAll<HTMLElement>(".steps-items, .steps-detail")].map((node) => node.scrollTop);
    delete document.documentElement.dataset.steps;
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
      const list = listOf(view);
      if (list) renderSteps(view, list, header, word, tone);
      else {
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
        const count = view.run.stepCount;
        if (count) {
          // The count changes while the run records, so a live redraw finds this button by its key, not its words.
          const all = button(count === 1 ? "See 1 step" : `See all ${count} steps`, () => openSteps(view.run.id), "size-toggle");
          all.dataset.key = "all-steps";
          root.append(all);
        }
      }
    }
    document.title = `${root.querySelector("h1")?.textContent || "Run viewer"} · Bao`;
    root.querySelectorAll<HTMLElement>(".steps-items, .steps-detail").forEach((node, i) => { node.scrollTop = scrolled[i] ?? 0; });
    if (focused !== null) [...root.querySelectorAll("button")].find((node) => focusKey(node) === focused)?.focus({ preventScroll: true });
    live();
  }
  window.addEventListener("message", (event: MessageEvent<unknown>) => {
    if (event.source !== window.parent || !event.data || typeof event.data !== "object") return;
    const message = event.data as { jsonrpc?: string; id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { message?: string } };
    if (message.jsonrpc !== "2.0") return;
    if (typeof message.id === "number" && pending.has(message.id)) {
      const callback = pending.get(message.id)!; pending.delete(message.id); clearTimeout(callback.timer);
      // "Not connected" is the MCP SDK's error for a request on a client whose connection closed.
      if (message.error?.message === "Not connected") callback.reject(new HostLinkError("This chat app lost its connection to Bao."));
      else if (message.error) callback.reject(new Error(message.error.message || "Host request failed")); else callback.resolve(message.result);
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
html[data-steps] main{max-width:none;padding:0;height:100vh;display:flex;flex-direction:column}
html[data-steps] #root{flex:1;min-height:0;display:flex;flex-direction:column}
html[data-steps] #error{padding:0 16px}
.steps-bar{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.steps-bar .run-title{flex:1 1 12em}
html[data-steps] .steps-bar{padding:10px 16px;border-bottom:1px solid var(--line)}
.steps-bar .browser-status{margin-inline-start:0}
.steps-panel{display:grid;grid-template-columns:minmax(240px,400px) minmax(0,1fr);flex:1;min-height:0}
section.capped.steps-panel{height:480px;max-height:none;overflow:hidden;padding:0;grid-template-columns:minmax(200px,40%) minmax(0,1fr)}
.steps-side{display:flex;flex-direction:column;min-height:0;border-inline-end:1px solid var(--line)}
.steps-tools{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;border-bottom:1px solid var(--line)}
.seg{display:inline-flex;gap:2px;padding:2px;border:1px solid var(--line);border-radius:var(--radius)}
.seg button{border:0;padding:3px 10px;border-radius:var(--radius-sm);color:var(--muted);white-space:nowrap}
.seg button[aria-pressed=true]{background:var(--soft);color:var(--fg)}
.steps-fresh{align-self:center;margin:8px 12px 0;border-radius:var(--border-radius-full,999px)}
.steps-items{list-style:none;margin:0;padding:0;overflow:auto;flex:1;min-height:0;overscroll-behavior:contain}
.steps-items li{padding:0}
.step-row{display:grid;grid-template-columns:96px minmax(0,1fr);gap:10px;align-items:start;width:100%;max-width:none;text-align:start;border:0;border-bottom:1px solid var(--line);border-radius:0;padding:8px 12px;font-weight:var(--font-weight-normal,400)}
.step-row[aria-current=true]{background:var(--soft);box-shadow:inset 3px 0 0 #ff6a00}
.step-thumb{display:block;width:96px;height:54px;object-fit:cover;object-position:top;border:1px solid var(--line);border-radius:4px;background:var(--soft)}
.step-meta{display:block;color:var(--muted);font-size:.75rem}
.step-meta.failed{color:var(--danger)}
.step-row[aria-current=true] .step-meta:not(.failed){color:var(--fg)}
.step-sentence{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.steps-note{padding:12px;text-align:center}
.steps-detail{overflow:auto;min-height:0;padding:12px 20px 20px}
.steps-detail>.step-meta{margin:0}
.steps-detail .browser-caption{margin:4px 0 10px}
.steps-detail .browser-frame{width:fit-content;max-width:100%}
.steps-detail .browser-frame img{width:auto;max-height:calc(100vh - 200px)}
.capped .steps-detail .browser-frame img{max-height:300px}
@media(max-width:640px){.steps-panel,section.capped.steps-panel{grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr)}.steps-detail{order:-1;max-height:250px;padding:10px 12px;border-bottom:1px solid var(--line)}.steps-side{border-inline-end:0}.steps-detail .browser-frame img,.capped .steps-detail .browser-frame img{max-height:150px}}
@media(max-width:440px){main{padding:12px}.browser-thumbs figure,figure.browser-thumbs,.browser-empty.browser-thumbs{width:96px}.browser-pair.browser-thumbs figure{width:72px}.browser-pair{grid-template-columns:minmax(0,1fr)}.run-row>div{flex-basis:65%}.run-row>button{margin-inline-start:auto}header{gap:8px}}
</style></head><body><main><div id="root" aria-live="polite">Connecting to Bao…</div><section id="error"><p role="alert"></p><p class="muted"></p></section></main><script>(${viewerMain.toString()})(${JSON.stringify(CARD_WORDS).replace(/</g, "\\u003c")});</script></body></html>`;
}
