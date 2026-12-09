// Resolution of the four dynamic value forms (docs/contract.md section 2).

import type { Dynamic, Interp, Live, ParamRef, Ref, Track, TrackBody } from "@/contract/types";
import { COLOR_PATTERN } from "@/contract/spec";
import { arrayClass } from "@/contract/protocol";
import type { BufferCache, NDArray, TypedArray } from "./buffers";
import { sizeOf } from "./buffers";
import type { ParamValue } from "./store";

/** What resolution needs from the parameter store. */
export interface ResolveParams {
  get(name: string): ParamValue;
  coordinate(name: string, value?: ParamValue): number;
  getLive(id: string): unknown;
}

export interface ResolveContext {
  params: ResolveParams;
  buffers: BufferCache;
  /** Called once per problem (unbaked $live in a static page, missing interpolator, ...). */
  warn?: (message: string) => void;
}

const DYNAMIC_KEYS = ["$ref", "$param", "$track", "$live"] as const;

function onlyKey(value: unknown): string | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  return keys.length === 1 ? keys[0] : null;
}

export function isDynamic(value: unknown): value is Dynamic {
  const key = onlyKey(value);
  return key !== null && (DYNAMIC_KEYS as readonly string[]).includes(key);
}
export const isRef = (value: unknown): value is Ref => onlyKey(value) === "$ref";
export const isParamRef = (value: unknown): value is ParamRef => onlyKey(value) === "$param";
export const isTrack = (value: unknown): value is Track => onlyKey(value) === "$track";
export const isLive = (value: unknown): value is Live => onlyKey(value) === "$live";

export function isNDArray(value: unknown): value is NDArray {
  return value !== null && typeof value === "object" && ArrayBuffer.isView((value as NDArray).data) && Array.isArray((value as NDArray).shape);
}

// ----------------------------------------------------------------------------------------------
// interpolators
// ----------------------------------------------------------------------------------------------

/**
 * Interpolate samples i and i+1 of a buffer track: `values` holds S samples of `sampleSize`
 * numbers each; write the result for parameter u in (0, 1) into `out` (length sampleSize).
 */
export type ArrayInterpolator = (values: TypedArray, sampleSize: number, i: number, u: number, out: TypedArray) => void;

const interpolators = new Map<Interp, ArrayInterpolator>();

/**
 * THE HOOK FOR WP4: `registerInterpolator("screw", fn)` plugs screw interpolation of row-major
 * 4x4 poses ([S, 4, 4] or [S, N, 4, 4]). Until it is registered, "screw" falls back to "linear".
 */
export function registerInterpolator(interp: Interp, fn: ArrayInterpolator): void {
  interpolators.set(interp, fn);
}

export function getInterpolator(interp: Interp): ArrayInterpolator | undefined {
  return interpolators.get(interp);
}

/** Element-wise linear interpolation; integer dtypes are rounded. */
export const linearInterpolator: ArrayInterpolator = (values, size, i, u, out) => {
  const a = i * size;
  const b = a + size;
  const round = !(out instanceof Float32Array);
  for (let k = 0; k < size; k++) {
    const v = values[a + k] * (1 - u) + values[b + k] * u;
    out[k] = round ? Math.round(v) : v;
  }
};

// ----------------------------------------------------------------------------------------------
// literal interpolation
// ----------------------------------------------------------------------------------------------

function parseColor(color: string): number[] {
  const hex = color.slice(1);
  const out = [];
  for (let k = 0; k < hex.length; k += 2) out.push(parseInt(hex.slice(k, k + 2), 16));
  return out;
}

function formatColor(channels: number[]): string {
  return "#" + channels.map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, "0")).join("");
}

/** Interpolate two colours #rrggbb[aa] per channel in sRGB. */
export function lerpColor(a: string, b: string, u: number): string {
  const pa = parseColor(a);
  const pb = parseColor(b);
  if (pa.length !== pb.length) {
    while (pa.length < 4) pa.push(255);
    while (pb.length < 4) pb.push(255);
  }
  return formatColor(pa.map((c, k) => c * (1 - u) + pb[k] * u));
}

function isColor(value: unknown): value is string {
  return typeof value === "string" && COLOR_PATTERN.test(value);
}

/** Linear interpolation of literal values: numbers, equal-length number lists, colours; else step (a). */
export function lerpLiteral(a: unknown, b: unknown, u: number): unknown {
  if (typeof a === "number" && typeof b === "number") return a * (1 - u) + b * u;
  if (isColor(a) && isColor(b)) return lerpColor(a, b, u);
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x) => typeof x === "number") && b.every((x) => typeof x === "number")) {
    return a.map((x: number, k) => x * (1 - u) + (b[k] as number) * u);
  }
  return a;
}

