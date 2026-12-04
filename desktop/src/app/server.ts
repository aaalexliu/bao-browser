// Local app. The UI and the library stay on disk.

import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { appendFileSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { BrowserContext, Page } from "playwright";
import { inspectRunView } from "../mcp/run-view";
import { RETIRED_LIVE_TOOL } from "../mcp/version";
import { runHarPath } from "../engines/step-har";
import { chromeProfilesRoot as systemChromeProfilesRoot, listChromeProfiles } from "../engines/chrome-profile-copy";
import { ownerBoundSites, purgeBoundSites } from "../engines/bound-sign-in";
import { askedApp, assertChromeReadable, chromeFolderAccess } from "../chrome-access";
import { launchOwnedChrome, productHeadless } from "../launch";
import { publicLiveSession, shotNameOk } from "../cdp-live/live-record";
import { capabilityReport, type HelperStatus } from "../helper-capabilities";
import { bundledHelperApp, MacOsHelper } from "../proxy/os-macos";
import { auditLine, chooseProfile, chromeUserDataDir, assertDomain, importConfirmText, injectCookies, loadChromeSiteCookies, readChromeSafeStoragePassword, readProfileNames, safeImportError, type ChromeProfile, type ImportAudit } from "../login-import/site-login";
import { isElementCrop } from "../v1/redacted-png";
import { shotFormat } from "../v1/shots";
import { Library, type Settings } from "../v1/store";
import { defaultChromeUserData } from "../login-import/chrome-path";
import { boundLoginSite, importInOwnedChrome, openOwnedSignIn, previewChromeProfiles, probeOwnedProfile, type ClickInput } from "../login-import/import-login";
import { readPlatformKeys, type KeySources } from "../login-import/keys";
import { SiteStore, siteOrigin } from "../login-import/sites";
import { formatProbeTime } from "../login-import/time";
import { ConsentRequired, type BotCookiePolicy, type SiteLoginConfig } from "../login-import/types";
import { hostScriptPath, startExtensionLink, type ExtensionLink } from "../extension/link";
import { createCdpRelay } from "../extension/cdp-relay";
import { RUNNING_CHROME_EXTENSION_OFF } from "../extension/running-chrome";
import { defaultConfigHome } from "../extension/install-host";
import { baoUserHome, showOnce } from "../home";
import { appBundleOf, DEFAULT_APP, mcpLauncher } from "./host/bundle";
import { startUpdater, type UpdaterOptions } from "./host/update";
import { DesktopMcpInstaller } from "./config/desktop-mcp-config";
import { AgentConnector, windowProbe } from "./config/agents";
import type { Probe } from "./config/setup";
import { parseBaoLink, receiptLink, type OpenedView } from "./host/deeplink";
import { recordedFiles, type OutlineRun } from "./browser/receipt-outline";
import { runRecordIndex, stepRecordDownload, stepRecordView } from "./host/step-record-view";

export interface App {
  library: Library;
  port: number;
  /** Set when the native host is installed. The Running Chrome relay and tests reach the extension through it. */
  extensionLink?: ExtensionLink;
  close(): Promise<void>;
}

/** A stored page is another site's markup. It runs no script and loads nothing but what the archive wrote into it. */
const ARCHIVE_PAGE_POLICY = "sandbox; default-src 'none'; style-src 'unsafe-inline' data:; img-src data:; font-src data:; media-src data:; frame-src data:";

export async function startApp(opts: {
  home: string;
  port?: number;
  chromeUserData?: string;
  /** Tests pass a synthetic Local State and profile tree. The chooser never accepts a source path from HTTP. */
  chromeProfilesRoot?: string;
  baoProfile?: string;
  loginKeys?: KeySources | (() => KeySources | Promise<KeySources>);
  /** Preview copy only. Cookie decryption follows loginKeys.platform. */
  loginPlatform?: NodeJS.Platform;
  /** Install the native host and accept a connection from the Chrome extension. */
  extensionHost?: boolean;
  /** Chrome config home for the host manifest. The socket root is keyed by home. */
  extensionConfigHome?: string;
  extensionHostDirs?: string[];
  /** Resolver notices for this launch. Each shows in the window once per library. */
  libraryNotices?: string[];
  desktopMcpLauncher?: string;
  /** The Bao.app Connect points agents at, and where to look for agents. Tests pass a synthetic Mac. */
  agents?: { app: string; probe: Probe };
  /** Tests pass a synthetic Bao.app, release feed, trust and window. */
  update?: Omit<UpdaterOptions, "busy">;
}): Promise<App> {
  /** The checkout this server runs from: the cwd, or the repo above desktop/dist, so `serve` works from any directory. */
  const sourceRoot =
    [process.cwd(), path.resolve(__dirname, "../../../../..")].find((dir) => existsSync(path.join(dir, "desktop/src/app/browser/public"))) ||
    process.cwd();
  const publicDir = process.env.BAO_PUBLIC || path.join(sourceRoot, "desktop/src/app/browser/public");
  opts = { ...opts, home: path.resolve(opts.home) };
  const { settleDebugSwitch } = await import("../cdp-live/chrome-hold");
  await settleDebugSwitch();
  process.env.BAO_HOME = opts.home;
  const library = new Library(opts.home);
  const desktopMcp = new DesktopMcpInstaller(baoUserHome(), opts.desktopMcpLauncher ?? mcpLauncher(appBundleOf(__filename) || DEFAULT_APP));
  const agentProbe = opts.agents?.probe;
  const shellProbe = windowProbe();
  // Ask the login shell now, so the first look for agents does not wait on it.
  if (!agentProbe) void shellProbe();
  const agents = new AgentConnector(opts.agents?.app ?? (appBundleOf(__filename) || DEFAULT_APP), agentProbe ? async () => agentProbe : shellProbe);
  const librarySplits = showOnce(opts.home, opts.libraryNotices || []);
  const sites = new SiteStore(path.join(opts.home, "login-sites.json"));
  const chromeUserData = opts.chromeUserData ?? defaultChromeUserData();
  const baoProfile = opts.baoProfile ?? path.join(opts.home, "chrome-profile");
  const profileSourceRoot = opts.chromeProfilesRoot ?? (process.platform === "darwin" && !process.env.BAO_TEST_BROWSER ? systemChromeProfilesRoot() : undefined);
  const settingsDirectory = () => library.settings().chromeProfile;
  const lastingBoundSites = () => ownerBoundSites(profileSourceRoot ?? chromeUserData, settingsDirectory());
  let signIn: { close(): Promise<void> } | undefined;
  const extensionOn = opts.extensionHost === true || process.env.BAO_EXTENSION_HOST === "1";
  const extensionLink: ExtensionLink | undefined = extensionOn
    ? await startExtensionLink({
      home: opts.home,
      configHome: opts.extensionConfigHome || defaultConfigHome(),
      hostScript: hostScriptPath(),
      extraDirs: opts.extensionHostDirs,
    })
    : undefined;
  const relay = extensionLink ? createCdpRelay(extensionLink) : undefined;
  let pending: PendingImport | undefined;
  let importing = false;
  /** Imports from Settings > Login sites still in flight. */
  let loginImports = 0;
  // A restart ends this process, and with it a run on Running Chrome through the relay and a sign-in import.
  // An agent run on any other route lives in its own bao-mcp process and outlives the restart.
  const busy = (): string | undefined =>
    relay?.driving() ? "Finish or stop the run first. Updating restarts Bao."
    : importOpen(pending) || loginImports > 0 ? "Finish or cancel the sign-in import first. Updating restarts Bao."
    : undefined;
  const updater = startUpdater({ app: appBundleOf(__filename), ...opts.update, busy });
  let opened: OpenedView | null = null;
  let receiptRequest = 0;
  /** The Bao profile window a Chrome sign-in import writes cookies into. */
  let site: { context: BrowserContext; page: Page } | undefined;
  async function readHelperReport(): Promise<unknown> {
    const app = bundledHelperApp();
    if (process.platform !== "darwin" || !app) return undefined;
    const helper = new MacOsHelper(app);
    return helper.exec(["permissions-ax"]).catch((err) => ({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    }));
  }

  /** A request a page on another origin sent. A local client sends no Origin, or this app's own. */
  function foreignOrigin(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    return typeof origin === "string" && origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`;
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (req.method === "POST" && url.pathname === "/api/live") {
        return json(res, RETIRED_LIVE_TOOL, 410);
      }
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
        return sendFile(res, path.join(publicDir, "index.html"), "text/html");
      }
      if (req.method === "GET" && (url.pathname === "/app.js" || url.pathname === "/trace.js")) {
        const js = await browserScript(url.pathname === "/app.js" ? "app" : "trace", sourceRoot);
        res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
        res.end(js);
        return;
      }
      if (req.method === "GET" && url.pathname === "/trace") {
        return sendFile(res, path.join(publicDir, "trace.html"), "text/html");
      }
      if (req.method === "GET" && url.pathname.startsWith("/api/live-session/shots/")) {
        const name = path.basename(decodeURIComponent(url.pathname.split("/")[4] || ""));
        if (!shotNameOk(name)) return json(res, { error: "no picture" }, 404);
        return sendPicture(res, path.join(library.root, "live-session", "shots", name));
      }
      if (req.method === "GET" && url.pathname === "/api/state") {
        return json(res, {
          home: opts.home,
          librarySplits,
          settings: library.settings(),
          runs: library.listRuns().map(slimRun),
          helper: helperStatus(await readHelperReport()),
          chromeAccess: profileSourceRoot ? { ...chromeFolderAccess(profileSourceRoot), app: askedApp(), certSigned: process.env.BAO_CERT_SIGNED === "1" } : undefined,
          helperApp: bundledHelperApp() || null,
          pendingImport: pending ? publicPending(pending) : null,
          update: updater.view(),
          opened,
          liveSession: readLiveSessionFile(library.root),
        });
      }
      if (req.method === "POST" && url.pathname === "/api/open") {
        const body = await readBody(req) as { link?: string };
        const link = parseBaoLink(String(body.link || ""));
        if (!link) return json(res, { ok: false, error: "Bao opens bao://receipt/<run id> links." }, 404);
        try { library.readRun(link.id); }
        catch { return json(res, { ok: false, error: "run not on this Mac" }, 404); }
        opened = { kind: "receipt", id: link.id, link: receiptLink(link.id), request: ++receiptRequest };
        return json(res, { ok: true, opened });
      }
      if (req.method === "GET" && url.pathname === "/api/import-login") {
        if (!pending || pending.id !== url.searchParams.get("id")) return json(res, { error: "no import" }, 404);
        return json(res, publicPending(pending));
      }
      if (req.method === "POST" && url.pathname === "/api/import-login") {
        const body = await readBody(req) as { from?: string; domain?: string; profile?: string };
        if (body.from !== "chrome") return json(res, { error: "only chrome is supported" }, 400);
        let domain = "";
        try { domain = assertDomain(body.domain || ""); }
        catch (err) { return json(res, { error: safeImportError(err) }, 400); }
        const bound = boundLoginSite(`https://${domain}/`, chromeUserData, body.profile, settingsDirectory());
        if (bound) return json(res, { error: bound }, 400);
        if (pending && importOpen(pending)) return json(res, publicPending(pending));
        pending = {
          id: `imp-${Date.now()}`,
          domain,
          profile: body.profile,
          phase: "confirm",
          message: importConfirmText(domain),
        };
        return json(res, publicPending(pending));
      }
      if (req.method === "POST" && url.pathname === "/api/import-login/answer") {
        const body = await readBody(req) as { id?: string; accept?: boolean; profile?: string };
        if (!pending || body.id !== pending.id) return json(res, { error: "no import" }, 404);
        if (body.accept === false) {
          pending.phase = "cancelled";
          return json(res, publicPending(pending));
        }
        if (pending.phase !== "confirm" && pending.phase !== "pick") return json(res, publicPending(pending));
        if (pending.phase === "pick" && !body.profile) return json(res, { error: "pick a profile" }, 400);
        if (body.profile) pending.profile = body.profile;
        void settleImport();
        return json(res, publicPending(pending));
      }
      if (req.method === "GET" && url.pathname.startsWith("/api/runs/") && url.pathname.endsWith("/video")) {
        const id = decodeURIComponent(url.pathname.split("/")[3] || "");
        const run = library.readRun(id);
        const name = run.video;
        if (!name || !/^[\w.-]+\.(mp4|webm)$/.test(name)) return json(res, { error: "no video" }, 404);
        const file = path.join(library.root, "videos", name);
        if (!existsSync(file)) return json(res, { error: "no video" }, 404);
        return sendVideo(req, res, file);
      }
      if (req.method === "GET" && url.pathname.startsWith("/api/runs/") && url.pathname.includes("/shots/")) {
        const parts = url.pathname.split("/");
        const id = decodeURIComponent(parts[3] || "");
        const file = path.basename(decodeURIComponent(parts[5] || ""));
        return sendPicture(res, path.join(library.root, "shots", "runs", id, file));
      }
      if (req.method === "GET" && url.pathname.startsWith("/api/runs/") && url.pathname.endsWith("/poster")) {
        const id = decodeURIComponent(url.pathname.split("/")[3] || "");
        const frame = path.join(library.root, "videos", `${id}.png`);
        const file = existsSync(frame) ? frame : newestRunShot(path.join(library.root, "shots", "runs", id));
        if (!file) return json(res, { error: "no picture" }, 404);
        return sendPicture(res, file);
      }
      // The files a run's record holds, by their place in recordedFiles: whether each is on this Mac now, or Finder showing one.
      const runFile = /^\/api\/runs\/([^/]+)\/files(?:\/(\d+)\/(reveal))?$/.exec(url.pathname);
      if (runFile) {
        const files = recordedFiles(library.readRun(decodeURIComponent(runFile[1]!)) as OutlineRun).map((file) => onThisMac(file.path));
        if (!runFile[2]) return req.method === "GET" ? json(res, files.map((file) => existsSync(file))) : json(res, { error: "GET only" }, 405);
        const file = files[Number(runFile[2])];
        if (!file || !existsSync(file)) return json(res, { error: "Bao can't find this file on this Mac now." }, 404);
        if (req.method === "POST") {
          if (foreignOrigin(req)) return json(res, { error: "local clients only" }, 403);
          const child = spawn(process.platform === "darwin" ? "open" : "xdg-open", process.platform === "darwin" ? ["-R", file] : [path.dirname(file)], { stdio: "ignore", detached: true });
          child.on("error", () => undefined);
          child.unref();
          return json(res, { ok: true });
        }
        return json(res, { error: "method" }, 405);
      }
      const runRecord = req.method === "GET" ? /^\/api\/runs\/([^/]+)\/(record|run\.har)$/.exec(url.pathname) : null;
      if (runRecord) {
        const runId = decodeURIComponent(runRecord[1]!);
        const index = await runRecordIndex(library.root, runId);
        if (runRecord[2] === "record") return json(res, index);
        if (index.harBytes === undefined) return json(res, { error: "no run.har" }, 404);
        res.writeHead(200, { "content-type": "application/json", "content-length": index.harBytes, "content-disposition": `attachment; filename="${runId}.har"`, "cache-control": "no-store" });
        createReadStream(runHarPath(library.root, runId)).pipe(res);
        return;
      }
      const stepRecord = req.method === "GET" ? /^\/api\/runs\/([^/]+)\/steps\/([^/]+)\/([^/]+)$/.exec(url.pathname) : null;
      if (stepRecord) {
        const [runId, stepId, name] = stepRecord.slice(1).map((part) => decodeURIComponent(part));
        if (name === "record") {
          const view = await stepRecordView(library.root, runId!, stepId!);
          return view ? json(res, view) : json(res, { error: "no step record" }, 404);
        }
        const file = await stepRecordDownload(library.root, runId!, stepId!, name!);
        if (!file) return json(res, { error: "no such file" }, 404);
        res.writeHead(200, { "content-type": file.type, "cache-control": "no-store", ...(file.page ? { "content-security-policy": ARCHIVE_PAGE_POLICY } : { "content-disposition": `attachment; filename="${file.filename}"` }) });
        res.end(file.body);
        return;
      }
      if (req.method === "GET" && url.pathname.startsWith("/api/runs/") && url.pathname.endsWith("/receipt")) {
        return json(res, inspectRunView(library, { run_id: decodeURIComponent(url.pathname.split("/")[3] || ""), step_offset: Number(url.searchParams.get("step_offset") || 0) }));
      }
      if (req.method === "GET" && url.pathname.startsWith("/api/runs/")) {
        return json(res, library.readRun(decodeURIComponent(url.pathname.split("/")[3] || "")));
      }
      if (req.method === "POST" && url.pathname === "/api/update") {
        if (foreignOrigin(req)) return json(res, { error: "local clients only" }, 403);
        const started = updater.install();
        return started.ok ? json(res, { ok: true }) : json(res, { error: started.error }, 409);
      }
      if (req.method === "POST" && url.pathname === "/api/update/check") {
        if (foreignOrigin(req)) return json(res, { error: "local clients only" }, 403);
        return json(res, { started: updater.windowShown() });
      }
      if (req.method === "POST" && url.pathname === "/api/mac-permissions") {
        if (foreignOrigin(req)) return json(res, { error: "local clients only" }, 403);
        const { openPermissionWindow } = await import("./host/mac-permissions");
        const fromEnv = /^(.*\.app)\/Contents\/MacOS\/bao$/.exec(process.env.BAO_RESPONSIBLE_EXE || "")?.[1];
        const running = fromEnv || appBundleOf(__filename);
        if (!running) return json(res, { error: "Run bao setup on this Mac." }, 409);
        const body = await readBody(req) as { grant?: unknown } | null;
        const grant = body?.grant === "accessibility" || body?.grant === "chrome" ? body.grant : undefined;
        const opened = await openPermissionWindow(running, grant);
        return json(res, opened.opened ? { opened: true } : { opened: false, line: opened.line });
      }
      if (req.method === "GET" && url.pathname === "/api/chrome-profiles") {
        if (foreignOrigin(req)) return json(res, { error: "local clients only" }, 403);
        const profiles = profileSourceRoot ? await listChromeProfiles(profileSourceRoot).catch(() => []) : [];
        return json(res, { profiles });
      }
      if (req.method === "POST" && (url.pathname === "/api/desktop-mcp/preview" || url.pathname === "/api/desktop-mcp/confirm")) {
        const origin = req.headers.origin;
        if ((origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`) || !req.headers["content-type"]?.startsWith("application/json")) {
          return json(res, { error: "Open Bao Settings on this Mac to preview and confirm the change." }, 403);
        }
        try {
          const body = await readBody(req) as { client?: unknown; token?: unknown } | null;
          if (url.pathname.endsWith("/preview")) {
            if (body?.client !== "claude" && body?.client !== "chatgpt") return json(res, { error: "Choose Claude or ChatGPT and preview again." }, 400);
            return json(res, desktopMcp.preview(body.client));
          }
          if (typeof body?.token !== "string") return json(res, { error: "Preview the change again before confirming." }, 400);
          return json(res, desktopMcp.confirm(body.token));
        } catch (err) {
          return json(res, { error: err instanceof Error ? err.message : "Cannot install Bao. Close this dialog and preview again." }, 409);
        }
      }
      if (req.method === "GET" && url.pathname === "/api/agents") {
        if (foreignOrigin(req)) return json(res, { error: "local clients only" }, 403);
        return json(res, { agents: await agents.rows() });
      }
      if (req.method === "POST" && url.pathname === "/api/agents/connect") {
        const origin = req.headers.origin;
        if ((origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`) || !req.headers["content-type"]?.startsWith("application/json")) {
          return json(res, { error: "Open Bao on this Mac to connect an agent." }, 403);
        }
        const body = await readBody(req) as { id?: unknown } | null;
        try {
          return json(res, { agents: await agents.connect(String(body?.id)) });
        } catch (err) {
          return json(res, { error: err instanceof Error ? err.message : String(err) }, 400);
        }
      }
      if (req.method === "PUT" && url.pathname === "/api/settings") {
        const body = await readBody(req) as { chromeProfile?: string; keepAgentBrowserOpen?: unknown; welcomeTour?: unknown };
        const patch: Partial<Settings> = {};
        if (body.keepAgentBrowserOpen !== undefined) {
          if (typeof body.keepAgentBrowserOpen !== "boolean") return json(res, { error: "keepAgentBrowserOpen must be a boolean" }, 400);
          patch.keepAgentBrowserOpen = body.keepAgentBrowserOpen;
        }
        if (body.chromeProfile !== undefined) {
          const choices = profileSourceRoot ? await listChromeProfiles(profileSourceRoot).catch(() => []) : [];
          if (body.chromeProfile && !choices.some((entry) => entry.directory === body.chromeProfile)) return json(res, { error: "choose an existing Chrome profile" }, 400);
          patch.chromeProfile = body.chromeProfile;
        }
        if (body.welcomeTour === "finished" || body.welcomeTour === "skipped") patch.welcomeTour = body.welcomeTour;
        if (!Object.keys(patch).length) return json(res, { error: "settings" }, 400);
        return json(res, library.updateSettings(patch));
      }
      if (req.method === "GET" && url.pathname === "/api/login-sites") {
        return json(res, { sites: sites.list().map(publicSite) });
      }
      if (req.method === "PUT" && url.pathname === "/api/login-sites") {
        const body = await readBody(req) as Partial<SiteLoginConfig> & LoginBody;
        const origin = siteOrigin(body.origin || body.site || "");
        refuseBoundLoginSite(origin, chromeUserData, undefined, settingsDirectory());
        const prior = sites.has(origin) ? sites.get(origin) : undefined;
        return json(res, sites.save(siteConfig(body, prior)));
      }
      if (req.method === "DELETE" && url.pathname === "/api/login-sites") {
        const body = await readBody(req) as { origin?: string };
        sites.remove(body.origin || "");
        return json(res, { ok: true });
      }
      if (req.method === "POST" && url.pathname === "/api/login-sites/recheck") {
        const body = await readBody(req) as { origin?: string };
        const origin = siteOrigin(body.origin || "");
        if (!sites.has(origin)) return json(res, { error: "That site is not saved." }, 404);
        refuseBoundLoginSite(origin, chromeUserData, undefined, settingsDirectory());
        await signIn?.close();
        signIn = undefined;
        const config = sites.get(origin);
        let signedIn = false;
        try {
          signedIn = (await probeOwnedProfile({ baoProfile, config, boundSites: lastingBoundSites() })).signedIn;
        } catch {
          signedIn = false;
        }
        return json(res, { site: sites.recordProbe(origin, signedIn) });
      }
      if (req.method === "POST" && url.pathname === "/api/login-import/preview") {
        const body = await readBody(req) as LoginBody;
        const click = clickFrom(body);
        const config = rememberSite(sites, body, chromeUserData, settingsDirectory());
        return json(res, await previewChromeProfiles({
          click,
          chromeUserData,
          config,
          platform: opts.loginPlatform ?? process.platform,
        }));
      }
      if (req.method === "POST" && url.pathname === "/api/login-import") {
        const body = await readBody(req) as LoginBody;
        const click = clickFrom(body);
        refuseBoundLoginSite(body.site || "", chromeUserData, body.profile, settingsDirectory());
        const config = rememberSite(sites, body, chromeUserData, settingsDirectory());
        if (!body.profile) return json(res, { error: "Choose a Chrome profile." }, 400);
        await signIn?.close();
        signIn = undefined;
        loginImports += 1;
        let result: Awaited<ReturnType<typeof importInOwnedChrome>>;
        try {
          const keys = await resolveLoginKeys(opts.loginKeys);
          result = await importInOwnedChrome({
            click,
            chromeUserData,
            profileDirectory: body.profile,
            baoProfile,
            config,
            keys,
            boundSites: lastingBoundSites(),
          });
        } finally {
          loginImports -= 1;
        }
        if (result.probed) sites.recordProbe(config.origin, result.signedIn);
        return json(res, result);
      }
      if (req.method === "POST" && url.pathname === "/api/login-import/sign-in") {
        const body = await readBody(req) as LoginBody;
        clickFrom(body);
        const config = rememberSite(sites, body, chromeUserData, settingsDirectory());
        await signIn?.close();
        const signInUrl = config.probeUrl || config.origin;
        signIn = await openOwnedSignIn({
          baoProfile,
          url: signInUrl,
          headless: process.env.BAO_SIGNIN_HEADLESS === "1",
          boundSites: lastingBoundSites(),
        });
        return json(res, { opened: true, url: signInUrl });
      }
      json(res, { error: "not found" }, 404);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = err instanceof ConsentRequired ? 403 : message.startsWith("The site") ? 400 : 500;
      json(res, { error: message }, status);
    }
  });

  // Running Chrome through the extension, behind the runningChromeExtension setting: CDP for Bao's own grouped tabs.
  server.on("upgrade", (req, socket, head) => {
    if (foreignOrigin(req)) { socket.destroy(); return; }
    let on: boolean;
    try { on = library.settings().runningChromeExtension === true; }
    catch (error) {
      socket.end(`HTTP/1.1 500 Internal Server Error\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (!on) socket.end(`HTTP/1.1 503 Service Unavailable\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n${RUNNING_CHROME_EXTENSION_OFF}`);
    else if (!relay?.upgrade(req, socket, head)) socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  writeFileSync(path.join(opts.home, "server.json"), JSON.stringify({ port }));

  async function sitePage(): Promise<Page> {
    if (site && !site.page.isClosed()) return site.page;
    mkdirSync(baoProfile, { recursive: true });
    const opened = await launchOwnedChrome({
      userDataDir: baoProfile,
      headless: productHeadless(),
      boundSites: lastingBoundSites(),
    });
    const live = opened.pages()[0] || await opened.newPage();
    site = { context: opened, page: live };
    return live;
  }

  async function settleImport(): Promise<void> {
    if (!pending || importing) return;
    if (pending.phase === "done" || pending.phase === "cancelled" || pending.phase === "error") return;
    importing = true;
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
      const refused = boundLoginSite(`https://${pending.domain}/`, userData, choice.profile.directory, settingsDirectory());
      if (refused) {
        pending.phase = "error";
        pending.error = refused;
        const audit = { domain: pending.domain, count: 0, at: Date.now(), reason: refused, profile: choice.profile.directory };
        writeImportAudit(opts.home, audit);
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
      let count = loaded.cookies.length;
      const page = await sitePage();
      try {
        count = await injectCookies(page, loaded.cookies, purgeBoundSites(userData, settingsDirectory(), path.join(userData, choice.profile.directory)));
      } finally {
        for (const cookie of loaded.cookies) cookie.value = "";
      }
      const audit = { ...loaded.audit, count };
      writeImportAudit(opts.home, audit);
      pending.audit = audit;
      pending.phase = "done";
      pending.profiles = undefined;
    } catch (err) {
      if (pending) {
        const profile = pending.profile;
        pending.phase = "error";
        pending.error = safeImportError(err, profile);
        const audit = { domain: pending.domain, count: 0, at: Date.now(), reason: pending.error, profile };
        writeImportAudit(opts.home, audit);
        pending.audit = audit;
      }
    } finally {
      importing = false;
    }
  }

  return {
    library,
    port,
    extensionLink,
    async close() {
      updater.close();
      await signIn?.close();
      signIn = undefined;
      await site?.context.close().catch(() => undefined);
      site = undefined;
      relay?.close();
      await extensionLink?.close();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => err ? reject(err) : resolve());
        server.closeAllConnections();
      });
    },
  };
}

