import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { appVersion } from "../../home/bundle";

const run = promisify(execFile);

const LATEST_RELEASE_JSON = "https://github.com/aaalexliu/bao-browser/releases/latest/download/release.json";
const APPLE_TEAM_ID = "X5NS8BYVVK";
const RELEASE_REQUIREMENT = `identifier "dev.bao.desktop" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "${APPLE_TEAM_ID}"`;
const PLATFORM = "darwin-arm64";
const STAGE_PREFIX = ".bao-update-";
const FIRST_CHECK_MS = 10_000;
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;
const FRONT_CHECK_GAP_MS = 5 * 60 * 1000;

export type UpdateOff = "no-app" | "unsigned" | "read-only" | "no-window";

export interface ReadyUpdate { version: string; phase: "ready" | "installing" }

export type UpdateStatus =
  | { version: string | null; off: UpdateOff }
  | {
    version: string | null;
    off: null;
    checking: { downloading: string | null } | null;
    last: { at: number; error: string | null } | null;
    ready: ReadyUpdate | null;
  };

export interface Trust {
  releaseSigned(bundle: string, deep: boolean): Promise<boolean>;
  notarized(bundle: string): Promise<boolean>;
}

export const macTrust: Trust = {
  async releaseSigned(bundle, deep) {
    const args = ["--verify", "--strict", ...(deep ? ["--deep"] : []), `-R=${RELEASE_REQUIREMENT}`, bundle];
    return run("/usr/bin/codesign", args, { timeout: 300_000 }).then(() => true, () => false);
  },
  async notarized(bundle) {
    return run("/usr/sbin/spctl", ["--assess", "--type", "execute", "-vv", bundle], { timeout: 300_000 }).then(
      ({ stderr }) => /source=Notarized Developer ID/.test(stderr),
      () => false,
    );
  },
};

export interface UpdaterOptions {
  app: string | undefined;
  feed?: string;
  downloads?: string;
  trust?: Trust;
  busy?: () => string | undefined;
  quit?: () => void;
  appPid?: number | undefined;
  opener?: string;
  log?: (line: string) => void;
  now?: () => number;
}

export interface Updater {
  status(): Promise<UpdateStatus>;
  check(how?: { manual: boolean }): Promise<void>;
  windowShown(): boolean;
  install(): { ok: true } | { ok: false; error: string };
  close(): void;
}

type Eligibility = { pid: number; off: null } | { pid?: undefined; off: UpdateOff };

interface Asset {
  url: string;
  size: number;
  sha256: string;
}

function newer(candidate: string, current: string): boolean {
  const parse = (value: string) => (/^\d+\.\d+\.\d+$/.test(value) ? value.split(".").map(Number) : undefined);
  const a = parse(candidate);
  const b = parse(current);
  if (!a || !b) return false;
  for (const [i, part] of a.entries()) {
    const other = b[i];
    if (other !== undefined && part !== other) return part > other;
  }
  return false;
}

function asUrl(source: string): URL {
  return /^(https?|file):\/\//.test(source) ? new URL(source) : pathToFileURL(path.resolve(source));
}

async function get(url: URL): Promise<Response> {
  return fetch(url).catch((err: Error & { cause?: { code?: string; message?: string } }) => {
    throw new Error(`Bao could not reach ${url.host}: ${err.cause?.code || err.cause?.message || err.message}`);
  });
}

async function readRelease(source: string): Promise<{ version: string; asset: Asset; base: URL }> {
  const base = asUrl(source);
  const text = base.protocol === "file:"
    ? await readFile(fileURLToPath(base), "utf8")
    : await get(base).then((res) => {
      if (!res.ok) throw new Error(`${base}: HTTP ${res.status}`);
      return res.text();
    });
  const release = JSON.parse(text) as { version?: unknown; platforms?: Record<string, Partial<Asset>> };
  const asset = release.platforms?.[PLATFORM];
  if (typeof release.version !== "string" || typeof asset?.url !== "string" || typeof asset.size !== "number" || typeof asset.sha256 !== "string") {
    throw new Error(`${source} names no ${PLATFORM} build`);
  }
  return { version: release.version, asset: asset as Asset, base };
}

