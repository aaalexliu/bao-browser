import { createHash, randomUUID } from "node:crypto";
import { chmod, copyFile, lstat, mkdir, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { constants, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import type { BrowserContext, Page } from "playwright";
import { assertChromeReadable, chromeDenied, ChromeFolderDenied } from "../chrome-access";
import { readDevToolsActivePort } from "../cdp-live/endpoint";
import { connectCdp } from "../cdp-live/socket";
import { boundSessionSites, deleteChromeTokens, deleteCookieRows, signedOutPreferences } from "./bound-sign-in";
import { AGENT_CHROME_ARGS, closeRetainedChrome, launchOwnedChrome, launchOwnedChromeEndpoint, listedPids, pidsForDataDir, startupUrl } from "../launch";

export interface ChromeProfileChoice {
  directory: string;
  name: string;
  email: string;
}

/** The owner's Chrome folder. Tests set BAO_CHROME_USER_DATA, because this path comes from the passwd home, not $HOME. */
export function chromeProfilesRoot(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.BAO_CHROME_USER_DATA?.trim();
  if (override) return path.resolve(override);
  if (process.platform !== "darwin") throw new Error("Chrome profile copies are a Mac-only trial");
  return path.join(userInfo().homedir, "Library", "Application Support", "Google", "Chrome");
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

async function readChromeState(sourceRoot: string): Promise<Record<string, unknown>> {
  try { return object(JSON.parse(await readFile(path.join(sourceRoot, "Local State"), "utf8"))); }
  catch (error) { throw chromeDenied(error, sourceRoot) ?? new Error("could not read Chrome profile metadata"); }
}

export async function listChromeProfiles(sourceRoot: string): Promise<ChromeProfileChoice[]> {
  assertChromeReadable(sourceRoot);
  const state = await readChromeState(sourceRoot);
  const cache = object(object(state.profile).info_cache);
  const folders = await readdir(sourceRoot, { withFileTypes: true });
  return folders.filter((folder) => folder.isDirectory() && /^(Default|Profile \d+)$/.test(folder.name)).map((folder) => {
    const directory = folder.name;
    const entry = object(cache[directory]);
    return { directory, name: typeof entry.name === "string" && entry.name ? entry.name : directory, email: typeof entry.user_name === "string" ? entry.user_name : "" };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

const SKIPPED_ENTRIES = new Set([
  "Cache", "Code Cache", "GPUCache", "Media Cache", "CacheStorage", "ShaderCache", "GrShaderCache",
  "DawnCache", "DawnGraphiteCache", "DawnWebGPUCache", "Crashpad", "Crash Reports", "BrowserMetrics",
  // A copied device-bound session cannot prove the Mac's key, and Google ends it for the owner too.
  "Device Bound Sessions", "Device Bound Sessions-journal",
]);
const MAGIC = "bao-profile-copy-v1";

export type ProfileLease =
  | { state: "claimed"; pid: number; token: string }
  | { state: "retained"; pid: number; token: string }
  | { state: "releasing"; pid: number; token: string };

type CopiedProfileLease = ProfileLease & { magic: typeof MAGIC; namespace: string };

/** A removal that dies after unlinking the lease still leaves the copy. Write retained back so the next run retries it. */
function restoreRetainedLease(dir: string, leasePath: string, retained: CopiedProfileLease, ownedToken: string): void {
  try {
    if (!lstatSync(dir).isDirectory()) return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  try {
    const current = JSON.parse(readFileSync(leasePath, "utf8")) as { token?: string };
    if (current.token !== ownedToken) return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  writeFileSync(leasePath, JSON.stringify(retained), { mode: 0o600 });
}

export interface CopiedProfile {
  userDataDir: string;
  profileDirectory: string;
  displayName: string;
  launchArgs: string[];
  bytes: number;
  copyMs: number;
  keepOpen(): Promise<void>;
  close(): Promise<void>;
}

function copyColor(source: unknown): number {
  const orange = 0xfff97316 | 0;
  const blue = 0xff2563eb | 0;
  if (typeof source !== "number" || !Number.isInteger(source) || source === 0) return orange;
  const distance = (color: number) => [0, 8, 16].reduce((sum, shift) => sum + (((source >> shift) & 255) - ((color >> shift) & 255)) ** 2, 0);
  return distance(orange) >= distance(blue) ? orange : blue;
}

/** Read only the selected source. Each run gets a fresh copy, never a persistent clone. */
export async function copyChromeProfile(options: {
  sourceRoot: string; directory: string; home: string;
}): Promise<CopiedProfile> {
  let choices: ChromeProfileChoice[];
  try { choices = await listChromeProfiles(options.sourceRoot); }
  catch (error) {
    if (error instanceof ChromeFolderDenied) throw error.present();
    throw error;
  }
  const choice = choices.find((entry) => entry.directory === options.directory);
  if (!choice) throw new Error("choose an existing Chrome profile before starting agent-browser");
  const source = path.join(options.sourceRoot, choice.directory);
  const sourceStat = await lstat(source);
  if (!sourceStat.isDirectory()) throw new Error("the selected Chrome profile is not a plain directory");
  const namespace = createHash("sha256").update(path.resolve(options.home)).digest("hex").slice(0, 20);
  const root = path.join(tmpdir(), `bao-profile-copies-${namespace}`);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const owner = await lstat(root);
  if (!owner.isDirectory() || (process.getuid && owner.uid !== process.getuid())) throw new Error("profile copy root is not a private Bao directory");
  await chmod(root, 0o700);
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^run-[a-f0-9-]+$/.test(entry.name)) continue;
    const dir = path.join(root, entry.name);
    let lease: Record<string, unknown>;
    try { lease = object(JSON.parse(readFileSync(path.join(dir, "lease.json"), "utf8"))); }
    catch { continue; }
    if (lease.magic !== MAGIC || lease.namespace !== namespace || typeof lease.pid !== "number") continue;
    let active = false;
    try { process.kill(lease.pid, 0); active = true; } catch (error) { active = (error as NodeJS.ErrnoException).code !== "ESRCH"; }
    const state = lease.state ?? (lease.retained === true ? "retained" : "claimed");
    if (active && state !== "retained") throw new Error("a Chrome profile copy is still open; end that run before refreshing it");
    const leasePath = path.join(dir, "lease.json");
    const releasing: CopiedProfileLease = { magic: MAGIC, namespace, state: "releasing", pid: process.pid, token: randomUUID() };
    const retained: CopiedProfileLease = { ...releasing, state: "retained" };
    writeFileSync(leasePath, JSON.stringify(releasing), { mode: 0o600 });
    try {
      await closeRetainedChrome(dir);
      if (pidsForDataDir(dir).length) {
        writeFileSync(leasePath, JSON.stringify(retained), { mode: 0o600 });
        continue;
      }
      await rm(dir, { recursive: true, force: true });
    } catch (error) {
      restoreRetainedLease(dir, leasePath, retained, releasing.token);
      throw error;
    }
  }
  const userDataDir = path.join(root, `run-${randomUUID()}`);
  await mkdir(userDataDir, { mode: 0o700 });
  const token = randomUUID();
  const leaseFile = path.join(userDataDir, "lease.json");
  const writeLease = (state: ProfileLease["state"]) => {
    const lease: CopiedProfileLease = { magic: MAGIC, namespace, state, pid: process.pid, token };
    writeFileSync(leaseFile, JSON.stringify(lease), { mode: 0o600 });
  };
  const readLease = (): CopiedProfileLease | undefined => {
    try {
      const lease = JSON.parse(readFileSync(leaseFile, "utf8")) as CopiedProfileLease;
      return lease.token === token ? lease : undefined;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
  };
  writeLease("claimed");
  const started = Date.now();
  let bytes = 0;
  const keepOpen = () => new Promise<void>((resolve) => {
    const lease = readLease();
    if (lease && lease.state !== "releasing") writeLease("retained");
    resolve();
  });
  const close = async () => {
    if (!readLease()) return;
    writeLease("releasing");
    const deadline = Date.now() + 3000;
    // An unreadable process list counts as still open: the copy is kept for the next run to remove.
    const open = () => listedPids(userDataDir)?.length !== 0;
    while (open() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 80));
    if (!readLease()) return;
    if (open()) {
      writeLease("retained");
      console.error(`bao profile copy browser still shutting down profile=${userDataDir}`);
      return;
    }
    try { await rm(userDataDir, { recursive: true, force: true }); }
    catch (error) {
      restoreRetainedLease(userDataDir, leaseFile, { magic: MAGIC, namespace, state: "retained", pid: process.pid, token }, token);
      throw error;
    }
  };
  // The source Chrome keeps running, so an entry such as a SQLite journal can vanish after the copy lists it; skip it.
  const vanished = (error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return undefined; throw error; };
  const copyFolder = async (from: string, to: string, mode: number): Promise<void> => {
    await mkdir(to);
    for (const name of await readdir(from).catch(vanished) ?? []) {
      if (SKIPPED_ENTRIES.has(name)) continue;
      const file = path.join(from, name);
      const stat = await lstat(file).catch(vanished);
      if (!stat) continue;
      if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) throw new Error("profile copy refused a link or special file");
      const size = stat.isFile() ? stat.size : 0;
      if (Date.now() - started > 300_000 || bytes + size > 20 * 1024 ** 3) throw new Error("profile copy exceeded its five-minute or 20 GiB limit");
      if (stat.isDirectory()) { await copyFolder(file, path.join(to, name), stat.mode); continue; }
      if (!await copyFile(file, path.join(to, name), constants.COPYFILE_EXCL).then(() => true, vanished)) continue;
      bytes += size;
      await utimes(path.join(to, name), stat.atime, stat.mtime);
    }
    await chmod(to, mode);
  };
  try {
    await copyFolder(source, path.join(userDataDir, choice.directory), sourceStat.mode);
    // The copy never holds a Google sign-in, the Times' session, or a device-bound site's cookies; those sites open in running Chrome.
    deleteCookieRows(path.join(userDataDir, choice.directory), { sites: boundSessionSites(source) });
    // Nor is it signed in to Chrome: no Google refresh token, no signed-in account.
    deleteChromeTokens(path.join(userDataDir, choice.directory));
    const extensionsDir = path.join(userDataDir, choice.directory, "Extensions");
    const copiedExtensions = await readdir(extensionsDir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    for (const extension of copiedExtensions) {
      if (!extension.isDirectory()) continue;
      const extensionDir = path.join(extensionsDir, extension.name);
      for (const version of await readdir(extensionDir, { withFileTypes: true })) {
        if (!version.isDirectory()) continue;
        let manifest: unknown;
        try {
          manifest = JSON.parse(await readFile(path.join(extensionDir, version.name, "manifest.json"), "utf8"));
        } catch { continue; }
        if (!object(manifest).theme) continue;
        await rm(extensionDir, { recursive: true });
        break;
      }
    }
    const localState = await readChromeState(options.sourceRoot);
    const profile = object(localState.profile);
    const entry = object(object(profile.info_cache)[choice.directory]);
    const displayName = `Bao copy of ${choice.name}`;
    const preferencesFile = path.join(userDataDir, choice.directory, "Preferences");
    let originalPreferences: string | undefined;
    let preferences: Record<string, unknown>;
    try {
      originalPreferences = await readFile(preferencesFile, "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      const parsed: unknown = originalPreferences === undefined ? {} : JSON.parse(originalPreferences);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
      preferences = signedOutPreferences(object(parsed));
    } catch { throw new Error("could not read copied Chrome preferences"); }
    const browser = object(preferences.browser);
    const theme = object(browser.theme);
    const color = copyColor(entry.profile_color_seed ?? theme.user_color2 ?? theme.user_color ?? object(object(preferences.autogenerated).theme).color ?? entry.profile_highlight_color);
    const profilePreferences = object(preferences.profile);
    // Prefer the origami fox; use the penguin if either source store names the fox.
    const avatarIndex = entry.avatar_icon === "chrome://theme/IDR_PROFILE_AVATAR_31" || profilePreferences.avatar_index === 31 ? 34 : 31;
    // Chrome can fall back to a GAIA photo for a default avatar even with GAIA use off.
    preferences.profile = { ...profilePreferences, exit_type: "Normal", name: displayName, using_default_name: false,
      avatar_index: avatarIndex, using_default_avatar: false, using_gaia_avatar: false };
    // Chrome's Customize Chrome user-color theme, not an extension. Set both generations
    // of the prefs so startup migration cannot restore the source's theme.
    preferences.browser = { ...browser, theme: { ...theme, user_color: color, user_color2: color,
      color_scheme: 1, color_scheme2: 1, color_variant: 3, color_variant2: 3,
      is_grayscale: false, is_grayscale2: false, follows_system_colors: false } };
    const extensions = object(preferences.extensions);
    preferences.extensions = { ...extensions, theme: { ...object(extensions.theme), id: "user_color_theme_id", pack: "" } };
    // A copied NTP background can extract its color again when the first tab opens.
    preferences.ntp = { ...object(preferences.ntp), custom_background_dict: {}, custom_background_dict2: {} };
    const encodedPreferences = JSON.stringify(preferences);
    bytes += Buffer.byteLength(encodedPreferences) - Buffer.byteLength(originalPreferences ?? "");
    await writeFile(preferencesFile, encodedPreferences, { mode: 0o600 });
    localState.profile = { ...profile, info_cache: { [choice.directory]: { ...entry, name: displayName,
      is_using_default_name: false, profile_color_seed: color, avatar_icon: `chrome://theme/IDR_PROFILE_AVATAR_${avatarIndex}`,
      is_using_default_avatar: false, use_gaia_picture: false } }, last_used: choice.directory, last_active_profiles: [choice.directory] };
    const encodedState = JSON.stringify(localState);
    bytes += Buffer.byteLength(encodedState);
    await writeFile(path.join(userDataDir, "Local State"), encodedState, { mode: 0o600 });
    return { userDataDir, profileDirectory: choice.directory, displayName,
      launchArgs: [`--profile-directory=${choice.directory}`, "--disable-sync", "--restore-last-session"],
      bytes, copyMs: Date.now() - started, close, keepOpen,
    };
  } catch (error) {
    await close();
    const denied = chromeDenied(error, options.sourceRoot);
    throw denied ? denied.present() : error;
  }
}

export async function agentTab(portFile: string): Promise<string> {
  const endpoint = await readDevToolsActivePort(portFile);
  const cdp = await connectCdp(endpoint.port, endpoint.browserPath, { timeoutMs: 15_000 });
  try {
    const deadline = Date.now() + 15_000;
    let pages: { targetId: string; url: string }[] = [];
    while (!(pages = (await cdp.send<{ targetInfos: { targetId: string; type: string; url: string }[] }>("Target.getTargets", {}, undefined, 15_000))
      .targetInfos.filter((target) => target.type === "page")).length) {
      if (Date.now() >= deadline) throw new Error("Chrome opened no page within 15 seconds");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (pages.every((page) => startupUrl(page.url))) return pages[0]!.targetId;
    return (await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", background: true }, undefined, 15_000)).targetId;
  } finally { cdp.close(); }
}

/**
 * Pass-through startup owns Chrome without attaching Playwright to restored tabs. With restored tabs, the agent's page opens in
 * `targetId`, a new background tab beside them, so the native daemon leaves every restored tab untouched and Bao knows the
 * bound target. Focus emulation on the native endpoint keeps that tab running behind the owner's apps. A later `tab`
 * switch attaches to the restored tab and turns on the same focus emulation. It does not select that tab, so the tab
 * shown in the window stays the one Chrome restored. With only startup pages, `targetId` is the startup tab.
 */
export async function openCopiedChromeForProxy(options: {
  sourceRoot: string; directory: string; home: string; detached?: boolean;
}): Promise<{ target: { kind: "bao"; portFile: string }; targetId?: string; pid?: number | undefined; close(): Promise<void>; keepOpen(): Promise<void>; isClosed(): boolean; closed: Promise<void>; bytes: number; copyMs: number }> {
  const copy = await copyChromeProfile(options);
  let chrome: Awaited<ReturnType<typeof launchOwnedChromeEndpoint>> | undefined;
  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => closing ??= (async () => {
    try { await chrome?.close(); } finally { await copy.close(); }
  })();
  try {
    const sessions = await readdir(path.join(copy.userDataDir, copy.profileDirectory, "Sessions")).catch(() => []);
    chrome = await launchOwnedChromeEndpoint({
      userDataDir: copy.userDataDir, headless: false, childHome: userInfo().homedir, loadExtensions: false, preserveRestoredTabs: true,
      background: sessions.some((name) => name.startsWith("Session_")) ? "restore" : "window", args: copy.launchArgs,
      appendArgs: AGENT_CHROME_ARGS, detached: options.detached,
    });
    const targetId = await agentTab(chrome.portFile);
    return {
      target: { kind: "bao", portFile: chrome.portFile }, targetId, pid: chrome.pid, closed: chrome.closed, close,
      isClosed: chrome.isClosed,
      async keepOpen() {
        if (closing) return closing;
        await copy.keepOpen();
        if (closing) return closing;
        chrome!.keepOpen();
      },
      bytes: copy.bytes, copyMs: copy.copyMs,
    };
  } catch (error) { await close(); throw error; }
}

/** The installed Chrome keeps its keychain identity; no helper, toggle, or native input is used. */
export async function openCopiedChrome(options: {
  sourceRoot: string; directory: string; home: string; loadExtensions?: boolean | undefined; appendArgs?: string[];
}): Promise<{ target: { kind: "bao"; portFile: string }; parkedTargetId: string; close(): Promise<void>; closed: Promise<void>; bytes: number; copyMs: number }> {
  const copy = await copyChromeProfile(options);
  let context: BrowserContext | undefined;
  const close = async (): Promise<void> => { try { await context?.close(); } finally { await copy.close(); } };
  try {
    context = await launchOwnedChrome({
      userDataDir: copy.userDataDir, headless: false, childHome: userInfo().homedir,
      loadExtensions: options.loadExtensions === true, preserveRestoredTabs: true,
      args: copy.launchArgs, appendArgs: options.appendArgs,
    });
    const closed = new Promise<void>((resolve) => context!.once("close", () => resolve()));
    const parkedPage = context.pages().find((page) => !page.isClosed())!;
    const session = await context.newCDPSession(parkedPage);
    const { targetInfo } = await session.send("Target.getTargetInfo");
    await session.detach();
    const watch = (page: Page): void => { page.once("close", () => {
      if (context?.pages().every((page) => page.isClosed())) void context.close().catch(() => undefined);
    }); };
    context.pages().filter((page) => !page.isClosed()).forEach(watch);
    context.on("page", watch);
    return {
      target: { kind: "bao", portFile: path.join(copy.userDataDir, "DevToolsActivePort") },
      parkedTargetId: targetInfo.targetId,
      bytes: copy.bytes, copyMs: copy.copyMs, closed, close,
    };
  } catch (error) { await close(); throw error; }
}
