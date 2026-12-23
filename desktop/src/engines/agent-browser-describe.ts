// One plain sentence per pass-through step, quoting the element's own text from the latest snapshot.

import { ownerAsk, ownerSite, ownerTask, type OwnerAsk, type OwnerPage } from "../cdp-live/owner-wait";
import type { AgentBrowserCommandResult } from "./agent-browser-proxy";
import { scrollArgs, type ScrollMove } from "./scroll-measure";
import { fileName, fileOperands } from "../v1/file-operands";
import { FIND_ACTIONS, findAction, HANDED_BACK } from "../../../shared/takeover-overlay";

/** A sentence piece. `cite` is text copied from the page; `value` is text the agent supplied. */
export type SummaryPart = string | { cite: string } | { value: string };

export interface OwnerHandoff {
  kind: OwnerAsk;
  site: string;
  url: string;
  title: string;
  /** Time since the handoff started, when Bao knows that start. */
  waitedMs?: number;
}

/** A sign-in or check page, with the time Bao first stopped for it. */
export type OwnerWaitPage = OwnerPage & { since?: number };

export interface StepSummary {
  parts: SummaryPart[];
  /** The sentence for text-only clients and the model. It may add the page address. */
  text: string;
  /** Label for the box drawn on the step's picture. */
  mark?: string;
  /** The page after the step, from Chrome's own URL and title. */
  page?: OwnerPage;
  owner?: OwnerHandoff;
  error?: string;
}

export interface StepFacts {
  command: string;
  args: readonly string[];
  results: readonly AgentBrowserCommandResult[];
  error?: string | undefined;
  /** The latest snapshot before this step, for the element a click or fill names. */
  snapshot?: string | undefined;
  /** The element a click or fill selector matched, read from the page before the step, for a selector no snapshot line names. */
  element?: Element | undefined;
  /** Headings and dialogs earlier reads saw on this page. Absent on a page's first read. */
  seen?: ReadonlySet<string> | undefined;
  page?: OwnerPage | undefined;
  previousPage?: OwnerPage | undefined;
  owner?: OwnerWaitPage | undefined;
  /** The session drives the owner's own running Chrome, not a Bao window. */
  current?: boolean | undefined;
  /** When the step ended. Defaults to now. */
  at?: number;
  /** How far a scroll moved the page or element, as Bao measured it. Absent when Bao could not read the page. */
  scrolled?: ScrollMove;
}

interface SnapshotLine {
  index: number;
  indent: number;
  role: string;
  name?: string;
  ref?: string;
}

const LINE = /^(\s*)- ([A-Za-z][\w-]*)(?: "((?:[^"\\]|\\.)*)")?(.*)$/;
const NAME_LIMIT = 60;

function parseSnapshot(text: string | undefined): SnapshotLine[] {
  if (!text) return [];
  return text.split("\n").flatMap((row, index) => {
    const match = LINE.exec(row);
    if (!match) return [];
    const name = match[3]?.replace(/\\(.)/g, "$1").replace(/\s+/g, " ").trim();
    const ref = /\bref=(e\d+)(?![\w])/.exec(match[4] ?? "")?.[1];
    return [{ index, indent: match[1]!.length, role: match[2]!, ...(name ? { name } : {}), ...(ref ? { ref } : {}) }];
  });
}

/** Keep the element's own words, cut at a separator or a word boundary when they run long. */
export function shortName(name: string): string {
  const text = name.replace(/\s+/g, " ").trim();
  if (text.length <= NAME_LIMIT) return text;
  const bar = text.indexOf("|");
  const cut = bar >= 12 && bar <= NAME_LIMIT ? bar : text.lastIndexOf(" ", NAME_LIMIT);
  return `${text.slice(0, cut > 12 ? cut : NAME_LIMIT).trimEnd()}…`;
}

const ROLE_WORDS: Record<string, string> = {
  textbox: "text field", searchbox: "search box", combobox: "drop-down", listbox: "list", radio: "option button",
  menuitem: "menu item", menuitemcheckbox: "menu item", menuitemradio: "menu item", spinbutton: "number field",
  img: "image", image: "image", gridcell: "cell", cell: "cell", columnheader: "column header", rowheader: "row header",
  treeitem: "tree item", alertdialog: "dialog", StaticText: "text",
};

