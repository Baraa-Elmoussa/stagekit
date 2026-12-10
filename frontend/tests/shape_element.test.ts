// @vitest-environment jsdom
// The shape element in a mounted slide (docs/contract.md section 6, "Shapes"): what each kind
// draws, defaults from theme tokens, text, rotation, progress, dashes, heads, callouts and
// highlights following their anchors, dynamic props, step frames, the box it provides, and that a
// shape only touches the attributes that change. jsdom has no layout: boxes of other elements are
// given by replacing the slide's `box()`, anchors by a test component.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { defineComponent, h, nextTick } from "vue";
import { mount, type VueWrapper } from "@vue/test-utils";
import type { Box, Node, StagekitDocument } from "@/contract/types";
import { isCanvasNode, PROP_DEFAULTS } from "@/contract/spec";
import { ParamAnimator } from "@/core/animate";
import { BufferCache } from "@/core/buffers";
import { registerElement, type AnchorPoint, type AnchorSide } from "@/core/registry";
import { createSlideContext, SlideView, type SlideContext } from "@/core/slide";
import { slideNodes } from "@/core/deck";
import { StepEngine } from "@/core/steps";
import "@/elements";
import { braceLayout, braceOutline, ellipseOutline, headPath, polylineOutline, rectOutline } from "@/elements/shapegeom";
import { createPinia, setActivePinia } from "pinia";
import type { Param } from "@/contract/types";
import { useParamStore } from "@/core/store";
import { manualScheduler } from "./wp3_helpers";

// -- a test element with anchors given by the test: anchors[element][`${part}:${side}`] ------------
const anchors: Record<string, Record<string, AnchorPoint>> = {};
/** Boxes of parts the probe provides (as a viewer does for a label or an object): partBoxes[element][part]. */
const partBoxes: Record<string, Record<string, Box>> = {};
const Probe = defineComponent({
  props: ["node", "props", "ctx"],
  setup(props) {
    const name = (props.node as Node).name;
    props.ctx.providePartBox?.((part: string | null) => (part !== null ? (partBoxes[name]?.[part] ?? null) : null));
    props.ctx.provideAnchors((part: string | null, point: unknown, side: AnchorSide) => {
      const key = point ? `point:${side}` : `${part}:${side}`;
      return anchors[name]?.[key] ?? null;
    });
    return () => h("div", { class: "probe" });
  },
});
registerElement({ type: "custom", component: Probe }, { replace: true });

// (tests/helpers.ts reads fixtures through a file URL, which jsdom does not give)
function makeStore(params: Record<string, unknown>) {
  setActivePinia(createPinia());
  const store = useParamStore();
  store.init(params as Record<string, Param>);
  return store;
}

const common = { visible: true, opacity: 1, at: null };
const TOKENS = { "line-width": 2, "font-size": 32, fg: "#111111", accent: "#1f62c4" };

function shape(name: string, props: Record<string, unknown>): Node {
  return { type: "shape", name, props: { ...PROP_DEFAULTS.shape, ...props }, children: [] } as unknown as Node;
}
const text = (name: string, value: string): Node =>
  ({ type: "text", name, props: { text: value, format: "markdown", size: null, align: "left", color: null, ...common }, children: [] }) as unknown as Node;
const probe = (name: string): Node => ({ type: "custom", name, props: { source: "", data: {}, params: [], ...common }, children: [] }) as unknown as Node;
const anchor = (element: string, part: string | null = null, side = "auto", point: number[] | null = null) => ({ element, part, point, side });

function makeDoc(children: Node[], params: Record<string, unknown> = {}, steps: unknown[] = []): StagekitDocument {
  return {
    stagekit: 1,
    title: "t",
    mode: "deck",
    size: [1600, 900],
    theme: { base: "light", tokens: TOKENS },
    params,
    buffers: {},
    slides: [
      {
        name: "s",
        title: "",
        notes: "",
        transition: "none",
        params: {},
        steps,
        root: { type: "column", name: "root", props: { gap: null, weights: null, align: "stretch", ...common }, children },
      },
    ],
  } as unknown as StagekitDocument;
}

interface Mounted {
  context: SlideContext;
  wrapper: VueWrapper;
  reports: string[];
  store: ReturnType<typeof makeStore>;
  buffers: BufferCache;
  /** The `.sk-shape` root of a shape. */
  el(name: string): HTMLElement;
  /** Boxes of elements by name (what `slide.box()` measures). */
  boxes: Map<string, Box>;
}

let current: VueWrapper | null = null;
afterEach(() => {
  current?.unmount();
  current = null;
  for (const key of Object.keys(anchors)) delete anchors[key];
  for (const key of Object.keys(partBoxes)) delete partBoxes[key];
});

const flush = async () => {
  for (let i = 0; i < 4; i++) await nextTick();
};

async function mountSlide(doc: StagekitDocument, options: { shot?: boolean; buffers?: BufferCache; index?: number } = {}): Promise<Mounted> {
  const store = makeStore(doc.params);
  const buffers = options.buffers ?? new BufferCache();
  const reports: string[] = [];
  const boxes = new Map<string, Box>();
  const context = createSlideContext({
    index: options.index ?? 0,
    doc,
    store,
    buffers,
    shot: options.shot ?? false,
    report: (level, message, element) => reports.push(`${level} ${element ?? ""}: ${message}`),
    initial: () => ({}),
  });
  context.box = (element) => boxes.get((element as HTMLElement).dataset?.skName ?? "") ?? [0, 0, 0, 0];
  const wrapper = mount(SlideView, { props: { context }, attachTo: document.body });
  current = wrapper;
  context.enterAll();
  await flush();
  const el = (name: string) => {
    const found = (wrapper.element as HTMLElement).querySelector<HTMLElement>(`.sk-el[data-sk-name="${name}"] > .sk-shape`);
    if (!found) throw new Error(`no shape ${name}`);
    return found;
  };
  return { context, wrapper, reports, store, buffers, el, boxes };
}

