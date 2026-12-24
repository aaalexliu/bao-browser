import type { CurrentChrome } from "../cdp-live/chrome-hold";
import { isChromeTab, type ChromeTarget } from "../cdp/chrome-tabs";
import { resolveTabRef, type NativeTab, type ParsedTab } from "./agent-browser-tabs";
import { handedBack, type AgentBrowserCommandResult } from "./command-result";

export interface TaskTabs {
  chrome: CurrentChrome;
  taskTabs: Set<string>;
  targetId: string;
  openedInCommand: Set<string>;
  targetsAtReturn?: ReadonlySet<string> | undefined;
  justClosed?: string;
}

export interface TabCli {
  run: (command: string, args: string[], timeoutMs?: number, ceiling?: AbortSignal) => Promise<AgentBrowserCommandResult>;
  list: (ceiling?: AbortSignal) => Promise<NativeTab[]>;
  ownedChanged: () => Promise<void>;
}

export async function keepTab(owner: TaskTabs, cli: TabCli, tabs: NativeTab[], ceiling: AbortSignal): Promise<NativeTab[]> {
  const listed = (targetId: string | undefined) => tabs.find((tab) => tab.targetId === targetId);
  let want = owner.targetId;
  const adopt: ChromeTarget[] = [];
  const waiting = new Set<string>();
  if (owner.openedInCommand.size) {
    const { targetInfos } = await owner.chrome.cdp.sendUntilProgress<{ targetInfos: ChromeTarget[] }>("Target.getTargets", {}, undefined, { signal: ceiling });
    const alive = new Set(targetInfos.map((info) => info.targetId));
    for (const targetId of [...owner.openedInCommand]) if (!alive.has(targetId)) owner.openedInCommand.delete(targetId);
    const owned = (targetId: string) => owner.taskTabs.has(targetId) || adopt.some((item) => item.targetId === targetId);
    const skipped = new Set<string>();
    let progressed = true;
    while (progressed && !ceiling.aborted) {
      progressed = false;
      for (const info of targetInfos) {
        if (!owner.openedInCommand.has(info.targetId) || waiting.has(info.targetId) || skipped.has(info.targetId) || adopt.some((item) => item.targetId === info.targetId)) continue;
        if (info.openerId && waiting.has(info.openerId)) {
          waiting.add(info.targetId);
          progressed = true;
          continue;
        }
        if (info.openerId !== want || !owned(want)) continue;
        if (!listed(info.targetId)?.tabId) {
          waiting.add(info.targetId);
          progressed = true;
          continue;
        }
        if (!await isChromeTab(owner.chrome.cdp, info, ceiling)) {
          skipped.add(info.targetId);
          continue;
        }
        adopt.push(info);
        want = info.targetId;
        progressed = true;
      }
    }
    if (ceiling.aborted) throw new Error("cdp aborted Browser.getWindowForTarget");
    for (const targetId of [...owner.openedInCommand]) {
      if (waiting.has(targetId) || adopt.some((info) => info.targetId === targetId)) continue;
      owner.openedInCommand.delete(targetId);
    }
  }
  if (!listed(want) || adopt.at(-1)?.targetId !== want) {
    adopt.length = 0;
    if (!listed(want)) want = [...owner.taskTabs].reverse().find((targetId) => listed(targetId)) ?? want;
  }
  const tab = listed(want);
  if (!tab?.tabId) return tabs;
  for (const info of adopt) owner.taskTabs.add(info.targetId);
  await cli.ownedChanged();
  if (!tab.active) {
    const back = await cli.run("tab", [tab.tabId], undefined, ceiling);
    if (back.exitCode !== 0) {
      for (const info of adopt) owner.taskTabs.delete(info.targetId);
      await cli.ownedChanged();
      throw new Error(`Bao could not keep the agent in its tab ${tab.tabId}: ${back.stderr || back.stdout || `exit ${back.exitCode}`}`);
    }
  }
  owner.targetId = want;
  for (const info of adopt) {
    owner.openedInCommand.delete(info.targetId);
    await focusTab(owner, info.targetId, ceiling);
  }
  return tab.active ? tabs : cli.list(ceiling);
}

async function targetIds(owner: TaskTabs, signal: AbortSignal): Promise<Set<string>> {
  const { targetInfos } = await owner.chrome.cdp.sendUntilProgress<{ targetInfos: ChromeTarget[] }>("Target.getTargets", {}, undefined, { signal });
  return new Set(targetInfos.map((info) => info.targetId));
}

export async function noteTabsAtReturn(owner: TaskTabs, signal: AbortSignal): Promise<void> {
  owner.targetsAtReturn = await targetIds(owner, signal);
}

export async function queueOpenedTabs<T>(owner: TaskTabs, signal: AbortSignal, command: () => Promise<T>): Promise<T> {
  owner.targetsAtReturn = undefined;
  const baseline = await targetIds(owner, signal);
  const result = await command();
  queueFresh(owner, baseline);
  return result;
}

function queueFresh(owner: TaskTabs, baseline: ReadonlySet<string>): void {
  const atReturn = owner.targetsAtReturn;
  owner.targetsAtReturn = undefined;
  if (!atReturn) return;
  for (const targetId of atReturn) {
    if (!baseline.has(targetId) && !owner.taskTabs.has(targetId)) owner.openedInCommand.add(targetId);
  }
}

