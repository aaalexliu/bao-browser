import { readFile } from "node:fs/promises";
import { RunFiles } from "./run-files";
import { assignEntries, parseHar, stepWait, STEP_RECORD_SCHEMA, type HarEntry, type HarLog, type StepNetworkRecord, type StepPageLog, type StepTarget } from "./step-har";
import { errorText, type PageCapture } from "./step-page";

export interface RecordedStep {
  id: string;
  command: string;
  args: string[];
  why?: string | undefined;
  status: StepNetworkRecord["status"];
  error?: string | undefined;
  startedAt: number;
  endedAt?: number | undefined;
  box?: NonNullable<StepTarget["box"]> | undefined;
}

export class StepRecords {
  private readonly files: RunFiles;
  private readonly harParts: HarLog[] = [];
  private network = new Map<string, HarEntry[]>();
  private readonly pages = new Map<string, NonNullable<StepNetworkRecord["page"]>>();
  private readonly targets = new Map<string, Omit<StepTarget, "box">>();
  private readonly archived = new Set<string>();
  private readonly pageLogs = new Map<string, StepPageLog>();

  constructor(home: string, runId: string, private readonly warn: (operation: string, error: unknown) => void) {
    this.files = new RunFiles(home, runId);
  }

  note(stepId: string, facts: { target?: Omit<StepTarget, "box">; element?: { role: string; name?: string }; log?: StepPageLog }): void {
    const { target = this.targets.get(stepId), element, log } = facts;
    if (target) this.targets.set(stepId, { ...target, ...element });
    if (log) this.pageLogs.set(stepId, log);
  }

  writing(stepId: string): () => void {
    try {
      const written = this.files.writing(stepId);
      return () => {
        try { written(); }
        catch (error) { this.warn("step record marker", error); }
      };
    } catch (error) {
      this.warn("step record marker", error);
      return () => undefined;
    }
  }

  needsArchive(url: string): boolean {
    return !this.archived.has(url);
  }

  async savePage(stepId: string, phase: "before" | "after", capture: PageCapture): Promise<void> {
    const entry = await this.files.writePage(stepId, phase, capture).catch((error: unknown) => {
      this.warn("page state", error);
      return { error: `page state write failed: ${errorText(error)}`, ms: capture.ms };
    });
    if ("state" in capture && "mhtml" in entry && entry.mhtml) this.archived.add(capture.state.url);
    this.pages.set(stepId, { ...this.pages.get(stepId), [phase]: entry });
  }

  async adoptHar(file: string, steps: readonly { id: string; startedAt: number }[]): Promise<boolean> {
    let stage = "read";
    try {
      const raw = await readFile(file);
      stage = "parse";
      this.harParts.push(parseHar(raw));
      this.network = assignEntries(this.harParts.flatMap((part) => part.log.entries), steps);
      stage = "write";
      await this.files.writeHar(this.harParts);
      return true;
    } catch (error) {
      this.warn(`step record HAR ${stage}`, error);
      return false;
    }
  }

  async save(step: RecordedStep): Promise<void> {
    try {
      await this.files.writeStep(this.record(step));
    } catch (error) {
      this.warn("step record", error);
    }
  }

  private record(step: RecordedStep): StepNetworkRecord {
    const target = this.targets.get(step.id);
    const page = this.pages.get(step.id);
    return {
      schema: STEP_RECORD_SCHEMA,
      id: step.id,
      command: step.command,
      args: step.args,
      ...(step.why ? { why: step.why } : {}),
      status: step.status,
      ...(step.error ? { error: step.error } : {}),
      startedAt: new Date(step.startedAt).toISOString(),
      ...(step.endedAt ? { endedAt: new Date(step.endedAt).toISOString() } : {}),
      waits: step.endedAt ? [stepWait(step.command, step.startedAt, step.endedAt)] : [],
      network: { entries: this.network.get(step.id) ?? [] },
      ...this.pageLogs.get(step.id),
      ...(target ? { target: { ...target, ...(step.box ? { box: step.box } : {}) } } : {}),
      ...(page ? { page } : {}),
    };
  }
}
