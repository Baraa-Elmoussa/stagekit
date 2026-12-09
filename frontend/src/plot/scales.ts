// Axis ranges (contract section 9: data extent padded by 5 %, or the given range) and the
// data -> pixel projection used for paths, the cursor and anchors.

import type { Extent } from "./data";

export type ScaleType = "linear" | "log";
export type Range = [number, number];

export const RANGE_PADDING = 0.05;

/** Padded extent: linear pads by 5 % of the span, log by 5 % of the span in decades. */
export function autoRange(extent: Extent, type: ScaleType, padding = RANGE_PADDING): Range {
  if (type === "log") {
    let lo = extent.minPos;
    let hi = extent.maxPos;
    if (!(lo <= hi) || !Number.isFinite(lo) || !Number.isFinite(hi)) return [1, 10];
    let decades = Math.log10(hi / lo) * padding;
    if (decades === 0) decades = padding;
    lo /= 10 ** decades;
    hi *= 10 ** decades;
    return [lo, hi];
  }
  const { min, max } = extent;
  if (!(min <= max) || !Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
  const span = max - min;
  const pad = span > 0 ? span * padding : (Math.abs(min) || 1) * padding;
  return [min - pad, max + pad];
}

/** The given range when valid for the scale, otherwise the automatic one. */
export function axisRange(given: unknown, extent: Extent, type: ScaleType, warn?: (message: string) => void): Range {
  if (Array.isArray(given) && given.length === 2) {
    const [a, b] = given as number[];
    const valid = Number.isFinite(a) && Number.isFinite(b) && a !== b && (type === "linear" || (a > 0 && b > 0));
    if (valid) return [a, b];
    warn?.(`range ${JSON.stringify(given)} is not valid for a ${type} axis; using the data extent`);
  }
  return autoRange(extent, type);
}

/** Affine map from data (log10 of data for log axes) to px: `px = a * t(v) + b`. */
export interface Projector {
  log: boolean;
  a: number;
  b: number;
}

export function projector(domain: Range, range: Range, log: boolean): Projector {
  const d0 = log ? Math.log10(domain[0]) : domain[0];
  const d1 = log ? Math.log10(domain[1]) : domain[1];
  const a = d1 === d0 ? 0 : (range[1] - range[0]) / (d1 - d0);
  return { log, a, b: range[0] - a * d0 };
}

/** Data -> px; NaN for non-positive values on a log axis. */
export function project(p: Projector, v: number): number {
  if (p.log) return v > 0 ? p.a * Math.log10(v) + p.b : NaN;
  return p.a * v + p.b;
}

/** px -> data. */
export function invert(p: Projector, px: number): number {
  const t = p.a === 0 ? 0 : (px - p.b) / p.a;
  return p.log ? 10 ** t : t;
}

/**
 * Project n values into `out` (grown when too short; the returned array is the one written).
 * Non-finite results stay NaN so paths break there.
 */
export function projectInto(p: Projector, values: ArrayLike<number>, n: number, out: Float64Array): Float64Array {
  const target = out.length >= n ? out : new Float64Array(Math.max(n, out.length * 2));
  const { a, b } = p;
  if (p.log) {
    for (let i = 0; i < n; i++) {
      const v = values[i];
      target[i] = v > 0 ? a * Math.log10(v) + b : NaN;
    }
  } else {
    for (let i = 0; i < n; i++) target[i] = a * values[i] + b;
  }
  return target;
}
