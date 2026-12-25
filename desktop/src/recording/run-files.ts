import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gunzip, gunzipSync, gzip, gzipSync } from "node:zlib";
import { mergeHar, type HarLog, type StepNetworkRecord } from "./step-har";
import type { PageCapture, PageState, PageStateEntry } from "./step-page";

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

const WRITING_LIMIT_MS = 20_000;
const WRITING_LOOK_MS = 50;

export class RunFiles {
  private readonly dir: string;

  constructor(home: string, runId: string) {
    this.dir = path.join(home, "runs", runId);
  }

  get harPath(): string { return path.join(this.dir, "run.har"); }

  async contents(): Promise<{ harBytes?: number; steps: string[] }> {
    const har = await stat(this.harPath).catch(() => undefined);
    const names = await readdir(path.join(this.dir, "steps")).catch(() => [] as string[]);
    return {
      ...(har?.isFile() ? { harBytes: har.size } : {}),
      steps: names.flatMap((name) => /^([\w-]+)\.json\.gz$/.exec(name)?.[1] ?? []),
    };
  }

  async readStep(stepId: string): Promise<StepNetworkRecord> {
    const raw = gunzipSync(await readFile(this.stepFile(`${stepId}.json.gz`)));
    return JSON.parse(raw.toString("utf8")) as StepNetworkRecord;
  }

  async readPage(entry: PageStateEntry | undefined): Promise<PageState | undefined> {
    const page = entry && "file" in entry ? await this.unzipped(entry.file) : undefined;
    try { return page && JSON.parse(page.toString("utf8")) as PageState; }
    catch { return undefined; }
  }

  async readArchive(entry: PageStateEntry): Promise<Buffer | undefined> {
    return "mhtml" in entry && entry.mhtml ? this.unzipped(entry.mhtml) : undefined;
  }

  writing(stepId: string): () => void {
    const marker = this.stepFile(`${stepId}.writing`);
    mkdirSync(path.dirname(marker), { recursive: true });
    writeFileSync(marker, "");
    return () => rmSync(marker, { force: true });
  }

  async written(stepId: string): Promise<void> {
    const marker = this.stepFile(`${stepId}.writing`);
    for (;;) {
      const made = await stat(marker).then((file) => file.mtimeMs, () => undefined);
      if (made === undefined || Date.now() - made > WRITING_LIMIT_MS) return;
      await new Promise((resolve) => setTimeout(resolve, WRITING_LOOK_MS));
    }
  }

  async writeStep(record: StepNetworkRecord): Promise<void> {
    const dest = this.stepFile(`${record.id}.json.gz`);
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, gzipSync(JSON.stringify(record)));
  }

  async writePage(stepId: string, phase: "before" | "after", capture: PageCapture): Promise<PageStateEntry> {
    if ("error" in capture) return { error: capture.error, ms: capture.ms };
    const dest = this.stepFile(`${stepId}.${phase}.json.gz`);
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, await gzipAsync(JSON.stringify(capture.state)));
    const entry: PageStateEntry = { file: path.relative(this.dir, dest), ms: capture.ms };
    if (!capture.mhtml) return entry;
    if ("error" in capture.mhtml) return { ...entry, mhtmlError: capture.mhtml.error };
    const archive = this.stepFile(`${stepId}.${phase}.mhtml.gz`);
    await writeFile(archive, await gzipAsync(capture.mhtml.data));
    return { ...entry, mhtml: path.relative(this.dir, archive) };
  }

  async writeHar(parts: readonly HarLog[]): Promise<void> {
    if (!parts.length) return;
    await mkdir(this.dir, { recursive: true });
    await writeFile(this.harPath, JSON.stringify(mergeHar(parts)));
  }

  private stepFile(name: string): string {
    return path.join(this.dir, "steps", name);
  }

  private async unzipped(relative: string): Promise<Buffer | undefined> {
    const file = path.resolve(this.dir, relative);
    if (!file.startsWith(this.dir + path.sep)) return undefined;
    try { return await gunzipAsync(await readFile(file)); }
    catch { return undefined; }
  }
}
