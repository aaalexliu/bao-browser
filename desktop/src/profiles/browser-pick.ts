import { ChromeFolderDenied } from "../chrome-access";
import { listeningProfileDirectory } from "../cdp-live/current-chrome";
import { resolveNormalChrome } from "../launch";
import type { SignInImport } from "./bao-profile";
import { BOUND_REASON, boundSite } from "./bound-sign-in";
import { listChromeProfiles, type ChromeProfileChoice } from "./chrome-profile-copy";
import type { ProfileSiteListing } from "./profile-sites";
import type { ProfileTabListing } from "./profile-tabs";
import { ROUTE_LABELS } from "./route-labels";

export { ROUTE_LABELS };

export type ProfileWhy = "named by the agent" | "the only profile" | "picked in Bao Settings";
const RUNNING_CHROME_FALLBACK = "fallback when running Chrome could not be used";
const FILES_IN_BAO = "the workflow moves files, which running Chrome cannot do yet";
const PICKED_IN_APP = "picked in the Bao app";
export type RouteWhy = "the default" | "named by the agent" | "fallback after a sign-in wall" | typeof BOUND_REASON
  | typeof RUNNING_CHROME_FALLBACK | typeof FILES_IN_BAO | typeof PICKED_IN_APP;

export interface ChosenProfile extends ChromeProfileChoice {
  root: string;
  why: ProfileWhy;
}

export type BrowserPick = { why: RouteWhy } & (
  | { route: "bao"; chrome: string; userDataDir: string; profile?: ChosenProfile; unread?: string }
  | { route: "copy" | "current"; chrome: string; userDataDir: string; profile: ChosenProfile; background?: boolean }
  | { route: "extension" }
);

export interface RunRoute {
  fromStep: number;
  browser: BrowserPick;
}

export type BrowserPlan = { why: RouteWhy } & (
  | { route: "bao"; profile: ChosenProfile; unread?: string; missed?: string } | { route: "bao"; profile?: undefined; unread: string }
  | { route: "copy" | "current"; profile: ChosenProfile; from?: "bao" | "copy"; missed?: string } | { route: "extension" });

export function boundRoute(route: string, site: string | undefined, profileDir: string | undefined, movesFiles = false): boolean {
  return route !== "current" && !movesFiles && !!site && boundSite(site, profileDir);
}

export function boundOpenPlan(route: "bao" | "copy" | "current", profile: ChosenProfile, extension: boolean): BrowserPlan {
  if (extension) return { route: "extension", why: BOUND_REASON };
  const from = route === "bao" || route === "copy" ? route : undefined;
  return { route: "current", why: BOUND_REASON, profile, ...(from ? { from } : {}) };
}

export function fallsBack(route: string, why: RouteWhy): boolean {
  return route === "current" && (why === "the default" || why === BOUND_REASON);
}

export function fallbackPlan(unread: string, profile?: ChosenProfile): Extract<BrowserPlan, { route: "bao" }> {
  return profile ? { route: "bao", why: RUNNING_CHROME_FALLBACK, profile, unread } : { route: "bao", why: RUNNING_CHROME_FALLBACK, unread };
}

function failureText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/\.$/, "");
}

function runningChromeMissed(error: unknown): string {
  return `Bao could not use your running Chrome: ${failureText(error)}.`;
}

function planProfile(plan: BrowserPlan): { directory: string; root: string } | undefined {
  if (plan.route === "extension" || !plan.profile) return undefined;
  return { directory: plan.profile.directory, root: plan.profile.root };
}

export class RoutesFailed extends Error {
  readonly line: string;
  constructor(first: BrowserPlan, firstError: unknown, second: BrowserPlan, secondError: unknown) {
    const detail = (plan: BrowserPlan, error: unknown) => `${failedPickLine(plan.route, plan.why, chromeApp(), planProfile(plan))} ${failureText(error)}.`;
    super(`${failureText(firstError)}. ${failureText(secondError)}.`);
    this.name = "RoutesFailed";
    this.line = `${detail(first, firstError)} ${detail(second, secondError)}`;
  }
}

function namedBoundFallback(plan: BrowserPlan, missed: string): BrowserPlan | undefined {
  if (plan.route !== "current" || plan.why !== BOUND_REASON || !plan.from) return undefined;
  return plan.from === "copy"
    ? { route: "copy", why: RUNNING_CHROME_FALLBACK, profile: plan.profile, missed }
    : { route: "bao", why: RUNNING_CHROME_FALLBACK, profile: plan.profile, missed };
}

export async function openOrFallBack<T>(plan: BrowserPlan, open: (plan: BrowserPlan) => Promise<T>, aborted: () => boolean = () => false): Promise<T> {
  if (plan.route !== "current" || !fallsBack(plan.route, plan.why)) return open(plan);
  try { return await open(plan); }
  catch (error) {
    if (aborted()) throw error;
    const missed = runningChromeMissed(error);
    const next = namedBoundFallback(plan, missed) ?? fallbackPlan(missed, plan.profile);
    try { return await open(next); }
    catch (fallbackError) {
      if (aborted()) throw fallbackError;
      throw new RoutesFailed(plan, error, next, fallbackError);
    }
  }
}

export function signInSource(plan: Extract<BrowserPlan, { route: "bao" }>): { sourceRoot: string; directory: string } | { unread: string } {
  return plan.profile && plan.unread === undefined ? { sourceRoot: plan.profile.root, directory: plan.profile.directory }
    : { unread: plan.unread ?? "it could not read Chrome's profiles" };
}

export function baoPick(plan: Extract<BrowserPlan, { route: "bao" }>, userDataDir: string): BrowserPick {
  return { route: "bao", why: plan.why, chrome: resolveNormalChrome(), userDataDir, ...plan.profile ? { profile: plan.profile } : {},
    ...plan.unread !== undefined ? { unread: plan.unread } : {} };
}

