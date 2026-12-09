// @vitest-environment jsdom
// The deck engine's changeSlide (contract section 5): the outgoing slide is frozen during the
// transition and thawed at its end, and the transition between slides a and b is that of
// slides[max(a, b)], in both directions and for jumps.
import { afterEach, describe, expect, it } from "vitest";
import { nextTick } from "vue";
import { mount, type VueWrapper } from "@vue/test-utils";
import { createPinia } from "pinia";
import type { StagekitDocument, Transition } from "@/contract/types";
import { BufferCache } from "@/core/buffers";
import { Stage, type StageApi } from "@/core/stage";
import { useParamStore } from "@/core/store";
import "@/elements";

const common = { visible: true, opacity: 1, at: null };
const TRANSITIONS: Transition[] = ["none", "fade", "slide", "none"];

function makeDoc(): StagekitDocument {
  return {
    stagekit: 1,
    title: "t",
    mode: "deck",
    size: [1600, 900],
    theme: { base: "light", tokens: { "transition-duration": 0.05, "morph-duration": 0.05 } },
    params: { a: { kind: "slider", label: "a", value: 0, min: 0, max: 10, step: 1 } },
    buffers: {},
    slides: TRANSITIONS.map((transition, k) => ({
      name: `s${k}`,
      title: "",
      notes: "",
      transition,
      params: { a: k },
      steps: [],
      root: {
        type: "column",
        name: "root",
        props: { gap: null, weights: null, align: "stretch", ...common },
        children: [{ type: "text", name: "value", props: { text: { $param: "a" }, format: "plain", size: null, align: "left", color: null, ...common }, children: [] }],
      },
    })),
  } as unknown as StagekitDocument;
}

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
  expect(wrapper.emitted("drawn")).toBeTruthy();
  const layer = (index: number) => api!.contexts().get(index)!.layer.value!;
  const shownText = (index: number) => layer(index).querySelector('[data-sk-name="value"]')!.textContent;
  return { store, api: api!, layer, shownText };
}

/** Which transition runs between the current slide and the target: read from the layers' inline styles. */
function kindOf(newLayer: HTMLElement): string {
  if (newLayer.style.transform.includes("translate3d")) return "slide";
  if (newLayer.style.opacity === "0") return "fade";
  return "none";
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

describe("changeSlide", () => {
  it("freezes the outgoing slide during the transition and thaws it at the end", async () => {
    const { store, api, layer, shownText } = await mountStage();
    expect(shownText(0)).toBe("0");
    await api.next(); // 0 -> 1: fade
    expect(store.get("a")).toBe(1);
    const outgoing = api.contexts().get(0)!;
    expect(outgoing.store.frozen).toBe(true);
    expect(outgoing.store.get("a")).toBe(0);
    await nextTick();
    expect(shownText(0)).toBe("0"); // the outgoing slide does not jump to the new state
    expect(shownText(1)).toBe("1");
    expect(layer(1).style.opacity).toBe("0");
    await settle();
    expect(outgoing.store.frozen).toBe(false);
    expect(api.contexts().get(1)!.store.frozen).toBe(false);
  });

  it("uses slides[max(from, to)].transition forward, backward and for jumps", async () => {
    const { api, layer } = await mountStage();
    await api.next(); // 0 -> 1
    expect(kindOf(layer(1))).toBe("fade");
    await settle();
    await api.next(); // 1 -> 2
    expect(kindOf(layer(2))).toBe("slide");
    expect(layer(2).style.transform).toBe("translate3d(1600px, 0px, 0px)"); // forward: enters from the right
    await settle();
    await api.previous(); // 2 -> 1: the transition of slide 2, not slide 1's fade
    expect(kindOf(layer(1))).toBe("slide");
    expect(layer(1).style.transform).toBe("translate3d(-1600px, 0px, 0px)"); // backward: from the left
    await settle();
    await api.go(3, 0); // jump 1 -> 3: slide 3's "none"
    expect(kindOf(layer(3))).toBe("none");
    expect(api.contexts().get(1)?.store.frozen ?? false).toBe(false); // "none" thaws at once
    await settle();
    await api.go(0, 0); // jump 3 -> 0: slide 3's "none" (not slide 0's)
    expect(kindOf(layer(0))).toBe("none");
    await api.go(2, 0); // jump 0 -> 2: slide 2's "slide"
    expect(kindOf(layer(2))).toBe("slide");
    await settle();
    expect(api.position()).toEqual({ slide: 2, step: 0 });
  });

  it("a navigation during a transition finishes it first (styles restored, outgoing slide thawed)", async () => {
    const { api, layer } = await mountStage();
    await api.next(); // fade 0 -> 1, still running
    const outgoing = api.contexts().get(0)!;
    expect(outgoing.store.frozen).toBe(true);
    await api.next(); // 1 -> 2 interrupts it
    expect(outgoing.store.frozen).toBe(false);
    expect(layer(1).style.opacity).not.toBe("0");
    await settle();
  });
});
