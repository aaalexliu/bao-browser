import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { RUN_SCHEMA_ID } from "./schema";
import { libraryRunFiles, readLibraryFile, type BoundedRead } from "./library-read";

export interface Settings {
  chromeProfile?: string;
  keepAgentBrowserOpen?: boolean;
  runningChromeExtension?: boolean;
  welcomeTour?: "finished" | "skipped";
}

export interface RunPlan {
  pastRunId: string;
  changes: {
    summary: string;
    detail: string;
    steps: number[];
  }[];
}

export type FileFact = { path: string } & ({ bytes: number; sha256: string } | { unread: string });

export interface SignInImport {
  origin: string;
  found: number;
  cookies: number;
  storage: number;
  error?: string;
  retry?: true;
  bound?: true;
}

export interface ChromeProfileChoice {
  directory: string;
  name: string;
  email: string;
}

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

export interface StoredRun {
  schema: string;
  id: string;
  kind?: "replay" | "capture";
  pageEngine?: "old" | "agent-browser";
  workflowId: string;
  task?: string;
  prompts?: string[];
  done?: string[];
  plan?: RunPlan;
  files?: FileFact[];
  status: string;
  at: number;
  steps: unknown[];
  signInImports?: SignInImport[];
  cleanupError?: string;
  browser?: BrowserPick;
  routes?: RunRoute[];
  profileChoice?: { directory: string; reason?: string };
  trail?: unknown[];
  envelope?: {
    status: string;
    run_id?: string;
    step?: string;
    reason?: string;
    ask?: string;
    deadline?: string | null;
    resume_token?: string;
  };
}

export class Library {
  constructor(readonly root: string) {
    mkdirSync(path.join(root, "runs"), { recursive: true });
    mkdirSync(path.join(root, "shots"), { recursive: true });
  }

  saveRun(run: Omit<StoredRun, "schema"> & { schema?: string }): void {
    const stored: StoredRun = { ...run, schema: RUN_SCHEMA_ID };
    writeWhole(path.join(this.root, "runs", `${stored.id}.json`), stored);
  }

  readRun(id: string, bounded?: BoundedRead): StoredRun {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error("bad id");
    let raw: string;
    try {
      raw = bounded
        ? readLibraryFile(this.root, ["runs", `${id}.json`], bounded.maxBytes).toString("utf8")
        : readFileSync(path.join(this.root, "runs", `${id}.json`), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("run not found");
      throw error;
    }
    const run: unknown = JSON.parse(raw);
    assertStoredRun(run, id);
    return run;
  }

  listRuns(): StoredRun[] {
    return readdirSync(path.join(this.root, "runs"))
      .filter((name) => name.endsWith(".json"))
      .flatMap((name) => {
        try {
          return [this.readRun(name.replace(/\.json$/, ""))];
        } catch (error) {
          return [];
        }
      });
  }

  readRunPage(offset: number, limit: number, bounded: BoundedRead): { runs: StoredRun[]; nextOffset: number | null; skipped: number } {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000 || !Number.isSafeInteger(limit) || limit < 1 || limit > 20) throw new Error("invalid run page");
    const ids = libraryRunFiles(this.root);
    let skipped = 0;
    const runs = ids.slice(offset, offset + limit).flatMap((id) => {
      try { return [this.readRun(id, bounded)]; }
      catch { skipped += 1; return []; }
    });
    return { runs, nextOffset: offset + limit < ids.length ? offset + limit : null, skipped };
  }

  settings(): Settings {
    const file = path.join(this.root, "settings.json");
    let saved: Partial<Record<keyof Settings, unknown>>;
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not a JSON object");
      saved = parsed;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw new Error(`Bao cannot read ${file}: ${error instanceof Error ? error.message : String(error)}. Fix or delete the file.`);
    }
    return {
      ...(typeof saved.chromeProfile === "string" ? { chromeProfile: saved.chromeProfile } : {}),
      ...(typeof saved.keepAgentBrowserOpen === "boolean" ? { keepAgentBrowserOpen: saved.keepAgentBrowserOpen } : {}),
      ...(typeof saved.runningChromeExtension === "boolean" ? { runningChromeExtension: saved.runningChromeExtension } : {}),
      ...(saved.welcomeTour === "finished" || saved.welcomeTour === "skipped" ? { welcomeTour: saved.welcomeTour } : {}),
    };
  }

  updateSettings(patch: Partial<Settings>): Settings {
    const settings: Settings = { ...this.settings(), ...patch };
    writeWhole(path.join(this.root, "settings.json"), settings);
    return settings;
  }
}

