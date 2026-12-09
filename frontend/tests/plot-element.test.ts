// @vitest-environment jsdom
// The plot component (WP5) mounted with a fake ElementContext: layered updates, no re-render on a
// param tick, live values arriving later, cursor drag through a scaled CTM, keys, anchors.
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { computed, createApp, h, nextTick, shallowReactive, type App, type VNode } from "vue";
import type { Param, PlotNode } from "@/contract/types";
import { BufferCache } from "@/core/buffers";
import { resolveProps, type AnchorProvider, type ElementContext, type ReportLevel } from "@/core/registry";
import { resolve } from "@/core/resolve";
import { useParamStore, type ParamStore } from "@/core/store";
import { createPinia, setActivePinia } from "pinia";
import PlotElement from "@/plot/PlotElement";

// tests/helpers.ts reads fixture paths from import.meta.url, which is not a file URL under jsdom.
function makeStore(specs: Record<string, Param>): ParamStore {
  setActivePinia(createPinia());
  const store = useParamStore();
  store.init(specs);
  return store;
}

const WIDTH = 600;
const HEIGHT = 400;

beforeAll(() => {
  for (const [key, value] of [
    ["clientWidth", WIDTH],
    ["clientHeight", HEIGHT],
  ] as const) {
    Object.defineProperty(HTMLElement.prototype, key, { configurable: true, get: () => value });
  }
});

const params: Record<string, Param> = {
  t: { kind: "time", label: "t", value: 0, frames: 3, fps: 10, loop: false },
  u: { kind: "slider", label: "u", value: 1, min: 0, max: 4, step: 0.5 },
};

class FakeContext implements ElementContext {
  readonly name = "plot";
  readonly type = "plot" as const;
  readonly slide = 0;
  anchors: AnchorProvider | null = null;
  redraw: (() => void) | null = null;
  reports: string[] = [];
  enter: (() => void)[] = [];
  leave: (() => void)[] = [];
  constructor(
    readonly params: ParamStore,
    readonly buffers: BufferCache,
  ) {}
  resolve(value: unknown): unknown {
    return resolve(value, { params: this.params, buffers: this.buffers });
  }
  onPatch(): void {}
  onSlideEnter(cb: () => void): void {
    this.enter.push(cb);
  }
  onSlideLeave(cb: () => void): void {
    this.leave.push(cb);
  }
  provideAnchors(provider: AnchorProvider): void {
    this.anchors = provider;
  }
  provideBox(): void {}
  provideMorph(): void {}
  provideRedraw(redraw: () => void): void {
    this.redraw = redraw;
  }
  report(level: ReportLevel, message: string): void {
    this.reports.push(`${level}: ${message}`);
  }
  renderChild(): VNode {
    throw new Error("no children");
  }
}

function plotNode(props: Record<string, unknown>): PlotNode {
  return {
    type: "plot",
    name: "plot",
    props: { series: [], x: "x", y: "y", xrange: null, yrange: null, xscale: "linear", yscale: "linear", cursor: null, legend: true, visible: true, opacity: 1, at: null, ...props },
    children: [],
  } as unknown as PlotNode;
}

function line(name: string, x: unknown, y: unknown, extra: Record<string, unknown> = {}) {
  return { kind: "line", name, x, y, y2: null, label: name, color: null, width: null, dashed: false, size: null, ...extra };
}

let app: App | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  app?.unmount();
  host?.remove();
  app = null;
});

function mountPlot(node: PlotNode, store: ParamStore, buffers: BufferCache) {
  const ctx = new FakeContext(store, buffers);
  const overrides = shallowReactive<Record<string, unknown>>({});
  const props = computed(() => resolveProps(node.props as Record<string, unknown>, overrides, { params: store, buffers }, ["series", "cursor"]));
  let updates = 0;
  host = document.createElement("div");
  document.body.appendChild(host);
  app = createApp({ render: () => h(PlotElement, { node, props: props.value, ctx }) });
  app.mixin({
    updated() {
      updates += 1;
    },
  });
  app.mount(host);
  ctx.enter.forEach((cb) => cb());
  const svg = host.querySelector("svg")!;
  return { ctx, svg, overrides, updates: () => updates };
}

