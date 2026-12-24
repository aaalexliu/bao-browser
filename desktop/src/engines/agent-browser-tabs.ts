import { isActing } from "../../../shared/takeover-overlay";
import { GLOBAL_BOOL_FLAGS, GLOBAL_VALUE_FLAGS, stripGlobalFlags, tabCommandAction } from "../v1/tab-command";

export interface NativeTab {
  tabId?: string;
  targetId?: string;
  label?: string | null;
  active?: boolean;
}

export function parseNativeTabs(stdout: string): NativeTab[] {
  const parsed = JSON.parse(stdout) as { data?: { tabs?: NativeTab[] | null } };
  return parsed.data?.tabs ?? [];
}

export function activeNativeTab(tabs: readonly NativeTab[]): { targetId: string } | undefined {
  const active = tabs.find((tab) => tab.active);
  return active?.targetId ? { targetId: active.targetId } : undefined;
}

export interface ParsedTab { action: "list" | "new" | "close" | "switch"; ref?: string; json: boolean; flags: string[]; forwarded: string[] }

function acceptedCliFlags(args: readonly string[]): string[] {
  const flags: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg.startsWith("--restore=")) { flags.push(arg); continue; }
    if (GLOBAL_VALUE_FLAGS.has(arg)) {
      flags.push(arg);
      const next = args[i + 1];
      if (next !== undefined) flags.push(next);
      i += 1;
      continue;
    }
    if (arg === "--restore") { flags.push(arg); continue; }
    if (GLOBAL_BOOL_FLAGS.has(arg)) {
      flags.push(arg);
      const next = args[i + 1];
      if (next === "true" || next === "false") { flags.push(next); i += 1; }
      continue;
    }
  }
  return flags;
}

function tabNewWords(cleaned: readonly string[]): string[] {
  const words = ["new"];
  for (let i = 1; i < cleaned.length; i++) {
    const arg = cleaned[i]!;
    if (arg === "--label") {
      words.push(arg);
      if (cleaned[i + 1] !== undefined) words.push(cleaned[++i]!);
      continue;
    }
    if (arg.startsWith("-")) continue;
    words.push(arg);
  }
  return words;
}

export function parseTabArgs(args: readonly string[]): ParsedTab {
  const { args: cleaned, json } = stripGlobalFlags(args);
  const head = cleaned[0];
  const action = tabCommandAction(args);
  const flags = acceptedCliFlags(args);
  const closeRef = action === "close" && cleaned.length > 1 ? cleaned[1] : undefined;
  const ref = action === "switch" ? head : closeRef;
  const words = action === "list" ? head === "list" || json || flags.length > 0 ? ["list"] : []
    : action === "new" ? tabNewWords(cleaned)
    : action === "close" ? closeRef !== undefined ? ["close", closeRef] : ["close"]
    : [head!];
  return { action, ...(ref !== undefined ? { ref } : {}), json, flags, forwarded: [...words, ...flags] };
}

export const opensTab = (command: string, args: readonly string[]) => (command === "tab" && parseTabArgs(args).action === "new") || (command === "click" && args.includes("--new-tab"));

export const canOpenTab = (command: string, args: readonly string[]) => command === "open" || command === "click" || command === "press" || command === "eval" || (command === "find" && isActing(command, args)) || (command === "tab" && parseTabArgs(args).action === "new");

type TabRef = { kind: "id"; id: number } | { kind: "label"; name: string } | { kind: "target"; id: string } | { kind: "invalid"; message: string };

function looksLikeTargetId(value: string): boolean {
  return value.length >= 16 && /^[0-9a-f]+$/iu.test(value);
}

function isValidLabel(value: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_-]*$/u.test(value);
}

function parseTabRef(input: string): TabRef {
  const trimmed = input.trim();
  if (!trimmed) return { kind: "invalid", message: "Empty tab reference; expected `t<N>` (e.g. `t2`) or a label" };
  const digits = trimmed.startsWith("t") || trimmed.startsWith("T") ? trimmed.slice(1) : "";
  if (digits && /^[0-9]+$/u.test(digits)) {
    const id = Number(digits);
    if (!Number.isSafeInteger(id) || id > 0xffff_ffff) return { kind: "invalid", message: `Tab id \`${trimmed}\` out of range; ids are incrementing positive integers` };
    if (id === 0) return { kind: "invalid", message: `Tab id \`${trimmed}\` is invalid; tab ids start at t1` };
    return { kind: "id", id };
  }
  if (looksLikeTargetId(trimmed) && !isValidLabel(trimmed)) return { kind: "target", id: trimmed };
  if (/^[0-9]+$/u.test(trimmed)) return { kind: "invalid", message: `Expected a tab id like \`t${trimmed}\` or a label; positional integers are not accepted` };
  if (!isValidLabel(trimmed)) return { kind: "invalid", message: `Invalid tab label \`${trimmed}\`; labels must start with a letter and contain only letters, digits, -, and _` };
  return { kind: "label", name: trimmed };
}

function sameTarget(left: string | undefined, right: string): boolean {
  return left?.toLowerCase() === right.toLowerCase();
}

export function resolveTabRef(ref: string, tabs: readonly NativeTab[]): NativeTab | { message: string } {
  const parsed = parseTabRef(ref);
  if (parsed.kind === "invalid") return { message: parsed.message };
  const canonical = parsed.kind === "id" ? `t${parsed.id}` : undefined;
  const tab = parsed.kind === "id"
    ? tabs.find((item) => item.tabId === canonical)
    : parsed.kind === "label"
      ? tabs.find((item) => item.label === parsed.name) ?? (looksLikeTargetId(parsed.name) ? tabs.find((item) => sameTarget(item.targetId, parsed.name)) : undefined)
      : tabs.find((item) => sameTarget(item.targetId, parsed.id));
  if (tab?.tabId) return tab;
  if (parsed.kind === "id") return { message: `Tab ${canonical} not found; run \`agent-browser tab\` to list open tabs` };
  if (parsed.kind === "label") return { message: `No tab with label \`${parsed.name}\`; run \`agent-browser tab\` to list open tabs` };
  return { message: `No tab with target id \`${parsed.id}\`; run \`agent-browser tab list --json\` to list open tabs with their target ids` };
}