type Check = (value: unknown) => boolean;
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const isString: Check = (value) => typeof value === "string";
const isNumber: Check = (value) => typeof value === "number";
const isBoolean: Check = (value) => typeof value === "boolean";
const isTrue: Check = (value) => value === true;
const oneOf = (...allowed: unknown[]): Check => (value) => allowed.includes(value);
const listOf = (item: Check): Check => (value) => Array.isArray(value) && value.every(item);
const shape = (required: Record<string, Check>, optional: Record<string, Check> = {}): Check => (value) => isObject(value)
  && Object.entries(required).every(([key, check]) => check(value[key]))
  && Object.entries(optional).every(([key, check]) => value[key] === undefined || check(value[key]));

const ROUTE_WHYS = {
  "the default": true,
  "named by the agent": true,
  "fallback after a sign-in wall": true,
  "this site ties its sign-in to your Chrome": true,
  "fallback when running Chrome could not be used": true,
  "the workflow moves files, which running Chrome cannot do yet": true,
  "picked in the Bao app": true,
};
const PROFILE_WHYS = { "named by the agent": true, "the only profile": true, "picked in Bao Settings": true };
export type RouteWhy = keyof typeof ROUTE_WHYS;
type ProfileWhy = keyof typeof PROFILE_WHYS;
const routeWhy = oneOf(...Object.keys(ROUTE_WHYS));
const chosenProfile = shape({ directory: isString, name: isString, email: isString, root: isString, why: oneOf(...Object.keys(PROFILE_WHYS)) });
const chromeRoute = { why: routeWhy, chrome: isString, userDataDir: isString };
const browserPick: Check = (value) => {
  if (!isObject(value)) return false;
  if (value.route === "bao") return shape(chromeRoute, { profile: chosenProfile, unread: isString })(value);
  if (value.route === "copy" || value.route === "current") return shape({ ...chromeRoute, profile: chosenProfile }, { background: isBoolean })(value);
  return value.route === "extension" && routeWhy(value.why);
};

type OptionalField = { [K in keyof StoredRun]-?: undefined extends StoredRun[K] ? K : never }[keyof StoredRun];

const OPTIONAL_FIELDS: Record<OptionalField, Check> = {
  kind: oneOf("replay", "capture"),
  pageEngine: oneOf("old", "agent-browser"),
  task: isString,
  prompts: listOf(isString),
  done: listOf(isString),
  plan: shape({ pastRunId: isString, changes: listOf(shape({ summary: isString, detail: isString, steps: listOf(isNumber) })) }),
  files: listOf((value) => shape({ path: isString, bytes: isNumber, sha256: isString })(value) || shape({ path: isString, unread: isString })(value)),
  signInImports: listOf(shape({ origin: isString, found: isNumber, cookies: isNumber, storage: isNumber }, { error: isString, retry: isTrue, bound: isTrue })),
  cleanupError: isString,
  browser: browserPick,
  routes: listOf(shape({ fromStep: isNumber, browser: browserPick })),
  profileChoice: shape({ directory: isString }, { reason: isString }),
  trail: Array.isArray,
  envelope: shape(
    { status: isString },
    { run_id: isString, step: isString, reason: isString, ask: isString, resume_token: isString, deadline: (value) => value === null || isString(value) },
  ),
};

function assertStoredRun(run: unknown, id: string): asserts run is StoredRun {
  if (!isObject(run) || run.schema !== RUN_SCHEMA_ID) throw new Error(`unsupported run schema ${isObject(run) && isString(run.schema) ? run.schema : "missing"}`);
  if (run.id !== id || !isString(run.workflowId) || !isString(run.status) || !isNumber(run.at) || !Array.isArray(run.steps)) {
    throw new Error("invalid run");
  }
  for (const [field, check] of Object.entries(OPTIONAL_FIELDS)) {
    if (run[field] !== undefined && !check(run[field])) throw new Error(`invalid run: ${field}`);
  }
}

function writeWhole(file: string, value: unknown): void {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(value, null, 2));
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}