function roleWord(role: string): string {
  return ROLE_WORDS[role] ?? role;
}

export interface Element { role: string; name?: string; context?: string }

/** The named element for a ref, plus the item that holds it when the page repeats the element's name. */
export function elementFor(ref: string | undefined, snapshot: string | undefined): Element | undefined {
  const id = ref?.trim().replace(/^@/, "");
  if (!id || !/^e\d+$/.test(id)) return undefined;
  const lines = parseSnapshot(snapshot);
  const at = lines.findIndex((line) => line.ref === id);
  if (at < 0) return undefined;
  const line = lines[at]!;
  if (!line.name) return { role: line.role };
  const repeated = lines.filter((other) => other.name === line.name && other.role === line.role).length > 1;
  const context = repeated ? itemName(lines, at) : undefined;
  return { role: line.role, name: line.name, ...(context ? { context } : {}) };
}

const ITEM_ROLES = new Set(["listitem", "row", "article"]);
const LABELLED_ROLES = new Set(["group", "region"]);

/** The own name of the nearest list item, row, article, or labelled group or region that holds this element in the snapshot tree. */
function itemName(lines: SnapshotLine[], at: number): string | undefined {
  let indent = lines[at]!.indent;
  for (let i = at - 1; i >= 0 && indent > 0; i--) {
    const parent = lines[i]!;
    if (parent.indent >= indent) continue;
    indent = parent.indent;
    if (ITEM_ROLES.has(parent.role) || LABELLED_ROLES.has(parent.role) && parent.name) return parent.name;
  }
  return undefined;
}

function landmarks(snapshot: string | undefined): SnapshotLine[] {
  return parseSnapshot(snapshot).filter((line) => (line.role === "heading" || line.role === "dialog" || line.role === "alertdialog") && line.name);
}

/** Keys for the headings and dialogs a read shows, so a later read of the same page can tell what is new. */
export function landmarkKeys(snapshot: string | undefined): string[] {
  return landmarks(snapshot).map((line) => `${line.role}\n${line.name}`);
}

/** The first heading or dialog this read shows that no earlier read of the same page showed. */
function newInRead(seen: ReadonlySet<string> | undefined, current: string | undefined): SnapshotLine | undefined {
  if (!seen?.size) return undefined;
  return landmarks(current).find((line) => line.ref && !seen.has(`${line.role}\n${line.name}`));
}

