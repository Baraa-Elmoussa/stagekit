// Pure parts of the plot element (WP5): ranges, ticks, paths, decimation, cursor logic, pointer mapping.
import { describe, expect, it } from "vitest";
import type { Param } from "@/contract/types";
import { BufferCache } from "@/core/buffers";
import { emptyExtent, extendExtent, itemSamplesChanged, readSeries, sampleChannel, trackChannel, type DataEnv } from "@/plot/data";
import { autoRange, axisRange, invert, project, projectInto, projector } from "@/plot/scales";
import { axisTicks, chooseTicks, exponentOf, formatLinearTicks, formatLogTicks, linearTicks, logTicks } from "@/plot/ticks";
import { areaPath, bandPath, c, decimateColumns, DECIMATE_ABOVE, dotsPath, forEachRun, linePath } from "@/plot/paths";
import { clientToLocal, cursorX, dotPoint, endValue, localToClient, nearestIndex, readCursor, stepValue, valueFromCoordinate, valueFromPointer, type CursorModel } from "@/plot/cursor";
import { computeLayout } from "@/plot/layout";
import { estimateWidth } from "@/plot/measure";
import { seriesColor } from "@/plot/draw";

function env(buffers = new BufferCache(), coordinates: Record<string, number> = {}, live: Record<string, unknown> = {}): DataEnv & { warnings: string[] } {
  const warnings: string[] = [];
  return {
    buffer: (id) => buffers.get(id),
    live: (id) => live[id],
    coordinate: (p) => coordinates[p] ?? 0,
    warn: (m) => warnings.push(m),
    warnings,
  };
}

function series(name: string, x: unknown, y: unknown, extra: Record<string, unknown> = {}) {
  return { kind: "line", name, x, y, y2: null, label: null, color: null, width: null, dashed: false, size: null, ...extra };
}

const slider: Param = { kind: "slider", label: "s", value: 0, min: 0, max: 10, step: 0.5 };
const time: Param = { kind: "time", label: "t", value: 0, frames: 11, fps: 5, loop: false };
const select: Param = { kind: "select", label: "m", value: "a", options: ["a", "b", "c"] };
const toggle: Param = { kind: "toggle", label: "f", value: false };

