// Series data of a plot (docs/contract.md sections 2, 6 and 9): channels that are static arrays or
// tracks [S, n], dynamic series items that resolve to lists of series, and data extents.

import type { Series, TrackBody } from "@/contract/types";
import { SERIES_KINDS } from "@/contract/spec";
import type { NDArray } from "@/core/buffers";
import { isLive, isNDArray, isParamRef, isRef, isTrack, locate } from "@/core/resolve";

export type Numbers = ArrayLike<number>;
export type SeriesKind = Series["kind"];

/** Data that do not change with a param. */
export interface StaticChannel {
  kind: "static";
  data: Numbers;
  /** Extent over every sample of the nested track this channel was picked from (axes do not jump). */
  extent?: Extent;
}

/** Data `[S, n]` sampled at a param's coordinate (linear or step, contract section 2). */
export interface TrackChannel {
  kind: "track";
  param: string;
  /** S sample coordinates. */
  at: Numbers;
  /** S * n values, sample-major. */
  values: Numbers;
  samples: number;
  n: number;
  step: boolean;
  /** Reused output of interpolated samples. */
  out: Float64Array;
  /** Extent over every sample of the nested track this channel was picked from (axes do not jump). */
  extent?: Extent;
}

/**
 * The outer track of nested tracks (a value baked over two params): which list sample was picked
 * for the param's current coordinate. When the param moves to another sample the data are re-read.
 */
export interface ChannelSwitch {
  param: string;
  at: Numbers;
  index: number;
}

export type Channel = StaticChannel | TrackChannel;

/** One series of the plot with its data as channels. */
export interface SeriesModel {
  /** 0-based position in the flattened series list (theme colour series-(index % 6 + 1)). */
  index: number;
  name: string;
  kind: SeriesKind;
  label: string | null;
  color: string | null;
  width: number | null;
  dashed: boolean;
  size: number | null;
  x: Channel;
  y: Channel;
  y2: Channel | null;
  /** Params of the track channels: when one changes, only this series' paths are rebuilt. */
  params: string[];
}

/** What reading data needs from the element context. */
export interface DataEnv {
  buffer(id: string): NDArray;
  /** Latest value of a $live id, undefined before the first update. */
  live(id: string): unknown;
  /** Track-axis coordinate of a param's current value. */
  coordinate(param: string): number;
  warn(message: string): void;
}

/** Bounds of a set of numbers; minPos/maxPos over the positive ones (log axes). */
export interface Extent {
  min: number;
  max: number;
  minPos: number;
  maxPos: number;
}

/** The flattened series of a plot and what their data depend on. */
export interface PlotData {
  series: SeriesModel[];
  /** Extents of every series in every sample of a dynamic item (so axes do not jump). */
  xExtent: Extent;
  yExtent: Extent;
  /** Params that switch the sample of a dynamic `$track` item (a change rebuilds the data). */
  dataParams: Set<string>;
  /** $live ids read (a new value rebuilds the data). */
  lives: Set<string>;
  /** Current sample index of every dynamic `$track` item, by item position. */
  itemSamples: Map<number, number>;
  /** Outer tracks of nested channel tracks and the sample each picked (their params are in dataParams). */
  switches: ChannelSwitch[];
}

// ----------------------------------------------------------------------------------------------
// extents
// ----------------------------------------------------------------------------------------------

export function emptyExtent(): Extent {
  return { min: Infinity, max: -Infinity, minPos: Infinity, maxPos: -Infinity };
}

/** Grow an extent by the finite values of an array (NaN and infinities are skipped). */
export function extendExtent(extent: Extent, data: Numbers, start = 0, end = data.length): Extent {
  let { min, max, minPos, maxPos } = extent;
  for (let i = start; i < end; i++) {
    const v = data[i];
    if (v - v !== 0) continue;
    if (v < min) min = v;
    if (v > max) max = v;
    if (v > 0) {
      if (v < minPos) minPos = v;
      if (v > maxPos) maxPos = v;
    }
  }
  extent.min = min;
  extent.max = max;
  extent.minPos = minPos;
  extent.maxPos = maxPos;
  return extent;
}

