// @vitest-environment jsdom
// WP17: `at` bound to a dynamic value (a track of boxes, a param, a live value) places the element
// on every element type, as a literal `at` does, and the layout treats it as placed (contract
// section 6, common props).
import { afterEach, describe, expect, it } from "vitest";
import { nextTick } from "vue";
import { mount, type VueWrapper } from "@vue/test-utils";
import { createPinia } from "pinia";
import type { StagekitDocument } from "@/contract/types";
import { PROP_DEFAULTS } from "@/contract/spec";
import { BufferCache } from "@/core/buffers";
import { Stage, type StageApi } from "@/core/stage";
import { useParamStore } from "@/core/store";
import "@/elements";
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

let wrapper: VueWrapper | null = null;
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  history.replaceState(null, "", "#");
});

const theme = (JSON.parse(readFileSync(resolve(__dirname, "../../tests/fixtures/timing.json"), "utf8")) as StagekitDocument).theme;
const node = (type: string, name: string, props: Record<string, unknown> = {}, children: unknown[] = []) => ({
  type,
  name,
  props: { ...(PROP_DEFAULTS as Record<string, Record<string, unknown>>)[type], ...props },
  children,
});

// float32 [2, 4]: [100, 300, 200, 80] and [100, 600, 200, 80] (what Python writes for a Track of boxes)
const BOXES = "AADIQgAAlkMAAEhDAACgQgAAyEIAABZEAABIQwAAoEI=";

function doc(): StagekitDocument {
  const track = { $track: { param: "sag", at: [0, 1], values: { $ref: "b1" }, interp: "linear" } };
  return {
    stagekit: 1,
    title: "at",
    mode: "deck",
    size: [1600, 900],
    theme,
    params: { sag: { kind: "slider", label: "", value: 0.5, min: 0, max: 1, step: 0.1 } },
    buffers: { b1: { dtype: "float32", shape: [2, 4], data: BOXES } },
    slides: [
      {
        name: "one",
        title: "",
        notes: "",
        transition: "none",
        params: {},
        steps: [{ set: { sag: 1 }, duration: 0, ease: "linear" }],
        root: node("column", "root", {}, [
          node("text", "flow", { text: "in the flow" }),
          node("shape", "box", { kind: "rect", text: "moving", at: track }),
          node("text", "text", { text: "moving text", at: track }),
          node("text", "list", { text: "a live box", at: { $live: { id: "live-1", params: ["sag"] } } }),
        ]),
      },
    ],
  } as unknown as StagekitDocument;
}

async function boot(d: StagekitDocument): Promise<{ stage: StageApi; store: ReturnType<typeof useParamStore> }> {
  history.replaceState(null, "", "#/1/0");
  const store = useParamStore(createPinia());
  store.init(d.params);
  let stage: StageApi | null = null;
  const buffers = new BufferCache(d.buffers);
  await buffers.load();
  wrapper = mount(Stage, {
    props: { doc: d, store, buffers, shot: true, report: () => undefined, api: (a: StageApi) => (stage = a) },
    attachTo: document.body,
  });
  for (let i = 0; i < 10 && !wrapper.emitted("drawn"); i++) await nextTick();
  return { stage: stage!, store };
}

const placement = (name: string) => {
  const el = document.querySelector<HTMLElement>(`[data-sk-name="${name}"]`)!;
  return { position: el.style.position, box: [el.style.left, el.style.top, el.style.width, el.style.height], placed: el.classList.contains("sk-at") };
};

describe("a dynamic at", () => {
  it("places the element at the sampled box (a buffer track), and moves it with its param", async () => {
    const { store } = await boot(doc());
    for (const name of ["box", "text"]) {
      expect(placement(name)).toEqual({ position: "absolute", box: ["100px", "450px", "200px", "80px"], placed: true });
    }
    store.set("sag", 1);
    await nextTick();
    expect(placement("box").box).toEqual(["100px", "600px", "200px", "80px"]);
    expect(placement("text").box).toEqual(["100px", "600px", "200px", "80px"]);
    expect(placement("flow").placed).toBe(false);
  });

  it("an at that has no value yet takes no layout space either (placed, hidden)", async () => {
    await boot(doc());
    const list = placement("list"); // a live value before its first answer: undefined
    expect(list.position).toBe("absolute");
    expect(document.querySelector<HTMLElement>('[data-sk-name="list"]')!.style.visibility).toBe("hidden");
  });
});
