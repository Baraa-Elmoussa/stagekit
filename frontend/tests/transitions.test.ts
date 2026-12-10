// @vitest-environment jsdom
// Slide transitions (contract section 5) with hand-driven frames: none, fade, slide and morph
// (pairing by name, uniform scale on an aspect change, fades of unpaired elements, morph hooks),
// styles restored at the end, finish() jumping to the end.
import { describe, expect, it } from "vitest";
import { ref } from "vue";
import type { Box, StagekitDocument } from "@/contract/types";
import type { SlideContext } from "@/core/slide";
import { captureMorph, runTransition } from "@/core/transitions";
import { Scheduler } from "@/core/tween";

interface Spec {
  name: string;
  type?: string;
  box: Box;
  opacity?: number;
  morph?: { snapshot(): unknown; morphFrom(s: unknown, duration: number, ease: string): void };
}

function fakeSlide(specs: Spec[], title = ""): SlideContext {
  const layer = document.createElement("div");
  layer.className = "sk-layer";
  if (title) {
    const t = document.createElement("div");
    t.className = "sk-title";
    t.textContent = title;
    layer.appendChild(t);
  }
  const wrappers = new Map<string, HTMLElement>();
  const instances = new Map<string, unknown>();
  const boxes = new Map<Element, Box>();
  for (const spec of specs) {
    const element = document.createElement("div");
    element.className = "sk-el";
    layer.appendChild(element);
    wrappers.set(spec.name, element);
    boxes.set(element, spec.box);
    instances.set(spec.name, { type: spec.type ?? "text", props: { value: { opacity: spec.opacity ?? 1 } }, box: () => null, morph: spec.morph ?? null });
  }
  const overlay = document.createElementNS("http://www.w3.org/2000/svg", "svg") as SVGSVGElement;
  layer.appendChild(overlay);
  document.body.appendChild(layer);
  return {
    doc: { size: [1600, 900] } as StagekitDocument,
    layer: ref(layer),
    overlay: ref(overlay),
    wrappers,
    instances,
    box: (element: Element) => boxes.get(element) ?? [0, 0, 100, 50],
    report: () => undefined,
  } as unknown as SlideContext;
}