describe("plot ranges", () => {
  it("pads the extent by 5 % and handles flat and empty data", () => {
    const e = extendExtent(emptyExtent(), [0, 1, NaN, 0.5, Infinity]);
    expect(e.min).toBe(0);
    expect(e.max).toBe(1);
    expect(autoRange(e, "linear")).toEqual([-0.05, 1.05]);
    expect(autoRange(extendExtent(emptyExtent(), [7, 7]), "linear")).toEqual([6.65, 7.35]);
    expect(autoRange(extendExtent(emptyExtent(), [0]), "linear")).toEqual([-0.05, 0.05]);
    expect(autoRange(emptyExtent(), "linear")).toEqual([0, 1]);
  });

  it("pads log ranges in decades over positive values only", () => {
    const e = extendExtent(emptyExtent(), [-1, 0, 1, 100]);
    const [lo, hi] = autoRange(e, "log");
    expect(Math.log10(lo)).toBeCloseTo(-0.1, 10);
    expect(Math.log10(hi)).toBeCloseTo(2.1, 10);
    expect(autoRange(extendExtent(emptyExtent(), [-3]), "log")).toEqual([1, 10]);
  });

  it("uses a given range unless it is invalid for the scale", () => {
    const e = extendExtent(emptyExtent(), [1, 2]);
    expect(axisRange([0, 1.2], e, "linear")).toEqual([0, 1.2]);
    expect(axisRange([5, 1], e, "linear")).toEqual([5, 1]);
    const warnings: string[] = [];
    expect(axisRange([0, 10], e, "log", (m) => warnings.push(m))[0]).toBeGreaterThan(0);
    expect(warnings[0]).toMatch(/not valid for a log axis/);
    expect(axisRange([3, 3], e, "linear")).toEqual(autoRange(e, "linear"));
  });

  it("includes every track sample, y2 of bands, the area baseline and every sample of a baked item", () => {
    const buffers = new BufferCache();
    buffers.put("x", "float32", [3], new Float32Array([0, 1, 2]));
    buffers.put("ys", "float32", [2, 3], new Float32Array([0, 1, 2, 10, 11, 12]));
    const items = [
      series("tracked", { $ref: "x" }, { $track: { param: "t", at: [0, 1], values: { $ref: "ys" }, interp: "linear" } }),
      series("band", [5, 6], [1, 1], { kind: "band", y2: [-4, 2] }),
      series("area", [0, 1], [3, 4], { kind: "area" }),
      {
        $track: {
          param: "s",
          at: [0, 1],
          values: [[series("a", [0, 1], [0, 1])], [series("a", [0, 30], [0, 99])]],
          interp: "step",
        },
      },
    ];
    const e = env(buffers, { t: 0, s: 0 });
    const data = readSeries(items, e);
    expect(data.series.map((s) => s.name)).toEqual(["tracked", "band", "area", "a"]);
    expect([data.xExtent.min, data.xExtent.max]).toEqual([0, 30]);
    expect([data.yExtent.min, data.yExtent.max]).toEqual([-4, 99]);
    expect(data.series[0].params).toEqual(["t"]);
    expect([...data.dataParams]).toEqual(["s"]);
    expect(itemSamplesChanged(items, data, env(buffers, { s: 0.5 }))).toBe(false);
    expect(itemSamplesChanged(items, data, env(buffers, { s: 1 }))).toBe(true);
    expect(e.warnings).toEqual([]);
  });

  it("reads $live items and channels (undefined before the first update) and warns about bad items", () => {
    const e = env(new BufferCache(), {}, {});
    const data = readSeries([{ $live: { id: "live-1", params: ["rise"] } }, series("c", { $live: { id: "live-2", params: [] } }, [1, 2])], e);
    expect(data.series.map((s) => s.name)).toEqual(["c"]);
    expect([...data.lives].sort()).toEqual(["live-1", "live-2"]);
    const later = readSeries([{ $live: { id: "live-1", params: ["rise"] } }], env(new BufferCache(), {}, { "live-1": [series("h", [0, 1], [2, 3])] }));
    expect(later.series[0].name).toBe("h");
    const bad = env();
    readSeries([{ $param: "rise" }, series("z", { $param: "rise" }, [1])], bad);
    expect(bad.warnings.join("\n")).toMatch(/not a list of series[\s\S]*\$param is one number/);
  });
});

describe("plot tracks", () => {
  it("samples [S, n] tracks into a reused buffer (linear, step, clamped)", () => {
    const buffers = new BufferCache();
    buffers.put("v", "float32", [3, 2], new Float32Array([0, 0, 10, 20, 20, 40]));
    const channel = trackChannel({ param: "t", at: [0, 1, 2], values: { $ref: "v" }, interp: "linear" }, env(buffers))!;
    expect(Array.from(sampleChannel(channel, 0.5))).toEqual([5, 10]);
    const out = sampleChannel(channel, 1.25);
    expect(Array.from(out)).toEqual([12.5, 25]);
    expect(sampleChannel(channel, 1.75)).toBe(out);
    expect(Array.from(sampleChannel(channel, 9))).toEqual([20, 40]);
    const list = trackChannel({ param: "t", at: [0, 1], values: [[1, 2], [3, 4]], interp: "step" }, env())!;
    expect(Array.from(sampleChannel(list, 0.9))).toEqual([1, 2]);
  });
});

