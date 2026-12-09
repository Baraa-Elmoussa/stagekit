// The plot cursor (contract section 9): where it is drawn, where its dot sits, which param value a
// drag or a key press sets, and the mapping of pointer coordinates into the SVG.

import type { Cursor, Param } from "@/contract/types";
import type { ParamValue } from "@/core/store";
import { isRef, isTrack, locate } from "@/core/resolve";
import type { NDArray } from "@/core/buffers";
import type { Numbers } from "./data";

/** A cursor read from the `cursor` prop. */
export interface CursorModel {
  param: string;
  /** The `cursor.x` track: S coordinates and S x values; null = x is the param value. */
  track: { param: string; at: Numbers; values: Numbers; step: boolean } | null;
  series: string | null;
}

/** Read the cursor prop; null when absent or unusable (with a warning). */
export function readCursor(cursor: Cursor | null | undefined, buffer: (id: string) => NDArray, warn: (message: string) => void): CursorModel | null {
  if (!cursor || typeof cursor.param !== "string") return null;
  let track: CursorModel["track"] = null;
  if (cursor.x !== null && cursor.x !== undefined) {
    if (!isTrack(cursor.x)) {
      warn("cursor.x must be a track over the cursor param; using the param value");
    } else {
      const body = cursor.x.$track;
      const numbers = (v: unknown): Numbers | null =>
        isRef(v) ? buffer(v.$ref).data : Array.isArray(v) && v.every((n) => typeof n === "number") ? (v as number[]) : null;
      const at = numbers(body.at);
      const values = numbers(body.values);
      if (!at || !values || at.length !== values.length) warn("cursor.x needs S coordinates and S numbers; using the param value");
      else track = { param: body.param, at, values, step: body.interp === "step" };
    }
  }
  return { param: cursor.param, track, series: typeof cursor.series === "string" ? cursor.series : null };
}

/** Sample i and fraction u of a coordinate along a track's samples. */
export function trackPosition(at: Numbers, coordinate: number): [number, number] {
  return locate(at, coordinate);
}

/** The cursor's x in data units: the cursor.x track at its param's coordinate, else the param value. */
export function cursorX(model: CursorModel, value: ParamValue, coordinate: number, trackCoordinate = coordinate): number {
  if (model.track) {
    const { at, values, step } = model.track;
    const [i, u] = locate(at, trackCoordinate);
    if (u === 0 || step || i + 1 >= values.length) return values[i];
    return values[i] * (1 - u) + values[i + 1] * u;
  }
  return typeof value === "number" ? value : coordinate;
}

/**
 * Index of the value nearest to x (NaN skipped); ties go to the index nearest to `prefer`.
 * -1 when there is no finite value.
 */
export function nearestIndex(values: Numbers, x: number, prefer = 0): number {
  let best = -1;
  let bestDistance = Infinity;
  for (let i = 0; i < values.length; i++) {
    const d = Math.abs(values[i] - x);
    if (!(d <= bestDistance)) continue;
    if (d === bestDistance && Math.abs(i - prefer) >= Math.abs(best - prefer)) continue;
    best = i;
    bestDistance = d;
  }
  return best;
}

/** A param value from a track-axis coordinate: numbers as they are, toggle >= 0.5, select by nearest index. */
export function valueFromCoordinate(spec: Param, coordinate: number): ParamValue {
  switch (spec.kind) {
    case "toggle":
      return coordinate >= 0.5;
    case "select": {
      const i = Math.min(spec.options.length - 1, Math.max(0, Math.round(coordinate)));
      return spec.options[i];
    }
    default:
      return coordinate;
  }
}

/**
 * The param value a pointer at data x sets: x itself, or with a cursor.x track the coordinate
 * `at[i]` of the sample whose x value is nearest (ties: the sample nearest the current one).
 */
export function valueFromPointer(model: CursorModel, spec: Param, x: number, currentCoordinate: number): ParamValue | null {
  if (!Number.isFinite(x)) return null;
  if (!model.track) return valueFromCoordinate(spec, x);
  const [current] = locate(model.track.at, currentCoordinate);
  const i = nearestIndex(model.track.values, x, current);
  return i < 0 ? null : valueFromCoordinate(spec, model.track.at[i]);
}

