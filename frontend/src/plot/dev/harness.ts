// Dev harness of the plot element (WP5): mounts PlotElement directly with a minimal fake
// ElementContext (no deck engine). Built by build.mjs into a scratch directory and opened from
// file:// in headless Chrome. Query: ?doc=element_plot|slider_track_cursor|live|perf|gallery
// &theme=light|dark &w=&h= (box, logical px) &scale= (CSS scale of the canvas) &step=1
// &p.<param>=<value> &vals=<param>:v1,v2,v3 (one box per value, each with its own store)
// &live=1 (push the live value) &bench=1 &selftest=1

import { computed, createApp, h, shallowReactive, type ComponentPublicInstance, type VNode } from "vue";
import { createPinia, setActivePinia } from "pinia";
import type { Node, Param, PlotNode, StagekitDocument } from "@/contract/types";
import { BufferCache } from "@/core/buffers";
import type { AnchorProvider, ElementContext, MorphHooks, PatchHandler, ReportLevel } from "@/core/registry";
import { resolveProps } from "@/core/registry";
import { resolve } from "@/core/resolve";
import { useParamStore, type ParamStore, type ParamValue } from "@/core/store";
import PlotElement from "../PlotElement";
import type { PlotView } from "../view";
import elementPlot from "../../../../tests/fixtures/element_plot.json";
import sliderTrackCursor from "../../../../tests/fixtures/slider_track_cursor.json";
import liveDoc from "../../../../tests/fixtures/live.json";

const DARK: Record<string, string | number> = {
  fg: "#ededed",
  bg: "#121212",
  muted: "#a0a0a0",
  accent: "#6ea8ff",
  cursor: "#ededed",
  surface: "#1e1e1e",
  border: "#3a3a3a",
  "series-1": "#56b4e9",
  "series-2": "#e69f00",
  "series-3": "#009e73",
  "series-4": "#cc79a7",
  "series-5": "#f0e442",
  "series-6": "#d55e00",
};
const LENGTHS = new Set(["font-size", "title-size", "code-size", "padding", "gap", "radius", "line-width", "viewer-edge-width"]);

const query = new URLSearchParams(location.search);
const out: string[] = [];
const reports: string[] = [];

function log(line: string) {
  out.push(line);
  const pre = document.getElementById("out");
  if (pre) pre.textContent = out.join("\n");
}

// ---------------------------------------------------------------------------------------------
// documents
// ---------------------------------------------------------------------------------------------

function findPlot(node: Node): PlotNode | null {
  if (node.type === "plot") return node;
  for (const child of node.children as Node[]) {
    const hit = findPlot(child);
    if (hit) return hit;
  }
  return null;
}

function series(name: string, kind: string, x: unknown, y: unknown, extra: Record<string, unknown> = {}) {
  return { kind, name, x, y, y2: null, label: null, color: null, width: null, dashed: false, size: null, ...extra };
}

function plotNode(name: string, props: Record<string, unknown>): PlotNode {
  return {
    type: "plot",
    name,
    props: { series: [], x: "", y: "", xrange: null, yrange: null, xscale: "linear", yscale: "linear", cursor: null, legend: false, visible: true, opacity: 1, at: null, ...props },
    children: [],
  } as unknown as PlotNode;
}

interface Scene {
  doc: StagekitDocument;
  plots: PlotNode[];
  buffers: BufferCache;
}

function linspace(a: number, b: number, n: number): Float32Array {
  return Float32Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1));
}

