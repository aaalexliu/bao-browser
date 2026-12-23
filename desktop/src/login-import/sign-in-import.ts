// The Chrome sign-in import the app window asks for: one pending import, the owner's answer, and the Bao profile window it writes cookies into.

import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import type { BrowserContext, Page } from "playwright";
import { assertChromeReadable } from "../chrome-access";
import { purgeBoundSites } from "../profiles/bound-sign-in";
import { launchOwnedChrome, productHeadless } from "../launch";
import { boundLoginSite } from "./import-login";
import { assertDomain, auditLine, chooseProfile, chromeUserDataDir, importConfirmText, injectCookies, loadChromeSiteCookies, readChromeSafeStoragePassword, readProfileNames, safeImportError, type ChromeProfile, type ImportAudit } from "./site-login";

interface PendingImport {
  id: string;
  domain: string;
  profile?: string | undefined;
  phase: "confirm" | "pick" | "running" | "done" | "cancelled" | "error";
  message: string;
  profiles?: ChromeProfile[] | undefined;
  error?: string;
  audit?: ImportAudit;
}

export type PublicImport = ReturnType<typeof publicPending>;

/** A request the import turns down, with the HTTP status the app answers. */
export interface ImportRefusal {
  status: 400 | 404;
  error: string;
}

export class SignInImport {
  private pending: PendingImport | undefined;
  /** The import that reads Chrome or writes the Bao profile now. An import the owner accepts meanwhile waits for it. */
  private running: Promise<void> | undefined;
  /** The Bao profile window a Chrome sign-in import writes cookies into. */
  private site: { context: BrowserContext; page: Page } | undefined;

  constructor(private readonly opts: {
    home: string;
    chromeUserData: string;
    baoProfile: string;
    settingsDirectory: () => string | undefined;
    boundSites: () => string[];
  }) {}

  /** A Chrome sign-in import that waits on the owner or runs. */
  open(): boolean {
    const phase = this.pending?.phase;
    return phase === "confirm" || phase === "pick" || phase === "running";
  }

  view(): PublicImport | null {
    return this.pending ? publicPending(this.pending) : null;
  }

  /** Starts an import that waits for the owner to confirm. An open import answers in its place. */
  request(rawDomain: string, profile: string | undefined): PublicImport | ImportRefusal {
    let domain = "";
    try { domain = assertDomain(rawDomain); }
    catch (err) { return { status: 400, error: safeImportError(err) }; }
    const bound = boundLoginSite(`https://${domain}/`, this.opts.chromeUserData, profile, this.opts.settingsDirectory());
    if (bound) return { status: 400, error: bound };
    if (this.pending && this.open()) return publicPending(this.pending);
    this.pending = {
      id: `imp-${randomUUID()}`,
      domain,
      profile,
      phase: "confirm",
      message: importConfirmText(domain),
    };
    return publicPending(this.pending);
  }

  /** The owner's answer: cancel, or go on with an optional profile. The import itself runs on after this returns. */
  answer(id: string | undefined, accept: boolean | undefined, profile: string | undefined): PublicImport | ImportRefusal {
    const pending = this.pending;
    if (!pending || id !== pending.id) return { status: 404, error: "no import" };
    if (accept === false) {
      pending.phase = "cancelled";
      return publicPending(pending);
    }
    if (pending.phase !== "confirm" && pending.phase !== "pick") return publicPending(pending);
    if (pending.phase === "pick" && !profile) return { status: 400, error: "pick a profile" };
    if (profile) pending.profile = profile;
    const run = this.running ? this.running.then(() => this.settle(pending)) : this.settle(pending);
    this.running = run;
    void run.finally(() => { if (this.running === run) this.running = undefined; });
    return publicPending(pending);
  }

  async close(): Promise<void> {
    await this.site?.context.close().catch(() => undefined);
    this.site = undefined;
  }

  private async sitePage(): Promise<Page> {
    if (this.site && !this.site.page.isClosed()) return this.site.page;
    mkdirSync(this.opts.baoProfile, { recursive: true });
    const opened = await launchOwnedChrome({
      userDataDir: this.opts.baoProfile,
      headless: productHeadless(),
      boundSites: this.opts.boundSites(),
    });
    const live = opened.pages()[0] || await opened.newPage();
    this.site = { context: opened, page: live };
    return live;
  }

  /** Runs one import. It changes only `pending`, never the import that replaced it. */
  private async settle(pending: PendingImport): Promise<void> {
    if (pending.phase !== "confirm" && pending.phase !== "pick") return;
    const cancelled = () => pending.phase === "cancelled";
    try {
      const userData = chromeUserDataDir();
      if (!existsSync(path.join(userData, "Local State"))) throw new Error("Chrome was not found");
      assertChromeReadable(userData);
      const profiles = readProfileNames(path.join(userData, "Local State"));
      const choice = chooseProfile(profiles, pending.profile);
      if (!choice.ok) {
        if (choice.reason === "none") throw new Error("Chrome has no profiles");
        pending.profile = undefined;
        pending.profiles = profiles;
        pending.phase = "pick";
        return;
      }
      const refused = boundLoginSite(`https://${pending.domain}/`, userData, choice.profile.directory, this.opts.settingsDirectory());
      if (refused) {
        pending.phase = "error";
        pending.error = refused;
        const audit = { domain: pending.domain, count: 0, at: Date.now(), reason: refused, profile: choice.profile.directory };
        writeImportAudit(this.opts.home, audit);
        pending.audit = audit;
        return;
      }
      pending.phase = "running";
      const password = readChromeSafeStoragePassword();
      const loaded = await loadChromeSiteCookies({
        userDataDir: userData,
        profileDir: choice.profile.directory,
        domain: pending.domain,
        password,
      });
      let count: number;
      try {
        if (cancelled()) return;
        const page = await this.sitePage();
        if (cancelled()) return;
        count = await injectCookies(page, loaded.cookies, purgeBoundSites(userData, this.opts.settingsDirectory(), path.join(userData, choice.profile.directory)));
      } finally {
        for (const cookie of loaded.cookies) cookie.value = "";
      }
      const audit = { ...loaded.audit, count };
      writeImportAudit(this.opts.home, audit);
      pending.audit = audit;
      pending.phase = "done";
      pending.profiles = undefined;
    } catch (err) {
      if (cancelled()) return;
      const profile = pending.profile;
      pending.phase = "error";
      pending.error = safeImportError(err, profile);
      const audit = { domain: pending.domain, count: 0, at: Date.now(), reason: pending.error, profile };
      writeImportAudit(this.opts.home, audit);
      pending.audit = audit;
    }
  }
}

function writeImportAudit(home: string, audit: ImportAudit): void {
  const auditDir = path.join(home, "audit");
  mkdirSync(auditDir, { recursive: true });
  appendFileSync(path.join(auditDir, "import-login.jsonl"), `${auditLine(audit)}\n`);
}

function publicPending(pending: PendingImport) {
  return {
    id: pending.id,
    domain: pending.domain,
    phase: pending.phase,
    message: pending.message,
    profiles: pending.profiles?.map((profile) => ({ directory: profile.directory, name: profile.name, lastUsed: profile.lastUsed === true })),
    error: pending.error,
    audit: pending.audit,
  };
}
