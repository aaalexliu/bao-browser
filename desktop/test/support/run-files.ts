import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { RunFiles } from "../../src/recording/run-files";
import type { StepNetworkRecord } from "../../src/recording/step-har";
import type { PageState, PageStateEntry } from "../../src/recording/step-page";

export const runHarPath = (home: string, runId: string): string => new RunFiles(home, runId).harPath;

export const readStepRecord = (home: string, runId: string, stepId: string): Promise<StepNetworkRecord> => new RunFiles(home, runId).readStep(stepId);

export const readPageState = (home: string, runId: string, entry: PageStateEntry | undefined): Promise<PageState | undefined> => new RunFiles(home, runId).readPage(entry);

async function store(home: string, runId: string, name: string, body: string): Promise<string> {
  const steps = path.join(home, "runs", runId, "steps");
  await mkdir(steps, { recursive: true });
  await writeFile(path.join(steps, name), gzipSync(body));
  return `steps/${name}`;
}

export async function writeStepRecord(home: string, runId: string, record: StepNetworkRecord): Promise<void> {
  await store(home, runId, `${record.id}.json.gz`, JSON.stringify(record));
}

export async function writePageState(home: string, runId: string, stepId: string, phase: "before" | "after",
  { state, mhtml, ms }: { state: PageState; mhtml?: { data: string }; ms: number }): Promise<PageStateEntry> {
  const file = await store(home, runId, `${stepId}.${phase}.json.gz`, JSON.stringify(state));
  return { file, ms, ...(mhtml ? { mhtml: await store(home, runId, `${stepId}.${phase}.mhtml.gz`, mhtml.data) } : {}) };
}