/**
 * The value an arrow key sets: with a cursor.x track the next or previous sample; otherwise a
 * slider moves by its step, a time param to the next or previous whole frame, a select to the
 * next or previous option, a toggle to true (right) or false (left). `large` moves 10 times as far.
 */
export function stepValue(model: CursorModel, spec: Param, value: ParamValue, coordinate: number, direction: 1 | -1, large = false): ParamValue {
  const times = large ? 10 : 1;
  if (model.track) {
    const at = model.track.at;
    const [i, u] = locate(at, coordinate);
    let target: number;
    if (direction > 0) target = coordinate < at[0] ? 0 : i + times;
    else target = coordinate > at[at.length - 1] ? at.length - 1 : u > 0 ? i + 1 - times : i - times;
    target = Math.min(at.length - 1, Math.max(0, target));
    return valueFromCoordinate(spec, at[target]);
  }
  switch (spec.kind) {
    case "slider":
      return (value as number) + direction * times * (spec.step || (spec.max - spec.min) / 100);
    case "time": {
      const v = value as number;
      const whole = direction > 0 ? Math.floor(v + 1e-9) + 1 : Math.ceil(v - 1e-9) - 1;
      return whole + direction * (times - 1);
    }
    case "select": {
      const i = spec.options.indexOf(value as string | number) + direction * times;
      return spec.options[Math.min(spec.options.length - 1, Math.max(0, i))];
    }
    case "toggle":
      return direction > 0;
  }
}

/** The first (-1) or last (1) value: track ends, slider and time bounds, first or last option. */
export function endValue(model: CursorModel, spec: Param, end: 1 | -1): ParamValue {
  if (model.track) {
    const at = model.track.at;
    return valueFromCoordinate(spec, at[end > 0 ? at.length - 1 : 0]);
  }
  switch (spec.kind) {
    case "slider":
      return end > 0 ? spec.max : spec.min;
    case "time":
      return end > 0 ? spec.frames - 1 : 0;
    case "select":
      return spec.options[end > 0 ? spec.options.length - 1 : 0];
    case "toggle":
      return end > 0;
  }
}

/**
 * The point of a series at the cursor. When the series has one point per cursor.x sample, the
 * point is interpolated along the series like the track (exact on curves that turn back);
 * otherwise y is interpolated at x on the first segment that spans x. null when none does.
 */
export function dotPoint(model: CursorModel, xs: Numbers, ys: Numbers, n: number, x: number, trackCoordinate: number): [number, number] | null {
  if (model.track && n === model.track.at.length && n > 0) {
    const [i, u] = locate(model.track.at, trackCoordinate);
    if (u === 0 || model.track.step || i + 1 >= n) return [xs[i], ys[i]];
    return [xs[i] * (1 - u) + xs[i + 1] * u, ys[i] * (1 - u) + ys[i + 1] * u];
  }
  if (!Number.isFinite(x)) return null;
  for (let k = 0; k < n; k++) {
    if (xs[k] === x && Number.isFinite(ys[k])) return [x, ys[k]];
    if (k + 1 >= n) break;
    const x0 = xs[k];
    const x1 = xs[k + 1];
    if ((x0 < x && x < x1) || (x1 < x && x < x0)) {
      const u = (x - x0) / (x1 - x0);
      const y = ys[k] * (1 - u) + ys[k + 1] * u;
      if (Number.isFinite(y)) return [x, y];
    }
  }
  return null;
}

/** A 2D affine matrix like DOMMatrix / SVGMatrix: x' = a x + c y + e, y' = b x + d y + f. */
export interface Affine {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

/** Map a client (screen) point into the coordinates of an element whose screen CTM is `m`. */
export function clientToLocal(m: Affine, clientX: number, clientY: number): { x: number; y: number } | null {
  const det = m.a * m.d - m.b * m.c;
  if (!det) return null;
  const dx = clientX - m.e;
  const dy = clientY - m.f;
  return { x: (m.d * dx - m.c * dy) / det, y: (m.a * dy - m.b * dx) / det };
}

/** Map a local point to client coordinates. */
export function localToClient(m: Affine, x: number, y: number): { x: number; y: number } {
  return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f };
}