/** 5,000-point line whose y is a track [60, 5000] over `t`, a cursor on slider `u`, a 100,000-point static line. */
function perfScene(): Scene {
  const n = 5000;
  const samples = 60;
  const buffers = new BufferCache();
  buffers.put("x", "float32", [n], linspace(0, 10, n));
  const ys = new Float32Array(samples * n);
  for (let s = 0; s < samples; s++) for (let k = 0; k < n; k++) ys[s * n + k] = Math.sin((k / n) * 10 + s * 0.2) * (1 + s / samples) + 0.05 * Math.sin(k * 0.7);
  buffers.put("ys", "float32", [samples, n], ys);
  const big = 100000;
  buffers.put("bx", "float32", [big], linspace(0, 10, big));
  buffers.put("by", "float32", [big], Float32Array.from({ length: big }, (_, k) => 0.6 * Math.cos(k * 0.0004) + 0.3 * Math.sin(k * 0.37)));
  const params: Record<string, Param> = {
    t: { kind: "time", label: "t", value: 0, frames: samples, fps: 30, loop: true },
    u: { kind: "slider", label: "u", value: 5, min: 0, max: 10, step: 0.1 },
  };
  const track = { $track: { param: "t", at: Array.from({ length: samples }, (_, i) => i), values: { $ref: "ys" }, interp: "linear" } };
  const plot = plotNode("perf", {
    series: [series("wave", "line", { $ref: "x" }, track, { label: "track [60, 5000]" }), series("big", "line", { $ref: "bx" }, { $ref: "by" }, { label: "static 100k", width: 1 })],
    x: "x",
    y: "y",
    legend: true,
    cursor: { param: "u", x: null, series: "wave" },
  });
  return { doc: { ...(elementPlot as unknown as StagekitDocument), params }, plots: [plot], buffers };
}

/** Tick formatting cases: huge and tiny magnitudes, log axes, negative noise-prone values, a flat series. */
function galleryScene(): Scene {
  const buffers = new BufferCache();
  const x = linspace(0, 2.2e6, 50);
  buffers.put("gx", "float32", [50], x);
  buffers.put("gy", "float32", [50], Float32Array.from(x, (v) => 3e-5 * (v / 2.2e6) ** 2));
  const lx = Float32Array.from({ length: 60 }, (_, i) => 10 ** (-2 + (6 * i) / 59));
  buffers.put("lx", "float32", [60], lx);
  buffers.put("ly", "float32", [60], Float32Array.from(lx, (v) => 3 * v ** 1.5));
  const nx = linspace(-0.3, 0.3, 40);
  buffers.put("nx", "float32", [40], nx);
  buffers.put("ny", "float32", [40], Float32Array.from(nx, (v) => v * 0.1 + 0.01 * Math.sin(v * 40)));
  const plots = [
    plotNode("big-small", { series: [series("a", "line", { $ref: "gx" }, { $ref: "gy" })], x: "N [cycles]", y: "strain [-]" }),
    plotNode("loglog", { series: [series("b", "scatter", { $ref: "lx" }, { $ref: "ly" }, { label: "3 x^1.5" })], x: "frequency [Hz]", y: "power", xscale: "log", yscale: "log", legend: true }),
    plotNode("negative", { series: [series("c", "line", { $ref: "nx" }, { $ref: "ny" }, { dashed: true, label: "dashed" }), series("d", "area", [-0.3, 0, 0.3], [0.01, 0.03, 0.01], { label: "area" }), series("f", "band", [-0.3, 0.3], [-0.03, -0.01], { y2: [-0.02, 0.0], label: "band", dashed: true })], x: "offset [m]", y: "", legend: true }),
    plotNode("flat", { series: [series("e", "line", [0, 1, 2, 3], [7, 7, 7, 7])], x: "", y: "constant" }),
  ];
  return { doc: elementPlot as unknown as StagekitDocument, plots, buffers };
}

function fixtureScene(doc: StagekitDocument): Scene {
  const plot = findPlot(doc.slides[0].root);
  if (!plot) throw new Error("no plot in the fixture");
  return { doc, plots: [plot], buffers: new BufferCache(doc.buffers) };
}

function scene(name: string): Scene {
  switch (name) {
    case "perf":
      return perfScene();
    case "gallery":
      return galleryScene();
    case "slider_track_cursor":
      return fixtureScene(sliderTrackCursor as unknown as StagekitDocument);
    case "live":
      return fixtureScene(liveDoc as unknown as StagekitDocument);
    default:
      return fixtureScene(elementPlot as unknown as StagekitDocument);
  }
}