interface PendingImport {
  id: string;
  domain: string;
  profile?: string;
  phase: "confirm" | "pick" | "running" | "done" | "cancelled" | "error";
  message: string;
  profiles?: ChromeProfile[];
  error?: string;
  audit?: ImportAudit;
}

/** A Chrome sign-in import that waits on the owner or runs. */
function importOpen(pending: PendingImport | undefined): boolean {
  return pending?.phase === "confirm" || pending?.phase === "pick" || pending?.phase === "running";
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

function sendVideo(req: IncomingMessage, res: ServerResponse, file: string): void {
  const contentType = path.extname(file) === ".mp4" ? "video/mp4" : "video/webm";
  const size = statSync(file).size;
  const asked = byteRange(req.headers.range, size);
  if (req.headers.range && !asked) {
    res.writeHead(416, { "content-range": `bytes */${size}`, "accept-ranges": "bytes" });
    res.end();
    return;
  }
  if (size === 0) {
    res.writeHead(200, { "content-type": contentType, "content-length": 0, "accept-ranges": "bytes", "cache-control": "no-store" });
    res.end();
    return;
  }
  const start = asked?.start ?? 0;
  const end = asked?.end ?? size - 1;
  const headers: Record<string, number | string> = {
    "content-type": contentType,
    "accept-ranges": "bytes",
    "content-length": end - start + 1,
    "cache-control": "no-store",
  };
  if (asked) headers["content-range"] = `bytes ${start}-${end}/${size}`;
  res.writeHead(asked ? 206 : 200, headers);
  const stream = createReadStream(file, { start, end });
  stream.on("error", () => res.destroy());
  stream.pipe(res);
}

/** A single `bytes=` range. Unparseable or multipart ranges return null. */
function byteRange(header: string | string[] | undefined, size: number): { start: number; end: number } | null {
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw || size <= 0) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(raw.trim());
  if (!match) return null;
  const startRaw = match[1] ?? "";
  const endRaw = match[2] ?? "";
  if (startRaw === "" && endRaw === "") return null;
  if (startRaw === "") {
    const suffix = Number(endRaw);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(startRaw);
  const end = endRaw === "" ? size - 1 : Number(endRaw);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size || end < start) return null;
  return { start, end: Math.min(end, size - 1) };
}