const outline = (root: HTMLElement) => root.querySelector<SVGPathElement>(".sk-shape-outline")!;
/** An element's inline style as jsdom serialises it, and a style string in the same form. */
const styleOf = (el: Element) => (el as HTMLElement).style.cssText;
function css(text: string): string {
  const scratch = document.createElement("div");
  scratch.style.cssText = text;
  return scratch.style.cssText;
}

beforeAll(() => {
  // jsdom has no layout: ranges measure nothing
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
});

// ------------------------------------------------------------------------------------------------

describe("box kinds", () => {
  it("rect: its box, rounded, filled, outline in theme fg and line-width, text centred and inset", async () => {
    const m = await mountSlide(makeDoc([shape("box", { kind: "rect", at: [100, 100, 200, 100], radius: 12, fill: "#f4f4f4", text: "**A** box" })]));
    const root = m.el("box");
    const svg = root.querySelector("svg")!;
    expect(svg.getAttribute("width")).toBe("200");
    expect(svg.getAttribute("height")).toBe("100");
    const path = outline(root);
    expect(path.getAttribute("d")).toBe(rectOutline([0, 0, 200, 100], 12).d);
    expect(styleOf(path)).toBe(css("fill:#f4f4f4;stroke:var(--sk-fg);stroke-width:2px"));
    expect(path.hasAttribute("stroke-dasharray")).toBe(false);
    // text: Markdown, centred at the centre of the box, at most the inset width wide, clipped to the box
    const anchorEl = root.querySelector<HTMLElement>(".sk-shape-text")!;
    expect(styleOf(anchorEl)).toBe(css("left:100px;top:50px"));
    const body = root.querySelector<HTMLElement>(".sk-shape-body")!;
    expect(body.innerHTML).toContain("<strong>A</strong> box");
    expect(body.classList.contains("sk-text")).toBe(true);
    const inset = 0.3 * 32;
    expect(body.style.maxWidth).toBe(`${200 - 2 * inset}px`);
    expect(body.style.fontSize).toBe("var(--sk-font-size)");
    expect(body.style.color).toBe("var(--sk-fg)");
    expect(styleOf(body)).toContain(css("clip-path:polygon(calc(50% - 100px) calc(50% - 50px), calc(50% + 100px) calc(50% - 50px), calc(50% + 100px) calc(50% + 50px), calc(50% - 100px) calc(50% + 50px))").replace(/;$/, ""));
    expect(m.reports).toEqual([]);
  });

  it("ellipse: the inscribed ellipse; text with inline math, in the inscribed rectangle", async () => {
    const m = await mountSlide(makeDoc([shape("e", { kind: "ellipse", at: [0, 0, 300, 200], text: "$x^2$", stroke: "#0072b2", stroke_width: 3, size: 40, color: "#d55e00" })]));
    const root = m.el("e");
    expect(outline(root).getAttribute("d")).toBe(ellipseOutline([0, 0, 300, 200]).d);
    expect(styleOf(outline(root))).toBe(css("fill:none;stroke:#0072b2;stroke-width:3px"));
    const body = root.querySelector<HTMLElement>(".sk-shape-body")!;
    expect(body.querySelector(".katex")).not.toBeNull();
    expect(body.style.fontSize).toBe("40px");
    expect(body.style.color).toBe("rgb(213, 94, 0)");
    expect(parseFloat(body.style.maxWidth)).toBeCloseTo(300 / Math.SQRT2 - 2 * 0.3 * 40, 2);
  });

  it("brace: drawn in a band as deep as the font size, the text beyond the tip", async () => {
    const m = await mountSlide(makeDoc([shape("b", { kind: "brace", at: [0, 0, 400, 200], text: "$n$ blocks" }), shape("plain", { kind: "brace", direction: "right", at: [1100, 200, 60, 300] })]));
    const band = braceLayout([0, 0, 400, 200], "down", 32, true).band;
    expect(band).toEqual([0, 0, 400, 32]);
    expect(outline(m.el("b")).getAttribute("d")).toBe(braceOutline(band, "down").d);
    expect(styleOf(outline(m.el("b")))).toContain(css("fill:none").replace(/;$/, ""));
    // text centred in the rest of the box: [0, 32, 400, 168]
    expect(styleOf(m.el("b").querySelector(".sk-shape-text")!)).toBe(css("left:200px;top:116px"));
    expect(outline(m.el("plain")).getAttribute("d")).toBe(braceOutline([0, 0, 60, 300], "right").d);
    expect(m.el("plain").querySelector(".sk-shape-text")).toBeNull();
  });

  it("rotation: outline and text rotate together, clockwise, about the centre of the box", async () => {
    const m = await mountSlide(makeDoc([shape("r", { kind: "rect", at: [1200, 640, 240, 160], rotation: 15, text: "t" }), shape("b", { kind: "brace", at: [0, 0, 400, 200], rotation: -10, text: "t" })]));
    const g = m.el("r").querySelector("svg > g")!;
    expect(g.getAttribute("transform")).toBe("rotate(15 120 80)");
    expect(styleOf(m.el("r").querySelector(".sk-shape-text")!)).toBe(css("left:120px;top:80px;transform:rotate(15deg);transform-origin:0px 0px"));
    // a brace's text is not centred on the box: it turns about the box centre (200, 100) all the same
    expect(styleOf(m.el("b").querySelector(".sk-shape-text")!)).toBe(css("left:200px;top:116px;transform:rotate(-10deg);transform-origin:0px -16px"));
  });

  it("progress draws the first part of the outline (pathLength = its length); 0 draws no outline but the fill and text", async () => {
    const m = await mountSlide(
      makeDoc([
        shape("half", { kind: "rect", at: [0, 0, 200, 100], progress: 0.25 }),
        shape("none", { kind: "rect", at: [0, 0, 200, 100], progress: 0, fill: "#eeeeee", text: "x" }),
        shape("dashed", { kind: "rect", at: [0, 0, 200, 100], dashed: true }),
        shape("both", { kind: "rect", at: [0, 0, 200, 100], dashed: true, progress: 14 / 600 }),
      ]),
    );
    const half = outline(m.el("half"));
    expect(half.getAttribute("stroke-dasharray")).toBe("150 600");
    expect(half.getAttribute("pathLength")).toBe("600");
    const none = outline(m.el("none"));
    expect(styleOf(none)).toBe(css("fill:#eeeeee;stroke:none;stroke-width:2px"));
    expect(m.el("none").querySelector(".sk-shape-body")!.textContent!.trim()).toBe("x");
    expect(outline(m.el("dashed")).getAttribute("stroke-dasharray")).toBe("6 5");
    expect(outline(m.el("dashed")).hasAttribute("pathLength")).toBe(false);
    expect(outline(m.el("both")).getAttribute("stroke-dasharray")).toBe("6 5 3 600");
  });

  it("fills a layout slot: drawn at the slot's size once it is known", async () => {
    const sizes = new Map<Element, [number, number]>();
    const callbacks: (() => void)[] = [];
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
    const originalH = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get(this: HTMLElement) { return sizes.get(this)?.[0] ?? 0; } });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get(this: HTMLElement) { return sizes.get(this)?.[1] ?? 0; } });
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      constructor(private cb: () => void) {}
      observe() {
        callbacks.push(this.cb);
      }
      disconnect() {}
    };
    try {
      const m = await mountSlide(makeDoc([shape("slot", { kind: "ellipse" })]));
      const root = m.el("slot");
      expect(root.querySelector("svg")).toBeNull(); // nothing to draw at size 0 x 0 ... (jsdom: no layout)
      sizes.set(root, [500, 300]);
      callbacks.forEach((cb) => cb());
      await flush();
      expect(outline(root).getAttribute("d")).toBe(ellipseOutline([0, 0, 500, 300]).d);
      sizes.set(root, [400, 300]);
      callbacks.forEach((cb) => cb());
      await flush();
      expect(root.querySelector("svg")!.getAttribute("width")).toBe("400");
      // a box kind in a layout slot provides no box: the engine measures its wrapper
      expect(m.context.instances.get("slot")!.box()).toBeNull();
    } finally {
      if (original) Object.defineProperty(HTMLElement.prototype, "offsetWidth", original);
      if (originalH) Object.defineProperty(HTMLElement.prototype, "offsetHeight", originalH);
      delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
    }
  });
});

