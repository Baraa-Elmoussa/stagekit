// @vitest-environment jsdom
// The shot-mode overflow report (contract section 10) with stubbed layout: clipped code lines are
// found, KaTeX's glyph spans (font boxes larger than the formula) do not count, zero-size boxes are
// reported.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ref } from "vue";
import type { StagekitDocument } from "@/contract/types";
import { contentRect, measureOverflow } from "@/core/shot";
import type { SlideContext } from "@/core/slide";

type Rect = [number, number, number, number];
const rects = new Map<Node, Rect[]>();
const saved = {
  box: Element.prototype.getBoundingClientRect,
  rects: Element.prototype.getClientRects,
  range: Range.prototype.getClientRects,
};
const toDom = ([x, y, w, h]: Rect) => new DOMRect(x, y, w, h);

beforeEach(() => {
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const r = rects.get(this);
    if (!r?.length) return new DOMRect(0, 0, 0, 0);
    const x0 = Math.min(...r.map((q) => q[0]));
    const y0 = Math.min(...r.map((q) => q[1]));
    return new DOMRect(x0, y0, Math.max(...r.map((q) => q[0] + q[2])) - x0, Math.max(...r.map((q) => q[1] + q[3])) - y0);
  };
  Element.prototype.getClientRects = function (this: Element) {
    return (rects.get(this) ?? []).map(toDom) as unknown as DOMRectList;
  };
  let selected: Node | null = null;
  Range.prototype.selectNodeContents = function (node: Node) {
    selected = node;
  };
  Range.prototype.getClientRects = function () {
    return (selected ? (rects.get(selected) ?? []) : []).map(toDom) as unknown as DOMRectList;
  };
});
afterEach(() => {
  Element.prototype.getBoundingClientRect = saved.box;
  Element.prototype.getClientRects = saved.rects;
  Range.prototype.getClientRects = saved.range;
  rects.clear();
  document.body.replaceChildren();
});

/** A wrapper `.sk-el` at `box` holding `html`; `layout(root)` assigns rects to its nodes. */
function element(name: string, type: string, box: Rect, html: string, layout: (root: HTMLElement) => void = () => {}) {
  const wrapper = document.createElement("div");
  wrapper.className = "sk-el";
  wrapper.dataset.skName = name;
  wrapper.innerHTML = html;
  document.body.appendChild(wrapper);
  rects.set(wrapper, [box]);
  layout(wrapper);
  return { name, type, wrapper };
}

function slideOf(...elements: { name: string; type: string; wrapper: HTMLElement }[]): SlideContext {
  return {
    doc: { size: [1600, 900] } as StagekitDocument,
    wrappers: new Map(elements.map((e) => [e.name, e.wrapper])),
    instances: new Map(elements.map((e) => [e.name, { type: e.type }])),
    layer: ref(null),
    box: (el: { getBoundingClientRect(): DOMRect }) => {
      const r = el.getBoundingClientRect();
      return [r.x, r.y, r.width, r.height];
    },
  } as unknown as SlideContext;
}

