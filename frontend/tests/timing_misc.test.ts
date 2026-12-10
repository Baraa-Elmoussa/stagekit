// @vitest-environment jsdom
// Timing engine details (WP12): connectors, callouts and highlights measure once more after the
// last frame of a transition, an effect and an `at` tween (wrappers at rest); canvas shapes get a
// wrapper over the whole canvas; print and the overview count stops; a morph lands a provided box
// on the old box; tween defaults of shapes.
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { nextTick, ref } from "vue";
import { mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import type { Box, Node, StagekitDocument } from "@/contract/types";
import { ParamAnimator } from "@/core/animate";
import { BufferCache } from "@/core/buffers";
import { ManualClock } from "@/core/capture";
import { EffectEngine } from "@/core/effects";
import { Overview } from "@/core/overview";
import { PrintView } from "@/core/print";
import { createSlideContext, SlideView, type SlideContext } from "@/core/slide";
import { StepEngine, tweenDefaults } from "@/core/steps";
import { useParamStore } from "@/core/store";
import { runTransition } from "@/core/transitions";
import { Scheduler } from "@/core/tween";
import "@/elements";

function loadFixture(name: string): StagekitDocument {
  return JSON.parse(readFileSync(resolve(__dirname, `../../tests/fixtures/${name}.json`), "utf8")) as StagekitDocument;
}

function manualScheduler(): { clock: ManualClock; scheduler: Scheduler } {
  const clock = new ManualClock(0);
  return { clock, scheduler: new Scheduler({ requestFrame: (cb) => clock.requestFrame(cb), now: () => clock.now() }) };
}

let wrapper: VueWrapper | null = null;
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
});