async function sha256(file: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

async function download(asset: Asset, version: string, base: URL, downloads: string): Promise<string> {
  mkdirSync(downloads, { recursive: true });
  const file = path.join(downloads, `Bao-${version}-${PLATFORM}.zip`);
  const fits = async (candidate: string) => statSync(candidate).size === asset.size && (await sha256(candidate)) === asset.sha256;
  if (!(existsSync(file) && await fits(file))) {
    const part = `${file}.part`;
    const url = new URL(asset.url, base);
    if (url.protocol === "file:") {
      await pipeline(createReadStream(fileURLToPath(url)), createWriteStream(part));
    } else {
      const res = await get(url);
      if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`);
      await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), createWriteStream(part));
    }
    if (!await fits(part)) {
      rmSync(part, { force: true });
      throw new Error(`the download of Bao ${version} does not match its size and SHA-256`);
    }
    renameSync(part, file);
  }
  for (const name of readdirSync(downloads)) {
    if (name !== path.basename(file) && /^Bao-.+\.zip(\.part)?$/.test(name)) rmSync(path.join(downloads, name), { force: true });
  }
  return file;
}

function writable(app: string): boolean {
  try {
    accessSync(path.dirname(app), constants.W_OK);
    accessSync(app, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function bundleId(app: string): string | undefined {
  try {
    const plist = readFileSync(path.join(app, "Contents", "Info.plist"), "utf8");
    return /<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1];
  } catch {
    return undefined;
  }
}

export const SWAP_SCRIPT = `pid="$1" app="$2" stage="$3" opener="$4"
i=0
while kill -0 "$pid" 2>/dev/null; do
  i=$((i + 1))
  if [ "$i" -gt 600 ]; then rm -rf "$stage"; exit 1; fi
  sleep 0.1
done
if mv "$app" "$stage/previous-Bao.app"; then
  mv "$stage/Bao.app" "$app" || mv "$stage/previous-Bao.app" "$app" || exit 1
fi
"$opener" "$app"
rm -rf "$stage"
`;

async function windowPid(app: string): Promise<number | undefined> {
  const pid = process.ppid;
  const exe = await run("/bin/ps", ["-o", "comm=", "-p", String(pid)]).then(({ stdout }) => stdout.trim(), () => "");
  const real = (file: string) => existsSync(file) ? realpathSync(file) : file;
  return exe && real(exe) === real(path.join(app, "Contents", "MacOS", "bao")) ? pid : undefined;
}

export function startUpdater(opts: UpdaterOptions): Updater {
  const app = opts.app;
  const feed = opts.feed || process.env.BAO_UPDATE_RELEASE || LATEST_RELEASE_JSON;
  const downloads = opts.downloads || path.join(homedir(), "Library", "Caches", "bao", "downloads");
  const trust = opts.trust || macTrust;
  const log = opts.log || ((line: string) => process.stderr.write(`bao update: ${line}\n`));
  let update: { phase: "ready" | "installing"; version: string; stage: string; pid: number } | undefined;
  const installing = () => update?.phase === "installing";
  let checking: Promise<void> | undefined;
  const now = opts.now || Date.now;
  let lastCheck = -Infinity;
  let last: { at: number; error: string | null } | undefined;
  let downloading: string | undefined;
  let eligible: Promise<Eligibility> | undefined;
  let rejected: { version: string; error: string } | undefined;
  let timer: NodeJS.Timeout | undefined;

  if (app && writable(app)) {
    for (const name of readdirSync(path.dirname(app))) {
      if (name.startsWith(STAGE_PREFIX)) rmSync(path.join(path.dirname(app), name), { recursive: true, force: true });
    }
  }

  function updatable(running: string): Promise<Eligibility> {
    eligible ??= trust.releaseSigned(running, false).then(async (signed) => {
      if (!signed) return { off: "unsigned" };
      if (!writable(running)) return { off: "read-only" };
      const pid = opts.appPid ?? await windowPid(running);
      return pid ? { pid, off: null } : { off: "no-window" };
    });
    return eligible;
  }

  async function attempt(): Promise<void> {
    if (!app || installing()) return;
    const { pid } = await updatable(app);
    if (!pid) return;
    const current = appVersion(app);
    if (!current) throw new Error(`${app} names no version in its Info.plist`);
    const { version, asset, base } = await readRelease(feed);
    if (!newer(version, current) || update?.version === version) return;
    if (rejected?.version === version) throw new Error(rejected.error);
    downloading = version;
    const zip = await download(asset, version, base, downloads);
    const stage = await mkdtemp(path.join(path.dirname(app), STAGE_PREFIX));
    try {
      await run("/usr/bin/ditto", ["-x", "-k", zip, stage]);
      const staged = path.join(stage, "Bao.app");
      const problem = !existsSync(staged) ? "has no Bao.app"
        : bundleId(staged) !== "dev.bao.desktop" ? "is not Bao"
        : appVersion(staged) !== version ? `is version ${appVersion(staged)}, not ${version}`
        : !await trust.releaseSigned(staged, true) ? `is not signed by Developer ID team ${APPLE_TEAM_ID}`
        : !await trust.notarized(staged) ? "is not notarized"
        : "";
      if (problem) {
        rejected = { version, error: `the download of Bao ${version} ${problem}` };
        throw new Error(rejected.error);
      }
    } catch (err) {
      await rm(stage, { recursive: true, force: true });
      throw err;
    }
    if (installing()) {
      await rm(stage, { recursive: true, force: true });
      return;
    }
    const replaced = update?.stage;
    update = { phase: "ready", version, stage, pid };
    log(`Bao ${version} is ready to install`);
    if (replaced) await rm(replaced, { recursive: true, force: true });
  }

  function check(how?: { manual: boolean }): Promise<void> {
    if (how?.manual) rejected = undefined;
    if (!checking) {
      lastCheck = now();
      checking = attempt().then(
        () => { last = { at: now(), error: null }; },
        (err) => {
          const error = err instanceof Error ? err.message : String(err);
          last = { at: now(), error };
          log(error);
        },
      ).finally(() => {
        checking = undefined;
        downloading = undefined;
      });
    }
    return checking;
  }

  let first: NodeJS.Timeout | undefined;
  if (app) {
    first = setTimeout(() => void check(), FIRST_CHECK_MS);
    first.unref();
    timer = setInterval(() => void check(), CHECK_EVERY_MS);
    timer.unref();
  }

  return {
    async status() {
      const version = app ? appVersion(app) ?? null : null;
      if (!app) return { version, off: "no-app" };
      const { off } = await updatable(app);
      if (off) return { version, off };
      return {
        version,
        off: null,
        checking: checking ? { downloading: downloading ?? null } : null,
        last: last ?? null,
        ready: update ? { version: update.version, phase: update.phase } : null,
      };
    },
    check,
    windowShown() {
      if (!app || checking || now() - lastCheck < FRONT_CHECK_GAP_MS) return false;
      log("the window came to the front; checking for a newer release");
      void check();
      return true;
    },
    install() {
      if (!app || !update) return { ok: false, error: "No update is ready." };
      if (update.phase === "installing") return { ok: true };
      const busy = opts.busy?.();
      if (busy) return { ok: false, error: busy };
      const { pid, stage, version } = update;
      update = { ...update, phase: "installing" };
      const child = spawn("/bin/sh", ["-c", SWAP_SCRIPT, "bao-update", String(pid), app, stage, opts.opener || "/usr/bin/open"], { detached: true, stdio: "ignore" });
      child.unref();
      log(`installing Bao ${version} over ${app}`);
      const quit = opts.quit || (() => process.kill(pid, "SIGTERM"));
      setTimeout(quit, 300).unref();
      return { ok: true };
    },
    close() {
      clearTimeout(first);
      clearInterval(timer);
    },
  };
}
