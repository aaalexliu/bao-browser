import path from "node:path";
import type { BrowserContext } from "playwright";
import { launchOwnedChrome } from "../chrome/launch";
import { listedBoundSite } from "../cookies/bound-sign-in";
import { cookieMatchesHost, findCookieDb, summarizeDb, withCookieDb } from "../cookies/read";
import { siteHost } from "../cookies/site-origin";
import type { SiteStore } from "./sites";

export interface LoginChromeOptions {
  baoProfile: string;
  headless: boolean;
  boundSites: readonly string[];
  sites: SiteStore;
}

export async function openLoginChrome(opts: LoginChromeOptions): Promise<BrowserContext> {
  const saved = originsWithCookies(opts);
  const context = await launchOwnedChrome({ userDataDir: opts.baoProfile, headless: opts.headless, boundSites: opts.boundSites });
  if (!saved.length) return context;
  try {
    const loaded = (await context.cookies()).map((cookie) => cookie.domain);
    for (const origin of saved) {
      if (!loaded.some((host) => cookieMatchesHost(host, siteHost(origin)))) opts.sites.markDropped(origin);
    }
    return context;
  } catch (error) {
    await context.close().catch(() => undefined);
    throw error;
  }
}

function originsWithCookies({ baoProfile, boundSites, sites }: LoginChromeOptions): string[] {
  const db = findCookieDb(path.join(baoProfile, "Default"));
  const origins = sites.list().map((site) => site.origin).filter((origin) => !listedBoundSite(origin, boundSites));
  if (!db || !origins.length) return [];
  return withCookieDb(db.file, (sqlite) => origins.filter((origin) => summarizeDb(sqlite, siteHost(origin), "include", Date.now()).matching > 0));
}
