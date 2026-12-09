// Imperative SVG drawing of the static layer: grid, axes, tick labels, axis labels, legend.
// Every colour and font comes from CSS classes reading theme tokens (plot.css).

import { COLOR_PATTERN } from "@/contract/spec";
import type { SeriesModel } from "./data";
import type { PlotLayout } from "./layout";
import { project } from "./scales";

export const SVG_NS = "http://www.w3.org/2000/svg";

export function svgElement<K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, string | number> = {}, parent?: Element): SVGElementTagNameMap[K] {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  parent?.appendChild(element);
  return element;
}

function r(v: number): number {
  return Math.round(v * 100) / 100;
}

/** Grid lines at the ticks, one path. */
export function drawGrid(group: SVGGElement, layout: PlotLayout): void {
  const { left, right, top, bottom, xProj, yProj } = layout;
  let d = "";
  for (const v of layout.xTicks.values) d += `M${r(project(xProj, v))},${r(top)}V${r(bottom)}`;
  for (const v of layout.yTicks.values) d += `M${r(left)},${r(project(yProj, v))}H${r(right)}`;
  group.replaceChildren(svgElement("path", { class: "sk-plot-grid", d }));
}

/** Spines (left and bottom), tick marks, tick labels and axis labels. */
export function drawAxes(group: SVGGElement, layout: PlotLayout): void {
  const { left, right, top, bottom, xProj, yProj, tickLength: t } = layout;
  group.replaceChildren();
  let marks = "";
  for (const v of layout.xTicks.values) marks += `M${r(project(xProj, v))},${r(bottom)}v${t}`;
  for (const v of layout.yTicks.values) marks += `M${r(left)},${r(project(yProj, v))}h${-t}`;
  svgElement("path", { class: "sk-plot-ticks", d: marks }, group);
  svgElement("path", { class: "sk-plot-spine", d: `M${r(left)},${r(top)}V${r(bottom)}H${r(right)}` }, group);

  const xLabels = svgElement("g", { class: "sk-plot-ticklabels", "font-size": layout.tickSize, "text-anchor": "middle" }, group);
  layout.xTicks.values.forEach((v, k) => {
    const text = svgElement("text", { x: r(project(xProj, v)), y: r(layout.xTickTop), dy: "0.71em" }, xLabels);
    text.textContent = layout.xTicks.labels[k];
  });
  const yLabels = svgElement("g", { class: "sk-plot-ticklabels", "font-size": layout.tickSize, "text-anchor": "end" }, group);
  layout.yTicks.values.forEach((v, k) => {
    const text = svgElement("text", { x: r(layout.yTickRight), y: r(project(yProj, v)), dy: "0.32em" }, yLabels);
    text.textContent = layout.yTicks.labels[k];
  });

  if (layout.xLabel) {
    const { x, y, size, text } = layout.xLabel;
    const element = svgElement("text", { class: "sk-plot-label", x: r(x), y: r(y), "font-size": size, "text-anchor": "middle" }, group);
    element.textContent = text;
  }
  if (layout.yLabel) {
    const { x, y, size, text } = layout.yLabel;
    const element = svgElement(
      "text",
      { class: "sk-plot-label", x: r(x), y: r(y), dy: "0.32em", "font-size": size, "text-anchor": "middle", transform: `rotate(-90 ${r(x)} ${r(y)})` },
      group,
    );
    element.textContent = text;
  }
}

/** The CSS colour of a series: its own `#rrggbb[aa]`, else theme series-k (k cycling 1..6). */
export function seriesColor(series: Pick<SeriesModel, "color" | "index">): string {
  if (series.color && COLOR_PATTERN.test(series.color)) return series.color;
  return `var(--sk-series-${(series.index % 6) + 1})`;
}

/** Custom properties a series group sets for its paths. */
export function seriesStyle(series: SeriesModel): string {
  const width = series.width !== null && series.width >= 0 ? `${series.width}px` : "var(--sk-line-width)";
  const size = `${series.size !== null && series.size >= 0 ? series.size : 6}px`;
  return `--sk-plot-color:${seriesColor(series)};--sk-plot-width:${width};--sk-plot-size:${size}`;
}

/** Dash pattern for a dashed stroke of a given width. */
export function dashArray(width: number): string {
  const w = Math.max(width, 0.5);
  return `${r(w * 3)} ${r(w * 2.5)}`;
}

/** Legend rows above the plot area: a swatch of the series kind and its label. */
export function drawLegend(group: SVGGElement, layout: PlotLayout, series: SeriesModel[], lineWidth: number): void {
  group.replaceChildren();
  const size = layout.legendSize;
  const swatch = layout.swatch;
  for (const item of layout.legend) {
    const model = series.find((s) => s.index === item.index);
    if (!model) continue;
    const g = svgElement("g", { class: "sk-plot-legend-item", style: seriesStyle(model) }, group);
    const { x, y } = item;
    const width = model.width ?? lineWidth;
    if (model.kind === "scatter") {
      svgElement("path", { class: "sk-plot-dots", d: `M${r(x + swatch / 2)},${r(y)}h0` }, g);
    } else {
      const h = size * 0.7;
      if (model.kind === "area" || model.kind === "band") {
        svgElement("rect", { class: "sk-plot-fill", x: r(x), y: r(y - h / 2), width: r(swatch), height: r(h) }, g);
      }
      // A band shows its two edges, a line or an area its line.
      const edges = model.kind === "band" ? [y - h / 2, y + h / 2] : [y];
      for (const e of edges) {
        const line = svgElement("path", { class: model.kind === "band" ? "sk-plot-line sk-plot-edge" : "sk-plot-line", d: `M${r(x)},${r(e)}h${r(swatch)}` }, g);
        if (model.dashed) line.setAttribute("stroke-dasharray", dashArray(model.kind === "band" ? width / 2 : width));
      }
    }
    const text = svgElement("text", { class: "sk-plot-legend-text", x: r(x + swatch + size * 0.4), y: r(y), dy: "0.32em", "font-size": size }, g);
    text.textContent = item.label;
  }
}
