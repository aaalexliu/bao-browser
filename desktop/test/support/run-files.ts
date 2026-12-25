import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { gzipSync, zstdDecompressSync } from "node:zlib";
import { RunFiles } from "../../src/recording/run-files";
import type { StepNetworkRecord } from "../../src/recording/step-har";
import type { PageState, PageStateEntry } from "../../src/recording/step-page";

export const rawHarPath = (home: string, runId: string): string => path.join(home, "runs", runId, "run.har");

export async function runFolderBytes(home: string, runId: string): Promise<number> {
  const folder = path.join(home, "runs", runId);
  const sizes = await Promise.all((await readdir(folder)).map(async (name) => (await stat(path.join(folder, name))).size));
  return sizes.reduce((sum, size) => sum + size, 0);
}

export async function readRunHar(home: string, runId: string): Promise<Buffer | undefined> {
  const stored = await readFile(`${rawHarPath(home, runId)}.zst`).catch(() => undefined);
  return stored ? zstdDecompressSync(stored) : readFile(rawHarPath(home, runId)).catch(() => undefined);
}

export const readStepRecord = (home: string, runId: string, stepId: string): Promise<StepNetworkRecord> => new RunFiles(home, runId).readStep(stepId);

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
