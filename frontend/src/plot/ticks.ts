// Axis ticks: d3-scale positions, a count adapted to the axis length and label sizes, and tidy
// labels (no float noise, one precision per axis, scientific notation for extreme magnitudes).

import { scaleLinear } from "d3-scale";
import { tickStep } from "d3-array";
import type { Range } from "./scales";

const SUPERSCRIPT = ["⁰", "¹", "²", "³", "⁴", "⁵", "⁶", "⁷", "⁸", "⁹"];
const MINUS = "\u2212";

/** Labels switch to scientific notation when the largest |tick| is >= 10^5 or < 10^-3. */
const SCI_ABOVE = 5;
const SCI_BELOW = -4;

/** The decimal exponent of |v| (0 for 0), robust to float noise: 0.30000000000000004 -> -1, 999.9999999999999 -> 3. */
export function exponentOf(v: number): number {
  if (v === 0 || !Number.isFinite(v)) return 0;
  return Number(Math.abs(v).toExponential(12).split("e")[1]);
}

function superscript(e: number): string {
  return (e < 0 ? "⁻" : "") + String(Math.abs(e)).split("").map((d) => SUPERSCRIPT[Number(d)]).join("");
}

function signed(text: string, negative: boolean): string {
  return negative ? MINUS + text : text;
}

/**
 * Labels of linear ticks spaced by `step`: one precision for the whole axis; in scientific notation
 * one exponent for the whole axis (that of the largest |tick|): 0.5×10⁶ 1.0×10⁶ 1.5×10⁶.
 */
export function formatLinearTicks(values: readonly number[], step: number): string[] {
  step = Math.abs(step);
  const k = exponentOf(step || 1);
  const tiny = step * 1e-6;
  const maxAbs = Math.max(0, ...values.map(Math.abs));
  const e = exponentOf(maxAbs);
  const scientific = maxAbs > 0 && (e >= SCI_ABOVE || e <= SCI_BELOW);
  const digits = Math.max(0, e - k);
  return values.map((v) => {
    if (Math.abs(v) <= tiny) return scientific ? "0" : (0).toFixed(Math.max(0, -k));
    if (scientific) return signed(`${(Math.abs(v) / 10 ** e).toFixed(digits)}×10${superscript(e)}`, v < 0);
    return signed(Math.abs(v).toFixed(Math.max(0, -k)), v < 0);
  });
}

/** Labels of log ticks at powers of ten: all as 10ⁿ when one is outside [10^-3, 10^5), else plain numbers. */
export function formatLogTicks(values: readonly number[]): string[] {
  const extreme = values.some((v) => {
    const e = exponentOf(v);
    return e >= SCI_ABOVE || e <= SCI_BELOW;
  });
  return values.map((v) => (extreme ? `10${superscript(exponentOf(v))}` : String(Number(v.toPrecision(3)))));
}

/** About `count` nice linear ticks inside the range (ascending or descending like the range). */
export function linearTicks(range: Range, count: number): { values: number[]; step: number } {
  const [a, b] = range;
  const values = scaleLinear().domain([a, b]).ticks(Math.max(1, count));
  return { values, step: Math.abs(tickStep(Math.min(a, b), Math.max(a, b), Math.max(1, count))) };
}

/** Ticks of a log axis: powers of ten (every k-th when there are many), or linear ticks within a decade. */
export function logTicks(range: Range, count: number): number[] {
  const lo = Math.min(range[0], range[1]);
  const hi = Math.max(range[0], range[1]);
  const i = Math.ceil(Math.log10(lo) - 1e-9);
  const j = Math.floor(Math.log10(hi) + 1e-9);
  let values: number[];
  if (j - i + 1 >= 2) {
    const stride = Math.max(1, Math.ceil((j - i) / Math.max(1, count)));
    values = [];
    for (let e = Math.ceil(i / stride) * stride; e <= j; e += stride) values.push(Number(`1e${e}`));
  } else {
    values = scaleLinear().domain([lo, hi]).ticks(Math.max(1, count)).filter((v) => v > 0);
  }
  return range[0] > range[1] ? values.reverse() : values;
}

export interface AxisTicks {
  values: number[];
  labels: string[];
  /** Label widths in px. */
  widths: number[];
}

export interface TickOptions {
  range: Range;
  log: boolean;
  /** Axis length in px. */
  length: number;
  horizontal: boolean;
  /** Label font size in px. */
  font: number;
  measure: (text: string, size: number) => number;
  /** Data -> px along the axis. */
  position: (v: number) => number;
}

/** Ticks and labels for an axis. */
export function axisTicks(range: Range, log: boolean, count: number, font: number, measure: TickOptions["measure"]): AxisTicks {
  let values: number[];
  let labels: string[];
  if (log) {
    values = logTicks(range, count);
    const decades = values.length > 1 && values.every((v) => exponentOf(v) === Math.log10(v));
    labels = decades ? formatLogTicks(values) : formatLinearTicks(values, Math.abs(values[1] - values[0]) || values[0] || 1);
  } else {
    const ticks = linearTicks(range, count);
    values = ticks.values;
    labels = formatLinearTicks(values, ticks.step);
  }
  return { values, labels, widths: labels.map((l) => measure(l, font)) };
}

/** Smallest distance in px between neighbouring ticks (Infinity for fewer than two). */
function minSpacing(values: readonly number[], position: (v: number) => number): number {
  let out = Infinity;
  for (let k = 1; k < values.length; k++) out = Math.min(out, Math.abs(position(values[k]) - position(values[k - 1])));
  return out;
}

/** True when neighbouring labels keep a gap of `gap` px (horizontal: widths; vertical: the font height). */
export function ticksFit(ticks: AxisTicks, horizontal: boolean, font: number, position: (v: number) => number, gap: number): boolean {
  for (let k = 1; k < ticks.values.length; k++) {
    const distance = Math.abs(position(ticks.values[k]) - position(ticks.values[k - 1]));
    const needed = horizontal ? (ticks.widths[k] + ticks.widths[k - 1]) / 2 + gap : font + gap;
    if (distance < needed) return false;
  }
  return true;
}

/**
 * The densest ticks for an axis of `length` px whose neighbours are at least a minimum distance
 * apart: across, the widest label plus 1.5 em, at least 5 em and length / 12; up, 2.5 em and
 * length / 10 (so a long axis gets about 6 to 12 ticks, a short one 2 or 3).
 */
export function chooseTicks(options: TickOptions): AxisTicks {
  const { range, log, length, horizontal, font, measure, position } = options;
  const floor = horizontal ? Math.max(font * 5, length / 12) : Math.max(font * 2.5, length / 10);
  let ticks = axisTicks(range, log, 1, font, measure);
  let previous = -1;
  for (let count = Math.max(1, Math.floor(length / (font * 2.5))); count >= 1; count--) {
    const candidate = axisTicks(range, log, count, font, measure);
    if (candidate.values.length === previous) continue;
    previous = candidate.values.length;
    const needed = horizontal ? Math.max(floor, Math.max(0, ...candidate.widths) + font * 1.5) : floor;
    if (candidate.values.length < 2 || minSpacing(candidate.values, position) >= needed) {
      ticks = candidate;
      break;
    }
  }
  return ticks;
}