export function chromeApp(): string {
  try { return resolveNormalChrome(); }
  catch { return "not found"; }
}

function profileName(profile: ChromeProfileChoice): string {
  return `"${profile.directory}" (${profile.name}${profile.email ? `, ${profile.email}` : ""})`;
}

export function pickLine(pick: BrowserPick): string {
  const head = `Browser: ${ROUTE_LABELS[pick.route]}, ${pick.why}.`;
  if (pick.route === "extension") return `${head} It runs in the Chrome profile where the Bao extension is linked.`;
  const from = (profile: ChosenProfile) => `${profileName(profile)} in ${profile.root}, ${profile.why}`;
  const chrome = `Chrome app: ${pick.chrome}.`;
  switch (pick.route) {
    case "bao": return `${head} ${chrome} User data: ${pick.userDataDir}. ${pick.profile && pick.unread === undefined ? `Sign-ins come from Chrome profile ${from(pick.profile)}.`
      : `Bao imports no sign-ins: ${pick.unread ?? "it could not read Chrome's profiles."}`}`;
    case "copy": return `${head} ${chrome} User data: ${pick.userDataDir}, a copy of Chrome profile ${from(pick.profile)}.`;
    case "current": return `${head} ${chrome} User data: ${pick.userDataDir}. Profile: ${from(pick.profile)}. ${pick.background
      ? "Bao's task tab opened in a background window." : "Chrome opened Bao's task tab in front, in a window of that profile."}`;
  }
}

export function shortPickLine(pick: BrowserPick): string {
  if (pick.route === "extension") return `Browser: ${ROUTE_LABELS.extension}.`;
  return `Browser: ${ROUTE_LABELS[pick.route]}, ${pick.profile ? `Chrome profile "${pick.profile.directory}"` : "no Chrome profile"}.`;
}

export function failedPickLine(route: BrowserPick["route"], why: RouteWhy, chrome: string, profile: { directory: string; root: string } | undefined): string {
  const head = `Browser: ${ROUTE_LABELS[route]}, ${why}, did not open.`;
  if (route === "extension") return `${head} It runs in the Chrome profile where the Bao extension is linked.`;
  return `${head} Chrome app: ${chrome}. Profile: ${profile ? `"${profile.directory}" in ${profile.root}` : "none chosen"}.`;
}

export function signInLine(report: SignInImport, profile: string): string {
  const head = `Sign-in import for ${report.origin} from Chrome profile "${profile}"${report.retry ? ", again at the sign-in wall" : ""}`;
  if (report.bound) return `${head}: skipped, because ${BOUND_REASON}.`;
  if (report.error) return `${head} failed: ${report.error.replace(/\.$/, "")}. Bao's profile kept its saved sign-ins.`;
  if (!report.found && !report.storage) return `${head}: the profile has no cookies for this site.`;
  return `${head}: read ${report.found} site ${report.found === 1 ? "cookie" : "cookies"}, wrote ${report.cookies} new or changed ${report.cookies === 1 ? "cookie" : "cookies"} and ${report.storage} storage ${report.storage === 1 ? "item" : "items"} into Bao's profile.`;
}

export class ChromeProfileQuestion extends Error {
  listing?: ProfileTabListing;
  sites?: ProfileSiteListing;

  constructor(readonly root: string, readonly profiles: ChromeProfileChoice[], readonly settings: string | undefined) {
    const marked = profiles.map((profile) => `${profileName(profile)}${profile.directory === settings ? ", picked in Bao Settings" : ""}`);
    super(`Chrome has ${profiles.length} profiles in ${root}, so Bao opened nothing. Choose one: ${marked.join("; ")}.`);
  }

  withListing(listing: ProfileTabListing, sites?: ProfileSiteListing): ChromeProfileQuestion {
    const next = new ChromeProfileQuestion(this.root, this.profiles, this.settings);
    next.listing = listing;
    if (sites) next.sites = sites;
    return next;
  }

  retry(call: Record<string, unknown>, tool = "agent_browser"): string {
    const example = this.settings && this.profiles.some((profile) => profile.directory === this.settings) ? this.settings : this.profiles[0]!.directory;
    return `To continue, call ${tool} again with the folder of the profile you choose: ${JSON.stringify({ ...call, profile: example })}`;
  }
}

export async function chooseChromeProfile(root: string, named: { directory: string; by: "agent" | "settings" } | undefined, settings?: string, fromListener = false, axLog?: string): Promise<ChosenProfile> {
  let profiles: ChromeProfileChoice[];
  try { profiles = await listChromeProfiles(root); }
  catch (error) {
    if (!(error instanceof ChromeFolderDenied)) {
      throw new Error(`Bao could not read Chrome's profiles in ${root}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    const directory = fromListener ? await listeningProfileDirectory(root, axLog) : undefined;
    if (!directory || (named && named.directory !== directory)) throw error.present();
    profiles = [{ directory, name: directory, email: "" }];
  }
  if (!profiles.length) throw new Error(`Chrome has no profile in ${root}.`);
  if (named) {
    const hit = profiles.find((profile) => profile.directory === named.directory);
    if (!hit) {
      throw new Error(`Chrome has no profile "${named.directory}" in ${root}. Choose one of: ${profiles.map(profileName).join("; ")}.${named.by === "settings" ? " Pick it again in Bao Settings." : ""}`);
    }
    return { ...hit, root, why: named.by === "agent" ? "named by the agent" : "picked in Bao Settings" };
  }
  if (profiles.length === 1) return { ...profiles[0]!, root, why: "the only profile" };
  throw new ChromeProfileQuestion(root, profiles, settings);
}
