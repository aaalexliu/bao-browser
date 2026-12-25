const MAX_TO_CHROME_BYTES = 1024 * 1024;

export const MAX_FROM_CHROME_BYTES = 64 * 1024 * 1024;

export function encodeFrame(value: unknown, max = MAX_TO_CHROME_BYTES): Buffer {
  const body = Buffer.from(JSON.stringify(value), "utf8");
  if (body.length > max) throw new Error(`native message exceeds ${max} bytes`);
  const out = Buffer.alloc(4 + body.length);
  out.writeUInt32LE(body.length, 0);
  body.copy(out, 4);
  return out;
}

export class FrameDecoder {
  private readonly header = Buffer.alloc(4);
  private headerFilled = 0;
  private body: Buffer | null = null;
  private bodyFilled = 0;

  constructor(private readonly max = MAX_TO_CHROME_BYTES) {}

  push(chunk: Buffer): unknown[] {
    const out: unknown[] = [];
    let at = 0;
    for (;;) {
      if (!this.body) {
        const taken = chunk.copy(this.header, this.headerFilled, at);
        at += taken;
        this.headerFilled += taken;
        if (this.headerFilled < 4) return out;
        const len = this.header.readUInt32LE(0);
        if (len > this.max) throw new Error(`native message exceeds ${this.max} bytes`);
        this.body = Buffer.allocUnsafe(len);
        this.bodyFilled = 0;
        this.headerFilled = 0;
      }
      const taken = chunk.copy(this.body, this.bodyFilled, at);
      at += taken;
      this.bodyFilled += taken;
      if (this.bodyFilled < this.body.length) return out;
      const text = this.body.toString("utf8");
      this.body = null;
      out.push(JSON.parse(text));
    }
  }
}