describe("overflow report", () => {
  it("finds code lines wider than the code box, which scroll sizes miss (the box clips them)", () => {
    const code = element("code", "code", [64, 100, 724, 678], '<pre class="sk-code"><code><span class="sk-line">v = w * x  # a long comment</span></code></pre>', (root) => {
      const pre = root.querySelector("pre")!;
      rects.set(pre, [[64, 100, 724, 123]]);
      const line = root.querySelector(".sk-line")!;
      rects.set(line, [[64, 110, 724, 40]]);
      rects.set(line.firstChild!, [[80, 110, 2640, 40]]); // the text runs far past the box
    });
    const short = element("ok", "code", [800, 100, 724, 678], '<pre class="sk-code"><code>x = 1</code></pre>', (root) => {
      rects.set(root.querySelector("pre")!, [[800, 100, 724, 60]]);
      rects.set(root.querySelector("code")!.firstChild!, [[816, 110, 80, 40]]);
    });
    const out = measureOverflow(slideOf(code, short));
    expect(out).toEqual([{ element: "code", kind: "overflow-x", box: [64, 100, 724, 678], content: [2656, 123] }]);
  });

  it("measures KaTeX by its .base boxes (TeX height and depth), not its glyph spans", () => {
    const html =
      '<div class="sk-equation"><span class="katex-display"><span class="katex"><span class="katex-mathml">M</span>' +
      '<span class="katex-html"><span class="base"><span class="strut"></span><span class="mord">M</span><span class="hide-tail"><svg></svg></span></span></span></span></span></div>';
    const eq = element("eq", "equation", [64, 222, 724, 82], html, (root) => {
      rects.set(root.querySelector(".sk-equation")!, [[64, 222, 724, 82]]);
      rects.set(root.querySelector(".base")!, [[260, 222, 332, 82]]);
      rects.set(root.querySelector(".mord")!, [[260, 216, 40, 99]]); // font box: 6 px above, 11 px below
      rects.set(root.querySelector("svg")!, [[260, 230, 15000, 20]]); // a 400em stretchy svg, clipped by KaTeX
    });
    expect(measureOverflow(slideOf(eq))).toEqual([]);
    // a formula really taller than its box is still found (centred: it overflows above and below)
    rects.set(eq.wrapper.querySelector(".base")!, [[260, 202, 332, 122]]);
    expect(measureOverflow(slideOf(eq)).map((e) => e.kind)).toEqual(["overflow-y"]);
  });

  it("measures inline math in text the same way, and text taller than its box", () => {
    const text = element("t", "text", [64, 100, 724, 43], '<div class="sk-text"><p>see <span class="katex"><span class="katex-html"><span class="base">a</span></span></span></p></div>', (root) => {
      rects.set(root.querySelector(".sk-text")!, [[64, 100, 724, 43]]);
      rects.set(root.querySelector("p")!, [[64, 100, 724, 43]]);
      rects.set(root.querySelector("p")!.firstChild!, [[64, 104, 60, 35]]);
      rects.set(root.querySelector(".base")!, [[130, 104, 30, 35]]);
    });
    expect(measureOverflow(slideOf(text))).toEqual([]);
    rects.set(text.wrapper.querySelector("p")!, [[64, 100, 724, 90]]);
    expect(measureOverflow(slideOf(text))).toEqual([{ element: "t", kind: "overflow-y", box: [64, 100, 724, 43], content: [724, 90] }]);
  });

  it("does not count the font box of a heading, list or paragraph around its line (no false overflow)", () => {
    // a heading at line-height 1.15 at the top of its box: the font's content area of the text
    // reaches 4 px above the h1 and below it; paragraphs and list items keep their margins inside
    const html = '<div class="sk-text"><h1>A heading</h1><p>A <em>paragraph</em>.</p><ul><li>one</li><li>two</li></ul><p>Another.</p></div>';
    const text = element("md", "text", [64, 158, 724, 678], html, (root) => {
      rects.set(root.querySelector(".sk-text")!, [[64, 158, 724, 286]]);
      rects.set(root.querySelector("h1")!, [[64, 158, 724, 59]]);
      rects.set(root.querySelector("h1")!.firstChild!, [[64, 154, 260, 67]]);
      const [p1, p2] = [...root.querySelectorAll("p")];
      rects.set(p1, [[64, 235, 724, 43]]);
      rects.set(p1.firstChild!, [[64, 233, 30, 47]]);
      rects.set(root.querySelector("em")!, [[94, 233, 133, 47]]);
      rects.set(root.querySelector("em")!.firstChild!, [[94, 233, 133, 47]]);
      rects.set(root.querySelector("ul")!, [[64, 294, 724, 91]]);
      const [a, b] = [...root.querySelectorAll("li")];
      rects.set(a, [[106, 294, 682, 43]]);
      rects.set(a.firstChild!, [[106, 292, 60, 47]]);
      rects.set(b, [[106, 342, 682, 43]]);
      rects.set(b.firstChild!, [[106, 340, 60, 47]]);
      rects.set(p2, [[64, 401, 724, 43]]);
      rects.set(p2.firstChild!, [[64, 399, 100, 47]]);
    });
    expect(measureOverflow(slideOf(text))).toEqual([]);
    // the same text in a box that is too short is still found
    rects.set(text.wrapper, [[64, 158, 724, 200]]);
    expect(measureOverflow(slideOf(text)).map((e) => e.kind)).toEqual(["overflow-y"]);
  });

  it("a callout: its text against its own box (`at`), not its canvas-sized wrapper; kinds as any element's", () => {
    const html =
      '<div class="sk-shape sk-shape-callout"><svg class="sk-shape-svg"></svg>' +
      '<div class="sk-shape-text"><div class="sk-text sk-shape-body"><p>a long text</p></div></div></div>';
    const callout = element("c", "shape", [0, 0, 1600, 900], html, (root) => {
      rects.set(root.querySelector(".sk-shape-body")!, [[520, 100, 120, 180]]);
      rects.set(root.querySelector("p")!, [[520, 100, 120, 180]]);
      rects.set(root.querySelector("p")!.firstChild!, [[520, 100, 120, 180]]);
    });
    const slide = slideOf(callout);
    const instance = { type: "shape", node: { props: { kind: "callout" } }, box: () => [500, 150, 160, 80] };
    (slide.instances as Map<string, unknown>).set("c", instance);
    expect(measureOverflow(slide)).toEqual([{ element: "c", kind: "overflow-y", box: [500, 150, 160, 80], content: [120, 180] }]);
    // text that fits its box: nothing
    rects.set(callout.wrapper.querySelector(".sk-shape-body")!, [[520, 170, 120, 40]]);
    rects.set(callout.wrapper.querySelector("p")!, [[520, 170, 120, 40]]);
    rects.set(callout.wrapper.querySelector("p")!.firstChild!, [[520, 170, 120, 40]]);
    expect(measureOverflow(slide)).toEqual([]);
    // a box that leaves the canvas
    instance.box = () => [1500, 150, 160, 80];
    rects.set(callout.wrapper.querySelector(".sk-shape-body")!, [[1520, 170, 120, 40]]);
    rects.set(callout.wrapper.querySelector("p")!, [[1520, 170, 120, 40]]);
    rects.set(callout.wrapper.querySelector("p")!.firstChild!, [[1520, 170, 120, 40]]);
    expect(measureOverflow(slide).map((e) => e.kind)).toEqual(["outside-canvas"]);
  });

  it("other canvas shapes are not measured against their canvas-sized wrapper", () => {
    const line = element("ln", "shape", [0, 0, 1600, 900], '<div class="sk-shape sk-shape-arrow"><svg class="sk-shape-svg"></svg></div>');
    const slide = slideOf(line);
    (slide.instances as Map<string, unknown>).set("ln", { type: "shape", node: { props: { kind: "arrow" } }, box: () => [10, 10, 100, 0] });
    expect(measureOverflow(slide)).toEqual([]);
  });

  it("reports elements of zero width or height", () => {
    const flat = element("flat", "viewer", [64, 100, 724, 0], "<canvas></canvas>");
    const thin = element("thin", "text", [64, 100, 0, 300], "<div></div>");
    const fine = element("fine", "plot", [64, 100, 300, 300], "<svg></svg>");
    expect(measureOverflow(slideOf(flat, thin, fine)).map((e) => [e.element, e.kind])).toEqual([
      ["flat", "zero-size"],
      ["thin", "zero-size"],
    ]);
  });

  it("contentRect is null for an element that draws nothing", () => {
    const empty = element("e", "text", [0, 0, 10, 10], '<div class="sk-text"> </div>');
    expect(contentRect(empty.wrapper)).toBeNull();
  });
});