// ---------------------------------------------------------------------------------------------
// fake element context
// ---------------------------------------------------------------------------------------------

class FakeContext implements ElementContext {
  readonly type = "plot" as const;
  readonly slide = 0;
  anchors: AnchorProvider | null = null;
  boxProvider: (() => [number, number, number, number] | null) | null = null;
  redraw: (() => void) | null = null;
  enter: (() => void)[] = [];
  leave: (() => void)[] = [];
  constructor(
    readonly name: string,
    readonly params: ParamStore,
    readonly buffers: BufferCache,
  ) {}
  resolve(value: unknown): unknown {
    return resolve(value, { params: this.params, buffers: this.buffers });
  }
  onPatch(_handler: PatchHandler): void {}
  onSlideEnter(callback: () => void): void {
    this.enter.push(callback);
  }
  onSlideLeave(callback: () => void): void {
    this.leave.push(callback);
  }
  provideAnchors(provider: AnchorProvider): void {
    this.anchors = provider;
  }
  provideBox(provider: () => [number, number, number, number] | null): void {
    this.boxProvider = provider;
  }
  provideMorph(_hooks: MorphHooks): void {}
  provideRedraw(redraw: () => void): void {
    this.redraw = redraw;
  }
  report(level: ReportLevel, message: string): void {
    reports.push(`${level}: ${this.name}: ${message}`);
  }
  renderChild(): VNode {
    throw new Error("plots have no children");
  }
}

// ---------------------------------------------------------------------------------------------
// page
// ---------------------------------------------------------------------------------------------

const name = query.get("doc") ?? "element_plot";
const { doc, plots, buffers } = scene(name);
const themeBase = query.get("theme") === "dark" ? "dark" : "light";
const tokens: Record<string, string | number> = { ...doc.theme.tokens, ...(themeBase === "dark" ? DARK : {}) };
const scale = Number(query.get("scale") ?? 1);
const [W, H] = doc.size;

function makeStore(overrides: [string, string][]): ParamStore {
  setActivePinia(createPinia());
  const store = useParamStore();
  store.init(doc.params);
  for (const [param, value] of overrides) {
    const spec = doc.params[param];
    if (!spec) continue;
    store.set(param, (spec?.kind === "toggle" ? value === "true" : spec?.kind === "select" ? value : Number(value)) as ParamValue);
  }
  return store;
}
const fixed = [...query].filter(([key]) => key.startsWith("p.")).map(([key, value]) => [key.slice(2), value] as [string, string]);
const [varied, valueList] = (query.get("vals") ?? "").split(":");
const variants: [string, string][][] = valueList ? valueList.split(",").map((v) => [...fixed, [varied, v]]) : [fixed];
const boxes = variants.length > 1 ? variants.map((v) => ({ node: plots[0], overrides: v })) : plots.map((node) => ({ node, overrides: fixed }));

const canvas = document.createElement("div");
canvas.className = "sk-canvas";
Object.assign(canvas.style, {
  position: "absolute",
  left: "0",
  top: "0",
  width: `${W}px`,
  height: `${H}px`,
  transform: `scale(${scale})`,
  transformOrigin: "0 0",
  background: "var(--sk-bg)",
  color: "var(--sk-fg)",
  fontFamily: "var(--sk-font-body)",
  overflow: "hidden",
});
for (const [key, value] of Object.entries(tokens)) canvas.style.setProperty(`--sk-${key}`, LENGTHS.has(key) ? `${value}px` : String(value));
document.getElementById("app")!.appendChild(canvas);

const title = document.createElement("div");
Object.assign(title.style, { position: "absolute", left: "64px", top: "40px", fontSize: "28px" });
title.textContent = `${name} · ${themeBase} · scale ${scale}`;
canvas.appendChild(title);

