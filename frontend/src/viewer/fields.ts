// Reading the dynamic fields of scene objects without losing buffer identity (contract sections 2, 3, 7).
//
// The viewer receives `objects` raw: a `$ref` stays the cached NDArray of its id (so a buffer is
// uploaded again only when its id changes) and a buffer `$track` is sampled straight into a
// persistent array (no allocation per frame; poses with the screw interpolator).

import { toRaw } from "vue";
import type { SceneObject } from "@/contract/types";
import type { BufferCache, NDArray, TypedArray } from "@/core/buffers";
import { isLive, isNDArray, isParamRef, isRef, isTrack, dependencies } from "@/core/resolve";
import type { ReportLevel } from "@/core/registry";
import type { ParamValue } from "@/core/store";
import { arrayClass } from "@/contract/protocol";
import { screwInterpolateMany } from "./screw";

/** What reading fields needs from the element context. */
export interface FieldEnv {
  params: {
    get(name: string): ParamValue;
    coordinate(name: string, value?: ParamValue): number;
    getLive(id: string): unknown;
  };
  buffers: BufferCache;
  resolve(value: unknown): unknown;
  report(level: ReportLevel, message: string): void;
}

/** Position of x among sample coordinates (contract section 2), written into `out` [i, u]. */
export function locateInto(at: ArrayLike<number>, x: number, out: [number, number]): [number, number] {
  const last = at.length - 1;
  if (last <= 0 || x <= at[0]) {
    out[0] = 0;
    out[1] = 0;
    return out;
  }
  if (x >= at[last]) {
    out[0] = last;
    out[1] = 0;
    return out;
  }
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (at[mid] <= x) lo = mid;
    else hi = mid;
  }
  out[0] = lo;
  out[1] = (x - at[lo]) / (at[lo + 1] - at[lo]);
  return out;
}

const _iu: [number, number] = [0, 0];

const NONE = 0;
const ARRAY = 1;
const LIST = 2;
const SAMPLE = 3;
const PAIR = 4;

/**
 * A typed-array field of a scene object, re-read when params or live values change. The value is
 * resolved deeply: a `$ref`, a buffer `$track` (sampled into one persistent array), a `$track` over
 * a list whose samples are `$ref`s (step: the sample's own array; linear/screw between two arrays of
 * the same size: into the persistent array), nested tracks (a step track over one param whose
 * samples are tracks over another), `$live` and `$param`. `read` reports a change only when the
 * resolved array is another array or the sampled numbers changed.
 */
export class BufferField {
  /** The current value (null when the field is null or unresolved). */
  array: NDArray | null = null;
  private out: TypedArray | null = null;
  private lastKind = NONE;
  private sourceKey: unknown = undefined;
  private sourceKeyB: unknown = undefined;
  private lastI = -1;
  private lastU = -1;
  // what resolve() found
  private kind = NONE;
  private pa: NDArray | null = null;
  private pb: NDArray | null = null;
  private pi = 0;
  private pu = 0;
  private pinterp = "step";
  private plist: unknown[] | null = null;

  /** Read `value` at the current params. Returns true when the data changed. */
  read(value: unknown, env: FieldEnv): boolean {
    this.resolveDeep(value, env, 0);
    const kind = this.kind;
    if (kind === NONE) {
      const changed = this.lastKind !== NONE;
      this.array = null;
      this.lastKind = NONE;
      this.sourceKey = undefined;
      return changed;
    }
    if (kind === ARRAY) {
      if (this.lastKind === ARRAY && this.sourceKey === this.pa) return false;
      this.array = this.pa;
      this.lastKind = ARRAY;
      this.sourceKey = this.pa;
      return true;
    }
    if (kind === LIST) return this.fromList(this.plist!);
    const src = this.pa!;
    if (kind === SAMPLE) {
      if (this.lastKind === SAMPLE && this.sourceKey === src && this.lastI === this.pi && this.lastU === this.pu) return false;
      const size = src.data.length / Math.max(1, src.shape[0]);
      const out = this.output(src, 1, size);
      sampleBufferInto(src.data, size, this.pi, this.pu, this.pinterp, out);
      this.sourceKeyB = undefined;
    } else {
      const b = this.pb!;
      if (this.lastKind === PAIR && this.sourceKey === src && this.sourceKeyB === b && this.lastU === this.pu) return false;
      const size = src.data.length;
      const out = this.output(src, 0, size);
      interpolatePair(src.data, b.data, size, this.pu, this.pinterp, out);
      this.sourceKeyB = b;
    }
    this.lastKind = kind;
    this.sourceKey = src;
    this.lastI = this.pi;
    this.lastU = this.pu;
    return true;
  }