describe("plot ticks", () => {
  it("formats without float noise, one precision per axis, a true minus", () => {
    expect(formatLinearTicks([0, 0.1, 0.2, 0.30000000000000004], 0.1)).toEqual(["0.0", "0.1", "0.2", "0.3"]);
    expect(formatLinearTicks([-0.02, 0, 0.02], 0.02)).toEqual(["−0.02", "0.00", "0.02"]);
    expect(formatLinearTicks([0, 5, 10], 5)).toEqual(["0", "5", "10"]);
    expect(formatLinearTicks([1000, 1500, 2000], 500)).toEqual(["1000", "1500", "2000"]);
    expect(formatLinearTicks([-1e-15, 0.5], 0.5)).toEqual(["0.0", "0.5"]);
  });

  it("switches to scientific notation with one exponent for very large and small magnitudes", () => {
    expect(formatLinearTicks([0, 500000, 1000000, 1500000], 500000)).toEqual(["0", "0.5×10⁶", "1.0×10⁶", "1.5×10⁶"]);
    expect(formatLinearTicks([0, 1e-5, 2e-5, 3e-5], 1e-5)).toEqual(["0", "1×10⁻⁵", "2×10⁻⁵", "3×10⁻⁵"]);
    expect(formatLinearTicks([-2e5, 2e5], 2e5)).toEqual(["−2×10⁵", "2×10⁵"]);
    expect(exponentOf(0.30000000000000004)).toBe(-1);
    expect(exponentOf(999.9999999999999)).toBe(3);
  });

  it("makes log ticks at powers of ten", () => {
    expect(logTicks([0.01, 1e4], 10)).toEqual([0.01, 0.1, 1, 10, 100, 1000, 10000]);
    expect(logTicks([1e-3, 1e9], 4)).toEqual([1e-3, 1, 1e3, 1e6, 1e9]);
    expect(formatLogTicks([0.01, 1, 100])).toEqual(["0.01", "1", "100"]);
    expect(formatLogTicks([1, 1e3, 1e6])).toEqual(["10⁰", "10³", "10⁶"]);
    expect(logTicks([2, 8], 5)).toEqual([2, 3, 4, 5, 6, 7, 8]);
  });

  it("adapts the count to the axis length and keeps labels apart", () => {
    const position = (length: number) => {
      const p = projector([-0.05, 1.05], [0, length], false);
      return (v: number) => project(p, v);
    };
    const long = chooseTicks({ range: [-0.05, 1.05], log: false, length: 1400, horizontal: true, font: 18, measure: estimateWidth, position: position(1400) });
    const short = chooseTicks({ range: [-0.05, 1.05], log: false, length: 300, horizontal: true, font: 18, measure: estimateWidth, position: position(300) });
    expect(long.values.length).toBeGreaterThan(short.values.length);
    expect(short.values.length).toBeGreaterThanOrEqual(2);
    for (const ticks of [long, short]) {
      const p = position(ticks === long ? 1400 : 300);
      for (let k = 1; k < ticks.values.length; k++) {
        expect(Math.abs(p(ticks.values[k]) - p(ticks.values[k - 1]))).toBeGreaterThan((ticks.widths[k] + ticks.widths[k - 1]) / 2);
      }
    }
    expect(linearTicks([0, 1], 5).step).toBe(0.2);
    expect(axisTicks([0, 1], false, 5, 18, estimateWidth).labels).toEqual(["0.0", "0.2", "0.4", "0.6", "0.8", "1.0"]);
  });
});

describe("plot layout", () => {
  it("keeps the y axis label clear of the tick labels and the legend above the plot area", () => {
    const layout = computeLayout({
      width: 700,
      height: 400,
      fontSize: 32,
      xLabel: "x [m]",
      yLabel: "y [m]",
      xRange: [0, 1],
      yRange: [-1234.5, 1234.5],
      xLog: false,
      yLog: false,
      legend: [
        { name: "a", label: "first", kind: "line", index: 0 },
        { name: "b", label: "second", kind: "scatter", index: 1 },
      ],
      measure: estimateWidth,
    });
    const widest = Math.max(...layout.yTicks.widths);
    const yLabelRight = layout.yLabel!.x + layout.yLabel!.size * 0.6;
    expect(layout.yTickRight - widest).toBeGreaterThan(yLabelRight);
    expect(layout.legend.every((item) => item.y + layout.legendSize / 2 < layout.top)).toBe(true);
    expect(layout.xTickTop + layout.tickSize).toBeLessThan(layout.xLabel!.y - layout.xLabel!.size * 0.75);
    expect(layout.right).toBeLessThanOrEqual(700);
  });
});

