import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { FrameDecoder, MAX_FROM_CHROME_BYTES, encodeFrame } from "../../src/extension/frames";

function header(length: number): Buffer {
  const out = Buffer.alloc(4);
  out.writeUInt32LE(length, 0);
  return out;
}

function chunksOf(bytes: Buffer, size: number): Buffer[] {
  const out: Buffer[] = [];
  for (let at = 0; at < bytes.length; at += size) out.push(bytes.subarray(at, at + size));
  return out;
}

function countBytesMoved(t: TestContext): () => number {
  let moved = 0;
  const concat = Buffer.concat;
  const buffer = Buffer.prototype as Buffer;
  const copy = buffer.copy;
  const typedArray = Object.getPrototypeOf(Uint8Array.prototype) as Uint8Array;
  const set = typedArray.set;
  t.mock.method(Buffer, "concat", (list: readonly Uint8Array[], length?: number) => {
    const out = concat(list, length);
    moved += out.length;
    return out;
  });
  t.mock.method(buffer, "copy", function (this: Buffer, ...args: Parameters<Buffer["copy"]>) {
    const count = copy.apply(this, args);
    moved += count;
    return count;
  });
  t.mock.method(typedArray, "set", function (this: Uint8Array, source: ArrayLike<number>, offset?: number) {
    set.call(this, source, offset);
    moved += source.length;
  });
  return () => moved;
}

test("a frame decodes whichever byte each chunk ends on, a header byte included", () => {
  const messages = [{ id: 1, text: "héllo" }, { id: 2, list: [1, 2, 3] }];
  const bytes = Buffer.concat(messages.map((message) => encodeFrame(message)));
  for (const size of [1, 2, 3, 5, 7]) {
    const decoder = new FrameDecoder();
    assert.deepEqual(chunksOf(bytes, size).flatMap((chunk) => decoder.push(chunk)), messages, `${size} byte chunks`);
  }
});

test("a header alone gives no message until its body arrives", () => {
  const decoder = new FrameDecoder();
  const frame = encodeFrame({ id: 1 });
  assert.deepEqual(decoder.push(frame.subarray(0, 3)), []);
  assert.deepEqual(decoder.push(frame.subarray(3, 4)), []);
  assert.deepEqual(decoder.push(frame.subarray(4, frame.length - 1)), []);
  assert.deepEqual(decoder.push(frame.subarray(frame.length - 1)), [{ id: 1 }]);
});

test("several frames in one chunk come out in order", () => {
  const messages = [{ id: 1 }, "two", 3, null, { id: 5 }];
  const decoder = new FrameDecoder();
  assert.deepEqual(decoder.push(Buffer.concat(messages.map((message) => encodeFrame(message)))), messages);
  assert.deepEqual(decoder.push(Buffer.alloc(0)), []);
});

test("bytes after a frame's end in the same chunk start the next frame", () => {
  const first = encodeFrame({ id: 1 });
  const second = encodeFrame({ id: 2, text: "next" });
  for (const split of [1, 4, 5, second.length - 1]) {
    const decoder = new FrameDecoder();
    assert.deepEqual(decoder.push(Buffer.concat([first, second.subarray(0, split)])), [{ id: 1 }], `${split} bytes of the next frame`);
    assert.deepEqual(decoder.push(second.subarray(split)), [{ id: 2, text: "next" }], `${split} bytes of the next frame`);
  }
});

test("an empty body throws the JSON error, whether it ends a chunk or not", () => {
  assert.throws(() => new FrameDecoder().push(header(0)), SyntaxError);
  assert.throws(() => new FrameDecoder().push(Buffer.concat([encodeFrame({ id: 1 }), header(0), encodeFrame({ id: 2 })])), SyntaxError);
  const split = new FrameDecoder();
  assert.deepEqual(split.push(header(0).subarray(0, 2)), []);
  assert.throws(() => split.push(header(0).subarray(2)), SyntaxError);
});

test("a body at the limit decodes and one byte more throws", () => {
  const body = JSON.stringify("x".repeat(14));
  assert.equal(body.length, 16);
  assert.deepEqual(new FrameDecoder(16).push(Buffer.concat([header(16), Buffer.from(body)])), ["x".repeat(14)]);
  assert.throws(() => new FrameDecoder(15).push(Buffer.concat([header(16), Buffer.from(body)])), { message: "native message exceeds 15 bytes" });
  const split = new FrameDecoder(15);
  assert.deepEqual(split.push(header(16).subarray(0, 3)), []);
  assert.throws(() => split.push(header(16).subarray(3)), { message: "native message exceeds 15 bytes" });
});

test("a length over the limit throws on its header, before the decoder holds memory for it", () => {
  const decoder = new FrameDecoder(MAX_FROM_CHROME_BYTES);
  const before = process.memoryUsage().arrayBuffers;
  assert.throws(() => decoder.push(header(MAX_FROM_CHROME_BYTES + 1)), { message: `native message exceeds ${MAX_FROM_CHROME_BYTES} bytes` });
  assert.throws(() => new FrameDecoder(MAX_FROM_CHROME_BYTES).push(header(0xffffffff)), { message: `native message exceeds ${MAX_FROM_CHROME_BYTES} bytes` });
  const grew = process.memoryUsage().arrayBuffers - before;
  assert.ok(grew < 1024 * 1024, `the refused headers left ${grew} bytes of buffers`);
});

test("a frame that arrives in many chunks is copied once", (t) => {
  const data = "x".repeat(1024 * 1024);
  const frame = encodeFrame({ type: "result", data }, MAX_FROM_CHROME_BYTES);
  const chunks = chunksOf(frame, 1024);
  const decoder = new FrameDecoder(MAX_FROM_CHROME_BYTES);
  const moved = countBytesMoved(t);
  const out = chunks.flatMap((chunk) => decoder.push(chunk));
  const total = moved();
  t.mock.restoreAll();
  assert.deepEqual(out, [{ type: "result", data }]);
  assert.ok(total <= frame.length, `${total} bytes moved to decode a ${frame.length} byte frame in ${chunks.length} chunks`);
});
