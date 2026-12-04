// The library is files under one directory: run records, their pictures, and settings.
// Libraries from before replay was removed may still hold workflows/, trails/ and promotions/. Bao does not read them.

import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { RUN_SCHEMA_ID } from "./schema";
import { libraryRunFiles, readLibraryFile, type BoundedRead } from "./library-read";

export interface Settings {
  /** Chrome profile directory explicitly picked on this Mac. An agent that names no profile uses it. */
  chromeProfile?: string;
  /** Keep the pass-through window, and a Running Chrome task tab, after the agent finishes. Local, off by default. */
  keepAgentBrowserOpen?: boolean;
  /**
   * Running Chrome (browser=current) through the Bao extension and the app's relay, instead of Chrome remote debugging.
   * Not ready: off unless set to true in settings.json, and no screen offers it.
   */
  runningChromeExtension?: boolean;
  /** How the window's welcome tour ended. Absent until then, so the first open shows it. */
  welcomeTour?: "finished" | "skipped";
}

/** What the agent said, before it started, it would do differently from a past run of the same task. */
export interface RunPlan {
  pastRunId: string;
  changes: {
    /** One line, such as "Skip the 120 page reads; go straight to Add a place". */
    summary: string;
    detail: string;
    /** The past run's step numbers, from 1, that this change is about. */
    steps: number[];
  }[];
}

export interface StoredRun {
  schema: string;
  id: string;
  kind?: "replay" | "capture";
  toolTimings?: import("../cdp-live/live-record").LiveToolTiming[];
  /** Explicit permission for Experian freeze changes in this capture session, never inherited by replay. */
  allowCommit?: boolean;
  pageEngine?: "old" | "agent-browser";
  traceUnavailable?: string;
  workflowId: string;
  task?: string;
  /** The user's own messages for a pass-through task, word for word, from the latest agent_browser open or finish_task that gave them. */
  prompts?: string[];
  /** What a finished pass-through task did, as listed by the agent in finish_task. */
  done?: string[];
  /** The agent's changes against a past run of the same task, sent with start_task. */
  plan?: RunPlan;
  /** Each file the agent listed in finish_task as made by the task: its path, and its size and SHA-256 or why Bao could not read it. */
  files?: import("../engines/agent-browser-files").FileFact[];
  status: string;
  at: number;
  heals: unknown[];
  /** Keep/revert choices, appended after the heal. The heal record stays as it was. */
  decisions?: { ts: number; healId: string; decision: "keep" | "revert" }[];
  failure?: unknown;
  navigationBlock?: import("../cdp-live/live-record").LiveNavigationBlock;
  steps: unknown[];
  /** Heal proposals that named a model. */
  modelCalls?: number;
  /** Each sign-in import a Bao-profile session ran, with what it read and wrote, or why it could not. */
  signInImports?: import("../engines/bao-profile").SignInImport[];
  /** A pass-through session's cleanup failed after its outcome was recorded. */
  cleanupError?: string;
  /** The latest browser route a pass-through session used, with its Chrome app, user-data-dir, profile, and why. Older runs store only this. */
  browser?: import("../engines/browser-pick").BrowserPick;
  /** Every browser route this run used, oldest first, each with the step it started at. Absent on older runs. */
  routes?: import("../engines/browser-pick").RunRoute[];
  /** The folder the agent named on the opening call, and its stated reason when it sent one. */
  profileChoice?: { directory: string; reason?: string };
  /** File values are names, not paths. */
  inputs?: Record<string, string>;
  /** Saved values this run used. Secrets are listed as "saved password". */
  savedValues?: string;
  /** Secret inputs at execution. Empty is authoritative; absent is legacy. */
  secretInputNames?: string[];
  video?: string;
  videoStartedAt?: number;
  repairs?: unknown[];
  receipts?: unknown[];
  promotion?: unknown;
  precondition?: unknown;
  trail?: unknown[];
  trajectory?: unknown[];
  pageLeftOpen?: boolean;
  /** Classifier decisions for this run, including the evidence. */
  pageClasses?: {
    stepId: string;
    at?: number;
    class: string;
    reason: string;
    vendor?: string;
    evidence?: { source: string; detail: string }[];
    line?: string;
  }[];
  /** The run's stop or handoff for the owner. Secrets are not in here. */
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
    const run = JSON.parse(raw) as StoredRun;
    if (!run || (run as { schema?: string }).schema !== RUN_SCHEMA_ID) throw new Error(`unsupported run schema ${typeof (run as { schema?: unknown })?.schema === "string" ? (run as { schema: string }).schema : "missing"}`);
    if (run.id !== id || typeof run.workflowId !== "string" || typeof run.status !== "string"
      || typeof run.at !== "number" || !Array.isArray(run.steps) || !Array.isArray(run.heals)) {
      throw new Error("invalid run");
    }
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

  /** Recent file updates, with bounded record reads. Invalid records consume a page slot. */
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

  /** Empty when settings.json is missing. A file Bao cannot read or parse throws, so a save never replaces it. */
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
    // Settings of removed features, such as replay and heal, stay in the file until the next save and are not read.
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

/** Write to a temp file and rename it over the target, so a reader never sees half a file. */
function writeWhole(file: string, value: unknown): void {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(value, null, 2));
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}