function fixture() {
  const store = makeStore(params);
  const buffers = new BufferCache();
  buffers.put("x", "float32", [5], new Float32Array([0, 1, 2, 3, 4]));
  buffers.put("y", "float32", [5], new Float32Array([0, 1, 0, 1, 0]));
  buffers.put("ys", "float32", [3, 5], new Float32Array([0, 1, 2, 3, 4, 4, 3, 2, 1, 0, 2, 2, 2, 2, 2]));
  const node = plotNode({
    series: [line("static", { $ref: "x" }, { $ref: "y" }), line("moving", { $ref: "x" }, { $track: { param: "t", at: [0, 1, 2], values: { $ref: "ys" }, interp: "linear" } })],
    cursor: { param: "u", x: null, series: "moving" },
  });
  return { store, buffers, node };
}

describe("plot element", () => {
  it("draws at once on mount (shot-mode ready) in layers", () => {
    const { store, buffers, node } = fixture();
    const { svg, ctx } = mountPlot(node, store, buffers);
    expect(svg.getAttribute("viewBox")).toBe(`0 0 ${WIDTH} ${HEIGHT}`);
    expect(svg.querySelector(".sk-plot-grid")!.getAttribute("d")).toMatch(/^M/);
    expect(svg.querySelectorAll(".sk-plot-ticklabels text").length).toBeGreaterThan(4);
    expect([...svg.querySelectorAll("[data-series]")].map((g) => g.getAttribute("data-series"))).toEqual(["static", "moving"]);
    expect(svg.querySelectorAll(".sk-plot-legend-text").length).toBe(2);
    expect(svg.querySelector(".sk-plot-cursor")!.getAttribute("visibility")).toBe("inherit");
    expect(ctx.redraw).toBeTypeOf("function");
    expect(ctx.reports).toEqual([]);
  });

  it("a param tick rewrites only the track path or the cursor, without a Vue re-render", async () => {
    const { store, buffers, node } = fixture();
    const { svg, updates } = mountPlot(node, store, buffers);
    const grid = svg.querySelector(".sk-plot-grid")!;
    const label = svg.querySelector(".sk-plot-ticklabels text")!;
    const staticPath = svg.querySelector('[data-series="static"] path')!;
    const movingPath = svg.querySelector('[data-series="moving"] path')!;
    const staticD = staticPath.getAttribute("d");
    const movingD = movingPath.getAttribute("d");
    const cursor = svg.querySelector(".sk-plot-cursor > g")!;
    const dot = svg.querySelector(".sk-plot-cursor-dot")!;
    const transform = cursor.getAttribute("transform");
    const cy = dot.getAttribute("cy");

    store.set("t", 0.5);
    expect(movingPath.getAttribute("d")).not.toBe(movingD);
    expect(staticPath.getAttribute("d")).toBe(staticD);
    expect(dot.getAttribute("cy")).not.toBe(cy);
    expect(cursor.getAttribute("transform")).toBe(transform);

    store.set("u", 3);
    expect(cursor.getAttribute("transform")).not.toBe(transform);
    await nextTick();
    expect(svg.querySelector(".sk-plot-grid")).toBe(grid);
    expect(svg.querySelector(".sk-plot-ticklabels text")).toBe(label);
    expect(svg.querySelector('[data-series="moving"] path')).toBe(movingPath);
    expect(updates()).toBe(0);
  });

  it("axes stay put while a track plays (range over every sample)", () => {
    const { store, buffers, node } = fixture();
    const { svg } = mountPlot(node, store, buffers);
    const labels = () => [...svg.querySelectorAll(".sk-plot-ticklabels text")].map((t) => t.textContent).join(" ");
    const before = labels();
    expect(before).toContain("4");
    store.set("t", 2);
    expect(labels()).toBe(before);
  });

  it("redraws the static layer when a step changes the range or a label", async () => {
    const { store, buffers, node } = fixture();
    const { svg, overrides } = mountPlot(node, store, buffers);
    const xTicks = () => [...svg.querySelectorAll(".sk-plot-ticklabels")][0].textContent;
    const before = xTicks();
    overrides.xrange = [1, 2];
    overrides.x = "time [s]";
    await nextTick();
    await Promise.resolve();
    expect(xTicks()).not.toBe(before);
    expect([...svg.querySelectorAll(".sk-plot-label")].map((t) => t.textContent)).toContain("time [s]");
  });

  it("draws a $live series when its value arrives", async () => {
    const store = makeStore(params);
    const buffers = new BufferCache();
    const node = plotNode({ series: [{ $live: { id: "live-2", params: ["u"] } }] });
    const { svg } = mountPlot(node, store, buffers);
    expect(svg.querySelectorAll("[data-series]").length).toBe(0);
    buffers.put("lx", "float32", [3], new Float32Array([0, 5, 10]));
    store.setLive("live-2", [line("H", { $ref: "lx" }, [1, 3, 2])]);
    await Promise.resolve();
    await Promise.resolve();
    expect([...svg.querySelectorAll("[data-series]")].map((g) => g.getAttribute("data-series"))).toEqual(["H"]);
    expect(svg.querySelector('[data-series="H"] path')!.getAttribute("d")).toMatch(/^M[\d.]+,[\d.]+L/);
  });

  it("never sets visibility to visible, so a hidden slide hides its cursor", () => {
    const { store, buffers, node } = fixture();
    const { svg } = mountPlot(node, store, buffers);
    store.set("u", 2);
    const explicit = [...svg.querySelectorAll("[visibility]")].filter((el) => el.getAttribute("visibility") === "visible");
    expect(explicit).toEqual([]);
    const wrapper = svg.parentElement!.parentElement!;
    wrapper.style.visibility = "hidden";
    for (const el of svg.querySelectorAll(".sk-plot-cursor, .sk-plot-cursor *")) expect(getComputedStyle(el).visibility).toBe("hidden");
    wrapper.style.visibility = "";
  });

  it("judges a cursor.series of a computed series only once the live value is there", async () => {
    const store = makeStore(params);
    const buffers = new BufferCache();
    buffers.put("lx", "float32", [3], new Float32Array([0, 5, 10]));
    const node = plotNode({ series: [{ $live: { id: "live-2", params: ["u"] } }], cursor: { param: "u", x: null, series: "M" } });
    const { svg, ctx } = mountPlot(node, store, buffers);
    expect(ctx.reports).toEqual([]); // no value yet: the name cannot be judged
    store.setLive("live-2", [line("M", { $ref: "lx" }, [1, 3, 2])]);
    await Promise.resolve();
    await Promise.resolve();
    expect(ctx.reports).toEqual([]);
    expect(svg.querySelector(".sk-plot-cursor-dot")!.getAttribute("visibility")).not.toBe("hidden");
    // a value without the named series: a warning that lists the names there are
    store.setLive("live-2", [line("d0-series-1", { $ref: "lx" }, [1, 3, 2])]);
    await Promise.resolve();
    await Promise.resolve();
    expect(ctx.reports).toHaveLength(1);
    expect(ctx.reports[0]).toMatch(/^warn: cursor.series "M" is not a series of this plot; series: d0-series-1 \(.*d<i>-series-<n>\)/);
  });

  it("drags the cursor through a scaled screen CTM, steps with keys, anchors on the dot", () => {
    const { store, buffers, node } = fixture();
    const { svg, ctx } = mountPlot(node, store, buffers);
    const matrix = { a: 0.5, b: 0, c: 0, d: 0.5, e: 100, f: 50 };
    (svg as unknown as { getScreenCTM: () => typeof matrix }).getScreenCTM = () => matrix;
    const hit = svg.querySelector(".sk-plot-hit")!;
    const left = Number(hit.getAttribute("x"));
    const width = Number(hit.getAttribute("width"));
    const top = Number(hit.getAttribute("y"));
    // x range is [-0.2, 4.2] (data 0..4 padded by 5 %): data x = 2 sits at the middle of the area.
    const clientX = 100 + 0.5 * (left + width / 2);
    const clientY = 50 + 0.5 * (top + 10);
    hit.dispatchEvent(new PointerEvent("pointerdown", { clientX, clientY, pointerId: 1, button: 0, bubbles: true }));
    expect(store.get("u")).toBeCloseTo(2, 3);
    svg.dispatchEvent(new PointerEvent("pointermove", { clientX: clientX + 0.5 * (width / 4.4), clientY, pointerId: 1, bubbles: true }));
    expect(store.get("u")).toBeCloseTo(3, 3);
    svg.dispatchEvent(new PointerEvent("pointermove", { clientX: 5000, clientY, pointerId: 1, bubbles: true }));
    expect(store.get("u")).toBe(4);
    svg.dispatchEvent(new PointerEvent("pointerup", { clientX: 5000, clientY, pointerId: 1, bubbles: true }));
    svg.dispatchEvent(new PointerEvent("pointermove", { clientX, clientY, pointerId: 1, bubbles: true }));
    expect(store.get("u")).toBe(4);

    const g = svg.querySelector(".sk-plot-cursor")!;
    expect(g.getAttribute("tabindex")).toBe("0");
    g.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    expect(store.get("u")).toBe(3.5);
    g.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    expect(store.get("u")).toBe(0);

    store.set("u", 2);
    const dot = svg.querySelector(".sk-plot-cursor-dot")!;
    const anchor = ctx.anchors!("moving", null, "auto")!;
    expect(anchor.x).toBeCloseTo(100 + 0.5 * Number(dot.getAttribute("cx")), 2);
    expect(anchor.y).toBeCloseTo(50 + 0.5 * Number(dot.getAttribute("cy")), 2);
    const last = ctx.anchors!("static", null, "auto")!;
    expect(last.x).toBeCloseTo(100 + 0.5 * (left + width * (4.2 / 4.4)), 1);
    expect(ctx.anchors!("nope", null, "auto")).toBeNull();
    expect(ctx.anchors!(null, [2, 0, 0], "auto")!.x).toBeCloseTo(clientX, 2);
  });

  it("reports a missing buffer instead of failing", () => {
    const store = makeStore(params);
    const { svg, ctx } = mountPlot(plotNode({ series: [line("gone", { $ref: "nope" }, [1, 2])] }), store, new BufferCache());
    expect(ctx.reports.join("\n")).toMatch(/error: series: unknown buffer "nope"/);
    expect(svg.querySelector(".sk-plot-grid")).not.toBeNull();
  });

  it("does no work while its slide is not current and catches up on enter", () => {
    const { store, buffers, node } = fixture();
    const { svg, ctx } = mountPlot(node, store, buffers);
    const path = svg.querySelector('[data-series="moving"] path')!;
    const d = path.getAttribute("d");
    ctx.leave.forEach((cb) => cb());
    store.set("t", 2);
    expect(path.getAttribute("d")).toBe(d);
    ctx.enter.forEach((cb) => cb());
    expect(svg.querySelector('[data-series="moving"] path')!.getAttribute("d")).not.toBe(d);
  });
});