export function extendValue(extent: Extent, v: number): Extent {
  return extendExtent(extent, [v]);
}

export function mergeExtent(into: Extent, other: Extent): Extent {
  into.min = Math.min(into.min, other.min);
  into.max = Math.max(into.max, other.max);
  into.minPos = Math.min(into.minPos, other.minPos);
  into.maxPos = Math.max(into.maxPos, other.maxPos);
  return into;
}

/** Every value a channel can take: the static data, or all S samples of a track (of every nested sample). */
export function channelExtent(channel: Channel, extent: Extent = emptyExtent()): Extent {
  if (channel.extent) return mergeExtent(extent, channel.extent);
  return extendExtent(extent, channel.kind === "static" ? channel.data : channel.values);
}

/** Grow x and y extents by a series: y2 for bands, the baseline 0 for areas. */
export function seriesExtents(series: SeriesModel, x: Extent, y: Extent): void {
  channelExtent(series.x, x);
  channelExtent(series.y, y);
  if (series.kind === "band" && series.y2) channelExtent(series.y2, y);
  if (series.kind === "area") extendValue(y, 0);
}

// ----------------------------------------------------------------------------------------------
// channels
// ----------------------------------------------------------------------------------------------

function numbersOf(value: unknown, env: DataEnv): Numbers | null {
  if (Array.isArray(value)) return Float64Array.from(value, (v) => (typeof v === "number" ? v : NaN));
  if (ArrayBuffer.isView(value)) return value as unknown as Numbers;
  if (isNDArray(value)) return value.data;
  if (isRef(value)) return env.buffer(value.$ref).data;
  return null;
}

/** A track channel: values from a buffer [S, n] or a list of S number lists. */
export function trackChannel(body: TrackBody, env: DataEnv): TrackChannel | null {
  let at = numbersOf(body.at, env);
  if (!at) return null;
  let values: Numbers;
  let samples: number;
  let n: number;
  const source = isRef(body.values) ? env.buffer(body.values.$ref) : null;
  if (source) {
    samples = source.shape[0] ?? 0;
    n = source.shape.slice(1).reduce((a, b) => a * b, 1);
    values = source.data;
  } else if (Array.isArray(body.values)) {
    const rows = body.values.map((row) => numbersOf(row, env));
    if (rows.some((r) => r === null)) return null;
    samples = rows.length;
    n = rows.length ? Math.min(...rows.map((r) => r!.length)) : 0;
    const flat = new Float64Array(samples * n);
    rows.forEach((row, s) => {
      for (let k = 0; k < n; k++) flat[s * n + k] = row![k];
    });
    values = flat;
  } else return null;
  if (samples !== at.length) {
    env.warn(`track over ${body.param}: ${at.length} coordinates for ${samples} samples; using ${Math.min(samples, at.length)}`);
    samples = Math.min(samples, at.length);
    at = Array.prototype.slice.call(at, 0, samples) as number[];
  }
  return { kind: "track", param: body.param, at, values, samples, n, step: body.interp === "step", out: new Float64Array(n) };
}

const nestedExtents = new WeakMap<object, Extent>();

/**
 * Nested tracks (a `$track` whose list samples are `$track`s, contract section 2): the sample at the
 * outer param's coordinate, picked like `step` (as the resolver does for array samples), recorded in
 * `switches`; the channel's extent covers every sample of the outer track.
 */
function nestedChannel(body: TrackBody, env: DataEnv, lives: Set<string>, what: string, switches?: ChannelSwitch[]): Channel | null {
  const list = body.values as unknown[];
  const at = numbersOf(body.at, env) ?? [];
  const [i] = locate(at, env.coordinate(body.param));
  switches?.push({ param: body.param, at, index: i });
  const channel = toChannel(list[Math.min(i, list.length - 1)], env, lives, what, switches);
  if (!channel) return null;
  let extent = nestedExtents.get(body);
  if (!extent) {
    extent = emptyExtent();
    const quiet: DataEnv = { ...env, warn: () => {} };
    for (const sample of list) {
      const other = toChannel(sample, quiet, new Set(), what);
      if (other) channelExtent(other, extent);
    }
    nestedExtents.set(body, extent);
  }
  channel.extent = extent;
  return channel;
}