function readLiveSessionFile(root: string): ReturnType<typeof publicLiveSession> {
  try {
    return publicLiveSession(JSON.parse(readFileSync(path.join(root, "live-session", "session.json"), "utf8")));
  } catch {
    return null;
  }
}

function sendPicture(res: ServerResponse, file: string): void {
  if (!/^[\w.-]+\.(png|jpe?g)$/.test(path.basename(file)) || !existsSync(file)) {
    json(res, { error: "no picture" }, 404);
    return;
  }
  const bytes = readFileSync(file);
  const format = shotFormat(bytes);
  if (!format) return json(res, { error: "unsupported picture" }, 404);
  res.writeHead(200, { "content-type": format === "jpg" ? "image/jpeg" : "image/png", "cache-control": "no-store" });
  res.end(bytes);
}

/** A recorded path as this Mac reads it: `~/` is this user's home. */
function onThisMac(file: string): string {
  return file.startsWith("~/") ? path.join(homedir(), file.slice(2)) : file;
}

function newestRunShot(dir: string): string | undefined {
  if (!existsSync(dir)) return;
  const ranked = readdirSync(dir)
    .filter((name) => /^[\w.-]+\.(png|jpe?g)$/.test(name))
    .map((name) => {
      const file = path.join(dir, name);
      return { file, mtime: statSync(file).mtimeMs, after: /-after\.(png|jpe?g)$/.test(name), cropped: /\.jpe?g$/.test(name) || croppedPng(file) };
    })
    .filter((item) => item.cropped)
    .sort((a, b) => Number(b.after) - Number(a.after) || b.mtime - a.mtime);
  return ranked[0]?.file;
}

