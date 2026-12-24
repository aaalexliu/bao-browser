import path from "node:path";
import { existsSync, readdirSync } from "node:fs";
import { cookieMatchesHost, findCookieDb, withCookieDb } from "./read";

export const BOUND_REASON = "this site ties its sign-in to your Chrome";

const GOOGLE_HOST = /(^|\.)(google\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})|youtube\.com)$/;
const TIMES_HOST = /(^|\.)nytimes\.com$/;
const GOOGLE_SIGN_IN = /^(SID|HSID|SSID|APISID|SAPISID|SIDCC|LSID|OSID|__Secure-OSID|LOGIN_INFO|__Host-GAPS|__Host-[13]PLSID|__Secure-[13]PAPISID|__Secure-[13]PSID.*|__Secure-\w*PSIDCC)$/;

function bare(host: string): string {
  return host.replace(/^\./, "").toLowerCase();
}

function googleHost(host: string): boolean {
  return GOOGLE_HOST.test(bare(host));
}

export function googleSignInCookie(hostKey: string, name: string): boolean {
  return googleHost(hostKey) && GOOGLE_SIGN_IN.test(name);
}

export function boundSessionSites(profileDir: string): string[] {
  const file = path.join(profileDir, "Device Bound Sessions");
  if (!existsSync(file)) return [];
  try {
    return withCookieDb(file, (db) => db.prepare("SELECT key FROM dbsc_session_tbl").all().flatMap((row) => {
      const site = /https?:\/\/[^\s/,]+/.exec(String(row.key))?.[0];
      try { return site ? [bare(new URL(site).hostname)] : []; } catch { return []; }
    }));
  } catch (error) {
    console.error(`Bao could not read Chrome's device-bound sessions: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}

function onSite(host: string, sites: readonly string[]): boolean {
  const wanted = bare(host);
  return sites.some((site) => wanted === site || wanted.endsWith(`.${site}`));
}

const PROFILE_DIR = /^(Default|Profile \d+)$/;

function safeProfileDirectory(directory: string): boolean {
  return Boolean(directory) && !directory.includes("/") && !directory.includes("\\") && !directory.includes("..");
}

export function ownerProfileDirs(chromeUserData: string | undefined, settingsDirectory?: string): string[] {
  if (!chromeUserData) return [];
  if (settingsDirectory && safeProfileDirectory(settingsDirectory)) {
    const picked = path.join(chromeUserData, settingsDirectory);
    if (existsSync(picked)) return [picked];
  }
  let names: string[] = [];
  try {
    names = readdirSync(chromeUserData, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && PROFILE_DIR.test(entry.name))
      .map((entry) => entry.name);
  } catch { return []; }
  return names.map((name) => path.join(chromeUserData, name));
}

export function ownerBoundSites(chromeUserData: string | undefined, settingsDirectory?: string): string[] {
  const sites = new Set<string>();
  for (const dir of ownerProfileDirs(chromeUserData, settingsDirectory)) {
    for (const site of boundSessionSites(dir)) sites.add(site);
  }
  return [...sites];
}

export function purgeBoundSites(chromeUserData: string | undefined, settingsDirectory: string | undefined, importDir?: string): string[] {
  const sites = new Set(ownerBoundSites(chromeUserData, settingsDirectory));
  if (importDir) for (const site of boundSessionSites(importDir)) sites.add(site);
  return [...sites];
}

export function boundInProfiles(url: string, profileDirs: readonly string[]): boolean {
  return boundSite(url, undefined) || profileDirs.some((dir) => boundSite(url, dir));
}

export function listedBoundSite(url: string, sites: readonly string[]): boolean {
  try { return onSite(new URL(url).hostname, sites); } catch { return false; }
}

export function boundSite(url: string, profileDir: string | undefined): boolean {
  let host: string;
  try { host = new URL(url).hostname; } catch { return false; }
  return googleHost(host) || TIMES_HOST.test(bare(host)) || !!profileDir && onSite(host, boundSessionSites(profileDir));
}

export function boundCookie(hostKey: string, name: string, sites: readonly string[]): boolean {
  return googleSignInCookie(hostKey, name) || TIMES_HOST.test(bare(hostKey)) || onSite(hostKey, sites);
}

export function deleteCookieRows(profileDir: string, drop: { keepHost: string } | { sites: readonly string[] }): number {
  const db = findCookieDb(profileDir);
  if (!db) return 0;
  const sqlite = openSqlite(db.file);
  try {
    if (!hasTable(sqlite, "cookies")) return 0;
    const gone = sqlite.prepare("SELECT rowid AS id, host_key, name FROM cookies").all().filter((row) => "keepHost" in drop
      ? !cookieMatchesHost(String(row.host_key), drop.keepHost)
      : boundCookie(String(row.host_key), String(row.name), drop.sites));
    const remove = sqlite.prepare("DELETE FROM cookies WHERE rowid = ?");
    sqlite.exec("BEGIN");
    for (const row of gone) remove.run(row.id);
    sqlite.exec("COMMIT");
    return gone.length;
  } finally { sqlite.close(); }
}

export function deleteChromeTokens(profileDir: string): number {
  const file = path.join(profileDir, "Web Data");
  if (!existsSync(file)) return 0;
  const sqlite = openSqlite(file);
  try {
    if (!hasTable(sqlite, "token_service")) return 0;
    const gone = sqlite.prepare("SELECT COUNT(*) AS count FROM token_service").all()[0]?.count;
    sqlite.exec("DELETE FROM token_service");
    return Number(gone ?? 0);
  } finally { sqlite.close(); }
}

const ACCOUNT_SERVICES = ["account_id", "last_account_id", "last_gaia_id", "last_username", "last_signed_in_username", "username", "consented_to_sync", "signin_scoped_device_id"];
const ACCOUNT_SIGNIN = ["explicit_browser_signin", "primary_account", "last_signed_in_account_id"];

export function signedOutPreferences(preferences: Record<string, unknown>): Record<string, unknown> {
  const rest = { ...preferences };
  delete rest.account_info;
  const google = record(rest.google);
  if (rest.google !== undefined) rest.google = { ...google, services: omit(record(google.services), ACCOUNT_SERVICES) };
  if (rest.signin !== undefined) rest.signin = omit(record(rest.signin), ACCOUNT_SIGNIN);
  return rest;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function omit(value: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
}

type Sqlite = { prepare(sql: string): { all(): Record<string, unknown>[]; get(): Record<string, unknown> | undefined; run(...args: unknown[]): unknown }; exec(sql: string): void; close(): void };

export function openSqlite(file: string): Sqlite {
  const { DatabaseSync } = require("node:sqlite") as { DatabaseSync: new (file: string) => Sqlite };
  return new DatabaseSync(file);
}

const SQLITE_NOT_A_DATABASE = 26;

export function hasTable(sqlite: Sqlite, name: string): boolean {
  try { return sqlite.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '${name}'`).all().length > 0; }
  catch (error) { if ((error as { errcode?: number }).errcode === SQLITE_NOT_A_DATABASE) return false; throw error; }
}