describe("canvas kinds", () => {
  it("draw in an <svg> of the canvas size in canvas coordinates", async () => {
    const m = await mountSlide(makeDoc([shape("line", { kind: "line", points: [100, 700, 500, 700, 500, 820] })]));
    const svg = m.el("line").querySelector("svg")!;
    expect(svg.getAttribute("viewBox")).toBe("0 0 1600 900");
    expect(svg.getAttribute("width")).toBe("1600");
    expect(svg.getAttribute("height")).toBe("900");
    const path = outline(m.el("line"));
    expect(path.getAttribute("d")).toBe("M100,700 L500,700 L500,820");
    expect(styleOf(path)).toBe(css("fill:none;stroke:var(--sk-fg);stroke-width:2px"));
    expect(m.el("line").querySelectorAll(".sk-shape-head")).toHaveLength(0);
  });

  it("arrow: heads of length max(10, 4.5 w) at the ends named, the line shortened by 0.8 L", async () => {
    const m = await mountSlide(
      makeDoc([
        shape("arrow", { kind: "arrow", points: [600, 700, 900, 700], stroke: "#d55e00", stroke_width: 4, head: "end" }),
        shape("both", { kind: "arrow", points: [950, 700, 1250, 700], head: "both", dashed: true }),
      ]),
    );
    const L = 18;
    const root = m.el("arrow");
    expect(outline(root).getAttribute("d")).toBe("M600,700 L885.6,700");
    const heads = root.querySelectorAll(".sk-shape-head");
    expect(heads).toHaveLength(1);
    expect(heads[0].getAttribute("d")).toBe(headPath({ x: 900, y: 700 }, 0, L));
    expect(styleOf(heads[0])).toBe(css("fill:#d55e00;stroke:none"));
    const both = m.el("both");
    expect(outline(both).getAttribute("d")).toBe("M958,700 L1242,700");
    expect(outline(both).getAttribute("stroke-dasharray")).toBe("6 5");
    expect(both.querySelectorAll(".sk-shape-head")).toHaveLength(2);
  });

  it("arrow progress: drawn from the first point, the head at the end of the drawn part", async () => {
    const m = await mountSlide(makeDoc([shape("a", { kind: "arrow", points: [0, 0, 100, 0, 100, 100], head: "end", progress: 0.75 }), shape("z", { kind: "arrow", points: [0, 0, 100, 0], head: "both", progress: 0 })]));
    expect(outline(m.el("a")).getAttribute("d")).toBe("M0,0 L100,0 L100,42");
    expect(m.el("a").querySelector(".sk-shape-head")!.getAttribute("d")).toBe(headPath({ x: 100, y: 50 }, Math.PI / 2, 10));
    expect(m.el("z").querySelector("path")).toBeNull();
  });

  it("polygon: closed, filled (alpha colours too), rotated about the centre of its points' bounding box", async () => {
    const m = await mountSlide(makeDoc([shape("tri", { kind: "polygon", points: [1300, 600, 1500, 600, 1400, 800], fill: "#0072b240", rotation: 90, progress: 0.5 })]));
    const path = outline(m.el("tri"));
    const o = polylineOutline([1300, 600, 1500, 600, 1400, 800], true);
    expect(path.getAttribute("d")).toBe(o.d);
    expect(styleOf(path)).toBe(css("fill:#0072b240;stroke:var(--sk-fg);stroke-width:2px"));
    expect(path.getAttribute("stroke-dasharray")).toBe(`${Math.round(o.length * 500) / 1000} ${Math.round(o.length * 1000) / 1000}`);
    expect(m.el("tri").querySelector("svg > g")!.getAttribute("transform")).toBe("rotate(90 1400 700)");
  });

  it("a width of 0 draws no outline and no heads (a fill stays)", async () => {
    const m = await mountSlide(makeDoc([shape("a", { kind: "arrow", points: [0, 0, 100, 0], head: "both", stroke_width: 0 }), shape("p", { kind: "polygon", points: [0, 0, 10, 0, 0, 10], stroke_width: 0, fill: "#eeeeee" })]));
    expect(m.el("a").querySelector("path")).toBeNull();
    expect(styleOf(outline(m.el("p")))).toBe(css("fill:#eeeeee;stroke:none;stroke-width:0px"));
  });

  it("reports points that are too few, once", async () => {
    const m = await mountSlide(makeDoc([shape("p", { kind: "polygon", points: [0, 0, 10, 10] })]));
    expect(m.el("p").querySelector("path")).toBeNull();
    expect(m.reports).toEqual(["warn p: points must hold 3 points or more ([x0, y0, x1, y1, ...] in canvas px)"]);
  });
});