/** A run poster may still be an element crop. */
function croppedPng(file: string): boolean {
  return isElementCrop(readFileSync(file));
}

/** A run for the Runs list: no step pictures or failure snapshot. Old replay runs also drop their outputs and heal records. */
function slimRun(run: ReturnType<Library["readRun"]>) {
  const { outputs: _outputs, ...kept } = run as typeof run & { outputs?: unknown };
  const steps = Array.isArray(kept.steps) ? kept.steps.map((step) => {
    const { beforeShot: _before, afterShot: _after, ...row } = step as { beforeShot?: string; afterShot?: string };
    return row;
  }) : [];
  const failure = run.failure && typeof run.failure === "object"
    ? { ...(run.failure as Record<string, unknown>), snapshot: undefined, beforeShot: undefined }
    : run.failure;
  return { ...kept, steps, failure, heals: [] };
}

function helperStatus(report: unknown): HelperStatus {
  const platform = process.platform;
  const row = report as { accessibility?: boolean; screenCapture?: boolean } | undefined;
  return capabilityReport({
    platform,
    helperPresent: platform === "darwin" && !!bundledHelperApp(),
    accessibility: row?.accessibility === true,
    screenCapture: row?.screenCapture === true,
  });
}

/** Each page's browser script: `app.js` for the window, `trace.js` for the trace view. */
const BROWSER_SCRIPTS = { app: "desktop/src/app/browser/client.ts", trace: "desktop/src/app/browser/trace-client.ts" } as const;
const bundledScripts = new Map<string, string>();
async function browserScript(name: keyof typeof BROWSER_SCRIPTS, sourceRoot: string): Promise<string> {
  const bundled = bundledScripts.get(name);
  if (bundled) return bundled;
  const prebuilt = path.join(__dirname, `${name}.js`);
  let text: string;
  if (existsSync(prebuilt)) {
    text = readFileSync(prebuilt, "utf8");
  } else {
    const esbuild = await import("esbuild");
    const result = await esbuild.build({
      absWorkingDir: sourceRoot,
      entryPoints: [BROWSER_SCRIPTS[name]],
      bundle: true,
      format: "iife",
      platform: "browser",
      write: false,
      target: "es2022",
    });
    text = result.outputFiles[0]?.text || "";
  }
  if (text) bundledScripts.set(name, text);
  return text;
}

