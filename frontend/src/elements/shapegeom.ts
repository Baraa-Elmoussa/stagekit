// Geometry of the shape element (docs/contract.md section 6, "Shapes"). Pure functions on canvas
// numbers, no DOM: outlines with their lengths (progress draws a fraction of them), arrow heads,
// dash patterns, the area text is centred in, callout leaders and highlight boxes.
//
// Every outline starts where the contract says progress starts and runs the way it says: rect and
// highlight from the top left corner clockwise on screen, ellipse from its top point clockwise,
// brace from its left (or top) end, polylines from their first point.

import type { Box } from "@/contract/types";
import { SHAPE_TEXT_INSET } from "@/contract/spec";
import { facingSide, sidePoint } from "@/core/geometry";
import type { AnchorPoint } from "@/core/registry";

export type Direction = "down" | "up" | "left" | "right";
export type Heads = "end" | "start" | "both" | "none";

/** An SVG path and its length in px. */
export interface Outline {
  d: string;
  length: number;
}

/** Arrow heads as connectors: length max(HEAD_MIN, HEAD_PER_WIDTH * w), half-width HEAD_HALF_WIDTH * L, the line shortened by HEAD_SHORTEN * L. */
export const HEAD_MIN = 10;
export const HEAD_PER_WIDTH = 4.5;
export const HEAD_HALF_WIDTH = 0.45;
export const HEAD_SHORTEN = 0.8;
/** Dashes as connectors: DASH_ON * w drawn, DASH_OFF * w left out. */
export const DASH_ON = 3;
export const DASH_OFF = 2.5;
/** A dashed outline drawn in part lists its dashes; past this many it is drawn solid (a very long outline of thin dashes). */
const MAX_DASHES = 2000;

/** A number as written in a path: at most 3 decimals, no trailing zeros, no "-0". */
export function fmt(value: number): string {
  const r = Math.round(value * 1000) / 1000;
  return String(r === 0 ? 0 : r);
}

const pt = (x: number, y: number) => `${fmt(x)},${fmt(y)}`;

// ----------------------------------------------------------------------------------------------
// box outlines
// ----------------------------------------------------------------------------------------------

/** The box, corners rounded by `radius` (at most half the shorter side), from the top left corner clockwise. */
export function rectOutline(box: Box, radius: number): Outline {
  const [x, y, w, h] = box;
  const r = Math.max(0, Math.min(Number.isFinite(radius) ? radius : 0, w / 2, h / 2));
  if (r <= 0) return { d: `M${pt(x, y)} H${fmt(x + w)} V${fmt(y + h)} H${fmt(x)} Z`, length: 2 * (w + h) };
  const a = `A${fmt(r)},${fmt(r)} 0 0 1 `;
  const d =
    `M${pt(x + r, y)} H${fmt(x + w - r)} ${a}${pt(x + w, y + r)} V${fmt(y + h - r)} ${a}${pt(x + w - r, y + h)} ` +
    `H${fmt(x + r)} ${a}${pt(x, y + h - r)} V${fmt(y + r)} ${a}${pt(x + r, y)} Z`;
  return { d, length: 2 * (w - 2 * r) + 2 * (h - 2 * r) + 2 * Math.PI * r };
}

/** The perimeter of an ellipse with semi-axes a and b (Ramanujan's second approximation; exact for a circle). */
export function ellipsePerimeter(a: number, b: number): number {
  if (a <= 0 || b <= 0) return 4 * Math.max(a, b, 0);
  const h = ((a - b) / (a + b)) ** 2;
  return Math.PI * (a + b) * (1 + (3 * h) / (10 + Math.sqrt(4 - 3 * h)));
}

/** The ellipse inscribed in the box, from its top point clockwise (four quarter arcs). */
export function ellipseOutline(box: Box): Outline {
  const [x, y, w, h] = box;
  const rx = w / 2;
  const ry = h / 2;
  const cx = x + rx;
  const cy = y + ry;
  const a = `A${fmt(rx)},${fmt(ry)} 0 0 1 `;
  const d = `M${pt(cx, y)} ${a}${pt(x + w, cy)} ${a}${pt(cx, y + h)} ${a}${pt(x, cy)} ${a}${pt(cx, y)} Z`;
  return { d, length: ellipsePerimeter(rx, ry) };
}