const boxW = Number(query.get("w") ?? 1472);
const boxH = Number(query.get("h") ?? 720);
const many = boxes.length > 1;
const columns = many ? Math.max(1, Math.floor((1472 + 24) / (boxW + 24))) : 1;
const cellW = boxW;
const cellH = boxH;

interface Mounted {
  node: PlotNode;
  store: ParamStore;
  ctx: FakeContext;
  box: HTMLElement;
  overrides: Record<string, unknown>;
  view: () => PlotView | null;
}
const mounted: Mounted[] = [];

boxes.forEach(({ node, overrides: paramValues }, k) => {
  const store = makeStore(paramValues);
  const box = document.createElement("div");
  box.className = "sk-el";
  box.dataset.skType = "plot";
  box.dataset.skName = node.name;
  const left = 64 + (k % columns) * (cellW + 24);
  const top = 116 + Math.floor(k / columns) * (cellH + 40);
  const label = document.createElement("div");
  Object.assign(label.style, { position: "absolute", left: `${left}px`, top: `${top - 22}px`, fontSize: "14px", color: "var(--sk-muted)" });
  label.textContent = paramValues.map(([p, v]) => `${p}=${v}`).join(" ") + ` · ${cellW}x${cellH}`;
  canvas.appendChild(label);
  Object.assign(box.style, { position: "absolute", left: `${left}px`, top: `${top}px`, width: `${cellW}px`, height: `${cellH}px`, overflow: "hidden", outline: query.get("outline") ? "1px dashed var(--sk-border)" : "" });
  canvas.appendChild(box);
  const ctx = new FakeContext(node.name, store, buffers);
  const overrides = shallowReactive<Record<string, unknown>>({});
  const stepped = paramValues.find(([key]) => key === "step")?.[1] ?? query.get("step");
  if (stepped === "1") {
    for (const step of doc.slides[0].steps) {
      for (const [key, value] of Object.entries(step.set)) {
        const [element, prop] = key.split(".");
        if (element === node.name && prop) overrides[prop] = value;
      }
    }
  }
  const props = computed(() => resolveProps(node.props as Record<string, unknown>, overrides, { params: store, buffers }, ["series", "cursor"]));
  let instance: ComponentPublicInstance<object, { view: () => PlotView | null }> | null = null;
  createApp({
    render: () =>
      h(PlotElement, {
        node,
        props: props.value,
        ctx,
        ref: (el: unknown) => {
          instance = el as typeof instance;
        },
      }),
  }).mount(box);
  ctx.enter.forEach((cb) => cb());
  mounted.push({ node, store, ctx, box, overrides, view: () => instance?.view() ?? null });
});

// Simulate the first live update arriving after mount (live.json: series item $live live-2).
if (name === "live" && query.get("live") === "1") {
  const store = mounted[0].store;
  const x = linspace(0, 10, 41);
  buffers.put("lx", "float32", [41], x);
  buffers.put("ly", "float32", [41], Float32Array.from(x, (v) => 12 + 4 * Math.cos((v - 5) * 0.4) * Number(store.get("rise"))));
  store.setLive("live-2", [series("H", "line", { $ref: "lx" }, { $ref: "ly" }, { label: "H(x)" })]);
}

const pre = document.createElement("pre");
pre.id = "out";
Object.assign(pre.style, { position: "absolute", left: "8px", bottom: "0", margin: "0", font: "12px monospace", color: "#888", whiteSpace: "pre-wrap" });
document.body.appendChild(pre);

// ---------------------------------------------------------------------------------------------
// bench and self test
// ---------------------------------------------------------------------------------------------

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function stats(label: string, times: number[], total: number) {
  const sorted = [...times].sort((a, b) => a - b);
  log(`${label}: median ${median(times).toFixed(3)} ms, p95 ${sorted[Math.floor(sorted.length * 0.95)].toFixed(3)} ms, max ${sorted[sorted.length - 1].toFixed(3)} ms, mean ${(total / times.length).toFixed(4)} ms (n=${times.length})`);
}