/** The numbers of a `translate(...) scale(...)` transform: [dx, dy, sx, sy]. */
function flip(transform: string): number[] {
  const args = (fn: string) => ((new RegExp(`${fn}\\(([^)]*)\\)`).exec(transform)?.[1] ?? "").match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
  const [dx = 0, dy = 0] = args("translate");
  const [sx = 1, sy = sx] = args("scale");
  return [dx, dy, sx, sy];
}

function clock() {
  let callback: ((now: number) => void) | null = null;
  const scheduler = new Scheduler({ requestFrame: (cb) => (callback = cb), now: () => 0 });
  const at = (ms: number) => {
    const cb = callback;
    callback = null;
    cb?.(ms);
  };
  return { scheduler, at };
}

describe("runTransition", () => {
  it("none ends at once", () => {
    let done = 0;
    runTransition({ kind: "none", from: fakeSlide([]), to: fakeSlide([]), direction: 1, duration: 1, onDone: () => done++ });
    expect(done).toBe(1);
  });

  it("fade cross-fades the layers and restores their styles at the end", () => {
    const { scheduler, at } = clock();
    const from = fakeSlide([]);
    const to = fakeSlide([]);
    let done = 0;
    runTransition({ kind: "fade", from, to, direction: 1, duration: 1, ease: "linear", scheduler, onDone: () => done++ });
    expect(to.layer.value!.style.opacity).toBe("0");
    expect(from.layer.value!.style.opacity).toBe("1");
    at(0);
    at(250);
    expect(Number(to.layer.value!.style.opacity)).toBeCloseTo(0.25);
    expect(Number(from.layer.value!.style.opacity)).toBeCloseTo(0.75);
    at(1000);
    expect(done).toBe(1);
    expect(to.layer.value!.style.opacity).toBe("");
    expect(from.layer.value!.style.opacity).toBe("");
  });

  it("slide translates by the canvas width: forward from the right, backward from the left", () => {
    for (const direction of [1, -1] as const) {
      const { scheduler, at } = clock();
      const from = fakeSlide([]);
      const to = fakeSlide([]);
      runTransition({ kind: "slide", from, to, direction, duration: 1, ease: "linear", scheduler, onDone: () => undefined });
      expect(to.layer.value!.style.transform).toBe(`translate3d(${1600 * direction}px, 0px, 0px)`);
      at(0);
      at(500);
      expect(to.layer.value!.style.transform).toBe(`translate3d(${800 * direction}px, 0px, 0px)`);
      expect(from.layer.value!.style.transform).toBe(`translate3d(${-800 * direction}px, 0px, 0px)`);
    }
  });

  it("morph pairs elements by name (uniform scale when the aspect changes), fades the others, runs morph hooks", () => {
    const { scheduler, at } = clock();
    const calls: unknown[] = [];
    const from = fakeSlide(
      [
        { name: "same", box: [100, 100, 200, 100] },
        { name: "wide", box: [0, 0, 400, 100] },
        { name: "view", type: "viewer", box: [0, 0, 100, 100], morph: { snapshot: () => "camera A", morphFrom: () => undefined } },
        { name: "gone", box: [0, 0, 10, 10] },
        { name: "row", type: "row", box: [0, 0, 10, 10] },
      ],
      "Title",
    );
    const to = fakeSlide(
      [
        { name: "same", box: [300, 200, 200, 100] },
        { name: "wide", box: [0, 0, 100, 100] },
        { name: "view", type: "viewer", box: [0, 0, 100, 100], morph: { snapshot: () => "camera B", morphFrom: (s, d, e) => calls.push([s, d, e]) } },
        { name: "new", box: [0, 0, 10, 10], opacity: 0.5 },
        { name: "row", type: "row", box: [0, 0, 10, 10] },
      ],
      "Title",
    );
    const capture = captureMorph(from);
    let done = 0;
    const run = runTransition({ kind: "morph", from, to, direction: 1, duration: 1, ease: "linear", capture, scheduler, onDone: () => done++ });
    const el = (slide: SlideContext, name: string) => slide.wrappers.get(name)!;
    // u = 0: every paired element sits on its old box
    expect(flip(el(to, "same").style.transform)).toEqual([-200, -100, 1, 1]);
    // 400 x 100 -> 100 x 100: one uniform scale (the smaller ratio, 1), centres aligned
    expect(flip(el(to, "wide").style.transform)).toEqual([150, 0, 1, 1]);
    expect(el(from, "same").style.opacity).toBe("0");
    expect(el(to, "new").style.opacity).toBe("0");
    expect(el(from, "gone").style.opacity).toBe("1");
    expect(el(to, "row").style.transform).toBe(""); // containers are not animated themselves
    expect(calls).toEqual([["camera A", 1, "linear"]]);
    expect(to.layer.value!.querySelector(".sk-title")!.getAttribute("style")).toContain("transform");
    at(0);
    at(500);
    expect(flip(el(to, "same").style.transform)).toEqual([-100, -50, 1, 1]);
    expect(Number(el(to, "new").style.opacity)).toBeCloseTo(0.25);
    expect(Number(el(from, "gone").style.opacity)).toBeCloseTo(0.5);
    run.finish();
    expect(done).toBe(1);
    for (const slide of [from, to]) for (const element of slide.wrappers.values()) expect(element.getAttribute("style") ?? "").toBe("");
  });

  it("an aspect change cross-fades: the old element stays drawn and fades out, the new one fades in, both moving", () => {
    const { scheduler, at } = clock();
    // 400 x 200 at the origin -> 100 x 100 at (600, 300): the new one starts at s = min(4, 2) = 2 (inside
    // the old box), centres aligned; the old one ends at k1 = min(100 / 400, 100 / 200) = 0.25 (inside the new box)
    const from = fakeSlide([{ name: "view", type: "viewer", box: [0, 0, 400, 200], opacity: 0.8 }]);
    const to = fakeSlide([{ name: "view", type: "viewer", box: [600, 300, 100, 100] }]);
    const capture = captureMorph(from);
    const run = runTransition({ kind: "morph", from, to, direction: 1, duration: 1, ease: "linear", capture, scheduler, onDone: () => undefined });
    const oldEl = from.wrappers.get("view")!;
    const newEl = to.wrappers.get("view")!;
    // u = 0: the old element as it was, on top of it the new one (scaled into the old box) invisible
    expect(flip(oldEl.style.transform)).toEqual([0, 0, 1, 1]);
    expect(oldEl.style.transformOrigin).toBe("0px 0px");
    expect(Number(oldEl.style.opacity)).toBeCloseTo(0.8);
    // new: d = a_c - w - s (b_c - w) = (200, 100) - (600, 300) - 2 (50, 50) = (-500, -300)
    expect(flip(newEl.style.transform)).toEqual([-500, -300, 2, 2]);
    expect(Number(newEl.style.opacity)).toBe(0);
    at(0);
    at(500);
    // u = 0.5: both centres at (425, 225); new scale 1.5 (150 px square), old scale 1 + (0.25 - 1) / 2 = 0.625
    expect(flip(newEl.style.transform)).toEqual([-250, -150, 1.5, 1.5]);
    const [ex, ey, k] = flip(oldEl.style.transform);
    expect(k).toBeCloseTo(0.625);
    expect(ex + k * 200).toBeCloseTo(425); // the old centre (200, 100) lands on (425, 225)
    expect(ey + k * 100).toBeCloseTo(225);
    expect(Number(oldEl.style.opacity)).toBeCloseTo(0.4);
    expect(Number(newEl.style.opacity)).toBeCloseTo(0.5);
    at(999);
    // u -> 1: the old element fitted into the new box (100 x 50 on its centre), faded out
    const end = flip(oldEl.style.transform);
    expect(end[2]).toBeCloseTo(0.25, 2);
    expect(end[0] + end[2] * 200).toBeCloseTo(650, 0);
    expect(end[1] + end[2] * 100).toBeCloseTo(350, 0);
    expect(Number(oldEl.style.opacity)).toBeCloseTo(0, 2);
    run.finish();
    for (const el of [oldEl, newEl]) expect(el.getAttribute("style") ?? "").toBe("");
  });

  it("an aspect change never draws either element beyond the larger of the two boxes, nor off the canvas", () => {
    // a wide box becoming a tall one (and back): the old element used to grow to cover the new box (2700 px wide)
    for (const [a, b] of [
      [[100, 200, 900, 200], [1100, 150, 300, 600]],
      [[1100, 150, 300, 600], [100, 200, 900, 200]],
      [[0, 0, 1600, 100], [700, 0, 200, 900]],
    ] as [Box, Box][]) {
      const { scheduler, at } = clock();
      const from = fakeSlide([{ name: "x", box: a }]);
      const to = fakeSlide([{ name: "x", box: b }]);
      const run = runTransition({ kind: "morph", from, to, direction: 1, duration: 1, ease: "linear", capture: captureMorph(from), scheduler, onDone: () => undefined });
      at(0);
      for (let ms = 0; ms <= 1000; ms += 100) {
        if (ms > 0) at(Math.min(ms, 999));
        for (const [el, box] of [[from.wrappers.get("x")!, a], [to.wrappers.get("x")!, b]] as [HTMLElement, Box][]) {
          const [dx, dy, sx, sy] = flip(el.style.transform);
          const drawn = [box[0] + dx, box[1] + dy, box[2] * sx, box[3] * sy]; // transform-origin 0 0: the wrapper's corner moves by (dx, dy)
          expect(sx).toBeCloseTo(sy, 12);
          expect(drawn[2]).toBeLessThanOrEqual(Math.max(a[2], b[2]) + 1e-6);
          expect(drawn[3]).toBeLessThanOrEqual(Math.max(a[3], b[3]) + 1e-6);
          expect(drawn[0]).toBeGreaterThanOrEqual(-1e-6);
          expect(drawn[1]).toBeGreaterThanOrEqual(-1e-6);
          expect(drawn[0] + drawn[2]).toBeLessThanOrEqual(1600 + 1e-6);
          expect(drawn[1] + drawn[3]).toBeLessThanOrEqual(900 + 1e-6);
        }
      }
      run.finish();
    }
  });

  it("the same aspect ratio keeps the 0.1 behaviour: the old element is hidden at once", () => {
    const { scheduler, at } = clock();
    const from = fakeSlide([{ name: "view", type: "viewer", box: [0, 0, 400, 200] }]);
    const to = fakeSlide([{ name: "view", type: "viewer", box: [600, 300, 200, 100] }]);
    runTransition({ kind: "morph", from, to, direction: 1, duration: 1, ease: "linear", capture: captureMorph(from), scheduler, onDone: () => undefined });
    expect(from.wrappers.get("view")!.style.opacity).toBe("0");
    expect(from.wrappers.get("view")!.style.transform).toBe("");
    expect(to.wrappers.get("view")!.style.opacity).toBe("1");
    at(0);
    at(500);
    expect(from.wrappers.get("view")!.style.opacity).toBe("0");
    expect(to.wrappers.get("view")!.style.opacity).toBe("1");
  });

  it("titles pair only when their text is the same", () => {
    const { scheduler } = clock();
    const from = fakeSlide([], "One");
    const to = fakeSlide([], "Two");
    runTransition({ kind: "morph", from, to, direction: 1, duration: 1, scheduler, onDone: () => undefined });
    expect(to.layer.value!.querySelector<HTMLElement>(".sk-title")!.style.opacity).toBe("0");
    expect(from.layer.value!.querySelector<HTMLElement>(".sk-title")!.style.opacity).toBe("1");
  });
});