function counts(snapshot: string | undefined): string {
  const lines = parseSnapshot(snapshot);
  const fields = new Set(["textbox", "searchbox", "combobox", "checkbox", "radio", "spinbutton", "slider", "switch", "listbox"]);
  const tally = (test: (line: SnapshotLine) => boolean, one: string, many: string) => {
    const n = lines.filter(test).length;
    return n ? `${n} ${n === 1 ? one : many}` : "";
  };
  const parts = [
    tally((line) => line.role === "button", "button", "buttons"),
    tally((line) => line.role === "link", "link", "links"),
    tally((line) => fields.has(line.role), "field", "fields"),
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "no buttons, links, or fields";
}

function firstLine(text: string | undefined): string {
  return text?.split("\n").map((line) => line.trim()).find(Boolean) ?? "";
}

function failureText(results: readonly AgentBrowserCommandResult[], error?: string): string {
  const failed = results.find((result) => result.exitCode !== 0);
  return firstLine(failed?.stderr) || firstLine(failed?.stdout) || firstLine(error) || "The command failed.";
}

/** Ends the line that says Bao moved the session to the owner's Chrome. It speaks to the model, so a card leaves it out. */
export const MOVED_FOR_MODEL = " over remote debugging. Take a fresh snapshot before acting.";

/** Each piece of a step sentence that speaks to the model, and what a card shows in its place. */
export const CARD_WORDS: readonly (readonly [model: string, person: string])[] = [
  [HANDED_BACK, "You took over this tab and handed it back"],
  [MOVED_FOR_MODEL, "."],
];

const personText = (text: string): string => CARD_WORDS.reduce((words, [model, person]) => words.replace(model, person), text);

/**
 * The card's copy of a step sentence: the same words without guidance for the model, which stays in the sentence's text.
 * Saved steps keep that guidance in their parts, so the card drops it when it reads them.
 */
export function personParts(parts: readonly SummaryPart[]): SummaryPart[] {
  return parts.map((part) => typeof part === "string" ? personText(part) : part);
}

export const CURRENT_CHROME_ENDED = "The owner's Chrome session ended. Reconnect with command=open and browser=current, or choose browser=bao explicitly to use Bao's lasting profile.";
export const CURRENT_CHROME_LEFT_OPEN = "Disconnected from your Chrome. Bao's task tab may still be open.";
export const TASK_TAB_CLOSED = "Bao's task tab was closed. Reconnect with command=open and browser=current, or choose browser=bao explicitly to use Bao's lasting profile.";
/** A command that names a run other than Bao's open session, which serves every chat on this MCP process. */
export const RUN_ENDED = "This run's browser session ended and cannot continue. Report that to the owner.";

/** What ended a session a closed reply reports: the owner's Chrome, Bao's task tab, a run that is not the open one, or the Bao window. */
export type SessionEnd = "chrome" | "task-tab" | "run" | "window";

export type OwnerReply =
  | { outcome: "halted" | "waiting" | "ready" | "recording"; instruction: string }
  | { outcome: "closed"; ended: SessionEnd; instruction: string };

/**
 * Bao's own reply while the owner has a turn, which stands in for native output. The agent reads the outcome and instruction
 * as JSON in stdout; Bao branches on the typed control field, which the step's saved results keep.
 */
export function replyResult(reply: OwnerReply): AgentBrowserCommandResult {
  return { stdout: JSON.stringify({ outcome: reply.outcome, instruction: reply.instruction }), stderr: "", exitCode: 0, control: { kind: "owner", reply } };
}

/** A command Bao skipped because the owner took the tab and handed it back. */
export function handbackResult(): AgentBrowserCommandResult {
  return { stdout: `${HANDED_BACK}\n`, stderr: "", exitCode: 0, control: { kind: "handed_back" } };
}

/** A result that skipped the command because the owner held the tab. Success bookkeeping must not treat it as done. */
export function handedBack(result: AgentBrowserCommandResult): boolean {
  return result.control?.kind === "handed_back";
}

export function ownerReply(results: readonly AgentBrowserCommandResult[]): OwnerReply | undefined {
  const control = results[0]?.control;
  return control?.kind === "owner" ? control.reply : undefined;
}

export function ownerOutcome(results: readonly AgentBrowserCommandResult[]): OwnerReply["outcome"] | undefined {
  return ownerReply(results)?.outcome;
}

/** What ended the session, when the results are Bao's closed reply. */
export function sessionEnd(results: readonly AgentBrowserCommandResult[]): SessionEnd | undefined {
  const reply = ownerReply(results);
  return reply?.outcome === "closed" ? reply.ended : undefined;
}

function ownerHandoff(page: OwnerWaitPage | undefined, at = Date.now()): OwnerHandoff | undefined {
  if (!page) return undefined;
  return { kind: ownerAsk(page), site: ownerSite(page.url), url: page.url, title: page.title,
    ...(page.since !== undefined ? { waitedMs: Math.max(0, at - page.since) } : {}) };
}

/** How long the owner has had the turn, in words: "45 s", "4 min", "9 h 53 min". */
function waited(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return minutes % 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes / 60} h`;
}

function openedPage(results: readonly AgentBrowserCommandResult[], page: OwnerPage | undefined, arg: string | undefined): OwnerPage | undefined {
  const match = /^✓ (.*)\n\s+(\S+)/.exec(results[0]?.stdout ?? "");
  if (match && (!page || page.url === match[2])) return { title: match[1]!.trim(), url: match[2]! };
  if (page) return page;
  return arg ? { title: "", url: arg } : undefined;
}

function summaryText(parts: readonly SummaryPart[]): string {
  return parts.map((part) => typeof part === "string" ? part : "cite" in part ? `"${part.cite}"` : `"${part.value}"`).join("");
}

/** The card's copy of the parts: an agent value is cut like an element name. The text sentence keeps it whole. */
function cardParts(parts: readonly SummaryPart[]): SummaryPart[] {
  return parts.map((part) => typeof part === "object" && "value" in part ? { value: shortName(part.value) } : part);
}

function elementParts(element: Element | undefined, arg: string | undefined): SummaryPart[] {
  if (!element) return [arg && !/^@?e\d+$/.test(arg.trim()) ? { value: arg } : "the element"];
  const head: SummaryPart[] = element.name ? [{ cite: shortName(element.name) }, ` (${roleWord(element.role)})`] : [`the ${roleWord(element.role)}`];
  return element.context ? [...head, " for ", { cite: shortName(element.context) }] : head;
}

function moved(facts: StepFacts): string {
  const page = facts.page;
  if (!page?.url || !facts.previousPage || page.url === facts.previousPage.url) return ".";
  return page.title ? `. Now on "${page.title}" (${page.url}).` : `. Now on ${page.url}.`;
}

/** The file names an upload or download names, joined for a sentence. */
function fileNames(command: string, args: readonly string[]): string | undefined {
  if (command !== "upload" && command !== "download") return undefined;
  return fileOperands(args).files.map(fileName).join(", ") || undefined;
}

const px = (value: number) => value.toLocaleString("en-US");

/** The one distance a scroll's sentence and Bao's line both give: what Bao measured on the asked axis, never the amount asked. */
function scrollMove(args: readonly string[], scrolled: ScrollMove): { direction: string; selector?: string; went: string; distance: number; short?: number } {
  const { direction, amount, selector } = scrollArgs(args);
  const vertical = direction !== "left" && direction !== "right";
  const delta = Math.round(vertical ? scrolled.y : scrolled.x);
  const went = vertical ? delta < 0 ? "up" : "down" : delta < 0 ? "left" : "right";
  const distance = Math.abs(delta);
  return { direction, ...(selector ? { selector } : {}), went, distance, ...(distance > 0 && went === direction && distance < amount ? { short: amount } : {}) };
}

/** Bao's own line after a scroll's native output, which stays as agent-browser printed it. */
export function scrollLine(args: readonly string[], scrolled: ScrollMove | undefined): string {
  if (!scrolled) return "Bao could not measure how far the scroll moved.";
  const move = scrollMove(args, scrolled);
  if (move.distance === 0) return "Bao measured the scroll: nothing moved.";
  return `Bao measured the scroll: ${px(move.distance)} px ${move.went}${move.short ? ` of the ${px(move.short)} asked; it can go no further` : ""}.`;
}

/** A scroll that hit the end or named an element that cannot scroll says so. */
function describeScroll(facts: StepFacts, done: (parts: SummaryPart[], extra?: string) => StepSummary): StepSummary {
  const on = facts.page?.title ? ` on "${facts.page.title}"` : "";
  if (!facts.scrolled) return done([`Scrolled ${scrollArgs(facts.args).direction}`], `${on}. Bao could not measure how far it moved.`);
  const move = scrollMove(facts.args, facts.scrolled);
  if (move.distance === 0) {
    const what: SummaryPart[] = move.selector ? elementParts(elementFor(move.selector, facts.snapshot), move.selector) : ["the page"];
    return done([`Nothing moved: scrolling ${move.direction} left `, ...what, " where it was"]);
  }
  if (move.short) return done([`Scrolled ${move.went} ${px(move.distance)} px of the ${px(move.short)} asked`], `${on}; it can go no further.`);
  return done([`Scrolled ${move.went} ${px(move.distance)} px`], `${on}.`);
}

/** Words of an argv list that are not flags or the values of the named value flags. */
function operands(args: readonly string[], valueFlags: readonly string[] = []): string[] {
  return args.filter((arg, i) => !arg.startsWith("-") && !(i > 0 && valueFlags.includes(args[i - 1]!)));
}

function flagValue(args: readonly string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

const WAIT_VALUE_FLAGS = ["--url", "--load", "--fn", "--text", "--state", "--timeout"];

/** What a wait waited for: text, an address, a load state, an expression, an element, or a time. */
function waitTarget(args: readonly string[]): SummaryPart[] {
  const text = flagValue(args, "--text");
  if (text !== undefined) return [{ value: text }];
  const url = flagValue(args, "--url");
  if (url !== undefined) return ["the address to match ", { value: url }];
  const load = flagValue(args, "--load");
  if (load !== undefined) return [`the page to reach ${load}`];
  const fn = flagValue(args, "--fn");
  if (fn !== undefined) return [{ value: fn }, " to be true"];
  const [target] = operands(args, WAIT_VALUE_FLAGS);
  if (target === undefined) return ["the page"];
  if (/^\d+$/.test(target)) return [`${Number(target) >= 1000 && Number(target) % 1000 === 0 ? `${Number(target) / 1000} s` : `${target} ms`}`];
  const state = flagValue(args, "--state");
  return [{ value: target }, ...(state === "hidden" || state === "detached" ? [" to go away"] : [])];
}

function waitParts(args: readonly string[]): SummaryPart[] {
  const [target] = operands(args, WAIT_VALUE_FLAGS);
  const words = waitTarget(args);
  return target !== undefined && /^\d+$/.test(target) && flagValue(args, "--text") === undefined ? ["Waited ", ...words] : ["Waited for ", ...words];
}

const FIND_VERBS: Record<string, string> = { click: "Clicked ", check: "Checked ", hover: "Hovered over ", text: "Read the text of " };
const FIND_MARKS: Record<string, string> = { click: "Clicked", fill: "Typed here", check: "Checked", hover: "Hovered" };

/** The element a find names: its name and role for a role locator, the text it matched, or the selector. */
function findTarget(args: readonly string[]): SummaryPart[] {
  const words = operands(args, ["--name"]);
  const [locator, value] = words;
  const name = flagValue(args, "--name");
  if (locator === "role") return name !== undefined ? [{ value: name }, ` (${value ?? "element"})`] : [`the ${value ?? "element"}`];
  if (locator === "nth") return [{ value: words[2] ?? "" }, ` number ${Number(value) + 1}`];
  if (locator === "testid") return [{ value: value ?? "" }, " (test id)"];
  return value !== undefined ? [{ value }] : ["the element"];
}

/** A find with its action word where the text goes, such as `find text click "File a Claim"`, put in the order agent-browser reads. */
function reorderedFind(args: readonly string[]): string[] | undefined {
  const at = args.flatMap((arg, i) => arg.startsWith("-") || (i > 0 && args[i - 1] === "--name") ? [] : [i]);
  const start = args[at[0]!] === "nth" ? 3 : 2;
  const [early, late] = [at[start - 1], at[start]];
  if (early === undefined || late === undefined || !FIND_ACTIONS.has(args[early]!) || FIND_ACTIONS.has(args[late]!)) return undefined;
  const fixed = [...args];
  [fixed[early], fixed[late]] = [args[late]!, args[early]!];
  return fixed;
}

function findParts(args: readonly string[]): SummaryPart[] {
  const action = findAction(args);
  if (action === "fill") {
    const words = operands(args, ["--name"]);
    const text = words[(words[0] === "nth" ? 3 : 2) + 1] ?? "";
    return ["Typed ", { value: text }, " into ", ...findTarget(args)];
  }
  return [FIND_VERBS[action] ?? "Found ", ...findTarget(args)];
}

/** The expression an eval ran, decoded when it came as base64 with -b. */
function evalExpression(args: readonly string[]): string {
  const [script = ""] = operands(args);
  if (!args.includes("-b") && !args.includes("--base64")) return script;
  return Buffer.from(script, "base64").toString("utf8");
}

/** What a get read, such as the text of an element or the page title. */
function getRead(args: readonly string[], snapshot?: string): SummaryPart[] | undefined {
  const [what, target, name] = operands(args);
  if (what === "title") return ["the page title"];
  if (what === "url") return ["the page address"];
  if (what === undefined || target === undefined) return undefined;
  const of = elementParts(elementFor(target, snapshot), target);
  switch (what) {
    case "text": return ["the text of ", ...of];
    case "html": return ["the HTML of ", ...of];
    case "value": return ["the value of ", ...of];
    case "attr": return name !== undefined ? [{ value: name }, " of ", ...of] : ["an attribute of ", ...of];
    case "count": return ["how many match ", ...of];
    case "box": return ["where ", ...of, " is"];
    case "styles": return ["the styles of ", ...of];
    default: return undefined;
  }
}

/** Describe a finished pass-through step. Facts come from native output and Chrome's own page metadata. */
export function describeStep(facts: StepFacts): StepSummary {
  const { command, args, results } = facts;
  if (results.some(handedBack)) return { parts: [HANDED_BACK], text: HANDED_BACK };
  const reply = ownerReply(results);
  const outcome = reply?.outcome;
  const failed = facts.error !== undefined || results.some((result) => result.exitCode !== 0);
  const page = facts.page;
  const browser = facts.current ? "your Chrome" : "Bao's Chrome window";
  const done = (parts: SummaryPart[], extra = ".", more: Partial<StepSummary> = {}): StepSummary =>
    ({ parts: cardParts(parts), text: summaryText(parts) + extra, ...(page ? { page } : {}), ...more });

  if (outcome === "halted" || outcome === "waiting") {
    const owner = ownerHandoff(facts.owner, facts.at);
    if (!owner) return done([`Your turn: finish the check on the page in ${browser}`]);
    const ask = `Your turn: ${ownerTask(owner)} in ${browser}`;
    const waiting = owner.waitedMs !== undefined ? `, waiting ${waited(owner.waitedMs)}` : "";
    const where = owner.title ? ` The page is "${owner.title}" (${owner.url})${waiting}.` : ` The page is ${owner.url}${waiting}.`;
    return { parts: [ask], text: `${ask}.${where} Bao reads only the title and address while waiting.`, owner };
  }
  if (outcome === "ready") {
    const back = ownerHandoff(facts.owner)?.kind === "sign-in" ? "Back from sign-in" : "Back from the check";
    return page?.title ? done([`${back}: now on `, { cite: page.title }], page.url ? ` (${page.url}).` : ".")
      : done([back]);
  }
  if (outcome === "recording") return done(["The wait is over. The run is recording"]);
  if (reply?.outcome === "closed") {
    const ended = reply.ended === "chrome" ? "Your Chrome session ended"
      : reply.ended === "task-tab" ? "Bao's task tab was closed"
        : reply.ended === "run" ? command === "wait_for_owner" ? "This wait ended" : "This run ended"
        : "The Bao window closed";
    return { parts: [`${ended}. This session cannot continue`], text: `${ended}. This session cannot continue.` };
  }

  const error = failed ? failureText(results, facts.error) : undefined;
  const element = command === "click" || command === "fill" || command === "type" ? elementFor(args[0], facts.snapshot) ?? facts.element : undefined;
  if (failed) {
    const verb: Record<string, string> = { open: "open", snapshot: "read the page", click: "click", fill: "type into", type: "type into", press: "press", scroll: "scroll", tab: "change tabs", screenshot: "take a screenshot", upload: "upload", download: "download", wait: "wait", find: "find", get: "read", eval: "run", close: facts.current ? "close Bao's task tab" : "close the window", wait_for_owner: "wait for you" };
    const files = fileNames(command, args);
    const target: SummaryPart[] = command === "open" && args[0] ? [" ", { value: args[0] }]
      : command === "click" || command === "fill" || command === "type" ? [" ", ...elementParts(element, args[0])]
        : command === "press" && args[0] ? [` ${args[0]}`]
          : files ? [" ", { value: files }]
            : command === "wait" ? [" for ", ...waitTarget(args)]
              : command === "find" ? [" ", ...findTarget(args)]
                : command === "eval" ? [" ", { value: evalExpression(args) }]
                : command === "get" && getRead(args, facts.snapshot) ? [" ", ...getRead(args, facts.snapshot)!] : [];
    const reordered = command === "find" ? reorderedFind(args) : undefined;
    const parts: SummaryPart[] = [`Could not ${verb[command] ?? command}`, ...(reordered ? [" ", ...findTarget(reordered)] : target)];
    const order = reordered ? `: the action goes after what to find, so write find ${reordered.map((arg) => /^[^\s"']+$/.test(arg) ? arg : JSON.stringify(arg)).join(" ")}` : "";
    // The native error follows in its own block, so the sentence does not repeat it.
    return { parts: cardParts(parts), text: `${summaryText(parts)}${order}.`, ...(error === undefined ? {} : { error }), ...(page ? { page } : {}) };
  }

  switch (command) {
    case "open": {
      const opened = openedPage(results, page, args[0]);
      if (!opened) return done(["Went to the page"]);
      const parts: SummaryPart[] = opened.title ? ["Went to ", { cite: opened.title }] : ["Went to ", opened.url];
      return { parts, text: opened.title ? `Went to ${opened.url} ("${opened.title}").` : `Went to ${opened.url}.`, page: opened };
    }
    case "snapshot": {
      const current = results.find((result) => result.exitCode === 0)?.stdout;
      const added = newInRead(facts.seen, current);
      const where = page?.title ? ` on "${page.title}"` : "";
      if (added?.name) {
        const parts: SummaryPart[] = ["Read ", { cite: shortName(added.name) }, ` (new ${roleWord(added.role)})`];
        return done(parts, `${where}: ${counts(current)}.`);
      }
      const parts: SummaryPart[] = page?.title ? ["Read the page ", { cite: page.title }] : ["Read the page"];
      return done(parts, `${page?.url ? ` (${page.url})` : ""}: ${counts(current)}.`);
    }
    case "click": return done(["Clicked ", ...elementParts(element, args[0])], moved(facts), { mark: "Clicked" });
    case "fill": return done(["Typed ", { value: args[1] ?? "" }, " into ", ...elementParts(element, args[0])], moved(facts), { mark: "Typed here" });
    case "type": return done(["Typed ", { value: args[1] ?? "" }, " key by key into ", ...elementParts(element, args[0])], moved(facts), { mark: "Typed here" });
    case "press": return done([`Pressed ${args[0] || "a key"}`], moved(facts));
    case "scroll": return describeScroll(facts, done);
    case "tab": {
      if (args[0] === "list" || args.length === 0) return done(["Listed the browser tabs"]);
      if (args[0] === "new") return done(["Opened a new tab"]);
      if (args[0] === "close") return done(["Closed a tab"]);
      return done(page?.title ? ["Switched to the tab ", { cite: page.title }] : ["Switched tabs"]);
    }
    case "screenshot": return done(page?.title ? ["Took a screenshot of ", { cite: page.title }] : ["Took a screenshot of the page"]);
    case "upload": return done(["Uploaded ", { value: fileNames(command, args) ?? "a file" }], moved(facts));
    case "download": return done(["Downloaded ", { value: fileNames(command, args) ?? "a file" }], moved(facts));
    case "wait": return done(waitParts(args));
    case "find": {
      const mark = FIND_MARKS[findAction(args)];
      return done(findParts(args), moved(facts), mark ? { mark } : {});
    }
    case "eval": return done(["Ran ", { value: evalExpression(args) }, " in the page"], moved(facts));
    case "get": {
      const read = getRead(args, facts.snapshot);
      return done(read ? ["Read ", ...read] : ["Read the page"]);
    }
    case "close": {
      const leftOpen = facts.results.some((result) => result.exitCode === 0 && result.stdout.trim() === CURRENT_CHROME_LEFT_OPEN);
      if (leftOpen) return { parts: [CURRENT_CHROME_LEFT_OPEN.replace(/\.$/, "")], text: CURRENT_CHROME_LEFT_OPEN };
      const closed = facts.current ? "Closed Bao's task tab in your Chrome" : "Closed the Bao browser window";
      return { parts: [closed], text: `${closed}.` };
    }
    case "handoff": return done(["You took control of this tab and handed it back"]);
    default: return done([`Ran ${command}`]);
  }
}