/**
 * The band a brace is drawn in and the rest of the box (where its text goes). Without text the band
 * is the whole box; with text it runs along the edge opposite to `direction`, as deep as the font
 * size (at most the whole box), and the rest lies beyond the tip.
 */
export function braceLayout(box: Box, direction: Direction, fontSize: number, hasText: boolean): { band: Box; rest: Box | null } {
  if (!hasText) return { band: box, rest: null };
  const [x, y, w, h] = box;
  const vertical = direction === "down" || direction === "up";
  const d = Math.max(0, Math.min(fontSize, vertical ? h : w));
  switch (direction) {
    case "down":
      return { band: [x, y, w, d], rest: [x, y + d, w, h - d] };
    case "up":
      return { band: [x, y + h - d, w, d], rest: [x, y, w, h - d] };
    case "right":
      return { band: [x, y, d, h], rest: [x + d, y, w - d, h] };
    case "left":
      return { band: [x + w - d, y, d, h], rest: [x, y, w - d, h] };
  }
}

/**
 * A curly brace filling `band`: its two ends on the band's edge opposite to `direction`, its tip at
 * the middle of the edge towards `direction`. Drawn from the left end to the right end (down, up)
 * or from the top end to the bottom end (left, right): straight runs from the ends, quarter arcs of
 * radius min(depth / 2, length / 4) for the shoulders, two arcs meeting at the tip.
 */
export function braceOutline(band: Box, direction: Direction): Outline {
  const [x, y, w, h] = band;
  const vertical = direction === "down" || direction === "up";
  const L = vertical ? w : h; // along the brace
  const D = vertical ? h : w; // depth, from the ends to the tip
  // local (u along, v towards the tip) -> canvas
  const map = (u: number, v: number): [number, number] => {
    switch (direction) {
      case "down":
        return [x + u, y + v];
      case "up":
        return [x + u, y + h - v];
      case "right":
        return [x + v, y + u];
      case "left":
        return [x + w - v, y + u];
    }
  };
  // down and left keep the turning sense of the local frame; up and right mirror it
  const mirror = direction === "up" || direction === "right";
  const P = (u: number, v: number) => pt(...map(u, v));
  const r = Math.max(0, Math.min(D / 2, L / 4));
  // a band of no depth or no length: two straight strokes to the tip
  if (!(r > 1e-9)) return { d: `M${P(0, 0)} L${P(L / 2, D)} L${P(L, 0)}`, length: 2 * Math.hypot(L / 2, Math.max(0, D)) };
  const run = D - 2 * r; // straight run at each end
  const parts: string[] = [`M${P(0, 0)}`];
  const arc = (u: number, v: number, sweep: 0 | 1) => parts.push(`A${fmt(r)},${fmt(r)} 0 0 ${mirror ? 1 - sweep : sweep} ${P(u, v)}`);
  const line = (u: number, v: number) => parts.push(`L${P(u, v)}`);
  if (run > 1e-9) line(0, run);
  arc(r, run + r, 0);
  if (L / 2 - 2 * r > 1e-9) line(L / 2 - r, run + r);
  arc(L / 2, D, 1);
  arc(L / 2 + r, run + r, 1);
  if (L / 2 - 2 * r > 1e-9) line(L - r, run + r);
  arc(L, run, 0);
  if (run > 1e-9) line(L, 0);
  return { d: parts.join(" "), length: 2 * Math.PI * r + (L - 4 * r) + 2 * run };
}

// ----------------------------------------------------------------------------------------------
// polylines
// ----------------------------------------------------------------------------------------------

/** `points` as a flat number list [x0, y0, x1, y1, ...] (a list or a typed array), or null when it is not one. */
export function pointsOf(value: unknown): number[] | null {
  let list: ArrayLike<unknown> | null = null;
  if (Array.isArray(value)) list = value;
  else if (ArrayBuffer.isView(value)) list = value as unknown as ArrayLike<number>;
  else if (value && typeof value === "object" && ArrayBuffer.isView((value as { data?: unknown }).data)) list = (value as { data: ArrayLike<number> }).data;
  if (!list || list.length < 4 || list.length % 2 !== 0) return null;
  const out = new Array<number>(list.length);
  for (let i = 0; i < list.length; i++) {
    const v = list[i];
    if (typeof v !== "number" || !Number.isFinite(v)) return null;
    out[i] = v;
  }
  return out;
}

