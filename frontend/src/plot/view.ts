// The plot's imperative view. Layers, so that only what changes is touched:
//   grid, axes, legend, static series  -> drawn on a data, settings or size change;
//   a series whose data is a track     -> only its paths' `d` change when its param changes;
//   the cursor                         -> only a transform (line) and cx/cy (dot) change.
// Param changes are handled synchronously from store subscriptions; data, settings and size changes
// are coalesced (microtask, or directly in the ResizeObserver callback, before paint).

import { watch, type WatchStopHandle } from "vue";
import type { AnchorPoint, ElementContext } from "@/core/registry";
import type { Box, Cursor, Vec3 } from "@/contract/types";
import type { ParamValue } from "@/core/store";
import { clientToLocal, cursorX, dotPoint, endValue, localToClient, readCursor, stepValue, valueFromPointer, type CursorModel } from "./cursor";
import { itemSamplesChanged, readSeries, sampleChannel, type Channel, type DataEnv, type Numbers, type PlotData, type SeriesModel } from "./data";
import { dashArray, drawAxes, drawGrid, drawLegend, seriesStyle, svgElement } from "./draw";
import { computeLayout, type LegendEntry, type PlotLayout } from "./layout";
import { textMeasure } from "./measure";
import { areaPath, bandPath, dotsPath, linePath, Scratch } from "./paths";
import { axisRange, invert, project, projectInto, type Range, type ScaleType } from "./scales";

/** The props of a plot that are not data. */
export interface PlotSettings {
  x: string;
  y: string;
  xrange: Range | null;
  yrange: Range | null;
  xscale: ScaleType;
  yscale: ScaleType;
  legend: boolean;
}

function asRange(value: unknown): Range | null {
  return Array.isArray(value) && value.length === 2 && value.every((v) => typeof v === "number") ? [value[0], value[1]] : null;
}

export function readSettings(props: Record<string, unknown>): PlotSettings {
  return {
    x: typeof props.x === "string" ? props.x : "",
    y: typeof props.y === "string" ? props.y : "",
    xrange: asRange(props.xrange),
    yrange: asRange(props.yrange),
    xscale: props.xscale === "log" ? "log" : "linear",
    yscale: props.yscale === "log" ? "log" : "linear",
    legend: props.legend === true,
  };
}

interface SeriesView {
  model: SeriesModel;
  group: SVGGElement;
  fill: SVGPathElement | null;
  lines: SVGPathElement[];
  dots: SVGPathElement | null;
  px: Float64Array;
  py: Float64Array;
  py2: Float64Array;
  scratch: Scratch;
  scratch2: Scratch;
  /** Current data (views into track buffers or the static arrays) and point count. */
  xs: Numbers;
  ys: Numbers;
  n: number;
}

interface ParamActions {
  series: SeriesView[];
  cursor: boolean;
  data: boolean;
}

interface Theme {
  fontSize: number;
  lineWidth: number;
  fontFamily: string;
}

let clipCounter = 0;

function finite(v: number): boolean {
  return v - v === 0;
}