describe("plot paths", () => {
  const px = Float64Array.from([0, 10, 20, NaN, 40, 50]);
  const py = Float64Array.from([5, 6, 7, 8, 9, 10]);

  it("builds lines with gaps, areas to a baseline, bands and dots", () => {
    expect(linePath(px, py, 6)).toBe("M0,5L10,6 20,7M40,9L50,10");
    expect(linePath([1.234567], [2], 1)).toBe("M1.23,2h0");
    expect(areaPath(px, py, 3, 100)).toBe("M0,100L0,5L10,6 20,7L20,100Z");
    expect(bandPath([0, 10], [1, 2], [5, 6], 2)).toBe("M0,1L10,2L10,6L0,5Z");
    expect(dotsPath(px, py, 6)).toBe("M0,5h0M10,6h0M20,7h0M40,9h0M50,10h0");
    const runs: number[][] = [];
    forEachRun(6, [px, py], (a, b) => runs.push([a, b]));
    expect(runs).toEqual([
      [0, 3],
      [4, 6],
    ]);
  });

  it("formats coordinates with at most 2 decimals", () => {
    const cases: [number, string][] = [[0, "0"], [-0.004, "0"], [0.5, "0.5"], [-0.05, "-0.05"], [-12.345, "-12.34"], [12.345, "12.35"], [3.1, "3.1"], [99.999, "100"], [-7, "-7"], [2e9, "1000000"], [-2e9, "-1000000"]];
    for (const [v, text] of cases) expect(c(v)).toBe(text);
    for (let k = 0; k < 200; k++) {
      const v = (Math.random() - 0.5) * 3000;
      expect(Number(c(v))).toBeCloseTo(Math.round(v * 100) / 100, 9);
    }
  });

  it("decimates long runs to first/min/max/last per pixel column", () => {
    const x = Float64Array.from([0.1, 0.2, 0.5, 0.9, 1.1, 1.5, 2.2]);
    const y = Float64Array.from([3, 9, 1, 4, 5, 5, 0]);
    const ox = new Float64Array(7);
    const oy = new Float64Array(7);
    const m = decimateColumns(x, y, 0, 7, ox, oy);
    expect(Array.from(oy.subarray(0, m))).toEqual([3, 9, 1, 4, 5, 5, 0]);
    expect(Array.from(ox.subarray(0, m))).toEqual([0.1, 0.2, 0.5, 0.9, 1.1, 1.5, 2.2]);
    const n = DECIMATE_ABOVE * 5;
    const bx = Float64Array.from({ length: n }, (_, i) => (i / n) * 500);
    const by = Float64Array.from({ length: n }, (_, i) => Math.sin(i));
    const d = linePath(bx, by, n);
    const points = d.split(/[ LM]/).filter(Boolean);
    expect(points.length).toBeLessThanOrEqual(4 * 500);
    expect(points.length).toBeGreaterThan(500);
    const ys = points.map((p) => Number(p.split(",")[1]));
    expect(Math.min(...ys)).toBeCloseTo(-1, 2);
    expect(Math.max(...ys)).toBeCloseTo(1, 2);
    const dense = linePath(bx, by, n, undefined, 2).split(/[ LM]/).filter(Boolean).length;
    expect(dense).toBeGreaterThan(points.length);
    expect(dense).toBeLessThanOrEqual(4 * 1000);
    const dots = dotsPath(bx, Float64Array.from({ length: n }, () => 3), n, 600, 400);
    expect(dots.split("M").length - 1).toBe(501);
  });

  it("projects linear and log data into reused buffers", () => {
    const p = projector([0, 10], [100, 600], false);
    const out = projectInto(p, [0, 5, 10], 3, new Float64Array(3));
    expect(Array.from(out)).toEqual([100, 350, 600]);
    expect(invert(p, 350)).toBe(5);
    const log = projector([1, 100], [0, 200], true);
    expect(project(log, 10)).toBeCloseTo(100, 10);
    expect(project(log, 0)).toBeNaN();
    expect(invert(log, 100)).toBeCloseTo(10, 10);
  });
});

