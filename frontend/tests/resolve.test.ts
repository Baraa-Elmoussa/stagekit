import { afterEach, describe, expect, it } from "vitest";
import type { Param } from "@/contract/types";
import { BufferCache } from "@/core/buffers";
import { dependencies, getInterpolator, lerpColor, lerpLiteral, locate, registerInterpolator, resolve, type ArrayInterpolator, type ResolveContext } from "@/core/resolve";
import { makeStore } from "./helpers";

function b64(array: ArrayBufferView): string {
  return Buffer.from(array.buffer, array.byteOffset, array.byteLength).toString("base64");
}

const params: Record<string, Param> = {
  t: { kind: "time", label: "t", value: 0, frames: 3, fps: 1, loop: false },
  s: { kind: "slider", label: "s", value: 0, min: 0, max: 10, step: 1 },
  m: { kind: "select", label: "m", value: "a", options: ["a", "b"] },
  f: { kind: "toggle", label: "f", value: false },
};

function context(): ResolveContext & { store: ReturnType<typeof makeStore> } {
  const store = makeStore(params);
  const values = new Float32Array([0, 0, 10, 20, 20, 40]); // [3, 2]
  const ints = new Uint8Array([0, 10, 100, 200]); // [2, 2]
  const buffers = new BufferCache({
    v: { dtype: "float32", shape: [3, 2], data: b64(values) },
    i: { dtype: "uint8", shape: [2, 2], data: b64(ints) },
  });
  return { params: store, buffers, store };
}

describe("locate", () => {
  it("clamps and finds the interval", () => {
    expect(locate([0, 1, 2], -1)).toEqual([0, 0]);
    expect(locate([0, 1, 2], 5)).toEqual([2, 0]);
    expect(locate([0, 1, 2], 1.25)).toEqual([1, 0.25]);
    expect(locate([0, 10], 10)).toEqual([1, 0]);
    expect(locate([3], 7)).toEqual([0, 0]);
  });
});

describe("resolve", () => {
  afterEach(() => registerInterpolator("screw", undefined as unknown as ArrayInterpolator));

  it("$ref gives one NDArray per id", () => {
    const ctx = context();
    const a = resolve({ $ref: "v" }, ctx) as { shape: number[] };
    expect(a.shape).toEqual([3, 2]);
    expect(resolve({ $ref: "v" }, ctx)).toBe(a);
  });

  it("$param and coordinates of every kind", () => {
    const ctx = context();
    ctx.store.set("s", 4);
    expect(resolve({ $param: "s" }, ctx)).toBe(4);
    ctx.store.set("m", "b");
    expect(resolve({ $track: { param: "m", at: [0, 1], values: ["A", "B"], interp: "step" } }, ctx)).toBe("B");
    ctx.store.set("f", true);
    expect(resolve({ $track: { param: "f", at: [0, 1], values: [1, 3], interp: "linear" } }, ctx)).toBe(3);
  });

  it("buffer tracks: views at samples, interpolation between", () => {
    const ctx = context();
    const track = { $track: { param: "t", at: [0, 1, 2], values: { $ref: "v" }, interp: "linear" as const } };
    ctx.store.set("t", 1);
    const exact = resolve(track, ctx) as { data: Float32Array; shape: number[] };
    expect(Array.from(exact.data)).toEqual([10, 20]);
    expect(exact.shape).toEqual([2]);
    ctx.store.set("t", 1.5);
    expect(Array.from((resolve(track, ctx) as { data: Float32Array }).data)).toEqual([15, 30]);
    const step = { $track: { ...track.$track, interp: "step" as const } };
    expect(Array.from((resolve(step, ctx) as { data: Float32Array }).data)).toEqual([10, 20]);
    ctx.store.set("t", 0.5);
    const ints = { $track: { param: "t", at: [0, 2], values: { $ref: "i" }, interp: "linear" as const } };
    const rounded = resolve(ints, ctx) as { data: Uint8Array };
    expect(rounded.data).toBeInstanceOf(Uint8Array);
    expect(Array.from(rounded.data)).toEqual([25, 58]);
  });

  it("screw falls back to linear, then uses the registered interpolator", () => {
    const warnings: string[] = [];
    const ctx = { ...context(), warn: (m: string) => warnings.push(m) };
    const track = { $track: { param: "t", at: [0, 1, 2], values: { $ref: "v" }, interp: "screw" as const } };
    ctx.store.set("t", 0.5);
    expect(Array.from((resolve(track, ctx) as { data: Float32Array }).data)).toEqual([5, 10]);
    registerInterpolator("screw", (values, size, i, u, out) => out.fill(i + u));
    expect(getInterpolator("screw")).toBeDefined();
    expect(Array.from((resolve(track, ctx) as { data: Float32Array }).data)).toEqual([0.5, 0.5]);
  });

  it("literal tracks: numbers, number lists, colours, others step", () => {
    const ctx = context();
    ctx.store.set("s", 2.5);
    const at = [0, 10];
    expect(resolve({ $track: { param: "s", at, values: [0, 100], interp: "linear" } }, ctx)).toBe(25);
    expect(resolve({ $track: { param: "s", at, values: [[0, 0], [10, 20]], interp: "linear" } }, ctx)).toEqual([2.5, 5]);
    expect(resolve({ $track: { param: "s", at, values: ["#000000", "#ffffff"], interp: "linear" } }, ctx)).toBe("#404040");
    expect(lerpLiteral({ a: 1 }, { a: 2 }, 0.5)).toEqual({ a: 1 });
    expect(lerpColor("#00000000", "#ffffffff", 1)).toBe("#ffffffff");
  });

  it("$live gives undefined until pushed, then the resolved value", () => {
    const ctx = context();
    const live = { $live: { id: "c1", params: ["s"] } };
    expect(resolve(live, ctx)).toBeUndefined();
    ctx.store.setLive("c1", { positions: { $ref: "v" } });
    expect((resolve(live, ctx) as { positions: { shape: number[] } }).positions.shape).toEqual([3, 2]);
  });

  it("deep resolution keeps literal identity", () => {
    const ctx = context();
    const literal = { a: [1, 2, { b: "c" }] };
    expect(resolve(literal, ctx)).toBe(literal);
    const mixed = { a: [1, { $param: "s" }] };
    expect(resolve(mixed, ctx)).toEqual({ a: [1, 0] });
    expect([...dependencies({ x: { $param: "s" }, y: [{ $live: { id: "c", params: ["t"] } }] })].sort()).toEqual(["s", "t"]);
  });
});
