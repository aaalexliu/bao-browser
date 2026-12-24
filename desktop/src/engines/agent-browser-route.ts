import type { RouteWhy } from "../v1/store";
import path from "node:path";
import { readDevToolsActivePort } from "../cdp/endpoint";
import { openCurrentChrome, openTaskTab } from "../cdp-live/current-chrome";
import { openRunningChrome, type RunningChrome } from "../extension/running-chrome";
import { resolveNormalChrome } from "../chrome/launch";
import { chromeProfilesRoot } from "../chrome/chrome-path";
import { openCopiedChromeForProxy } from "../profiles/chrome-profile-copy";
import { ChromeFolderDenied } from "../chrome/chrome-access";
import { baoAgentProfileDir, openBaoChromeForProxy } from "../profiles/bao-profile";
import { baoPick, boundOpenPlan, boundRoute, chromeApp, ChromeProfileQuestion, chooseChromeProfile, failedPickLine, fallbackPlan, fallsBack, signInSource, type BrowserPick, type BrowserPlan } from "../profiles/browser-pick";
import { listProfileSites } from "../profiles/profile-sites";
import { listProfileTabs } from "../profiles/profile-tabs";
import { purgeBoundSites } from "../cookies/bound-sign-in";
import { BROWSER_CHOICES, DEFAULT_BROWSER } from "../profiles/browser-choice";
import { openBackgroundCdp, type BackgroundCdp } from "../cdp/background-cdp";
import type { TaskTabs } from "./agent-browser-task-tabs";

export type AgentBrowser = typeof BROWSER_CHOICES[number];

export type Opened = { pick: BrowserPick } & (
  | { kind: "copy"; chrome: OwnedChrome; background: BackgroundCdp; targetId?: string | undefined }
  | { kind: "current"; relay?: undefined } & TaskTabs
  | { kind: "current"; relay: true; chrome: RunningChrome; targetId: string }
);

type OwnedChrome = Awaited<ReturnType<typeof openCopiedChromeForProxy>> | Awaited<ReturnType<typeof openBaoChromeForProxy>>;

export interface RouteOptions {
  home: string;
  sourceRoot?: string | undefined;
  keepOpen?: () => boolean;
  settingsProfile?: () => string | undefined;
  extensionRoute?: () => boolean;
}

interface RouteAsk {
  browser: AgentBrowser | undefined;
  named: string | undefined;
  site: string | undefined;
  afterWall: boolean;
  onFailure: (line: string) => void;
}

export function openedChoice(pick: BrowserPick): AgentBrowser {
  return pick.route === "bao" || pick.route === "copy" ? pick.route : "current";
}

async function behind(chrome: OwnedChrome, agentTab?: string): Promise<{ chrome: OwnedChrome; background: BackgroundCdp }> {
  try {
    return { chrome, background: await openBackgroundCdp(await readDevToolsActivePort(chrome.target.portFile), agentTab) };
  } catch (error) {
    await chrome.close();
    throw error;
  }
}

async function withOpenTabs(error: ChromeProfileQuestion, site: string | undefined): Promise<ChromeProfileQuestion> {
  const directories = error.profiles.map((profile) => profile.directory);
  let sites;
  try { sites = listProfileSites(error.root, directories, site); }
  catch { sites = undefined; }
  try {
    return error.withListing(await listProfileTabs(error.root, directories), sites);
  } catch {
    return error.withListing({ byDirectory: {}, unread: "remote debugging is off" }, sites);
  }
}