describe("callout", () => {
  it("to a point: its box drawn in full, a leader from the side facing the point; text in the box", async () => {
    const m = await mountSlide(makeDoc([shape("c", { kind: "callout", text: "here", target: [300, 300], at: [500, 150, 160, 80], fill: "#ffffff", radius: 6 })]));
    const root = m.el("c");
    expect(outline(root).getAttribute("d")).toBe(rectOutline([500, 150, 160, 80], 6).d);
    expect(styleOf(outline(root))).toBe(css("fill:#ffffff;stroke:var(--sk-fg);stroke-width:2px"));
    // the point lies left and below: |dx| / 80 = 3.5 > |dy| / 40 = 2.75, so the left side
    expect(root.querySelector(".sk-shape-leader")!.getAttribute("d")).toBe("M500,190 L300,300");
    expect(styleOf(root.querySelector(".sk-shape-text")!)).toBe(css("left:580px;top:190px"));
    expect(root.querySelector(".sk-shape-body")!.textContent!.trim()).toBe("here");
    expect(m.context.instances.get("c")!.box()).toEqual([500, 150, 160, 80]);
  });

  it("progress draws the leader from the box towards the target; the box stays whole", async () => {
    const m = await mountSlide(makeDoc([shape("c", { kind: "callout", text: "x", target: [1000, 190], at: [500, 150, 160, 80], progress: 0.5, dashed: true })]));
    const root = m.el("c");
    expect(root.querySelector(".sk-shape-leader")!.getAttribute("d")).toBe("M660,190 L830,190");
    expect(root.querySelector(".sk-shape-leader")!.getAttribute("stroke-dasharray")).toBe("6 5");
    expect(outline(root).getAttribute("stroke-dasharray")).toBe("6 5");
    m.context.instances.get("c")!.setOverride("progress", 0);
    await flush();
    expect(root.querySelector(".sk-shape-leader")).toBeNull();
    expect(outline(root)).not.toBeNull();
  });

  it("to an anchor: found as a connector end (centre of the part, then the side facing the box)", async () => {
    const doc = makeDoc([probe("view"), text("target", "target"), shape("toLabel", { kind: "callout", text: "label", target: anchor("view", "tip"), at: [1250, 60, 200, 70] }), shape("toText", { kind: "callout", text: "t", target: anchor("target"), at: [1150, 120, 300, 100] })]);
    anchors.view = { "tip:auto": { x: 700, y: 400 }, "tip:right": { x: 720, y: 400 }, "tip:top": { x: 700, y: 390 } };
    const m = await mountSlide(doc);
    m.boxes.set("target", [64, 64, 400, 50]);
    m.context.touch();
    await flush();
    // the label: centre (700, 400), then the side facing the box centre (1350, 95): right; the
    // leader leaves the bottom of the wide box (the side the line to the target crosses)
    expect(m.el("toLabel").querySelector(".sk-shape-leader")!.getAttribute("d")).toBe("M1350,130 L720,400");
    // a text without provided anchors: its box, the side facing the callout box (right)
    expect(m.el("toText").querySelector(".sk-shape-leader")!.getAttribute("d")).toBe("M1150,170 L464,89");
    // the anchor moves: the leader follows after the render that bumps layoutTick
    anchors.view["tip:right"] = { x: 820, y: 500 };
    m.context.touch();
    await flush();
    expect(m.el("toLabel").querySelector(".sk-shape-leader")!.getAttribute("d")).toBe("M1350,130 L820,500");
    expect(m.reports).toEqual([]);
  });

  it("to a whole element: the point a connector attaches to (its content, from its provider)", async () => {
    anchors.words = { "null:auto": { x: 200, y: 90 }, "null:right": { x: 336, y: 90 }, "null:top": { x: 200, y: 70 } };
    const m = await mountSlide(makeDoc([probe("words"), shape("c", { kind: "callout", text: "x", target: anchor("words"), at: [1100, 60, 200, 60] })]));
    m.boxes.set("words", [64, 64, 1472, 400]);
    m.context.touch();
    await flush();
    // centre (200, 90), then the side facing the callout box (right): the end of the words, not of the cell
    expect(m.el("c").querySelector(".sk-shape-leader")!.getAttribute("d")).toBe("M1100,90 L336,90");
    expect(m.reports).toEqual([]);
  });

  it("re-measures when its own box moves (a step on at)", async () => {
    const m = await mountSlide(makeDoc([text("target", "t"), shape("c", { kind: "callout", text: "x", target: anchor("target"), at: [1100, 300, 200, 100] })]));
    m.boxes.set("target", [100, 300, 200, 100]);
    m.context.touch();
    await flush();
    expect(m.el("c").querySelector(".sk-shape-leader")!.getAttribute("d")).toBe("M1100,350 L300,350");
    m.context.instances.get("c")!.setOverride("at", [100, 600, 200, 100]);
    await flush();
    expect(m.el("c").querySelector(".sk-shape-leader")!.getAttribute("d")).toBe("M200,600 L200,400");
  });

  it("an anchor on no element: a warning, no leader", async () => {
    const m = await mountSlide(makeDoc([shape("c", { kind: "callout", text: "x", target: anchor("ghost"), at: [0, 0, 100, 50] })]));
    expect(m.el("c").querySelector(".sk-shape-leader")).toBeNull();
    expect(m.reports).toEqual(['warn c: no element "ghost" on this slide']);
  });

  it("shot mode: text that does not fit the callout box is left to the overflow report (no message of its own)", async () => {
    // 0.2.0 decision: an overflowing callout is an overflow problem like any element's (core/shot.ts,
    // measureOverflow), not a console warning; this test asserted the warning before
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get(this: HTMLElement) { return this.classList.contains("sk-shape-body") ? 140 : 0; } });
    try {
      const m = await mountSlide(makeDoc([shape("c", { kind: "callout", text: "a long text", target: [0, 0], at: [500, 150, 160, 80] })]), { shot: true });
      await m.context.instances.get("c")!.settled();
      expect(m.reports).toEqual([]);
      expect(m.el("c").querySelector(".sk-shape-body")).not.toBeNull();
    } finally {
      if (original) Object.defineProperty(HTMLElement.prototype, "offsetHeight", original);
    }
  });
});

