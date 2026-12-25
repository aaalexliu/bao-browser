import { mkdir, open, readdir, readFile, rename, rm, writeFile, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { pipeline, type Readable } from "node:stream";
import { promisify } from "node:util";
import { constants, createZstdDecompress, gunzip, gunzipSync, gzip, gzipSync, zstdCompress } from "node:zlib";
import { mergeHar, type HarLog, type StepNetworkRecord } from "./step-har";
import type { PageCapture, PageState, PageStateEntry } from "./step-page";

const zstdAsync = promisify(zstdCompress);
const ZSTD_MAGIC = 0xfd2fb528;
const ZSTD_HEADER_MOST = 18;
const ZSTD_DICTIONARY_ID_BYTES = [0, 1, 2, 4];

async function zstdContentBytes(file: FileHandle): Promise<number | undefined> {
  const head = Buffer.alloc(ZSTD_HEADER_MOST);
  await file.read(head, 0, head.length, 0);
  if (head.readUInt32LE(0) !== ZSTD_MAGIC) return undefined;
  const descriptor = head[4]!;
  const singleSegment = (descriptor & 0x20) !== 0;
  const sizeAt = 5 + (singleSegment ? 0 : 1) + ZSTD_DICTIONARY_ID_BYTES[descriptor & 3]!;
  switch (descriptor >> 6) {
    case 0: return singleSegment ? head[sizeAt] : undefined;
    case 1: return head.readUInt16LE(sizeAt) + 256;
    case 2: return head.readUInt32LE(sizeAt);
    default: return Number(head.readBigUInt64LE(sizeAt));
  }
}

async function fileBytes(file: FileHandle): Promise<number | undefined> {
  const info = await file.stat();
  return info.isFile() ? info.size : undefined;
}

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

export class RunFiles {
  private readonly dir: string;

  constructor(home: string, runId: string) {
    this.dir = path.join(home, "runs", runId);
  }

  async contents(): Promise<{ harBytes?: number; steps: string[] }> {
    const har = await this.storedHar();
    await har?.file.close();
    const names = await readdir(path.join(this.dir, "steps")).catch(() => [] as string[]);
    return {
      ...(har ? { harBytes: har.bytes } : {}),
      steps: names.flatMap((name) => /^([\w-]+)\.json\.gz$/.exec(name)?.[1] ?? []),
    };
  }

  async openHar(): Promise<{ bytes: number; body: Readable } | undefined> {
    const har = await this.storedHar();
    if (!har) return undefined;
    const stored = har.file.createReadStream({ start: 0 });
    return { bytes: har.bytes, body: har.zstd ? pipeline(stored, createZstdDecompress(), () => undefined) : stored };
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
    const har = Buffer.from(JSON.stringify(mergeHar(parts)));
    const dest = path.join(this.dir, "run.har.zst");
    const part = `${dest}.part`;
    try {
      await writeFile(part, await zstdAsync(har, { pledgedSrcSize: har.length, params: { [constants.ZSTD_c_compressionLevel]: 1 } }));
      await rename(part, dest);
    } catch (error) {
      await rm(part, { force: true });
      throw error;
    }
  }

  private async storedHar(): Promise<{ file: FileHandle; bytes: number; zstd: boolean } | undefined> {
    for (const zstd of [true, false]) {
      const file = await open(path.join(this.dir, zstd ? "run.har.zst" : "run.har")).catch(() => undefined);
      if (!file) continue;
      const bytes = await (zstd ? zstdContentBytes(file) : fileBytes(file)).catch(() => undefined);
      if (bytes !== undefined) return { file, bytes, zstd };
      await file.close();
    }
    return undefined;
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