export async function planRoute(options: RouteOptions, open: RouteAsk): Promise<BrowserPlan> {
  const { browser, named, site, afterWall } = open;
  resolveNormalChrome();
  const route = browser ?? DEFAULT_BROWSER;
  const why: RouteWhy = browser === undefined ? "the default" : route === "current" && afterWall ? "fallback after a sign-in wall" : "named by the agent";
  if (route === "current" && options.extensionRoute?.() === true) return { route: "extension", why };
  if (process.env.BAO_TEST_BROWSER && !options.sourceRoot) throw new Error("tests must supply a throwaway Chrome profile source");
  const root = options.sourceRoot ?? chromeProfilesRoot();
  try {
    const profile = await chooseChromeProfile(root, named === undefined ? undefined : { directory: named, by: "agent" }, options.settingsProfile?.(), route === "current", path.join(options.home, "audit", "current-chrome.jsonl"));
    if (boundRoute(route, site, path.join(profile.root, profile.directory))) {
      return boundOpenPlan(route, profile, options.extensionRoute?.() === true);
    }
    return { route, why, profile };
  } catch (error) {
    if (error instanceof ChromeProfileQuestion) throw await withOpenTabs(error, site);
    const fallback = fallsBack(route, why);
    if ((route === "bao" || fallback) && (error instanceof ChromeFolderDenied || named === undefined && !(error instanceof ChromeProfileQuestion))) {
      const unread = error instanceof Error ? error.message : String(error);
      return fallback ? fallbackPlan(unread) : { route: "bao", why, unread };
    }
    if (!(error instanceof ChromeProfileQuestion)) open.onFailure(failedPickLine(route, why, chromeApp(), named === undefined ? undefined : { directory: named, root }));
    throw error;
  }
}

export async function openRoute(options: RouteOptions, plan: BrowserPlan, signal: AbortSignal, site?: string): Promise<Opened> {
  const why = plan.why;
  switch (plan.route) {
    case "extension": {
      const chrome = await openRunningChrome({ home: options.home, signal });
      try {
        const { targetId } = await chrome.cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" }, undefined, 15_000);
        return { kind: "current", relay: true, chrome, targetId, pick: { route: "extension", why } };
      } catch (error) {
        await chrome.cdp.send("Bao.closeTabs", {}, undefined, 5000).catch(() => undefined);
        chrome.detach();
        throw error;
      }
    }
    case "current": {
      const chrome = await openCurrentChrome({ root: plan.profile.root, axLog: path.join(options.home, "audit", "current-chrome.jsonl"), signal });
      const taskTabs = new Set<string>();
      try {
        const tab = await openTaskTab(chrome, plan.profile.directory, signal);
        taskTabs.add(tab.targetId);
        const { sessionId } = await chrome.cdp.sendUntilProgress<{ sessionId: string }>("Target.attachToTarget", { targetId: tab.targetId, flatten: true }, undefined, { signal });
        await chrome.cdp.sendUntilProgress("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId, { signal });
        return { kind: "current", chrome, taskTabs, targetId: tab.targetId, openedInCommand: new Set(),
          pick: { route: "current", why, chrome: chrome.executable, userDataDir: chrome.root, profile: plan.profile, background: tab.background } };
      } catch (error) {
        for (const targetId of taskTabs) await chrome.cdp.send("Target.closeTarget", { targetId }, undefined, 5000).catch(() => undefined);
        chrome.detach();
        throw error;
      }
    }
    case "bao": {
      const detached = options.keepOpen?.() === true;
      const importDir = plan.profile ? path.join(plan.profile.root, plan.profile.directory) : undefined;
      const boundSites = purgeBoundSites(options.sourceRoot ?? chromeProfilesRoot(), options.settingsProfile?.(), importDir);
      const opened = await behind(await openBaoChromeForProxy({ ...signInSource(plan), home: options.home, detached, site, boundSites }));
      return { kind: "copy", ...opened, pick: baoPick(plan, baoAgentProfileDir(options.home)) };
    }
    case "copy": {
      const chrome = await openCopiedChromeForProxy({ sourceRoot: plan.profile.root, directory: plan.profile.directory, home: options.home,
        detached: options.keepOpen?.() === true });
      return { kind: "copy", ...await behind(chrome, chrome.targetId), targetId: chrome.targetId, pick: { route: "copy", why, chrome: resolveNormalChrome(), profile: plan.profile, userDataDir: path.dirname(chrome.target.portFile) } };
    }
  }
}

export async function discardBrowser(browser: Opened): Promise<void> {
  if (browser.kind === "current") {
    if (browser.relay) await browser.chrome.cdp.send("Bao.closeTabs", {}, undefined, 5000).catch(() => undefined);
    else for (const targetId of browser.taskTabs) await browser.chrome.cdp.send("Target.closeTarget", { targetId }, undefined, 5000).catch(() => undefined);
    browser.chrome.detach();
  } else {
    browser.background.close();
    await browser.chrome.close();
  }
}
