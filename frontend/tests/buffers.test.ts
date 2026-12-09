import { describe, expect, it } from "vitest";
import { BufferCache, decodeBase64, ndarrayFromBytes } from "@/core/buffers";

describe("buffer cache", () => {
  it("decodes base64 lazily, once", () => {
    const data = Buffer.from(new Float32Array([1, 2, 3, 4]).buffer).toString("base64");
    const cache = new BufferCache({ a: { dtype: "float32", shape: [2, 2], data } });
    const a = cache.get("a");
    expect(a.data).toBeInstanceOf(Float32Array);
    expect(Array.from(a.data)).toEqual([1, 2, 3, 4]);
    expect(cache.get("a")).toBe(a);
    expect(() => cache.get("b")).toThrow(/unknown buffer/);
  });

  it("loads url buffers with fetch", async () => {
    const bytes = new Uint32Array([7, 8, 9]);
    const fetcher = (async (url: string) => {
      expect(url).toBe("http://localhost/talk_files/x.bin");
      return new Response(bytes.buffer);
    }) as unknown as typeof fetch;
    const cache = new BufferCache({ x: { dtype: "uint32", shape: [3], url: "talk_files/x.bin" } }, { baseUrl: "http://localhost/talk.html", fetch: fetcher });
    expect(() => cache.get("x")).toThrow(/await BufferCache.load/);
    await cache.load();
    expect(Array.from(cache.get("x").data)).toEqual([7, 8, 9]);
  });

  it("pushed buffers and size checks", () => {
    const cache = new BufferCache();
    cache.put("p", "uint8", [2, 3], new Uint8Array(6));
    expect(cache.has("p")).toBe(true);
    expect(() => cache.put("q", "uint8", [2, 3], new Uint8Array(5))).toThrow(/5 values/);
    expect(() => ndarrayFromBytes("float32", [3], new Uint8Array(8))).toThrow(/8 bytes/);
    expect(Array.from(decodeBase64("AQID"))).toEqual([1, 2, 3]);
  });

  it("copies unaligned bytes", () => {
    const raw = new Uint8Array(9);
    new Float32Array(raw.buffer.slice(0, 8)).forEach(() => undefined);
    const view = new Uint8Array(raw.buffer, 1, 8);
    const array = ndarrayFromBytes("float32", [2], view);
    expect(array.data.byteOffset % 4).toBe(0);
  });
});