/** The bounding box of the points. */
export function boundsOf(points: readonly number[]): Box {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i + 1 < points.length; i += 2) {
    x0 = Math.min(x0, points[i]);
    x1 = Math.max(x1, points[i]);
    y0 = Math.min(y0, points[i + 1]);
    y1 = Math.max(y1, points[i + 1]);
  }
  return x1 >= x0 ? [x0, y0, x1 - x0, y1 - y0] : [0, 0, 0, 0];
}

/** The points of a closed polyline: the first point appended. */
function closedPoints(points: readonly number[]): number[] {
  return [...points, points[0], points[1]];
}

export function polylineLength(points: readonly number[], closed: boolean): number {
  const p = closed ? closedPoints(points) : points;
  let s = 0;
  for (let i = 2; i + 1 < p.length; i += 2) s += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
  return s;
}

export function pathOf(points: readonly number[], closed = false): string {
  if (points.length < 2) return "";
  const parts = [`M${pt(points[0], points[1])}`];
  for (let i = 2; i + 1 < points.length; i += 2) parts.push(`L${pt(points[i], points[i + 1])}`);
  if (closed) parts.push("Z");
  return parts.join(" ");
}

/** A polyline (or a closed polygon, from its first point round and back to it) and its length. */
export function polylineOutline(points: readonly number[], closed: boolean): Outline {
  return { d: pathOf(points, closed), length: polylineLength(points, closed) };
}

/** The part of a polyline between arc lengths `from` and `to` (empty when from >= to). */
export function cutPolyline(points: readonly number[], from: number, to: number): number[] {
  if (points.length < 4) return [];
  from = Math.max(0, from);
  to = Math.min(polylineLength(points, false), to);
  if (!(to > from)) return [];
  const out: number[] = [];
  let s = 0;
  for (let i = 2; i + 1 < points.length; i += 2) {
    const ax = points[i - 2];
    const ay = points[i - 1];
    const bx = points[i];
    const by = points[i + 1];
    const len = Math.hypot(bx - ax, by - ay);
    const s1 = s + len;
    if (out.length === 0 && from <= s1 && (from < s1 || i + 2 >= points.length)) {
      const u = len > 0 ? (from - s) / len : 0;
      out.push(ax + (bx - ax) * Math.max(0, u), ay + (by - ay) * Math.max(0, u));
    }
    if (out.length > 0) {
      if (to <= s1) {
        const u = len > 0 ? (to - s) / len : 1;
        out.push(ax + (bx - ax) * u, ay + (by - ay) * u);
        return out;
      }
      out.push(bx, by);
    }
    s = s1;
  }
  return out;
}

/** The direction (radians) of the last segment of non-zero length of a polyline, or of its first one when `first`. */
function segmentAngle(points: readonly number[], first: boolean): number {
  const n = points.length / 2;
  for (let k = 1; k < n; k++) {
    const i = first ? k : n - k;
    const dx = points[2 * i] - points[2 * i - 2];
    const dy = points[2 * i + 1] - points[2 * i - 1];
    if (dx !== 0 || dy !== 0) return Math.atan2(dy, dx);
  }
  return 0;
}

// ----------------------------------------------------------------------------------------------
// heads, dashes, progress
// ----------------------------------------------------------------------------------------------

export function headLength(width: number): number {
  return Math.max(HEAD_MIN, HEAD_PER_WIDTH * width);
}

/** A filled triangle with its tip at `tip`, pointing along `angle`, of length `length`. */
export function headPath(tip: AnchorPoint, angle: number, length: number): string {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const bx = tip.x - c * length;
  const by = tip.y - s * length;
  const hw = length * HEAD_HALF_WIDTH;
  return `M${pt(tip.x, tip.y)} L${pt(bx - s * hw, by + c * hw)} L${pt(bx + s * hw, by - c * hw)} Z`;
}

export interface Head {
  tip: AnchorPoint;
  angle: number;
}

/**
 * What a line or an arrow draws at `progress`: the shaft (the polyline from the first point up to
 * `progress` of its length, shortened by HEAD_SHORTEN * L under each head) and the heads at the
 * ends of the drawn part (none at progress 0).
 */