function sendFile(res: ServerResponse, file: string, type: string): void {
  const body = readFileSync(file);
  res.writeHead(200, { "content-type": type });
  res.end(body);
}

function json(res: ServerResponse, body: unknown, status = 200): void {
  const payload = JSON.stringify(body);
  if (res.destroyed || res.writableEnded || res.socket?.destroyed) return;
  try {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(payload);
  } catch (err) {
    if (res.destroyed || res.socket?.destroyed) return;
    throw err;
  }
}

interface LoginBody {
  site?: string;
  consent?: boolean;
  profile?: string;
  probeUrl?: string;
  signedInSelector?: string;
  signedInText?: string;
  botCookies?: BotCookiePolicy;
  origins?: string[] | string;
  origin?: string;
}

function clickFrom(body: LoginBody): ClickInput {
  if (body.consent !== true) throw new ConsentRequired();
  return { site: body.site, clicked: true };
}

function publicSite(site: SiteLoginConfig): SiteLoginConfig & { lastProbeLabel: string | null } {
  return {
    ...site,
    lastProbeLabel: typeof site.lastProbeAt === "number" ? formatProbeTime(site.lastProbeAt) : null,
  };
}

function siteConfig(body: Partial<SiteLoginConfig> & LoginBody, prior?: SiteLoginConfig): SiteLoginConfig {
  return {
    origin: body.origin || body.site || "",
    probeUrl: body.probeUrl || "",
    signedInSelector: body.signedInSelector || "",
    signedInText: body.signedInText || "",
    botCookies: body.botCookies === "include" ? "include" : "skip",
    origins: listedOrigins(body.origins, []),
    lastProbeAt: prior?.lastProbeAt ?? null,
    signedIn: prior?.signedIn ?? null,
  };
}