function round(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * Origin and scale (client px per logical px) of the logical canvas the element lives on: the
 * nearest slide layer (`.sk-layer`, which moves during transitions) or canvas.
 */
function canvasFrame(element: Element): { left: number; top: number; scale: number } {
  const canvas = element.closest<HTMLElement>(".sk-layer, .sk-canvas, [data-sk-canvas]");
  if (!canvas) return { left: 0, top: 0, scale: 1 };
  const rect = canvas.getBoundingClientRect();
  return { left: rect.left, top: rect.top, scale: canvas.offsetWidth ? rect.width / canvas.offsetWidth : 1 };
}

export class PlotView {
  readonly root: HTMLElement;
  readonly svg: SVGSVGElement;
  private readonly ctx: ElementContext;
  private readonly env: DataEnv;
  private readonly clipRect: SVGRectElement;
  private readonly gGrid: SVGGElement;
  private readonly gSeries: SVGGElement;
  private readonly gAxes: SVGGElement;
  private readonly gLegend: SVGGElement;
  private readonly hit: SVGRectElement;
  private readonly gCursor: SVGGElement;
  private readonly cursorMove: SVGGElement;
  private readonly cursorLines: SVGLineElement[];
  private readonly cursorDot: SVGCircleElement;

  private items: readonly unknown[];
  private cursorProp: Cursor | null;
  private settings: PlotSettings;
  private data: PlotData | null = null;
  private cursor: CursorModel | null = null;
  private layout: PlotLayout | null = null;
  private views: SeriesView[] = [];
  private actions = new Map<string, ParamActions>();
  private layoutKey = "";
  private legendKey = "";
  private theme: Theme = { fontSize: 32, lineWidth: 2, fontFamily: "" };
  private width = 0;
  private height = 0;
  /** Device px per logical px (decimation columns). */
  private density = 1;
  private dirtyData = true;
  private dirtyLayout = true;
  private scheduled = false;
  /** False until the slide is entered (a neighbour slide mounted in advance does no work). */
  private active = false;
  private stale = false;
  private destroyed = false;
  private dragging: number | null = null;
  private swallowClick = false;
  private dotAt: [number, number] | null = null;
  private unsubscribe: (() => void) | null = null;
  private stopLive: WatchStopHandle | null = null;
  private liveKey = "";
  private resizeObserver: ResizeObserver | null = null;
  private readonly warned = new Set<string>();

  constructor(root: HTMLElement, ctx: ElementContext, items: readonly unknown[], cursor: Cursor | null, settings: PlotSettings) {
    this.root = root;
    this.ctx = ctx;
    this.items = items;
    this.cursorProp = cursor;
    this.settings = settings;
    this.env = {
      buffer: (id) => ctx.buffers.get(id),
      live: (id) => ctx.params.getLive(id),
      coordinate: (param) => this.coordinate(param),
      warn: (message) => this.warn(message),
    };

    const svg = svgElement("svg", { class: "sk-plot-svg", role: "group" });
    this.svg = svg;
    const clipId = `sk-plot-clip-${++clipCounter}`;
    const defs = svgElement("defs", {}, svg);
    const clip = svgElement("clipPath", { id: clipId }, defs);
    this.clipRect = svgElement("rect", {}, clip);
    this.gGrid = svgElement("g", { class: "sk-plot-gridlayer" }, svg);
    this.hit = svgElement("rect", { class: "sk-plot-hit" }, svg);
    this.gSeries = svgElement("g", { class: "sk-plot-series", "clip-path": `url(#${clipId})` }, svg);
    this.gAxes = svgElement("g", { class: "sk-plot-axes" }, svg);
    this.gLegend = svgElement("g", { class: "sk-plot-legend" }, svg);
    this.gCursor = svgElement("g", { class: "sk-plot-cursor", visibility: "hidden" }, svg);
    this.cursorMove = svgElement("g", {}, this.gCursor);
    this.cursorLines = [
      svgElement("line", { class: "sk-plot-cursor-halo" }, this.cursorMove),
      svgElement("line", { class: "sk-plot-cursor-line" }, this.cursorMove),
      svgElement("line", { class: "sk-plot-cursor-hit" }, this.cursorMove),
    ];
    this.cursorDot = svgElement("circle", { class: "sk-plot-cursor-dot", r: 0, visibility: "hidden" }, this.gCursor);
    root.appendChild(svg);

    svg.addEventListener("pointerdown", this.onPointerDown);
    svg.addEventListener("pointermove", this.onPointerMove);
    svg.addEventListener("pointerup", this.onPointerUp);
    svg.addEventListener("pointercancel", this.onPointerUp);
    svg.addEventListener("lostpointercapture", this.onPointerUp);
    svg.addEventListener("click", this.onClick);
    this.gCursor.addEventListener("keydown", this.onKey);
  }

  /** Measure the box, draw at once (shot mode is ready after the first frame), watch the size. */
  start(): void {
    this.width = this.root.clientWidth;
    this.height = this.root.clientHeight;
    this.flush();
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver((entries) => {
        const box = entries[entries.length - 1].contentRect;
        if (Math.abs(box.width - this.width) < 0.5 && Math.abs(box.height - this.height) < 0.5) return;
        this.width = box.width;
        this.height = box.height;
        this.dirtyLayout = true;
        this.flush();
      });
      this.resizeObserver.observe(this.root);
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.unsubscribe?.();
    this.stopLive?.();
    this.resizeObserver?.disconnect();
    this.svg.remove();
  }

  // -- inputs -----------------------------------------------------------------------------------

  setSettings(settings: PlotSettings): void {
    if (JSON.stringify(settings) === JSON.stringify(this.settings)) return;
    this.settings = settings;
    this.dirtyLayout = true;
    this.schedule();
  }

  setItems(items: readonly unknown[]): void {
    if (items === this.items) return;
    this.items = items;
    this.invalidateData();
  }

  setCursor(cursor: Cursor | null): void {
    if (cursor === this.cursorProp) return;
    this.cursorProp = cursor;
    this.invalidateData();
  }

  invalidateData(): void {
    this.dirtyData = true;
    this.schedule();
  }

  /** Slide lifecycle: no drawing while the slide is not current; catch up on enter. */
  setActive(active: boolean): void {
    this.active = active;
    if (active && this.stale) {
      this.stale = false;
      this.layoutKey = "";
      this.dirtyLayout = true;
      this.flush();
    }
  }

  /** Redraw everything now (frame-time measurement, forced refresh). */
  redraw(): void {
    this.layoutKey = "";
    this.legendKey = "";
    this.dirtyLayout = true;
    this.flush();
  }

  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => this.flush());
  }

  /** Rebuild data and redraw what is dirty. */
  flush(): void {
    this.scheduled = false;
    if (this.destroyed) return;
    if (!this.active) {
      this.stale = true;
      return;
    }
    if (this.dirtyData) {
      this.dirtyData = false;
      this.rebuildData();
      this.dirtyLayout = true;
    }
    if (this.dirtyLayout && this.width > 0 && this.height > 0) {
      this.dirtyLayout = false;
      this.draw();
    }
  }

  // -- data -------------------------------------------------------------------------------------

  private warn(message: string): void {
    if (this.warned.has(message)) return;
    this.warned.add(message);
    this.ctx.report("warn", message);
  }

  private coordinate(param: string): number {
    if (!this.ctx.params.has(param)) {
      this.warn(`unknown param ${JSON.stringify(param)}; params: ${this.ctx.params.names().join(", ") || "none"}`);
      return 0;
    }
    return this.ctx.params.coordinate(param);
  }

  private channelData(channel: Channel): Numbers {
    return sampleChannel(channel, channel.kind === "track" ? this.coordinate(channel.param) : 0);
  }

  private rebuildData(): void {
    // A missing buffer must not take the slide down: report it and draw what is readable.
    try {
      this.data = readSeries(this.items, this.env);
    } catch (error) {
      this.ctx.report("error", `series: ${error instanceof Error ? error.message : String(error)}`);
      this.data = readSeries([], this.env);
    }
    try {
      this.cursor = readCursor(this.cursorProp, (id) => this.ctx.buffers.get(id), (m) => this.warn(m));
    } catch (error) {
      this.ctx.report("error", `cursor: ${error instanceof Error ? error.message : String(error)}`);
      this.cursor = null;
    }
    if (this.cursor && !this.ctx.params.has(this.cursor.param)) {
      this.warn(`cursor: unknown param ${JSON.stringify(this.cursor.param)}`);
      this.cursor = null;
    }
    // live series are known once their first value lands: judge the name only then
    const pending = [...this.data.lives].some((id) => this.env.live(id) === undefined);
    if (this.cursor?.series && !pending && !this.data.series.some((s) => s.name === this.cursor!.series)) {
      const names = this.data.series.map((s) => s.name).join(", ") || "none";
      this.warn(
        `cursor.series ${JSON.stringify(this.cursor.series)} is not a series of this plot; series: ${names} ` +
          "(unnamed series of the i-th item, when it is computed, are named d<i>-series-<n>)",
      );
    }
    this.buildSeriesViews();
    this.subscribe();
    this.watchLive([...this.data.lives]);
  }

  private watchLive(ids: string[]): void {
    const key = ids.join("\u0000");
    if (key === this.liveKey) return;
    this.liveKey = key;
    this.stopLive?.();
    this.stopLive = ids.length
      ? watch(
          () => ids.map((id) => this.ctx.params.getLive(id)),
          () => this.invalidateData(),
          { flush: "sync" },
        )
      : null;
  }

  private subscribe(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    const actions = new Map<string, ParamActions>();
    const entry = (param: string) => {
      let a = actions.get(param);
      if (!a) actions.set(param, (a = { series: [], cursor: false, data: false }));
      return a;
    };
    for (const view of this.views) for (const param of view.model.params) entry(param).series.push(view);
    if (this.cursor) {
      entry(this.cursor.param).cursor = true;
      if (this.cursor.track) entry(this.cursor.track.param).cursor = true;
    }
    for (const param of this.data?.dataParams ?? []) entry(param).data = true;
    for (const name of actions.keys()) if (!this.ctx.params.has(name)) actions.delete(name);
    this.actions = actions;
    if (actions.size) this.unsubscribe = this.ctx.params.subscribe([...actions.keys()], (name) => this.onParam(name));
  }

  private onParam(name: string): void {
    const actions = this.actions.get(name);
    if (!actions || this.destroyed) return;
    if (!this.active) {
      this.stale = true;
      return;
    }
    if (this.dirtyData || this.dirtyLayout || !this.layout) return;
    if (actions.data && this.data && itemSamplesChanged(this.items, this.data, this.env)) {
      this.invalidateData();
      return;
    }
    let dot = false;
    for (const view of actions.series) {
      this.updateSeries(view);
      if (view.model.name === this.cursor?.series) dot = true;
    }
    if (actions.cursor || dot) this.updateCursor();
  }

  // -- drawing ----------------------------------------------------------------------------------

  private readTheme(): Theme {
    const style = getComputedStyle(this.svg);
    const number = (name: string, fallback: number) => {
      const v = parseFloat(style.getPropertyValue(name));
      return Number.isFinite(v) ? v : fallback;
    };
    return { fontSize: number("--sk-font-size", 32), lineWidth: number("--sk-line-width", 2), fontFamily: style.fontFamily };
  }

  private legendEntries(): LegendEntry[] {
    if (!this.settings.legend || !this.data) return [];
    return this.data.series.filter((s) => s.label !== null).map((s) => ({ name: s.name, label: s.label!, kind: s.kind, index: s.index }));
  }

  private draw(): void {
    const data = this.data;
    if (!data) return;
    this.theme = this.readTheme();
    const ctm = this.svg.getScreenCTM?.();
    const ratio = typeof devicePixelRatio === "number" ? devicePixelRatio : 1;
    this.density = Math.min(8, Math.max(1, (ctm ? Math.hypot(ctm.a, ctm.b) : 1) * ratio));
    const s = this.settings;
    const warn = (axis: string) => (message: string) => this.warn(`${axis}: ${message}`);
    const xRange = axisRange(s.xrange, data.xExtent, s.xscale, warn("xrange"));
    const yRange = axisRange(s.yrange, data.yExtent, s.yscale, warn("yrange"));
    const legend = this.legendEntries();
    const layout = computeLayout({
      width: this.width,
      height: this.height,
      fontSize: this.theme.fontSize,
      xLabel: s.x,
      yLabel: s.y,
      xRange,
      yRange,
      xLog: s.xscale === "log",
      yLog: s.yscale === "log",
      legend,
      measure: textMeasure(this.theme.fontFamily),
    });
    this.layout = layout;

    const key = JSON.stringify([this.width, this.height, xRange, yRange, s.x, s.y, layout.left, layout.top, layout.right, layout.bottom, layout.xTicks.labels, layout.yTicks.labels, layout.xLabel?.size, layout.yLabel?.size]);
    if (key !== this.layoutKey) {
      this.layoutKey = key;
      this.svg.setAttribute("viewBox", `0 0 ${round(this.width)} ${round(this.height)}`);
      const area = { x: round(layout.left), y: round(layout.top), width: round(Math.max(0, layout.right - layout.left)), height: round(Math.max(0, layout.bottom - layout.top)) };
      for (const [k, v] of Object.entries(area)) {
        this.clipRect.setAttribute(k, String(v));
        this.hit.setAttribute(k, String(v));
      }
      drawGrid(this.gGrid, layout);
      drawAxes(this.gAxes, layout);
      for (const line of this.cursorLines) {
        line.setAttribute("y1", String(round(layout.top)));
        line.setAttribute("y2", String(round(layout.bottom)));
      }
    }
    const legendKey = JSON.stringify([layout.legend, data.series.map((x) => seriesStyle(x) + x.kind + x.dashed)]);
    if (legendKey !== this.legendKey) {
      this.legendKey = legendKey;
      drawLegend(this.gLegend, layout, data.series, this.theme.lineWidth);
    }
    this.hit.style.display = this.cursor ? "" : "none";
    for (const view of this.views) {
      this.styleSeries(view);
      this.updateSeries(view);
    }
    this.updateCursor();
    this.ctx.anchorsMoved?.();
  }

  private buildSeriesViews(): void {
    const data = this.data!;
    this.gSeries.replaceChildren();
    // Fills first so that no fill covers another series' line.
    const fills = svgElement("g", {}, this.gSeries);
    const strokes = svgElement("g", {}, this.gSeries);
    this.views = data.series.map((model) => {
      const style = seriesStyle(model);
      const group = svgElement("g", { class: `sk-plot-s sk-plot-${model.kind}`, "data-series": model.name, style }, strokes);
      let fill: SVGPathElement | null = null;
      const lines: SVGPathElement[] = [];
      let dots: SVGPathElement | null = null;
      if (model.kind === "area" || model.kind === "band") {
        const fillGroup = svgElement("g", { style }, fills);
        fill = svgElement("path", { class: "sk-plot-fill" }, fillGroup);
      }
      if (model.kind === "scatter") dots = svgElement("path", { class: "sk-plot-dots" }, group);
      else {
        lines.push(svgElement("path", { class: model.kind === "band" ? "sk-plot-line sk-plot-edge" : "sk-plot-line" }, group));
        if (model.kind === "band") lines.push(svgElement("path", { class: "sk-plot-line sk-plot-edge" }, group));
      }
      return {
        model,
        group,
        fill,
        lines,
        dots,
        px: new Float64Array(0),
        py: new Float64Array(0),
        py2: new Float64Array(0),
        scratch: new Scratch(),
        scratch2: new Scratch(),
        xs: [],
        ys: [],
        n: 0,
      } satisfies SeriesView;
    });
  }

  /** Width-dependent stroke attributes (dash pattern in px of the series width). */
  private styleSeries(view: SeriesView): void {
    const { model } = view;
    const width = (model.width ?? this.theme.lineWidth) * (model.kind === "band" ? 0.5 : 1);
    for (const line of view.lines) {
      if (model.dashed) line.setAttribute("stroke-dasharray", dashArray(width));
      else line.removeAttribute("stroke-dasharray");
    }
  }

  /** Sample the series' data at the current params and rewrite its paths' `d`. */
  private updateSeries(view: SeriesView): void {
    const layout = this.layout;
    if (!layout) return;
    const { model } = view;
    const xs = this.channelData(model.x);
    const ys = this.channelData(model.y);
    const y2s = model.y2 ? this.channelData(model.y2) : null;
    const n = Math.min(xs.length, ys.length, y2s ? y2s.length : Infinity);
    view.xs = xs;
    view.ys = ys;
    view.n = n;
    view.px = projectInto(layout.xProj, xs, n, view.px);
    view.py = projectInto(layout.yProj, ys, n, view.py);
    switch (model.kind) {
      case "line":
        view.lines[0].setAttribute("d", linePath(view.px, view.py, n, view.scratch, this.density));
        break;
      case "scatter":
        view.dots!.setAttribute("d", dotsPath(view.px, view.py, n, this.width, this.height));
        break;
      case "area": {
        const zero = project(layout.yProj, 0);
        const base = finite(zero) ? zero : layout.bottom;
        view.fill!.setAttribute("d", areaPath(view.px, view.py, n, base, view.scratch, this.density));
        view.lines[0].setAttribute("d", linePath(view.px, view.py, n, view.scratch, this.density));
        break;
      }
      case "band": {
        view.py2 = projectInto(layout.yProj, y2s!, n, view.py2);
        view.fill!.setAttribute("d", bandPath(view.px, view.py, view.py2, n, view.scratch, view.scratch2, this.density));
        view.lines[0].setAttribute("d", linePath(view.px, view.py, n, view.scratch, this.density));
        view.lines[1].setAttribute("d", linePath(view.px, view.py2, n, view.scratch, this.density));
        break;
      }
    }
  }

  private updateCursor(): void {
    const layout = this.layout;
    const cursor = this.cursor;
    if (!layout || !cursor) {
      this.gCursor.setAttribute("visibility", "hidden");
      this.gCursor.removeAttribute("tabindex");
      this.dotAt = null;
      return;
    }
    const params = this.ctx.params;
    const value = params.get(cursor.param);
    const coordinate = params.coordinate(cursor.param);
    const trackCoordinate = cursor.track ? this.coordinate(cursor.track.param) : coordinate;
    const x = cursorX(cursor, value, coordinate, trackCoordinate);
    const px = project(layout.xProj, x);
    const inside = finite(px) && px >= layout.left - 0.5 && px <= layout.right + 0.5;
    this.gCursor.setAttribute("visibility", inside ? "inherit" : "hidden"); // never "visible": a hidden slide stays hidden
    if (!this.gCursor.hasAttribute("tabindex")) this.initCursorAccessibility();
    if (inside) this.cursorMove.setAttribute("transform", `translate(${round(px)},0)`);
    if (document.activeElement === (this.gCursor as Element)) this.gCursor.setAttribute("aria-valuenow", String(value));

    this.dotAt = null;
    const view = cursor.series ? this.views.find((v) => v.model.name === cursor.series) : undefined;
    if (view && inside) {
      const point = dotPoint(cursor, view.xs, view.ys, view.n, x, trackCoordinate);
      if (point) {
        const dx = project(layout.xProj, point[0]);
        const dy = project(layout.yProj, point[1]);
        if (finite(dx) && finite(dy) && dy >= layout.top - 0.5 && dy <= layout.bottom + 0.5) {
          this.cursorDot.setAttribute("cx", String(round(dx)));
          this.cursorDot.setAttribute("cy", String(round(dy)));
          this.dotAt = [dx, dy];
        }
      }
    }
    if (this.dotAt) {
      const size = (view!.model.width ?? this.theme.lineWidth) * 3 + 6;
      if (this.cursorDot.getAttribute("r") !== String(round(size / 2))) this.cursorDot.setAttribute("r", String(round(size / 2)));
      if (this.cursorDot.getAttribute("visibility") !== "inherit") this.cursorDot.setAttribute("visibility", "inherit");
    } else if (this.cursorDot.getAttribute("visibility") !== "hidden") this.cursorDot.setAttribute("visibility", "hidden");
  }

  private initCursorAccessibility(): void {
    const cursor = this.cursor!;
    const spec = this.ctx.params.spec(cursor.param);
    this.gCursor.setAttribute("tabindex", "0");
    this.gCursor.setAttribute("role", "slider");
    this.gCursor.setAttribute("aria-label", spec.label || cursor.param);
    if (spec.kind === "slider") {
      this.gCursor.setAttribute("aria-valuemin", String(spec.min));
      this.gCursor.setAttribute("aria-valuemax", String(spec.max));
    } else if (spec.kind === "time") {
      this.gCursor.setAttribute("aria-valuemin", "0");
      this.gCursor.setAttribute("aria-valuemax", String(spec.frames - 1));
    }
  }

  // -- interaction ------------------------------------------------------------------------------

  private interactive(target: EventTarget | null): boolean {
    return !!this.cursor && target instanceof Element && (target === this.hit || this.gCursor.contains(target));
  }

  private setFromClient(clientX: number, clientY: number): void {
    const layout = this.layout;
    const cursor = this.cursor;
    const matrix = this.svg.getScreenCTM?.();
    if (!layout || !cursor || !matrix) return;
    const local = clientToLocal(matrix, clientX, clientY);
    if (!local) return;
    const px = Math.min(layout.right, Math.max(layout.left, local.x));
    const x = invert(layout.xProj, px);
    const params = this.ctx.params;
    const value = valueFromPointer(cursor, params.spec(cursor.param), x, params.coordinate(cursor.param));
    if (value === null) return;
    try {
      params.set(cursor.param, value);
    } catch (error) {
      this.warn(String(error instanceof Error ? error.message : error));
    }
  }

  // A pointer drag does not take keyboard focus: after dragging, arrow keys still go to the deck
  // (presenters' clickers send arrows); Tab focuses the cursor for keyboard stepping.
  private readonly onPointerDown = (event: PointerEvent): void => {
    if (!this.interactive(event.target) || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    this.dragging = event.pointerId;
    this.swallowClick = true;
    try {
      this.svg.setPointerCapture(event.pointerId);
    } catch {
      // not capturable (synthetic event): the drag still works inside the plot
    }
    this.setFromClient(event.clientX, event.clientY);
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (this.dragging !== event.pointerId) return;
    event.preventDefault();
    this.setFromClient(event.clientX, event.clientY);
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (this.dragging !== event.pointerId) return;
    this.dragging = null;
    if (this.svg.hasPointerCapture?.(event.pointerId)) this.svg.releasePointerCapture(event.pointerId);
  };

  /** The click ending a cursor drag (targeted at the svg under capture) must not reach the deck. */
  private readonly onClick = (event: MouseEvent): void => {
    if (this.swallowClick || this.interactive(event.target)) event.stopPropagation();
    this.swallowClick = false;
  };

  private readonly onKey = (event: KeyboardEvent): void => {
    const cursor = this.cursor;
    if (!cursor) return;
    const params = this.ctx.params;
    const spec = params.spec(cursor.param);
    const value = params.get(cursor.param);
    const coordinate = cursor.track ? this.coordinate(cursor.track.param) : params.coordinate(cursor.param);
    let next: ParamValue;
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      next = stepValue(cursor, spec, value, coordinate, event.key === "ArrowRight" ? 1 : -1, event.shiftKey);
    } else if (event.key === "Home" || event.key === "End") {
      next = endValue(cursor, spec, event.key === "End" ? 1 : -1);
    } else return;
    event.preventDefault();
    event.stopPropagation();
    try {
      params.set(cursor.param, next);
    } catch (error) {
      this.warn(String(error instanceof Error ? error.message : error));
    }
  };

  // -- anchors and box --------------------------------------------------------------------------

  private toCanvas(x: number, y: number): AnchorPoint | null {
    const matrix = this.svg.getScreenCTM?.();
    if (!matrix || !finite(x) || !finite(y)) return null;
    const client = localToClient(matrix, x, y);
    const frame = canvasFrame(this.root);
    return { x: (client.x - frame.left) / frame.scale, y: (client.y - frame.top) / frame.scale };
  }

  /** `part` = a series name: the cursor dot on it, else its last point; `point` = [x, y] in data units. */
  anchor(part: string | null, point: Vec3 | number[] | null): AnchorPoint | null {
    const layout = this.layout;
    if (!layout) return null;
    if (point && point.length >= 2) return this.toCanvas(project(layout.xProj, point[0]), project(layout.yProj, point[1]));
    if (part === null) return null;
    const view = this.views.find((v) => v.model.name === part);
    if (!view) return null;
    if (this.cursor?.series === part && this.dotAt) return this.toCanvas(this.dotAt[0], this.dotAt[1]);
    for (let i = view.n - 1; i >= 0; i--) {
      if (finite(view.px[i]) && finite(view.py[i])) return this.toCanvas(view.px[i], view.py[i]);
    }
    return null;
  }

  /** The drawn box in logical canvas px. */
  box(): Box | null {
    const rect = this.svg.getBoundingClientRect();
    if (!rect.width && !rect.height) return null;
    const frame = canvasFrame(this.root);
    return [(rect.left - frame.left) / frame.scale, (rect.top - frame.top) / frame.scale, rect.width / frame.scale, rect.height / frame.scale];
  }

  /** For tests and the harness: the current layout. */
  get currentLayout(): PlotLayout | null {
    return this.layout;
  }
}