/** A channel from a series field: number list, typed array, NDArray, $ref, $track (nested too) or $live. */
export function toChannel(value: unknown, env: DataEnv, lives: Set<string>, what: string, switches?: ChannelSwitch[]): Channel | null {
  if (value === null || value === undefined) return null;
  if (isTrack(value) && Array.isArray(value.$track.values) && value.$track.values.some(isTrack)) {
    return nestedChannel(value.$track, env, lives, what, switches);
  }
  if (isTrack(value)) {
    const track = trackChannel(value.$track, env);
    if (!track) env.warn(`${what}: a track needs number coordinates and values [S, n]`);
    return track;
  }
  if (isLive(value)) {
    lives.add(value.$live.id);
    const resolved = env.live(value.$live.id);
    return resolved === undefined ? { kind: "static", data: [] } : toChannel(resolved, env, lives, what, switches);
  }
  const data = numbersOf(value, env);
  if (data) return { kind: "static", data };
  if (isParamRef(value)) env.warn(`${what}: a $param is one number, not data; use a list, a buffer or a track`);
  else env.warn(`${what}: expected a number list, a buffer or a track`);
  return null;
}

/** Length of a channel (n of a track). */
export function channelLength(channel: Channel): number {
  return channel.kind === "static" ? channel.data.length : channel.n;
}

/**
 * The current data of a channel at a coordinate: static data as they are; a track's sample `i`
 * (a view when exact or `step`) or the interpolation of samples `i` and `i + 1` into `out`.
 */
export function sampleChannel(channel: Channel, coordinate: number): Numbers {
  if (channel.kind === "static") return channel.data;
  const { at, values, n, out, samples } = channel;
  if (samples === 0) return out.subarray(0, 0);
  const [i, u] = locate(at, coordinate);
  const a = i * n;
  if (u === 0 || channel.step || i + 1 >= samples) {
    if (ArrayBuffer.isView(values)) return (values as unknown as Float64Array).subarray(a, a + n);
    for (let k = 0; k < n; k++) out[k] = values[a + k];
    return out;
  }
  const b = a + n;
  const w = 1 - u;
  for (let k = 0; k < n; k++) out[k] = values[a + k] * w + values[b + k] * u;
  return out;
}

// ----------------------------------------------------------------------------------------------
// series
// ----------------------------------------------------------------------------------------------

function isSeriesObject(value: unknown): value is Series {
  return value !== null && typeof value === "object" && !Array.isArray(value) && "x" in value && "y" in value;
}

/** A series model from a series object (its fields may hold dynamic values; nested tracks add `switches`). */
export function seriesModel(raw: Series, index: number, env: DataEnv, lives: Set<string>, switches?: ChannelSwitch[]): SeriesModel | null {
  const name = typeof raw.name === "string" ? raw.name : `series-${index + 1}`;
  const kind = (SERIES_KINDS as readonly string[]).includes(raw.kind) ? raw.kind : "line";
  if (kind !== raw.kind) env.warn(`series ${name}: unknown kind ${JSON.stringify(raw.kind)}; valid kinds: ${SERIES_KINDS.join(", ")}`);
  const x = toChannel(raw.x, env, lives, `series ${name} x`, switches);
  const y = toChannel(raw.y, env, lives, `series ${name} y`, switches);
  if (!x || !y) return null;
  const y2 = kind === "band" ? toChannel(raw.y2, env, lives, `series ${name} y2`, switches) : null;
  if (kind === "band" && !y2) env.warn(`series ${name}: a band needs y2; drawn as an area`);
  const lengths = [x, y, ...(y2 ? [y2] : [])].map(channelLength);
  if (new Set(lengths).size > 1) env.warn(`series ${name}: x, y${y2 ? ", y2" : ""} have lengths ${lengths.join(", ")}; drawing the first ${Math.min(...lengths)} points`);
  const params = [...new Set([x, y, y2].filter((c): c is TrackChannel => c?.kind === "track").map((c) => c.param))];
  return {
    index,
    name,
    kind: kind === "band" && !y2 ? "area" : kind,
    label: typeof raw.label === "string" ? raw.label : null,
    color: typeof raw.color === "string" ? raw.color : null,
    width: typeof raw.width === "number" ? raw.width : null,
    dashed: raw.dashed === true,
    size: typeof raw.size === "number" ? raw.size : null,
    x,
    y,
    y2,
    params,
  };
}

