// @vitest-environment jsdom
// A slide that is not shown (a neighbour mounted for transitions) draws nothing, whatever its
// content asks for: the engine's guard (.sk-layer-hidden in style.css) beats an explicit
// `visibility: visible` of a component, a Custom module or an SVG attribute, and shot mode
// reports such elements so `check` finds the component that wrote them.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { nextTick } from "vue";
import { mount, type VueWrapper } from "@vue/test-utils";
import { createPinia } from "pinia";
import type { StagekitDocument } from "@/contract/types";
import { BufferCache } from "@/core/buffers";
import { hiddenSlideLeaks } from "@/core/shot";
import { Stage, type StageApi } from "@/core/stage";
import { useParamStore } from "@/core/store";
import "@/elements";

const common = { visible: true, opacity: 1, at: null };
const text = (name: string, value: string) => ({ type: "text", name, props: { text: value, format: "plain", size: null, align: "left", color: null, ...common }, children: [] });
const anchor = (element: string) => ({ element, part: null, point: null, side: "auto" });

function makeDoc(): StagekitDocument {
  const column = (children: unknown[]) => ({ type: "column", name: "root", props: { gap: null, weights: null, align: "stretch", ...common }, children });
  const svg = '<svg viewBox="0 0 10 10"><g id="mark" visibility="visible"><rect width="10" height="10"/></g></svg>';
  return {
    stagekit: 1,
    title: "t",
    mode: "deck",
    size: [1600, 900],
    theme: { base: "light", tokens: { "transition-duration": 0.01, "morph-duration": 0.01 } },
    params: {},
    buffers: {},
    slides: [
      { name: "s0", title: "", notes: "", transition: "none", params: {}, steps: [], root: column([text("here", "the current slide")]) },
      {
        name: "s1",
        title: "",
        notes: "",
        transition: "none",
        params: {},
        steps: [],
        root: column([
          text("secret", "a neighbour"),
          text("other", "another text"),
          { type: "svg", name: "figure", props: { svg, fit: "contain", show: [], hide: [], dim: [], ...common }, children: [] },
          { type: "connector", name: "link", props: { source: anchor("secret"), target: anchor("other"), label: "x", color: null, width: null, dashed: false, arrow: "end", ...common }, children: [] },
        ]),
      },
    ],
  } as unknown as StagekitDocument;
}

beforeAll(() => {
  // jsdom has no layout: ranges (text anchors of the connector) measure nothing
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  const style = document.createElement("style");
  // jsdom: import.meta.url is not a file URL here
  style.textContent = readFileSync(resolve(__dirname, "../src/style.css"), "utf8");
  document.head.appendChild(style);
});

let wrapper: VueWrapper | null = null;
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  history.replaceState(null, "", "#");
});

async function mountStage() {
  history.replaceState(null, "", "#");
  const store = useParamStore(createPinia());
  const doc = makeDoc();
  store.init(doc.params);
  let api: StageApi | null = null;
  wrapper = mount(Stage, {
    props: { doc, store, buffers: new BufferCache(), report: () => undefined, api: (a: StageApi) => (api = a) },
    attachTo: document.body,
  });
  for (let i = 0; i < 10 && !wrapper.emitted("drawn"); i++) await nextTick();
  for (let i = 0; i < 5; i++) await nextTick();
  return { api: api!, layer: (index: number) => api!.contexts().get(index)!.layer.value! };
}

const visibleIn = (root: Element) => [...root.querySelectorAll("*")].filter((el) => getComputedStyle(el).visibility === "visible");

describe("a slide that is not shown", () => {
  it("draws nothing, even where its content sets visibility: visible, and keeps its layout", async () => {
    const { api, layer } = await mountStage();
    const hidden = layer(1);
    expect(hidden.classList.contains("sk-layer-hidden")).toBe(true);
    expect(hidden.hasAttribute("inert")).toBe(true);
    expect(hidden.querySelector('[data-sk-name="secret"]')).not.toBeNull(); // mounted, laid out
    // what a Custom module might do: an inline visibility: visible deep inside
    const rogue = document.createElement("div");
    rogue.style.visibility = "visible";
    rogue.textContent = "rogue";
    hidden.querySelector('[data-sk-name="secret"]')!.appendChild(rogue);
    expect(getComputedStyle(hidden.querySelector("#sk-figure-mark, [id$='mark']")!).visibility).toBe("hidden");
    expect(visibleIn(hidden)).toEqual([]);
    // the current slide is not affected
    expect(layer(0).classList.contains("sk-layer-hidden")).toBe(false);
    expect(visibleIn(layer(0)).length).toBeGreaterThan(0);
    // shot mode names what would leak without the guard (jsdom ignores SVG presentation
    // attributes, so only the inline style is seen here; a browser also reports the svg group)
    const [message, ...more] = hiddenSlideLeaks(0);
    expect(more).toEqual([]);
    expect(message).toMatch(/^slide 2 is not shown but 1 element set visibility: visible/);
    expect(message).toContain('div in secret ("rogue")');
    expect(hidden.classList.contains("sk-layer-hidden")).toBe(true); // the guard is put back
    // entered, the slide shows again
    await api.next();
    await nextTick();
    expect(layer(1).classList.contains("sk-layer-hidden")).toBe(false);
    expect(layer(1).hasAttribute("inert")).toBe(false);
    expect(getComputedStyle(rogue).visibility).toBe("visible");
  });

  it("shot mode also checks the current slide as if it were hidden (it mounts no neighbours)", async () => {
    const { layer } = await mountStage();
    expect(hiddenSlideLeaks(0)).toEqual([]);
    const rogue = document.createElement("span");
    rogue.style.visibility = "visible";
    layer(0).querySelector('[data-sk-name="here"]')!.appendChild(rogue);
    const before = layer(0).style.visibility;
    expect(hiddenSlideLeaks(0)).toEqual([expect.stringMatching(/^on slide 1, 1 element set visibility: visible .*span in here/)]);
    expect(layer(0).style.visibility).toBe(before); // put back
  });

  it("no runtime element writes visibility: visible (labels, plot cursor, connectors, layers)", async () => {
    const { layer } = await mountStage();
    for (const index of [0, 1]) {
      const explicit = [...layer(index).querySelectorAll<HTMLElement>("[style]")].filter((el) => el.style.visibility === "visible");
      expect(explicit).toEqual([]);
      expect(layer(index).style.visibility).not.toBe("visible");
    }
  });
});
