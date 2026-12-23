import path from "node:path";
import { findCookieDb, withCookieDb } from "../login-import/read";

interface SiteCookies {
  cookies: number;
  lastUsed?: string;
}

export interface ProfileSiteListing {
  site: string;
  byDirectory: Record<string, SiteCookies>;
  unread: Record<string, string>;
}

const PROFILE_DIRECTORY = /^(?:Default|Profile \d+)$/;

export function siteOf(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    return parsed.hostname.toLowerCase().replace(/\.$/, "") || undefined;
  } catch { return undefined; }
}

export function cookieOnSite(hostKey: string, host: string): boolean {
  const key = hostKey.toLowerCase();
  const domain = key.startsWith(".") ? key.slice(1) : undefined;
  if (domain) return host === domain || host.endsWith(`.${domain}`) || domain.endsWith(`.${host}`);
  return key === host || key.endsWith(`.${host}`);
}

const COOKIE_TIMES = "SELECT host_key, expires_utc / 1000 - 11644473600000 AS expires_ms, last_access_utc / 1000 - 11644473600000 AS last_ms FROM cookies";

function unixMs(value: unknown): number {
  const ms = Number(value ?? 0);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

function siteCookies(profileDir: string, site: string, nowMs = Date.now()): SiteCookies | undefined {
  const db = findCookieDb(profileDir);
  if (!db) return undefined;
  const rows = withCookieDb(db.file, (sqlite) => sqlite.prepare(COOKIE_TIMES).all());
  let cookies = 0;
  let last = 0;
  for (const row of rows) {
    if (!cookieOnSite(String(row.host_key ?? ""), site)) continue;
    const expires = unixMs(row.expires_ms);
    if (expires && expires < nowMs) continue;
    cookies++;
    last = Math.max(last, unixMs(row.last_ms));
  }
  return { cookies, ...(cookies && last ? { lastUsed: new Date(last).toISOString().slice(0, 10) } : {}) };
}

export function listProfileSites(root: string, directories: readonly string[], url: string | undefined, nowMs = Date.now()): ProfileSiteListing | undefined {
  const site = url ? siteOf(url) : undefined;
  if (!site) return undefined;
  const byDirectory: Record<string, SiteCookies> = {};
  const unread: Record<string, string> = {};
  for (const directory of directories) {
    if (!PROFILE_DIRECTORY.test(directory)) continue;
    try {
      const found = siteCookies(path.join(root, directory), site, nowMs);
      if (found) byDirectory[directory] = found;
      else unread[directory] = "no cookie file";
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      unread[directory] = code === "EPERM" || code === "EACCES" ? "Chrome's folder is not readable" : "the cookie file could not be read";
    }
  }
  return { site, byDirectory, unread };
}

export function siteText(listing: ProfileSiteListing, directory: string): string | undefined {
  const unread = listing.unread[directory];
  if (unread) return `${listing.site} cookies were not read (${unread})`;
  const found = listing.byDirectory[directory];
  if (!found) return undefined;
  if (!found.cookies) return `no ${listing.site} cookies`;
  return `${listing.site}: ${found.cookies} cookie${found.cookies === 1 ? "" : "s"}${found.lastUsed ? `, last used ${found.lastUsed}` : ""}`;
}