/** The list of series objects a dynamic item resolves to (a single object counts as a list of one). */
function seriesList(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

const sampleExtents = new WeakMap<object, { x: Extent; y: Extent }>();

/** Extents over every sample of a dynamic `$track` item (cached per item). */
function trackItemExtents(body: TrackBody, env: DataEnv): { x: Extent; y: Extent } {
  const hit = sampleExtents.get(body);
  if (hit) return hit;
  const x = emptyExtent();
  const y = emptyExtent();
  const quiet: DataEnv = { ...env, warn: () => {} };
  for (const sample of body.values as unknown[]) {
    seriesList(sample).forEach((raw, k) => {
      const model = isSeriesObject(raw) ? seriesModel(raw, k, quiet, new Set()) : null;
      if (model) seriesExtents(model, x, y);
    });
  }
  const out = { x, y };
  sampleExtents.set(body, out);
  return out;
}

/**
 * Flatten the `series` prop (series objects and dynamic items resolving to lists of series) into
 * series models, with the extents of all data (every track sample, every sample of a baked item).
 */
export function readSeries(items: readonly unknown[], env: DataEnv): PlotData {
  const data: PlotData = {
    series: [],
    xExtent: emptyExtent(),
    yExtent: emptyExtent(),
    dataParams: new Set(),
    lives: new Set(),
    itemSamples: new Map(),
    switches: [],
  };
  const add = (raw: unknown) => {
    if (!isSeriesObject(raw)) {
      env.warn(`a series item resolved to ${JSON.stringify(raw)?.slice(0, 60)}; expected a series object`);
      return;
    }
    const model = seriesModel(raw, data.series.length, env, data.lives, data.switches);
    if (model) data.series.push(model);
  };
  items.forEach((item, position) => {
    if (isLive(item)) {
      data.lives.add(item.$live.id);
      seriesList(env.live(item.$live.id)).forEach(add);
    } else if (isTrack(item)) {
      const body = item.$track;
      if (!Array.isArray(body.values)) {
        env.warn(`series item ${position}: a track of series needs a list of samples`);
        return;
      }
      const at = numbersOf(body.at, env) ?? [];
      const [i] = locate(at, env.coordinate(body.param));
      data.dataParams.add(body.param);
      data.itemSamples.set(position, i);
      const all = trackItemExtents(body, env);
      mergeExtent(data.xExtent, all.x);
      mergeExtent(data.yExtent, all.y);
      seriesList(body.values[i]).forEach(add);
    } else if (isRef(item) || isParamRef(item)) {
      env.warn(`series item ${position}: ${isRef(item) ? "a buffer" : "a $param"} is not a list of series`);
    } else add(item);
  });
  for (const series of data.series) seriesExtents(series, data.xExtent, data.yExtent);
  for (const choice of data.switches) data.dataParams.add(choice.param);
  return data;
}

/**
 * Whether a dynamic `$track` item, or the outer track of a nested channel, now picks another sample
 * than when `data` was read (then the data must be read again).
 */
export function itemSamplesChanged(items: readonly unknown[], data: PlotData, env: DataEnv): boolean {
  for (const [position, previous] of data.itemSamples) {
    const item = items[position];
    if (!isTrack(item)) continue;
    const at = numbersOf(item.$track.at, env) ?? [];
    if (locate(at, env.coordinate(item.$track.param))[0] !== previous) return true;
  }
  for (const choice of data.switches) if (locate(choice.at, env.coordinate(choice.param))[0] !== choice.index) return true;
  return false;
}