describe("a plot on a neighbour slide", () => {
  it("does not draw or redraw on param ticks until its slide is entered", () => {
    const { store, buffers, node } = fixture();
    const ctx = new FakeContext(store, buffers);
    const overrides = shallowReactive<Record<string, unknown>>({});
    const props = computed(() => resolveProps(node.props as Record<string, unknown>, overrides, { params: store, buffers }, ["series", "cursor"]));
    host = document.createElement("div");
    document.body.appendChild(host);
    app = createApp({ render: () => h(PlotElement, { node, props: props.value, ctx }) });
    app.mount(host); // mounted as a hidden neighbour: never entered
    const path = () => host!.querySelector('[data-series="moving"] path');
    expect(path()?.getAttribute("d") ?? null).toBeNull();
    store.set("t", 1.5);
    expect(path()?.getAttribute("d") ?? null).toBeNull();
    ctx.enter.forEach((cb) => cb());
    const d = path()!.getAttribute("d");
    expect(d).toBeTruthy();
    store.set("t", 0.5); // entered: ticks redraw
    expect(path()!.getAttribute("d")).not.toBe(d);
  });
});

describe("a plot of a value baked over two params (nested tracks)", () => {
  it("redraws when the inner param moves and re-reads the data when the outer one switches sample", async () => {
    const store = makeStore(params);
    const buffers = new BufferCache();
    buffers.put("x", "float32", [5], new Float32Array([0, 1, 2, 3, 4]));
    // for each t sample, y over u in [0, 4]: two samples [2, 5]
    buffers.put("y0", "float32", [2, 5], new Float32Array([0, 0, 0, 0, 0, 1, 1, 1, 1, 1]));
    buffers.put("y1", "float32", [2, 5], new Float32Array([2, 2, 2, 2, 2, 3, 3, 3, 3, 3]));
    const inner = (id: string) => ({ $track: { param: "u", at: [0, 4], values: { $ref: id }, interp: "linear" } });
    const y = { $track: { param: "t", at: [0, 1], interp: "step", values: [inner("y0"), inner("y1")] } };
    const node = plotNode({ series: [line("nested", { $ref: "x" }, y)], yrange: [0, 3] });
    const { svg, ctx } = mountPlot(node, store, buffers);
    expect(ctx.reports).toEqual([]);
    const d = () => svg.querySelector('[data-series="nested"] path')!.getAttribute("d");
    const d0 = d();
    expect(d0).toBeTruthy();
    store.set("u", 3);
    const d1 = d();
    expect(d1).not.toBe(d0);
    store.set("t", 1);
    await nextTick(); // a data switch is coalesced into one microtask
    const d2 = d();
    expect(d2).not.toBe(d1);
    store.set("u", 0);
    expect(d()).not.toBe(d2);
  });
});
