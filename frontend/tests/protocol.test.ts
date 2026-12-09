import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decodeFrame, decodeText, encodeFrame, encodeParams, HEADER_ALIGN } from "@/contract/protocol";
import { FIXTURES } from "./helpers";

describe("update frames", () => {
  it("decode the Python fixture exactly", () => {
    const bytes = readFileSync(`${FIXTURES}frames/update.bin`);
    const expected = JSON.parse(readFileSync(`${FIXTURES}frames/update.json`, "utf8"));
    const frame = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const { header, buffers } = decodeFrame(frame);
    expect(header.seq).toBe(expected.seq);
    expect(header.values).toEqual(expected.values);
    expect(Object.keys(buffers).sort()).toEqual(Object.keys(expected.buffers).sort());
    for (const [id, entry] of Object.entries<{ dtype: string; shape: number[]; values: number[] }>(expected.buffers)) {
      expect(buffers[id].dtype).toBe(entry.dtype);
      expect(buffers[id].shape).toEqual(entry.shape);
      expect(Array.from(buffers[id].data)).toEqual(entry.values.map((v) => (entry.dtype === "float32" ? Math.fround(v) : v)));
      expect(buffers[id].data.byteOffset % HEADER_ALIGN).toBe(0);
    }
  });

  it("round trip and align", () => {
    const arrays = {
      a: { dtype: "uint8" as const, shape: [5], data: new Uint8Array([1, 2, 3, 4, 5]) },
      b: { dtype: "float32" as const, shape: [2, 3], data: new Float32Array([0, 1, 2, 3, 4, 5]) },
    };
    const frame = encodeFrame(3, { "live-1": [{ $ref: "a" }, { $ref: "b" }] }, arrays);
    const n = new DataView(frame).getUint32(0, true);
    expect((4 + n) % HEADER_ALIGN).toBe(0);
    const { header, buffers } = decodeFrame(frame);
    expect(header.seq).toBe(3);
    expect(Array.from(buffers.a.data)).toEqual([1, 2, 3, 4, 5]);
    expect(Array.from(buffers.b.data)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(header.buffers.b.offset % HEADER_ALIGN).toBe(0);
  });

  it("text messages", () => {
    expect(JSON.parse(encodeParams(0, { rise: 1.5 }))).toEqual({ type: "params", seq: 0, values: { rise: 1.5 } });
    expect(decodeText('{"type":"reload"}')).toEqual({ type: "reload" });
    expect(decodeText('{"type":"error","seq":2,"message":"boom"}')).toEqual({ type: "error", seq: 2, message: "boom" });
    expect(() => decodeText('{"type":"hello"}')).toThrow(/unknown message type/);
    expect(() => decodeFrame(new ArrayBuffer(2))).toThrow(/shorter/);
  });
});