  /** The persistent output array of shape src.shape[skip:], (re)allocated only when dtype or size change. */
  private output(src: NDArray, skip: number, size: number): TypedArray {
    const cls = arrayClass(src.dtype);
    if (!this.out || this.out.length !== size || this.out.constructor !== cls) this.out = new cls(size);
    const a = this.array;
    let same = !!a && a.data === this.out && a.shape.length === src.shape.length - skip;
    for (let k = 0; same && k < a!.shape.length; k++) same = a!.shape[k] === src.shape[k + skip];
    if (!same) this.array = { dtype: src.dtype, shape: src.shape.slice(skip), data: this.out };
    return this.out;
  }

  private resolveDeep(value: unknown, env: FieldEnv, depth: number): void {
    if (value === null || value === undefined) {
      this.kind = NONE;
      return;
    }
    if (isRef(value)) {
      this.kind = ARRAY;
      this.pa = env.buffers.get(value.$ref);
      return;
    }
    if (isTrack(value) && depth < 8) {
      const body = value.$track;
      const at = isRef(body.at) ? env.buffers.get(body.at.$ref).data : body.at;
      const [i, u] = locateInto(at, env.params.coordinate(body.param), _iu);
      if (isRef(body.values)) {
        this.kind = SAMPLE;
        this.pa = env.buffers.get(body.values.$ref);
        this.pi = i;
        // a step track shows sample i whatever u is: compare the index only (no rebuild per tick)
        this.pu = body.interp === "step" ? 0 : u;
        this.pinterp = body.interp;
        return;
      }
      const list = body.values as unknown[];
      if (u === 0 || body.interp === "step") {
        this.resolveDeep(list[i], env, depth + 1);
        return;
      }
      const a = env.resolve(list[i]);
      const b = env.resolve(list[i + 1]);
      if (isNDArray(a) && isNDArray(b)) {
        if (a.data.length === b.data.length && a.dtype === b.dtype) {
          this.kind = PAIR;
          this.pa = a;
          this.pb = b;
          this.pu = u;
          this.pinterp = body.interp;
        } else {
          this.kind = ARRAY;
          this.pa = a;
        }
        return;
      }
    }
    const resolved = toRaw(env.resolve(value));
    if (isNDArray(resolved)) {
      this.kind = ARRAY;
      this.pa = resolved;
    } else if (Array.isArray(resolved)) {
      this.kind = LIST;
      this.plist = resolved;
    } else {
      if (resolved !== undefined && resolved !== null) env.report("warn", `expected an array; got ${typeof resolved}`);
      this.kind = NONE;
    }
  }

  private fromList(list: unknown[]): boolean {
    const flat = (list as unknown[]).flat(3) as number[];
    const inner = Array.isArray(list[0]) ? (list[0] as unknown[]).length : 0;
    const shape = inner ? [list.length, inner] : [list.length];
    const prev = this.array;
    if (this.lastKind === LIST && prev && prev.data.length === flat.length && flat.every((v, k) => prev.data[k] === Math.fround(v))) return false;
    this.array = { dtype: "float32", shape, data: Float32Array.from(flat) };
    this.lastKind = LIST;
    this.sourceKey = this.array;
    return true;
  }
}

/** Interpolate two arrays of `size` numbers (screw for float32 pose blocks, else element-wise). */
export function interpolatePair(a: TypedArray, b: TypedArray, size: number, u: number, interp: string, out: TypedArray): void {
  if (interp === "screw" && size % 16 === 0 && out instanceof Float32Array) {
    screwInterpolateMany(a, 0, b, 0, size / 16, u, out, 0);
    return;
  }
  const round = !(out instanceof Float32Array);
  for (let k = 0; k < size; k++) {
    const v = a[k] * (1 - u) + b[k] * u;
    out[k] = round ? Math.round(v) : v;
  }
}