// ----------------------------------------------------------------------------------------------
// tracks
// ----------------------------------------------------------------------------------------------

/** Position of x among the sample coordinates: [i, u] with u in [0, 1); clamped at both ends. */
export function locate(at: ArrayLike<number>, x: number): [number, number] {
  const last = at.length - 1;
  if (last <= 0 || x <= at[0]) return [0, 0];
  if (x >= at[last]) return [last, 0];
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (at[mid] <= x) lo = mid;
    else hi = mid;
  }
  return [lo, (x - at[lo]) / (at[lo + 1] - at[lo])];
}

/** One sample (a view, no copy) of a buffer whose leading axis is the sample axis. */
export function sampleView(values: NDArray, i: number): NDArray {
  const size = sizeOf(values.shape.slice(1));
  return { dtype: values.dtype, shape: values.shape.slice(1), data: values.data.subarray(i * size, (i + 1) * size) };
}

const warned = new Set<string>();
function warnOnce(ctx: ResolveContext, message: string) {
  if (warned.has(message)) return;
  warned.add(message);
  ctx.warn?.(message);
}

/**
 * Sample a track at coordinate x. Buffer values give an NDArray (a view for exact samples and
 * `step`, a new array otherwise); list values give the (deep-resolved) sample or its interpolation.
 */
export function sampleTrack(body: TrackBody, x: number, ctx: ResolveContext): unknown {
  const at = isRef(body.at) ? ctx.buffers.get(body.at.$ref).data : body.at;
  const [i, u] = locate(at, x);
  if (isRef(body.values)) {
    const values = ctx.buffers.get(body.values.$ref);
    if (u === 0 || body.interp === "step") return sampleView(values, i);
    const size = sizeOf(values.shape.slice(1));
    const out = new (arrayClass(values.dtype))(size);
    let fn = getInterpolator(body.interp);
    if (body.interp === "linear" || !fn) {
      if (body.interp !== "linear") warnOnce(ctx, `no "${body.interp}" interpolator registered; using linear`);
      fn = linearInterpolator;
    }
    fn(values.data, size, i, u, out);
    return { dtype: values.dtype, shape: values.shape.slice(1), data: out } satisfies NDArray;
  }
  const list = body.values as unknown[];
  if (u === 0 || body.interp === "step") return resolve(list[i], ctx);
  return lerpLiteral(resolve(list[i], ctx), resolve(list[i + 1], ctx), u);
}

// ----------------------------------------------------------------------------------------------
// resolve
// ----------------------------------------------------------------------------------------------

/**
 * Deep-resolve a value: `$ref` -> NDArray (one object per id), `$param` -> the value,
 * `$track` -> the sample at the param's coordinate, `$live` -> the latest pushed value (resolved)
 * or undefined. Literals are returned as they are (objects and arrays are copied only when
 * something inside them is dynamic).
 */
export function resolve(value: unknown, ctx: ResolveContext): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((item) => {
      const r = resolve(item, ctx);
      if (r !== item) changed = true;
      return r;
    });
    return changed ? out : value;
  }
  if (ArrayBuffer.isView(value) || isNDArray(value)) return value;
  const key = onlyKey(value);
  if (key === "$ref") return ctx.buffers.get((value as Ref).$ref);
  if (key === "$param") return ctx.params.get((value as ParamRef).$param);
  if (key === "$track") {
    const body = (value as Track).$track;
    return sampleTrack(body, ctx.params.coordinate(body.param), ctx);
  }
  if (key === "$live") {
    const live = ctx.params.getLive((value as Live).$live.id);
    if (live === undefined) return undefined;
    return resolve(live, ctx);
  }
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    const r = resolve(v, ctx);
    if (r !== v) changed = true;
    out[k] = r;
  }
  return changed ? out : value;
}

/** Every param name a value depends on ($param, $track params, $live params), without repeats. */
export function dependencies(value: unknown, out: Set<string> = new Set()): Set<string> {
  if (value === null || typeof value !== "object" || ArrayBuffer.isView(value)) return out;
  if (Array.isArray(value)) {
    value.forEach((v) => dependencies(v, out));
    return out;
  }
  const key = onlyKey(value);
  if (key === "$param") out.add((value as ParamRef).$param);
  else if (key === "$track") {
    const body = (value as Track).$track;
    out.add(body.param);
    dependencies(body.values, out);
  } else if (key === "$live") (value as Live).$live.params.forEach((p) => out.add(p));
  else if (key !== "$ref") Object.values(value).forEach((v) => dependencies(v, out));
  return out;
}