export function lineDrawing(points: readonly number[], progress: number, heads: Heads, width: number): { shaft: number[]; heads: Head[] } {
  const total = polylineLength(points, false);
  const p = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 1));
  const s = p * total;
  if (p <= 0 || points.length < 4) return { shaft: [], heads: [] };
  const drawn = p >= 1 ? [...points] : cutPolyline(points, 0, s);
  const start = heads === "start" || heads === "both";
  const end = heads === "end" || heads === "both";
  const L = headLength(width);
  const out: Head[] = [];
  if (start) out.push({ tip: { x: drawn[0], y: drawn[1] }, angle: segmentAngle(drawn, true) + Math.PI });
  if (end) out.push({ tip: { x: drawn[drawn.length - 2], y: drawn[drawn.length - 1] }, angle: segmentAngle(drawn, false) });
  for (const head of out) head.angle = Math.atan2(Math.sin(head.angle), Math.cos(head.angle));
  const a = start ? HEAD_SHORTEN * L : 0;
  const b = s - (end ? HEAD_SHORTEN * L : 0);
  const shaft = a === 0 && b >= s && p >= 1 ? drawn : cutPolyline(points, a, b);
  return { shaft, heads: out };
}

/**
 * The `stroke-dasharray` that draws the first fraction `progress` of an outline of `length` px,
 * dashed (DASH_ON w on, DASH_OFF w off) or solid; null when the whole outline is drawn solid.
 */
export function dashArray(length: number, progress: number, width: number, dashed: boolean): string | null {
  const p = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 1));
  const on = DASH_ON * width;
  const off = DASH_OFF * width;
  if (p >= 1) return dashed ? `${fmt(on)} ${fmt(off)}` : null;
  const end = p * length;
  if (!dashed || on <= 0 || end / (on + off) > MAX_DASHES) return `${fmt(end)} ${fmt(length)}`;
  const list: number[] = [];
  let s = 0;
  while (s < end) {
    const dash = Math.min(on, end - s);
    list.push(dash);
    s += dash;
    if (s >= end || s + off >= end) break;
    list.push(off);
    s += off;
  }
  list.push(length);
  return list.map(fmt).join(" ");
}

// ----------------------------------------------------------------------------------------------
// text, callouts, highlights
// ----------------------------------------------------------------------------------------------

/** A box shrunk by `inset` on every side (never below zero size; it then keeps its centre). */
export function insetBox(box: Box, inset: number): Box {
  const [x, y, w, h] = box;
  const iw = Math.min(inset, w / 2);
  const ih = Math.min(inset, h / 2);
  return [x + iw, y + ih, w - 2 * iw, h - 2 * ih];
}

/**
 * The area a shape's text is centred in: the box inset by SHAPE_TEXT_INSET times the font size
 * (an ellipse: the rectangle w / sqrt 2 by h / sqrt 2 centred in its box, inset; a brace with text:
 * the rest of the box beyond the tip, inset).
 */
export function textArea(kind: string, box: Box, fontSize: number, direction: Direction, hasText: boolean): Box {
  const inset = SHAPE_TEXT_INSET * fontSize;
  let area = box;
  if (kind === "ellipse") {
    const [x, y, w, h] = box;
    const iw = w / Math.SQRT2;
    const ih = h / Math.SQRT2;
    area = [x + (w - iw) / 2, y + (h - ih) / 2, iw, ih];
  } else if (kind === "brace") {
    area = braceLayout(box, direction, fontSize, hasText).rest ?? box;
  }
  return insetBox(area, inset);
}

/** A callout's leader: from the midpoint of the side of `box` facing `target`, the first `progress` of the way to it. */
export function calloutLeader(box: Box, target: AnchorPoint, progress: number): { x1: number; y1: number; x2: number; y2: number } {
  const centre = sidePoint(box, "auto");
  const from = sidePoint(box, facingSide(centre, target, box));
  const p = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 1));
  return { x1: from.x, y1: from.y, x2: from.x + (target.x - from.x) * p, y2: from.y + (target.y - from.y) * p };
}

/** The box of the anchor points on the left, top, right and bottom sides of a part. */
export function anchorBox(l: AnchorPoint, t: AnchorPoint, r: AnchorPoint, b: AnchorPoint): Box {
  return [l.x, t.y, r.x - l.x, b.y - t.y];
}

/** A box grown by `pad` on every side. */
export function growBox(box: Box, pad: number): Box {
  return [box[0] - pad, box[1] - pad, box[2] + 2 * pad, box[3] + 2 * pad];
}
