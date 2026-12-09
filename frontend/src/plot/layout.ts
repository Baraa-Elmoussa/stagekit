// Layout of a plot box (logical px): font sizes from the theme font size, margins from the measured
// tick labels so axis labels never overlap them, the legend in rows above the plot area.

import type { SeriesKind } from "./data";
import { projector, project, type Projector, type Range } from "./scales";
import { chooseTicks, type AxisTicks } from "./ticks";

export type Measure = (text: string, size: number) => number;

export interface LegendEntry {
  name: string;
  label: string;
  kind: SeriesKind;
  index: number;
}

export interface LegendItem extends LegendEntry {
  /** Left of the swatch. */
  x: number;
  /** Middle of the row. */
  y: number;
}

export interface AxisLabel {
  text: string;
  x: number;
  y: number;
  size: number;
}

export interface LayoutInput {
  width: number;
  height: number;
  /** Theme font-size (px). */
  fontSize: number;
  xLabel: string;
  yLabel: string;
  xRange: Range;
  yRange: Range;
  xLog: boolean;
  yLog: boolean;
  legend: LegendEntry[];
  measure: Measure;
}

export interface PlotLayout {
  width: number;
  height: number;
  /** Plot area edges. */
  left: number;
  top: number;
  right: number;
  bottom: number;
  tickSize: number;
  labelSize: number;
  legendSize: number;
  tickLength: number;
  /** y of the top of x tick labels; x of the right end of y tick labels. */
  xTickTop: number;
  yTickRight: number;
  xTicks: AxisTicks;
  yTicks: AxisTicks;
  xLabel: AxisLabel | null;
  yLabel: AxisLabel | null;
  legend: LegendItem[];
  /** Swatch length of legend items. */
  swatch: number;
  xProj: Projector;
  yProj: Projector;
}

const EMPTY: AxisTicks = { values: [], labels: [], widths: [] };

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

/** Legend items flowed into rows of at most `available` px; positions relative to (0, row middle). */
function flowLegend(entries: LegendEntry[], size: number, available: number, measure: Measure): { rows: number; items: { entry: LegendEntry; x: number; row: number }[]; swatch: number } {
  const swatch = round1(size * 1.6);
  const gap = size * 0.4;
  const spacing = size * 1.2;
  let x = 0;
  let row = 0;
  const items: { entry: LegendEntry; x: number; row: number }[] = [];
  for (const entry of entries) {
    const width = swatch + gap + measure(entry.label, size);
    if (x > 0 && x + width > available) {
      row += 1;
      x = 0;
    }
    items.push({ entry, x, row });
    x += width + spacing;
  }
  return { rows: entries.length ? row + 1 : 0, items, swatch };
}

/** The layout of a plot in a `width` x `height` box. */
export function computeLayout(input: LayoutInput): PlotLayout {
  const { width, height, fontSize, measure } = input;
  const tickSize = round1(fontSize * 0.56);
  const labelSize = round1(fontSize * 0.62);
  const legendSize = tickSize;
  const pad = round1(tickSize * 0.5);
  const tickLength = round1(tickSize * 0.35);
  const rowHeight = legendSize * 1.4;
  const xTickOffset = Math.max(tickLength + pad * 0.5, tickSize * 0.75);
  const bottomMargin = xTickOffset + tickSize + (input.xLabel ? pad * 0.8 + labelSize * 1.15 : 0) + pad * 0.6;
  const topBase = Math.max(pad, tickSize * 0.6);
  const yLabelSpace = input.yLabel ? labelSize * 1.2 + pad : 0;

  const axes = (top: number) => {
    const bottom = Math.max(top + 1, height - bottomMargin);
    const yProj = projector(input.yRange, [bottom, top], input.yLog);
    const yTicks =
      bottom - top > tickSize * 1.5
        ? chooseTicks({ range: input.yRange, log: input.yLog, length: bottom - top, horizontal: false, font: tickSize, measure, position: (v) => project(yProj, v) })
        : EMPTY;
    const yTickWidth = Math.max(0, ...yTicks.widths);
    let left = pad + yLabelSpace + yTickWidth + pad * 0.6 + tickLength;
    let right = Math.max(left + 1, width - pad);
    let xProj = projector(input.xRange, [left, right], input.xLog);
    let xTicks = EMPTY;
    for (let pass = 0; pass < 2; pass++) {
      xTicks =
        right - left > tickSize * 2
          ? chooseTicks({ range: input.xRange, log: input.xLog, length: right - left, horizontal: true, font: tickSize, measure, position: (v) => project(xProj, v) })
          : EMPTY;
      // Labels of the first and last ticks may stick out of the box: pull the plot area in.
      let overRight = 0;
      let overLeft = 0;
      xTicks.values.forEach((v, k) => {
        const p = project(xProj, v);
        overRight = Math.max(overRight, p + xTicks.widths[k] / 2 - (width - 2));
        overLeft = Math.max(overLeft, 2 - (p - xTicks.widths[k] / 2));
      });
      if (overRight <= 0.5 && overLeft <= 0.5) break;
      right = Math.max(left + 1, right - Math.max(0, overRight));
      left = Math.min(right - 1, left + Math.max(0, overLeft));
      xProj = projector(input.xRange, [left, right], input.xLog);
    }
    return { left, right, top, bottom, xProj, yProj, xTicks, yTicks };
  };

  let top = topBase;
  let frame = axes(top);
  let legendFlow = flowLegend([], legendSize, 0, measure);
  if (input.legend.length) {
    for (let pass = 0; pass < 3; pass++) {
      legendFlow = flowLegend(input.legend, legendSize, Math.max(1, width - pad - frame.left), measure);
      const nextTop = pad * 0.5 + legendFlow.rows * rowHeight + topBase;
      if (nextTop === top) break;
      top = nextTop;
      const previousLeft = frame.left;
      frame = axes(top);
      if (frame.left <= previousLeft) break;
    }
  }

  const { left, right, bottom, xProj, yProj, xTicks, yTicks } = frame;
  const legend: LegendItem[] = legendFlow.items.map(({ entry, x, row }) => ({ ...entry, x: left + x, y: pad * 0.5 + rowHeight * (row + 0.5) }));

  const fit = (text: string, available: number): number => {
    const w = measure(text, labelSize);
    return w > available && w > 0 ? Math.max(labelSize * 0.6, round1((labelSize * available) / w)) : labelSize;
  };
  const xLabel: AxisLabel | null = input.xLabel
    ? { text: input.xLabel, x: (left + right) / 2, y: height - pad * 0.6 - labelSize * 0.25, size: fit(input.xLabel, Math.max(1, width - 2 * pad)) }
    : null;
  const yLabel: AxisLabel | null = input.yLabel
    ? { text: input.yLabel, x: pad + labelSize * 0.6, y: (top + bottom) / 2, size: fit(input.yLabel, Math.max(1, bottom - top + 2 * pad)) }
    : null;

  return {
    width,
    height,
    left,
    top,
    right,
    bottom,
    tickSize,
    labelSize,
    legendSize,
    tickLength,
    xTickTop: bottom + xTickOffset,
    yTickRight: left - tickLength - pad * 0.6,
    xTicks,
    yTicks,
    xLabel,
    yLabel,
    legend,
    swatch: legendFlow.swatch,
    xProj,
    yProj,
  };
}