/** Write sample i (u = 0 or step), or the interpolation of samples i and i+1, into out. */
export function sampleBufferInto(data: TypedArray, size: number, i: number, u: number, interp: string, out: TypedArray): void {
  const a = i * size;
  if (u === 0 || interp === "step") {
    for (let k = 0; k < size; k++) out[k] = data[a + k];
    return;
  }
  if (interp === "screw" && size % 16 === 0 && data instanceof Float32Array) {
    screwInterpolateMany(data, a, data, a + size, size / 16, u, out, 0);
    return;
  }
  const b = a + size;
  const round = !(out instanceof Float32Array);
  for (let k = 0; k < size; k++) {
    const v = data[a + k] * (1 - u) + data[b + k] * u;
    out[k] = round ? Math.round(v) : v;
  }
}

// ----------------------------------------------------------------------------------------------
// objects lists
// ----------------------------------------------------------------------------------------------

/** Every `$live` id inside a value. */
export function liveIds(value: unknown, out: Set<string> = new Set()): Set<string> {
  if (value === null || typeof value !== "object" || ArrayBuffer.isView(value)) return out;
  if (Array.isArray(value)) {
    for (const v of value) liveIds(v, out);
    return out;
  }
  if (isLive(value)) out.add(value.$live.id);
  else if (isRef(value)) return out;
  else for (const v of Object.values(value)) liveIds(v, out);
  return out;
}

/** Params a value depends on (core's rule: $param, $track params, $live params). */
export function paramDependencies(value: unknown): Set<string> {
  return dependencies(value);
}

export interface ExpandResult {
  objects: SceneObject[];
  /** Params the list itself depends on (top-level $track / $param / $live items). */
  params: Set<string>;
  /** Live ids the list itself depends on. */
  live: Set<string>;
}

function isSceneObject(value: unknown): value is SceneObject {
  return value !== null && typeof value === "object" && !Array.isArray(value) && typeof (value as { kind?: unknown }).kind === "string";
}

/**
 * Flatten the `objects` prop: literal scene objects stay as they are; a dynamic item resolves to a
 * list of scene objects (a `$track` picks the sample at the param, `$live` the latest value).
 * Buffer refs inside are left unresolved.
 */
export function expandObjects(items: unknown, env: FieldEnv, out: ExpandResult = { objects: [], params: new Set(), live: new Set() }): ExpandResult {
  if (items === undefined || items === null) return out;
  if (Array.isArray(items)) {
    for (const item of items) expandObjects(item, env, out);
    return out;
  }
  if (isSceneObject(items)) {
    out.objects.push(items);
    return out;
  }
  if (isTrack(items)) {
    const body = items.$track;
    out.params.add(body.param);
    if (!Array.isArray(body.values)) {
      env.report("warn", "an objects $track must hold lists of scene objects");
      return out;
    }
    const at = isRef(body.at) ? env.buffers.get(body.at.$ref).data : body.at;
    const [i] = locateInto(at, env.params.coordinate(body.param), _iu);
    return expandObjects(body.values[i], env, out);
  }
  if (isLive(items)) {
    out.live.add(items.$live.id);
    for (const p of items.$live.params) out.params.add(p);
    return expandObjects(toRaw(env.params.getLive(items.$live.id)), env, out);
  }
  if (isParamRef(items)) {
    out.params.add(items.$param);
    return expandObjects(env.params.get(items.$param), env, out);
  }
  env.report("warn", `objects: ignored an item that is not a scene object (${JSON.stringify(items).slice(0, 60)})`);
  return out;
}

/** Same dynamic value for the purpose of re-reading (same buffer ids, same track). */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (isRef(a) && isRef(b)) return a.$ref === b.$ref;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, k) => sameValue(x, b[k]));
  if (Array.isArray(a) || Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}
