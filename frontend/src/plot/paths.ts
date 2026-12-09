// SVG path data for the series kinds, from projected pixel coordinates. Non-finite points break a
// line (gaps). Runs longer than DECIMATE_ABOVE points are reduced to first/min/max/last per device
// pixel column (M4), which draws the same pixels. `density` = device px per logical px.

/** Runs with more points than this are decimated per pixel column. */
export const DECIMATE_ABOVE = 20000;

/** "00".."99" without a trailing zero ("5" for 50): the decimals of a coordinate. */
const HUNDREDTHS = Array.from({ length: 100 }, (_, k) => (k < 10 ? `0${k}` : k % 10 === 0 ? String(k / 10) : String(k)));

/**
 * A coordinate in path data: 2 decimals, clamped far outside any box. Formatted from integers,
 * which is about twice as fast as converting the rounded double (the hot loop of track updates).
 */
export function c(v: number): string {
  if (v > 1e6) v = 1e6;
  else if (v < -1e6) v = -1e6;
  const i = Math.round(v * 100);
  const q = (i / 100) | 0;
  let r = i - q * 100;
  if (r === 0) return String(q);
  if (r < 0) r = -r;
  return (i < 0 && q === 0 ? "-0." : q + ".") + HUNDREDTHS[r];
}

function finite(v: number): boolean {
  return v - v === 0;
}

/** Calls `run(start, end)` (end exclusive) for every maximal run of points finite in all arrays. */
export function forEachRun(n: number, arrays: readonly ArrayLike<number>[], run: (start: number, end: number) => void): void {
  let start = -1;
  for (let i = 0; i < n; i++) {
    let ok = true;
    for (const a of arrays) {
      if (!finite(a[i])) {
        ok = false;
        break;
      }
    }
    if (ok) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      run(start, i);
      start = -1;
    }
  }
  if (start >= 0) run(start, n);
}

/**
 * M4 decimation of points `start..end` (all finite): for every run of consecutive points in the
 * same pixel column keep the first, the lowest, the highest and the last, in their order. Writes
 * into `ox`, `oy` from index 0 and returns the count (at most end - start).
 */
export function decimateColumns(px: ArrayLike<number>, py: ArrayLike<number>, start: number, end: number, ox: Float64Array, oy: Float64Array, density = 1): number {
  let m = 0;
  let i = start;
  const keep = [0, 0, 0, 0];
  while (i < end) {
    const column = Math.floor(px[i] * density);
    let lo = i;
    let hi = i;
    let j = i + 1;
    while (j < end && Math.floor(px[j] * density) === column) {
      if (py[j] < py[lo]) lo = j;
      if (py[j] > py[hi]) hi = j;
      j++;
    }
    keep[0] = i;
    keep[1] = Math.min(lo, hi);
    keep[2] = Math.max(lo, hi);
    keep[3] = j - 1;
    let previous = -1;
    for (const k of keep) {
      if (k === previous) continue;
      ox[m] = px[k];
      oy[m] = py[k];
      m++;
      previous = k;
    }
    i = j;
  }
  return m;
}

/** Reusable scratch arrays for decimation. */
export class Scratch {
  x = new Float64Array(0);
  y = new Float64Array(0);
  ensure(n: number): void {
    if (this.x.length < n) {
      this.x = new Float64Array(n);
      this.y = new Float64Array(n);
    }
  }
}

const shared = new Scratch();
const sharedLower = new Scratch();

/** Points of one run, decimated when long: [xs, ys, count]. */
function runPoints(px: ArrayLike<number>, py: ArrayLike<number>, start: number, end: number, scratch: Scratch, density: number): [ArrayLike<number>, ArrayLike<number>, number, number] {
  if (end - start <= DECIMATE_ABOVE) return [px, py, start, end];
  scratch.ensure(end - start);
  const m = decimateColumns(px, py, start, end, scratch.x, scratch.y, density);
  return [scratch.x, scratch.y, 0, m];
}

function polyline(xs: ArrayLike<number>, ys: ArrayLike<number>, start: number, end: number, move = "M"): string {
  let d = move + c(xs[start]) + "," + c(ys[start]);
  if (end - start === 1) return d + "h0";
  d += "L" + c(xs[start + 1]) + "," + c(ys[start + 1]);
  for (let i = start + 2; i < end; i++) d += " " + c(xs[i]) + "," + c(ys[i]);
  return d;
}

function reversePolyline(xs: ArrayLike<number>, ys: ArrayLike<number>, start: number, end: number): string {
  let d = "";
  for (let i = end - 1; i >= start; i--) d += "L" + c(xs[i]) + "," + c(ys[i]);
  return d;
}

/** A polyline through the points; gaps at non-finite points. */
export function linePath(px: ArrayLike<number>, py: ArrayLike<number>, n: number, scratch: Scratch = shared, density = 1): string {
  let d = "";
  forEachRun(n, [px, py], (start, end) => {
    const [xs, ys, s, e] = runPoints(px, py, start, end, scratch, density);
    d += polyline(xs, ys, s, e);
  });
  return d;
}

/** Closed polygons between the polyline and the horizontal line at `base` (px). */
export function areaPath(px: ArrayLike<number>, py: ArrayLike<number>, n: number, base: number, scratch: Scratch = shared, density = 1): string {
  let d = "";
  const b = c(base);
  forEachRun(n, [px, py], (start, end) => {
    const [xs, ys, s, e] = runPoints(px, py, start, end, scratch, density);
    d += "M" + c(xs[s]) + "," + b + polyline(xs, ys, s, e, "L") + "L" + c(xs[e - 1]) + "," + b + "Z";
  });
  return d;
}

/** Closed polygons between two polylines over the same x (forward along y, back along y2). */
export function bandPath(px: ArrayLike<number>, py: ArrayLike<number>, py2: ArrayLike<number>, n: number, scratch: Scratch = shared, lower: Scratch = sharedLower, density = 1): string {
  let d = "";
  forEachRun(n, [px, py, py2], (start, end) => {
    const [xs, ys, s, e] = runPoints(px, py, start, end, scratch, density);
    d += polyline(xs, ys, s, e);
    const [xs2, ys2, s2, e2] = runPoints(px, py2, start, end, lower, density);
    d += reversePolyline(xs2, ys2, s2, e2) + "Z";
  });
  return d;
}

/**
 * Dots as zero-length subpaths (drawn with a round cap of the marker diameter). With more than
 * DECIMATE_ABOVE points, points falling on the same pixel of a `width` x `height` box are drawn once.
 */
export function dotsPath(px: ArrayLike<number>, py: ArrayLike<number>, n: number, width = 0, height = 0): string {
  let d = "";
  const dedupe = n > DECIMATE_ABOVE && width > 0 && height > 0;
  const seen = dedupe ? new Uint8Array((Math.ceil(width) + 1) * (Math.ceil(height) + 1)) : null;
  const w = Math.ceil(width) + 1;
  const h = Math.ceil(height) + 1;
  for (let i = 0; i < n; i++) {
    const x = px[i];
    const y = py[i];
    if (!finite(x) || !finite(y)) continue;
    if (seen) {
      const ix = Math.round(x);
      const iy = Math.round(y);
      if (ix < 0 || iy < 0 || ix >= w || iy >= h) continue;
      const key = iy * w + ix;
      if (seen[key]) continue;
      seen[key] = 1;
    }
    d += "M" + c(x) + "," + c(y) + "h0";
  }
  return d;
}