/** A site that ties its sign-in to the owner's Chrome is not a Login site; the error starts with "The site", so it is a 400. */
function refuseBoundLoginSite(site: string, chromeUserData?: string, directory?: string, settingsDirectory?: string): void {
  const bound = boundLoginSite(site, chromeUserData, directory, settingsDirectory);
  if (bound) throw new Error(bound);
}

function rememberSite(store: SiteStore, body: LoginBody, chromeUserData?: string, settingsDirectory?: string): SiteLoginConfig {
  const origin = siteOrigin(body.site || "");
  refuseBoundLoginSite(origin, chromeUserData, undefined, settingsDirectory);
  const prior = store.get(origin);
  return store.save({
    origin,
    probeUrl: chosenProbe(body.probeUrl, body.site, origin, prior.probeUrl),
    signedInSelector: body.signedInSelector ?? prior.signedInSelector,
    signedInText: body.signedInText ?? prior.signedInText,
    botCookies: body.botCookies === "include" || body.botCookies === "skip" ? body.botCookies : prior.botCookies,
    origins: listedOrigins(body.origins, prior.origins),
    lastProbeAt: prior.lastProbeAt ?? null,
    signedIn: prior.signedIn ?? null,
  });
}

function chosenProbe(probe: string | undefined, site: string | undefined, origin: string, prior: string): string {
  const typed = probe?.trim();
  if (typed) return typed;
  const page = site?.trim();
  if (page && page !== origin) {
    try {
      const url = new URL(page);
      if (url.protocol === "http:" || url.protocol === "https:") return page;
    } catch {
      // The site field is checked separately. An empty probe falls back.
    }
  }
  return prior || origin;
}

function listedOrigins(value: string[] | string | undefined, fallback: string[]): string[] {
  if (value === undefined) return fallback;
  const raw = Array.isArray(value) ? value : value.split(/[\s,]+/);
  return raw.map((item) => item.trim()).filter(Boolean);
}

async function resolveLoginKeys(loginKeys: KeySources | (() => KeySources | Promise<KeySources>) | undefined): Promise<KeySources> {
  if (!loginKeys) return readPlatformKeys();
  return typeof loginKeys === "function" ? loginKeys() : loginKeys;
}

function readBody(req: IncomingMessage, text = false): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("error", reject);
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (text) return resolve(raw);
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (err) { reject(err); }
    });
  });
}