export async function adoptTab(owner: TaskTabs, cli: TabCli, targetId: string, ceiling: AbortSignal): Promise<void> {
  owner.taskTabs.add(targetId);
  owner.targetId = targetId;
  await cli.ownedChanged();
  await focusTab(owner, targetId, ceiling);
}

async function focusTab(owner: TaskTabs, targetId: string, ceiling: AbortSignal): Promise<void> {
  const { sessionId } = await owner.chrome.cdp.sendUntilProgress<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true }, undefined, { signal: ceiling });
  await owner.chrome.cdp.sendUntilProgress("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId, { signal: ceiling });
}

export async function forwardTab(owner: TaskTabs, cli: TabCli, parsed: ParsedTab): Promise<AgentBrowserCommandResult> {
  const tabs = await cli.list();
  const resolved = parsed.ref === undefined ? parsed.action === "close" ? tabs.find((tab) => tab.active) : undefined : resolveTabRef(parsed.ref, tabs);
  if (parsed.ref !== undefined && resolved && "message" in resolved) return { stdout: "", stderr: `\u2717 ${resolved.message}\n`, exitCode: 1 };
  const named = resolved && "tabId" in resolved ? resolved : undefined;
  if (parsed.action === "close" && parsed.ref === undefined && !named?.tabId) return { stdout: "", stderr: "\u2717 No current tab to close.\n", exitCode: 1 };
  const list = parsed.action === "list";
  const ref = parsed.ref ?? named?.tabId;
  const { targetInfos } = await owner.chrome.cdp.send<{ targetInfos: (ChromeTarget & { browserContextId?: string })[] }>("Target.getTargets", {}, undefined, 5000);
  const profileContext = targetInfos.find((target) => target.targetId === owner.targetId)?.browserContextId;
  const surfaces = new Set<string>();
  for (const tab of list ? tabs : named ? [named] : []) {
    const info = targetInfos.find((target) => target.targetId === tab.targetId);
    if (tab.tabId && (!info || !await isChromeTab(owner.chrome.cdp, info))) surfaces.add(tab.tabId);
  }
  if (named?.tabId && surfaces.has(named.tabId)) {
    return { stdout: "", stderr: `✗ ${ref} is not a tab in a Chrome window, such as the Gemini panel or a side panel. Stay in Bao's task tab.\n`, exitCode: 1 };
  }
  if (named?.tabId && named.targetId && !owner.taskTabs.has(named.targetId)) {
    const url = targetInfos.find((target) => target.targetId === named.targetId)?.url;
    const where = url ? `: ${url}` : "";
    return { stdout: "", stderr: `✗ ${ref} is a tab the owner opened. When the owner wants work done on a page he has open, open that page's URL in your task tab (it shares his sign-ins)${where}.\n`, exitCode: 1 };
  }
  const forwarded = parsed.action === "list" ? parsed.forwarded : parsed.action === "close" ? [...(named?.tabId ? ["close", named.tabId] : ["close"]), ...parsed.flags] : [named?.tabId ?? "", ...parsed.flags];
  const result = await cli.run("tab", forwarded);
  if (handedBack(result) || result.exitCode !== 0) return result;
  if (parsed.action === "close" && named?.targetId && owner.taskTabs.has(named.targetId)) {
    owner.taskTabs.delete(named.targetId);
    owner.justClosed = named.targetId;
    if (owner.targetId === named.targetId) owner.targetId = [...owner.taskTabs].at(-1) ?? "";
    await cli.ownedChanged();
  }
  if (parsed.action === "switch" && named?.targetId) {
    owner.targetId = named.targetId;
    return result;
  }
  if (parsed.action !== "list") return result;
  const task = (tab: NativeTab | undefined) => !!tab?.targetId && owner.taskTabs.has(tab.targetId);
  const inProfile = (tab: NativeTab | undefined) => {
    if (!profileContext || !tab?.targetId) return true;
    const info = targetInfos.find((target) => target.targetId === tab.targetId);
    return info?.browserContextId === undefined || info.browserContextId === profileContext;
  };
  const shown = (tab: NativeTab | undefined) => task(tab) && inProfile(tab) && (!tab?.tabId || !surfaces.has(tab.tabId));
  if (parsed.json) {
    try {
      const body = JSON.parse(result.stdout) as { data?: { tabs?: (NativeTab & { baoTaskTab?: boolean })[] } };
      if (body.data?.tabs) body.data.tabs = body.data.tabs.filter(shown).map((tab) => ({ ...tab, baoTaskTab: true }));
      return { ...result, stdout: `${JSON.stringify(body)}\n` };
    } catch {
      return { stdout: "", stderr: result.stderr || "Native tab list was not JSON.\n", exitCode: 1 };
    }
  }
  const stdout = result.stdout.split("\n").flatMap((line) => {
    const tabId = /^(?:→|\s) \[([^\]]+)\] /u.exec(line)?.[1];
    if (!tabId) return [line];
    if (!shown(tabs.find((tab) => tab.tabId === tabId))) return [];
    return [line.replace(`[${tabId}] `, `[${tabId}] (Bao task tab) `)];
  }).join("\n");
  return { ...result, stdout };
}

export function hasTaskTab(owner: TaskTabs, tabs: readonly { targetId?: string }[]): boolean {
  const listed = new Set(tabs.flatMap((tab) => tab.targetId ? [tab.targetId] : []));
  if (owner.justClosed) listed.delete(owner.justClosed);
  return listed.has(owner.targetId) || [...owner.taskTabs].some((id) => listed.has(id));
}