describe("highlight", () => {
  it("around a part with a box of its own (a viewer label, an object): frames that box, not its anchor point", async () => {
    anchors.view = { "top:left": { x: 500, y: 300 }, "top:top": { x: 500, y: 300 }, "top:right": { x: 500, y: 300 }, "top:bottom": { x: 500, y: 300 } };
    partBoxes.view = { top: [470, 288, 60, 24] };
    const m = await mountSlide(makeDoc([probe("view"), shape("hl", { kind: "highlight", around: anchor("view", "top"), pad: 4 })]));
    m.context.touch();
    await flush();
    expect(outline(m.el("hl")).getAttribute("d")).toBe(rectOutline([466, 284, 68, 32], 0).d);
    // it follows: the camera moved the label
    partBoxes.view.top = [600, 288, 60, 24];
    m.context.touch();
    await flush();
    expect(outline(m.el("hl")).getAttribute("d")).toBe(rectOutline([596, 284, 68, 32], 0).d);
    // no box of its own (a 3D point, a part not drawn): the anchors, as before
    delete partBoxes.view.top;
    m.context.touch();
    await flush();
    expect(outline(m.el("hl")).getAttribute("d")).toBe(rectOutline([496, 296, 8, 8], 0).d);
  });

  it("draws no frame (and a callout no leader) while its anchor's element is hidden by presence or visible: false", async () => {
    const column = (name: string, children: Node[]): Node => ({ type: "column", name, props: { gap: null, weights: null, align: "stretch", ...common }, children }) as unknown as Node;
    const doc = makeDoc([
      column("box", [text("goal", "goal")]),
      shape("ring", { kind: "highlight", around: anchor("goal") }),
      shape("c", { kind: "callout", text: "x", target: anchor("goal"), at: [1100, 300, 200, 100] }),
    ]);
    const m = await mountSlide(doc);
    m.boxes.set("goal", [800, 350, 200, 100]);
    m.context.touch();
    await flush();
    const frame = () => m.el("ring").querySelector(".sk-shape-outline");
    const leader = () => m.el("c").querySelector(".sk-shape-leader");
    expect(frame()).not.toBeNull();
    expect(leader()).not.toBeNull();
    // hidden by presence (an exit has played, or before its enter)
    m.context.setHidden("goal", true);
    await flush();
    expect(frame()).toBeNull();
    expect(leader()).toBeNull();
    expect(m.el("c").querySelector(".sk-shape-outline")).not.toBeNull(); // the callout's box stays
    m.context.setHidden("goal", false);
    await flush();
    expect(frame()).not.toBeNull();
    // visible: false, on the element or on a container holding it
    m.context.instances.get("goal")!.setOverride("visible", false);
    await flush();
    expect(frame()).toBeNull();
    expect(leader()).toBeNull();
    m.context.instances.get("goal")!.setOverride("visible", true);
    m.context.setHidden("box", true);
    await flush();
    expect(frame()).toBeNull();
    m.context.setHidden("box", false);
    await flush();
    expect(frame()).not.toBeNull();
    expect(leader()).not.toBeNull();
  });

  it("frames the box of an element grown by pad, in theme accent, and follows it through layoutTick", async () => {
    const m = await mountSlide(makeDoc([text("goal", "goal"), shape("ring", { kind: "highlight", around: anchor("goal") })]));
    m.boxes.set("goal", [800, 350, 200, 100]);
    m.context.touch();
    await flush();
    const path = () => outline(m.el("ring"));
    expect(path().getAttribute("d")).toBe(rectOutline([792, 342, 216, 116], 0).d);
    expect(styleOf(path())).toBe(css("fill:none;stroke:var(--sk-accent);stroke-width:2px"));
    m.boxes.set("goal", [1200, 150, 200, 100]);
    m.context.touch();
    await flush();
    expect(path().getAttribute("d")).toBe(rectOutline([1192, 142, 216, 116], 0).d);
    // pad, radius, stroke and progress are props: no re-measure needed
    const ring = m.context.instances.get("ring")!;
    ring.setOverride("pad", 16);
    ring.setOverride("radius", 8);
    ring.setOverride("stroke", "#d55e00");
    await flush();
    expect(path().getAttribute("d")).toBe(rectOutline([1184, 134, 232, 132], 8).d);
    expect(styleOf(path())).toContain(css("stroke:#d55e00").replace(/;$/, ""));
    // a highlight provides no box (its box is its wrapper's: the canvas)
    expect(ring.box()).toBeNull();
  });

  it("a whole element: the box a connector attaches to (its content, from its provider), not its layout cell", async () => {
    // a text's provider answers for the whole element with the box of its text lines
    anchors.words = { "null:left": { x: 64, y: 90 }, "null:top": { x: 200, y: 70 }, "null:right": { x: 336, y: 90 }, "null:bottom": { x: 200, y: 110 } };
    const m = await mountSlide(makeDoc([probe("words"), shape("ring", { kind: "highlight", around: anchor("words"), pad: 0 })]));
    m.boxes.set("words", [64, 64, 1472, 400]); // the layout cell: far wider than the words
    m.context.touch();
    await flush();
    expect(outline(m.el("ring")).getAttribute("d")).toBe(rectOutline([64, 70, 272, 40], 0).d);
    // the provider answers null (nothing drawn): the element's box
    delete anchors.words;
    m.context.touch();
    await flush();
    expect(outline(m.el("ring")).getAttribute("d")).toBe(rectOutline([64, 64, 1472, 400], 0).d);
    expect(m.reports).toEqual([]);
  });

  it("a part: the box of its left, top, right and bottom anchor points", async () => {
    anchors.src = { "2:left": { x: 100, y: 215 }, "2:top": { x: 150, y: 200 }, "2:right": { x: 300, y: 215 }, "2:bottom": { x: 150, y: 230 } };
    const m = await mountSlide(makeDoc([probe("src"), shape("hl", { kind: "highlight", around: anchor("src", "2"), pad: 4, radius: 6 })]));
    expect(outline(m.el("hl")).getAttribute("d")).toBe(rectOutline([96, 196, 208, 38], 6).d);
  });

  it("a 3D point: a zero-size box, the frame is 2 pad square", async () => {
    anchors.view = { "point:left": { x: 50, y: 60 }, "point:top": { x: 50, y: 60 }, "point:right": { x: 50, y: 60 }, "point:bottom": { x: 50, y: 60 } };
    const m = await mountSlide(makeDoc([probe("view"), shape("hl", { kind: "highlight", around: anchor("view", null, "auto", [1, 0, 0]) })]));
    expect(outline(m.el("hl")).getAttribute("d")).toBe(rectOutline([42, 52, 16, 16], 0).d);
  });

  it("a part the provider does not know: the element's box, and a warning", async () => {
    const m = await mountSlide(makeDoc([probe("src"), shape("hl", { kind: "highlight", around: anchor("src", "9"), pad: 0 })]));
    m.boxes.set("src", [10, 20, 30, 40]);
    m.context.touch();
    await flush();
    expect(outline(m.el("hl")).getAttribute("d")).toBe(rectOutline([10, 20, 30, 40], 0).d);
    expect(m.reports).toEqual(['warn hl: element "src" has no visible part "9"; framing its box']);
  });

  it("progress runs from the top left corner, clockwise", async () => {
    const m = await mountSlide(makeDoc([text("goal", "g"), shape("ring", { kind: "highlight", around: anchor("goal"), pad: 0, progress: 0.5 })]));
    m.boxes.set("goal", [0, 0, 200, 100]);
    m.context.touch();
    await flush();
    expect(outline(m.el("ring")).getAttribute("stroke-dasharray")).toBe("300 600");
  });
});