describe("plot cursor", () => {
  const buffers = new BufferCache();
  buffers.put("ux", "float32", [5], new Float32Array([0, 1, 3, 2.5, 4]));
  const tracked = readCursor({ param: "t", x: { $track: { param: "t", at: [0, 1, 2, 3, 4], values: { $ref: "ux" }, interp: "linear" } }, series: "lp" }, (id) => buffers.get(id), () => {})!;
  const direct: CursorModel = { param: "s", track: null, series: null };

  it("places the line at the param value or the cursor.x track", () => {
    expect(cursorX(direct, 3.5, 3.5)).toBe(3.5);
    expect(cursorX(tracked, 1.5, 1.5)).toBe(2);
    expect(cursorX(tracked, 9, 9)).toBe(4);
    expect(cursorX({ param: "m", track: null, series: null }, "b", 1)).toBe(1);
  });

  it("finds the nearest sample, ties going to the current one", () => {
    expect(nearestIndex([0, 1, 3, 2.5, 4], 2.8)).toBe(2);
    expect(nearestIndex([0, 1, 1, 0], 1, 3)).toBe(2);
    expect(nearestIndex([0, 1, 1, 0], 1, 0)).toBe(1);
    expect(nearestIndex([NaN, NaN], 1)).toBe(-1);
  });

  it("maps a pointer x to a param value: directly, or to the coordinate of the nearest sample", () => {
    expect(valueFromPointer(direct, slider, 4.2, 0)).toBe(4.2);
    expect(valueFromPointer(tracked, time, 2.6, 0)).toBe(3);
    expect(valueFromPointer(tracked, time, 0.4, 4)).toBe(0);
    expect(valueFromCoordinate(select, 1.4)).toBe("b");
    expect(valueFromCoordinate(select, 9)).toBe("c");
    expect(valueFromCoordinate(toggle, 0.7)).toBe(true);
    expect(valueFromPointer(direct, slider, NaN, 0)).toBeNull();
  });

  it("steps with the arrow keys", () => {
    expect(stepValue(direct, slider, 2, 2, 1)).toBe(2.5);
    expect(stepValue(direct, slider, 2, 2, -1, true)).toBe(-3);
    expect(stepValue(direct, time, 3.4, 3.4, 1)).toBe(4);
    expect(stepValue(direct, time, 3.4, 3.4, -1)).toBe(3);
    expect(stepValue(direct, time, 3, 3, -1)).toBe(2);
    expect(stepValue(direct, select, "b", 1, 1)).toBe("c");
    expect(stepValue(direct, toggle, false, 0, 1)).toBe(true);
    expect(stepValue(tracked, time, 1.5, 1.5, 1)).toBe(2);
    expect(stepValue(tracked, time, 1.5, 1.5, -1)).toBe(1);
    expect(stepValue(tracked, time, 2, 2, -1)).toBe(1);
    expect(stepValue(tracked, time, 4, 4, 1)).toBe(4);
    expect(endValue(tracked, time, 1)).toBe(4);
    expect(endValue(direct, slider, -1)).toBe(0);
  });

  it("puts the dot on the series: along the samples when they match the track, else at x", () => {
    const xs = [0, 1, 3, 2.5, 4];
    const ys = [0, 10, 20, 15, 30];
    expect(dotPoint(tracked, xs, ys, 5, 2.75, 2.5)).toEqual([2.75, 17.5]);
    expect(dotPoint(direct, [0, 2, 4], [0, 4, 0], 3, 3, 0)).toEqual([3, 2]);
    expect(dotPoint(direct, [0, 2, 4], [0, 4, 0], 3, 2, 0)).toEqual([2, 4]);
    expect(dotPoint(direct, [0, 2], [0, 4], 2, 5, 0)).toBeNull();
  });

  it("maps client coordinates through a scaled screen CTM", () => {
    const m = { a: 0.6, b: 0, c: 0, d: 0.6, e: 40, f: 25 };
    expect(clientToLocal(m, 40 + 0.6 * 300, 25 + 0.6 * 100)).toEqual({ x: 300, y: 100 });
    const rotated = { a: 0, b: 2, c: -2, d: 0, e: 10, f: 10 };
    const local = clientToLocal(rotated, ...(Object.values(localToClient(rotated, 3, 4)) as [number, number]))!;
    expect(local.x).toBeCloseTo(3, 12);
    expect(local.y).toBeCloseTo(4, 12);
    expect(clientToLocal({ a: 0, b: 0, c: 0, d: 0, e: 0, f: 0 }, 1, 1)).toBeNull();
  });
});

describe("plot colours", () => {
  it("cycles theme series-1..6 and keeps valid own colours", () => {
    expect(seriesColor({ color: null, index: 0 })).toBe("var(--sk-series-1)");
    expect(seriesColor({ color: null, index: 7 })).toBe("var(--sk-series-2)");
    expect(seriesColor({ color: "#009e73", index: 2 })).toBe("#009e73");
    expect(seriesColor({ color: "red; x: y", index: 2 })).toBe("var(--sk-series-3)");
  });
});