describe("layoutTick after the last frame, wrappers at rest", () => {
  function fakeSlide(boxes: [string, Box, Box | null][], touches: string[][]): SlideContext {
    const layer = document.createElement("div");
    const wrappers = new Map<string, HTMLElement>();
    const instances = new Map<string, unknown>();
    const box = new Map<Element, Box>();
    for (const [name, wrapperBox, provided] of boxes) {
      const element = document.createElement("div");
      layer.appendChild(element);
      wrappers.set(name, element);
      box.set(element, wrapperBox);
      instances.set(name, { type: "text", props: { value: { opacity: 1 } }, box: () => provided, morph: null });
    }
    document.body.appendChild(layer);
    return {
      doc: { size: [1600, 900] } as StagekitDocument,
      layer: ref(layer),
      overlay: ref(null),
      wrappers,
      instances,
      box: (element: Element) => box.get(element) ?? [0, 0, 0, 0],
      report: () => undefined,
      // what the wrappers show when connectors would measure
      touch: () => touches.push([...wrappers.values()].map((w) => w.style.transform)),
    } as unknown as SlideContext;
  }

  it("a morph bumps the new slide once more after its styles are restored, also when finished early", () => {
    for (const early of [false, true]) {
      const { clock, scheduler } = manualScheduler();
      const touches: string[][] = [];
      const from = fakeSlide([["goal", [0, 0, 100, 50], null]], []);
      const to = fakeSlide([["goal", [500, 400, 100, 50], null]], touches);
      const run = runTransition({ kind: "morph", from, to, direction: 1, duration: 1, ease: "linear", scheduler, timers: clock, onDone: () => undefined });
      clock.advance(500);
      expect(touches.at(-1)![0]).toContain("translate");
      if (early) run.finish();
      else clock.advance(600);
      expect(touches.at(-1)).toEqual([""]);
    }
  });

  it("a morph lands a provided box on the old box (d = a - w - s (b - w), transform-origin 0 0)", () => {
    const { clock, scheduler } = manualScheduler();
    // a canvas shape: its wrapper is the whole canvas, its box the bounding box of its points
    const from = fakeSlide([["arrow", [0, 0, 1600, 900], [100, 100, 200, 100]]], []);
    const to = fakeSlide([["arrow", [0, 0, 1600, 900], [700, 500, 400, 200]]], []);
    runTransition({ kind: "morph", from, to, direction: 1, duration: 1, ease: "linear", scheduler, timers: clock, onDone: () => undefined });
    const transform = to.wrappers.get("arrow")!.style.transform;
    const [dx, dy, sx, sy = sx] = (transform.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
    // the new box b = [700, 500, 400, 200] maps onto a = [100, 100, 200, 100]: w + d + s (b - w)
    expect([dx + sx * 700, dy + sy * 500, sx * 400, sy * 200]).toEqual([100, 100, 200, 100]);
  });

  it("an effect bumps once more when it ends, with the wrapper's effect styles removed", () => {
    const { clock, scheduler } = manualScheduler();
    const element = document.createElement("div");
    const seen: string[] = [];
    const effects = new EffectEngine(
      {
        size: () => [1600, 900],
        measure: () => ({ wrapper: element, box: [100, 100, 200, 100], wrapperBox: [100, 100, 200, 100] }),
        baseOpacity: () => 1,
        setHidden: () => undefined,
        setFactor: () => undefined,
        moved: () => seen.push(element.style.transform),
      },
      scheduler,
    );
    effects.play([{ slide: 0, effect: { element: "a", kind: "enter", effect: "fly", side: "left" } }], { duration: 0.5, ease: "linear", direction: "forward", start: 0 });
    clock.advance(250);
    expect(seen.at(-1)).toContain("translate");
    clock.advance(300);
    expect(seen.at(-1)).toBe("");
    expect(element.style.clipPath).toBe("");
    expect(element.style.opacity).toBe("1");
  });

  it("a step tween on `at` tells the slide once more after its last value", () => {
    const { clock, scheduler } = manualScheduler();
    const doc = loadFixture("element_text");
    setActivePinia(createPinia());
    const store = useParamStore();
    store.init(doc.params);
    const node: Node = { type: "text", name: "t", props: { text: "x", format: "plain", size: null, align: "left", color: null, visible: true, opacity: 1, at: [0, 0, 100, 100] }, children: [] } as unknown as Node;
    const overrides: Record<string, unknown> = {};
    const target = {
      type: "text" as const,
      node,
      overrides,
      applyPatch: () => false,
      setOverride: (prop: string, value: unknown) => (overrides[prop] = value),
      clearOverrides: () => undefined,
    };
    const seen: unknown[] = [];
    const engine = new StepEngine({
      document: () => doc,
      animator: new ParamAnimator(store, scheduler),
      scheduler,
      instances: () => new Map([["t", target]]),
      report: () => undefined,
      changed: () => seen.push(overrides.at),
      timers: clock,
    });
    engine.tweenProp(0, "t", "at", [200, 0, 100, 100], 0.5, "linear", "forward");
    clock.advance(0);
    clock.advance(250);
    clock.advance(300);
    expect(seen.at(-1)).toEqual([200, 0, 100, 100]);
    expect(engine.busy).toBe(false);
  });
});

describe("node view and print", () => {
  const common = { visible: true, opacity: 1 };
  const arrow = { type: "shape", name: "arrow", props: { kind: "arrow", points: [100, 100, 500, 100], at: [10, 10, 50, 50], ...common }, children: [] };
  const box = { type: "text", name: "note", props: { text: "x", format: "plain", size: null, align: "left", color: null, at: [10, 20, 300, 40], ...common }, children: [] };

  function doc(): StagekitDocument {
    return {
      stagekit: 1,
      title: "t",
      mode: "deck",
      size: [1600, 900],
      theme: { base: "light", tokens: {} },
      params: {},
      buffers: {},
      slides: [
        {
          name: "s0",
          title: "",
          notes: "",
          transition: "none",
          params: {},
          steps: [{ set: {}, duration: 0.5, ease: "linear", effects: [{ element: "note", kind: "enter", effect: "fade", side: null }] }],
          root: { type: "column", name: "root", props: { gap: null, weights: null, align: "stretch", ...common, at: null }, children: [arrow, box] },
        },
      ],
    } as unknown as StagekitDocument;
  }

  it("a canvas shape's wrapper covers the canvas whatever its `at`; presence draws as visibility: hidden", async () => {
    const d = doc();
    const store = useParamStore(createPinia());
    store.init(d.params);
    const context = createSlideContext({ index: 0, doc: d, store, buffers: new BufferCache(), shot: false, report: () => undefined, initial: () => ({}), hidden: ["note"] });
    wrapper = mount(SlideView, { props: { context }, attachTo: document.body });
    await nextTick();
    const shape = context.wrappers.get("arrow")!;
    expect(shape.classList.contains("sk-at")).toBe(false);
    expect([shape.style.position, shape.style.left, shape.style.top, shape.style.width, shape.style.height, shape.style.pointerEvents]).toEqual([
      "absolute",
      "0px",
      "0px",
      "1600px",
      "900px",
      "none",
    ]);
    const note = context.wrappers.get("note")!;
    expect(note.classList.contains("sk-at")).toBe(true);
    expect(note.style.visibility).toBe("hidden");
    context.setHidden("note", false);
    await nextTick();
    expect(note.style.visibility).toBe("");
  });

  it("print: one page per position, with the state and presence of the position", async () => {
    const d = loadFixture("effects");
    wrapper = mount(PrintView, { props: { doc: d, buffers: new BufferCache(), report: () => undefined }, attachTo: document.body });
    await nextTick();
    const pages = [...document.querySelectorAll<HTMLElement>(".sk-print-page")].map((p) => p.dataset.skPage);
    expect(pages).toEqual(["1/0", "1/1", "1/2", "1/3", "2/0", "2/1", "2/2", "2/3", "2/4"]);
    const page = (n: number) => document.querySelectorAll<HTMLElement>(".sk-print-page")[n];
    const visibility = (n: number, name: string) => page(n).querySelector<HTMLElement>(`[data-sk-name="${name}"]`)!.style.visibility;
    expect(visibility(0, "fade")).toBe(""); // stop 0 shows it
    expect(visibility(0, "zoom")).toBe("hidden");
    expect(visibility(2, "zoom")).toBe("");
    expect(visibility(5, "old")).toBe("hidden");
    expect(visibility(8, "old")).toBe("");
  });

  it("print is drawn (and ready) only once its pages have waited for fonts, images, videos and redraws", async () => {
    const d = loadFixture("timing");
    wrapper = mount(PrintView, { props: { doc: d, buffers: new BufferCache(), report: () => undefined }, attachTo: document.body });
    await nextTick();
    await nextTick();
    expect(wrapper.emitted("drawn")).toBeUndefined();
    for (let i = 0; i < 40 && !wrapper.emitted("drawn"); i++) await new Promise((r) => setTimeout(r, 20));
    expect(wrapper.emitted("drawn")?.[0]?.[0]).toHaveLength(7);
  });

  it("the overview counts the stops of a slide", () => {
    const d = loadFixture("timing");
    wrapper = mount(Overview, { props: { doc: d, current: 0, selected: 0 } });
    expect(wrapper.findAll(".sk-overview-card").map((c) => c.find(".sk-overview-steps").exists() ? c.find(".sk-overview-steps").text() : "")).toEqual(["2 steps", "2 steps", ""]);
  });
});

describe("tween defaults of shapes", () => {
  const tokens = loadFixture("element_text").theme.tokens;
  const shape = (kind: string) => ({ type: "shape", name: "s", props: { kind }, children: [] }) as unknown as Node;
  it("a null fill has no stand-in colour; a null stroke is fg, accent for a highlight", () => {
    expect(tweenDefaults(shape("rect"), "fill", tokens).color).toBeNull();
    expect(tweenDefaults(shape("rect"), "stroke", tokens).color).toBe(tokens.fg);
    expect(tweenDefaults(shape("highlight"), "stroke", tokens).color).toBe(tokens.accent);
    expect(tweenDefaults(shape("rect"), "color", tokens).color).toBe(tokens.fg);
  });
});