describe("dynamic props and step frames", () => {
  const params = {
    level: { kind: "slider", label: "level", value: 1, min: 0, max: 1, step: 0.01 },
    t: { kind: "time", label: "t", value: 0, frames: 3, fps: 1, loop: false },
  };

  async function dynamicSlide() {
    const buffers = new BufferCache();
    buffers.put("b0", "float32", [3, 4], new Float32Array([100, 100, 300, 100, 100, 200, 300, 200, 100, 300, 500, 300]));
    const track = { $track: { param: "t", at: [0, 1, 2], values: { $ref: "b0" }, interp: "linear" } };
    const doc = makeDoc(
      [
        shape("still", { kind: "rect", at: [0, 0, 100, 100], text: "**still**", fill: "#eeeeee" }),
        shape("drawn", { kind: "rect", at: [200, 0, 200, 100], progress: { $param: "level" } }),
        shape("moving", { kind: "arrow", points: track, head: "end" }),
        shape("colour", { kind: "line", points: [0, 800, 400, 800], stroke: { $track: { param: "level", at: [0, 1], values: ["#000000", "#d55e00"], interp: "linear" } } }),
      ],
      params,
    );
    return mountSlide(doc, { buffers });
  }

  it("points from a track of a param (a typed array); stroke from a colour track", async () => {
    const m = await dynamicSlide();
    expect(outline(m.el("moving")).getAttribute("d")).toBe("M100,100 L292,100");
    m.store.set("t", 1.5);
    await flush();
    expect(outline(m.el("moving")).getAttribute("d")).toBe("M100,250 L392,250");
    expect(m.context.instances.get("moving")!.box()).toEqual([100, 250, 300, 0]);
    expect(styleOf(outline(m.el("colour")))).toContain(css("stroke:#d55e00").replace(/;$/, ""));
    m.store.set("level", 0);
    await flush();
    expect(styleOf(outline(m.el("colour")))).toContain(css("stroke:#000000").replace(/;$/, ""));
  });

  it("a param change touches only the attributes it changes; a shape whose props do not change is not touched", async () => {
    const m = await dynamicSlide();
    m.store.set("level", 0.5);
    await flush();
    const shapes = [...m.wrapper.element.querySelectorAll(".sk-shape")];
    const records: MutationRecord[] = [];
    const observer = new MutationObserver((list) => records.push(...list));
    for (const root of shapes) observer.observe(root, { attributes: true, childList: true, subtree: true, characterData: true });
    const touched = () =>
      [...records.splice(0), ...observer.takeRecords()].map((r) => {
        const owner = (r.target as Element).closest?.("[data-sk-name]")?.getAttribute("data-sk-name");
        return `${owner} ${r.type === "attributes" ? `${(r.target as Element).getAttribute("class")}@${r.attributeName}` : r.type}`;
      });
    m.store.set("level", 0.6);
    await flush();
    expect(new Set(touched())).toEqual(new Set(["drawn sk-shape-outline@stroke-dasharray", "colour sk-shape-outline@style"]));
    m.store.set("t", 0.25);
    await flush();
    expect(new Set(touched())).toEqual(new Set(["moving sk-shape-outline@d", "moving sk-shape-head@d"]));
    observer.disconnect();
  });

  it("follows the overrides a step writes, frame by frame (numbers, colours, boxes, switches)", async () => {
    const m = await mountSlide(makeDoc([shape("box", { kind: "rect", at: [100, 100, 200, 100], text: "A" })]));
    const box = m.context.instances.get("box")!;
    box.setOverride("progress", 0.5);
    box.setOverride("fill", "#0072b280");
    box.setOverride("stroke_width", 4);
    box.setOverride("at", [100, 100, 300, 150]);
    box.setOverride("text", "*B*");
    box.setOverride("radius", 40);
    await flush();
    const path = outline(m.el("box"));
    const o = rectOutline([0, 0, 300, 150], 40);
    expect(path.getAttribute("d")).toBe(o.d);
    expect(styleOf(path)).toBe(css("fill:#0072b280;stroke:var(--sk-fg);stroke-width:4px"));
    expect(path.getAttribute("stroke-dasharray")).toBe(`${Math.round(o.length * 500) / 1000} ${Math.round(o.length * 1000) / 1000}`);
    expect(m.el("box").querySelector(".sk-shape-body")!.innerHTML).toContain("<em>B</em>");
    expect(box.box()).toEqual([100, 100, 300, 150]);
  });

  it("steps tween shape props with the contract's tween kinds (through the engine)", async () => {
    const steps = [{ set: { "box.progress": 1.0, "box.radius": 40, "box.at": [100, 100, 400, 200], "box.text": "**B**", "box.fill": "#0072b2" }, duration: 1, ease: "linear" }];
    const doc = makeDoc([shape("box", { kind: "rect", at: [100, 100, 200, 100], progress: 0, radius: 0, text: "A", fill: "#ffffff" })], {}, steps);
    const m = await mountSlide(doc);
    const scheduler = manualScheduler();
    const engine = new StepEngine({
      document: () => doc,
      animator: new ParamAnimator(m.store, scheduler),
      scheduler,
      instances: () => m.context.instances,
      report: () => undefined,
    });
    engine.forward(0, 1);
    scheduler.tick(0);
    scheduler.tick(500);
    await flush();
    const path = outline(m.el("box"));
    const o = rectOutline([0, 0, 300, 150], 20);
    expect(path.getAttribute("d")).toBe(o.d); // at and radius half way
    expect(path.getAttribute("stroke-dasharray")).toBe(`${Math.round(o.length * 500) / 1000} ${Math.round(o.length * 1000) / 1000}`);
    expect(m.el("box").querySelector(".sk-shape-body")!.innerHTML).toContain("<strong>B</strong>"); // a switch: at the start
    // a colour between the two
    expect(path.style.fill).toMatch(/^rgb\(/);
    expect([css("fill:#ffffff"), css("fill:#0072b2")]).not.toContain(css(`fill:${path.style.fill}`));
    scheduler.tick(1000);
    scheduler.tick(1100);
    await flush();
    expect(path.getAttribute("d")).toBe(rectOutline([0, 0, 400, 200], 40).d);
    expect(path.hasAttribute("stroke-dasharray")).toBe(false);
    expect(styleOf(path)).toContain(css("fill:#0072b2;").replace(/;$/, ""));
  });
});

describe("null colours in steps (section 5: fill null switches, a highlight's stroke null is accent)", () => {
  it("a fill going to null switches; a highlight's null stroke tweens from the accent", async () => {
    const steps = [{ set: { "tri.fill": null, "ring.stroke": "#d55e00" }, duration: 1, ease: "linear" }];
    const doc = makeDoc([text("goal", "g"), shape("tri", { kind: "polygon", points: [0, 0, 10, 0, 0, 10], fill: "#0072b240" }), shape("ring", { kind: "highlight", around: anchor("goal") })], {}, steps);
    const m = await mountSlide(doc);
    const scheduler = manualScheduler();
    const engine = new StepEngine({ document: () => doc, animator: new ParamAnimator(m.store, scheduler), scheduler, instances: () => m.context.instances, report: () => undefined });
    engine.forward(0, 1);
    scheduler.tick(0);
    scheduler.tick(500);
    await flush();
    expect(outline(m.el("tri")).style.fill).toBe("none"); // a switch: the new value from the start
    // half way from accent #1f62c4 to #d55e00
    expect(outline(m.el("ring")).style.stroke).toBe(css("stroke:#7a6062").replace(/^stroke: |;$/g, ""));
  });
});

describe("provided box", () => {
  it("box kinds: their box; lines, arrows, polygons: the bounding box of their points; callouts: their text box", async () => {
    const m = await mountSlide(
      makeDoc([
        shape("r", { kind: "rect", at: [1, 2, 3, 4], rotation: 30 }),
        shape("p", { kind: "polygon", points: [10, 20, 50, 20, 30, 90] }),
        shape("c", { kind: "callout", text: "x", target: [0, 0], at: [5, 6, 7, 8] }),
      ]),
    );
    expect(m.context.instances.get("r")!.box()).toEqual([1, 2, 3, 4]);
    expect(m.context.instances.get("p")!.box()).toEqual([10, 20, 40, 70]);
    expect(m.context.instances.get("c")!.box()).toEqual([5, 6, 7, 8]);
  });

  it("a shape answers anchor requests with its box (no parts): it provides no anchors", async () => {
    const m = await mountSlide(makeDoc([shape("p", { kind: "line", points: [10, 20, 50, 20] })]));
    expect(m.context.instances.get("p")!.anchor("x", null, "auto")).toBeNull();
    expect(m.context.instances.get("p")!.anchor(null, null, "auto")).toBeNull();
  });
});

describe("style-neutral", () => {
  it("every colour comes from a prop or a theme token", async () => {
    const m = await mountSlide(
      makeDoc([
        text("goal", "g"),
        shape("a", { kind: "rect", at: [0, 0, 10, 10], text: "a" }),
        shape("b", { kind: "ellipse", at: [0, 0, 10, 10], text: "b" }),
        shape("c", { kind: "brace", at: [0, 0, 10, 10], text: "c" }),
        shape("d", { kind: "line", points: [0, 0, 1, 1] }),
        shape("e", { kind: "arrow", points: [0, 0, 1, 1], head: "both" }),
        shape("f", { kind: "polygon", points: [0, 0, 1, 1, 0, 1] }),
        shape("g", { kind: "callout", text: "g", target: [0, 0], at: [0, 0, 10, 10] }),
        shape("h", { kind: "highlight", around: anchor("goal") }),
      ]),
    );
    const html = [...m.wrapper.element.querySelectorAll(".sk-shape")].map((el) => el.outerHTML).join("");
    expect(html).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(html).not.toMatch(/rgb\(/);
  });
});

describe("grid", () => {
  it("does not count canvas shapes (nor connectors, nor at elements) when it counts rows", async () => {
    const grid = {
      type: "grid",
      name: "g",
      props: { columns: 2, gap: null, weights: null, align: "stretch", ...common },
      children: [
        text("a", "a"),
        text("b", "b"),
        shape("line", { kind: "line", points: [0, 0, 10, 10] }),
        shape("c", { kind: "callout", text: "c", target: [0, 0], at: [0, 0, 10, 10] }),
        shape("ring", { kind: "highlight", around: anchor("a") }),
        shape("placed", { kind: "rect", at: [0, 0, 10, 10] }),
      ],
    } as unknown as Node;
    expect([isCanvasNode(grid.children[2]), isCanvasNode(grid.children[5])]).toEqual([true, false]);
    const m = await mountSlide(makeDoc([grid]));
    const layout = (m.wrapper.element as HTMLElement).querySelector<HTMLElement>(".sk-grid")!;
    expect(layout.style.gridTemplateRows).toBe("repeat(1, minmax(0px, 1fr))");
  });
});

describe("fixtures", () => {
  const FIXTURES = resolve(__dirname, "../../tests/fixtures");
  for (const name of ["element_shape", "shape_anchors", "shape_morph"]) {
    it(`${name}: every shape of every slide draws at every step, with no problem of its own`, async () => {
      const doc = JSON.parse(readFileSync(`${FIXTURES}/${name}.json`, "utf8")) as StagekitDocument;
      for (let index = 0; index < doc.slides.length; index++) {
        const buffers = new BufferCache(doc.buffers as never);
        const m = await mountSlide(doc, { index, buffers });
        const shapes = [...slideNodes(doc.slides[index])].filter(([, node]) => node.type === "shape");
        expect(shapes.length).toBeGreaterThan(0);
        const scheduler = manualScheduler();
        const engine = new StepEngine({ document: () => doc, animator: new ParamAnimator(m.store, scheduler), scheduler, instances: () => m.context.instances, report: (_l, message) => m.reports.push(message) });
        for (let k = 0; k <= doc.slides[index].steps.length; k++) {
          engine.arrive(index, k);
          m.context.touch();
          await flush();
          for (const [shapeName, node] of shapes) {
            const root = m.el(shapeName);
            expect(root.classList.contains(`sk-shape-${(node.props as { kind: string }).kind}`)).toBe(true);
          }
        }
        // jsdom has no layout: parts (code lines, svg ids, terms, viewer labels) are never visible here
        const own = m.reports.filter((r) => shapes.some(([n]) => r.includes(` ${n}: `)) && !/has no visible part/.test(r));
        expect(own).toEqual([]);
        current?.unmount();
        current = null;
      }
    });
  }
});