function bench() {
  const m = mounted[0];
  const store = m.store;
  const path = m.box.querySelector<SVGPathElement>('[data-series="wave"] path')!;
  const cursor = m.box.querySelector<SVGGElement>(".sk-plot-cursor")!;
  for (const forceLayout of [false, true]) {
    // 200 cursor moves (slider u, the dot follows the track series).
    let times: number[] = [];
    let start = performance.now();
    for (let i = 0; i < 200; i++) {
      const t0 = performance.now();
      store.set("u", 0.5 + (i % 100) * 0.09);
      if (forceLayout) cursor.getBoundingClientRect();
      times.push(performance.now() - t0);
    }
    stats(`cursor move${forceLayout ? " + style/layout" : ""}`, times, performance.now() - start);
    // 200 updates of the 5,000-point track series.
    times = [];
    start = performance.now();
    let length = 0;
    for (let i = 0; i < 200; i++) {
      const t0 = performance.now();
      store.set("t", (i * 0.29) % 59);
      if (forceLayout) path.getBoundingClientRect();
      times.push(performance.now() - t0);
      length = path.getAttribute("d")!.length;
    }
    stats(`5000-point track update${forceLayout ? " + style/layout" : ""}`, times, performance.now() - start);
    if (!forceLayout) log(`path d length ${length}`);
  }
  // Full redraw of the static layer (axes, legend, both series incl. the decimated 100k line).
  const times: number[] = [];
  const start = performance.now();
  for (let i = 0; i < 20; i++) {
    const t0 = performance.now();
    m.ctx.redraw!();
    times.push(performance.now() - t0);
  }
  stats("full redraw (100k static + 5000 track)", times, performance.now() - start);
  const big = m.box.querySelector<SVGPathElement>('[data-series="big"] path')!;
  log(`100k static line: d has ${big.getAttribute("d")!.split(/[ L]/).length} points after decimation`);
}

function pointer(type: string, target: Element, x: number, y: number) {
  target.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, pointerId: 7, button: 0, buttons: 1, bubbles: true, cancelable: true }));
}

function selftest() {
  const m = mounted[0];
  const store = m.store;
  const view = m.view()!;
  const layout = view.currentLayout!;
  const hit = m.box.querySelector(".sk-plot-hit")!;
  const svgRect = view.svg.getBoundingClientRect();
  const s = svgRect.width / layout.width;
  const param = (m.node.props.cursor as { param: string }).param;
  const atClient = (px: number) => [svgRect.left + px * s, svgRect.top + ((layout.top + layout.bottom) / 2) * s] as const;
  // Drag: down at 25 % of the plot width, move to 75 %, then outside the plot (captured), up.
  const quarter = layout.left + (layout.right - layout.left) * 0.25;
  const threeQuarter = layout.left + (layout.right - layout.left) * 0.75;
  pointer("pointerdown", hit, ...atClient(quarter));
  const v1 = store.get(param);
  pointer("pointermove", view.svg, ...atClient(threeQuarter));
  const v2 = store.get(param);
  pointer("pointermove", view.svg, svgRect.right + 200, svgRect.bottom + 50);
  const v3 = store.get(param);
  pointer("pointerup", view.svg, svgRect.right + 200, svgRect.bottom + 50);
  log(`scale ${scale}: drag ${param} -> ${v1} (at 25%), ${v2} (at 75%), ${v3} (outside right)`);
  const line = m.box.querySelector(".sk-plot-cursor > g")!.getAttribute("transform");
  log(`cursor transform ${line}; expected x near ${layout.right.toFixed(1)} for the last sample`);
  // Keyboard.
  const g = m.box.querySelector<SVGGElement>(".sk-plot-cursor")!;
  g.focus();
  g.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
  const k1 = store.get(param);
  g.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
  const k2 = store.get(param);
  g.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
  const k3 = store.get(param);
  log(`keys: ArrowLeft -> ${k1}, ArrowLeft -> ${k2}, Home -> ${k3}; focused ${document.activeElement === g}`);
  store.set(param, doc.params[param].kind === "time" ? 5 : 5);
  const series = view.svg.querySelector("[data-series]")?.getAttribute("data-series") ?? "";
  const anchor = m.ctx.anchors?.(series, null, "auto");
  const dot = m.box.querySelector(".sk-plot-cursor-dot")!.getBoundingClientRect();
  const canvasRect = canvas.getBoundingClientRect();
  log(`anchor(${series}) = ${JSON.stringify(anchor)}; dot centre in canvas px = ${JSON.stringify({ x: (dot.left + dot.width / 2 - canvasRect.left) / scale, y: (dot.top + dot.height / 2 - canvasRect.top) / scale })}`);
  log(`anchor(point [0, 0]) = ${JSON.stringify(m.ctx.anchors?.(null, [0, 0, 0], "auto"))}; box = ${JSON.stringify(m.ctx.boxProvider?.())}`);
}

/** For a CDP driver: animate the track series and the cursor every frame and report frame intervals. */
async function animate(frames: number): Promise<string> {
  const m = mounted[0];
  const store = m.store;
  const intervals: number[] = [];
  const work: number[] = [];
  const trackWork: number[] = [];
  const cursorWork: number[] = [];
  let last = 0;
  await new Promise<void>((done) => {
    let k = 0;
    const tick = (now: number) => {
      if (last) intervals.push(now - last);
      last = now;
      const t0 = performance.now();
      if (store.has("t")) store.set("t", (k * 0.37) % 59);
      const t1 = performance.now();
      if (store.has("u")) store.set("u", 5 + 4.5 * Math.sin(k * 0.05));
      const t2 = performance.now();
      work.push(t2 - t0);
      trackWork.push(t1 - t0);
      cursorWork.push(t2 - t1);
      if (++k < frames) requestAnimationFrame(tick);
      else done();
    };
    requestAnimationFrame(tick);
  });
  const sorted = [...intervals].sort((a, b) => a - b);
  return `animate ${frames} frames: frame interval median ${median(intervals).toFixed(2)} ms, p95 ${sorted[Math.floor(sorted.length * 0.95)].toFixed(2)} ms, max ${sorted[sorted.length - 1].toFixed(2)} ms, ${intervals.filter((v) => v > 20).length} intervals > 20 ms; update work median ${median(work).toFixed(3)} ms (track ${median(trackWork).toFixed(3)}, cursor ${median(cursorWork).toFixed(3)})`;
}

/** For a CDP driver: resize the first box and report the layout after the ResizeObserver ran. */
async function resizeBox(w: number, h: number): Promise<string> {
  const m = mounted[0];
  const grid = m.box.querySelector(".sk-plot-grid");
  m.box.style.width = `${w}px`;
  m.box.style.height = `${h}px`;
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const layout = m.view()!.currentLayout!;
  return `resized to ${w}x${h}: layout ${layout.width}x${layout.height}, viewBox ${m.view()!.svg.getAttribute("viewBox")}, plot area right ${layout.right.toFixed(1)}, grid redrawn ${m.box.querySelector(".sk-plot-grid") !== grid}`;
}

(window as unknown as { __plot: unknown }).__plot = { animate, resizeBox, bench: () => (bench(), out.join("\n")) };

if (query.get("bench") === "1") bench();
if (query.get("selftest") === "1") selftest();
for (const m of mounted) {
  const layout = m.view()?.currentLayout;
  if (layout) log(`${m.node.name}: plot area [${layout.left.toFixed(1)}, ${layout.top.toFixed(1)}, ${layout.right.toFixed(1)}, ${layout.bottom.toFixed(1)}], x ticks ${layout.xTicks.labels.join(" ")}, y ticks ${layout.yTicks.labels.join(" ")}`);
}
if (reports.length) log(reports.join("\n"));
document.title = "done";
