// @vitest-environment jsdom
// A param changing every frame re-renders only the elements that read it, not the slide.
import { describe, expect, it } from "vitest";
import { defineComponent, h, nextTick } from "vue";
import { mount } from "@vue/test-utils";
import type { Node, StagekitDocument } from "@/contract/types";
import { BufferCache } from "@/core/buffers";
import { registerElement } from "@/core/registry";
import { createSlideContext, SlideView } from "@/core/slide";
import { ColumnElement, RowElement } from "@/elements/layout";
import { createPinia } from "pinia";
import { useParamStore } from "@/core/store";

const renders: Record<string, number> = {};
const Counting = defineComponent({
  props: ["node", "props", "ctx"],
  setup(props) {
    return () => {
      const name = (props.node as Node).name;
      renders[name] = (renders[name] ?? 0) + 1;
      return h("span", String((props.props as { text: unknown }).text));
    };
  },
});
registerElement({ type: "text", component: Counting }, { replace: true });
registerElement({ type: "column", component: ColumnElement }, { replace: true });
registerElement({ type: "row", component: RowElement }, { replace: true });

const common = { visible: true, opacity: 1, at: null };
const text = (name: string, value: unknown): Node => ({
  type: "text",
  name,
  props: { text: value as string, format: "plain", size: null, align: "left", color: null, ...common },
  children: [],
});
const doc = {
  stagekit: 1,
  title: "t",
  mode: "deck",
  size: [1600, 900],
  theme: { base: "light", tokens: {} },
  params: { a: { kind: "slider", label: "a", value: 0, min: 0, max: 100, step: 1 } },
  buffers: {},
  slides: [
    {
      name: "s",
      title: "",
      notes: "",
      transition: "none",
      params: {},
      steps: [],
      root: {
        type: "column",
        name: "root",
        props: { gap: null, weights: null, align: "stretch", ...common },
        children: [
          text("static", "fixed"),
          { type: "row", name: "row", props: { gap: null, weights: null, align: "stretch", ...common }, children: [text("bound", { $param: "a" }), text("other", "x")] },
        ],
      },
    },
  ],
} as unknown as StagekitDocument;

describe("render scope", () => {
  it("re-renders only what reads the param", async () => {
    const store = useParamStore(createPinia());
    store.init(doc.params);
    const context = createSlideContext({ index: 0, doc, store, buffers: new BufferCache(), shot: false, report: () => undefined, initial: () => ({}) });
    const wrapper = mount(SlideView, { props: { context } });
    await nextTick();
    expect(renders).toEqual({ static: 1, bound: 1, other: 1 });
    for (let i = 1; i <= 60; i++) {
      store.set("a", i);
      await nextTick();
    }
    expect(renders).toEqual({ static: 1, bound: 61, other: 1 });
    expect(wrapper.find('[data-sk-name="bound"]').text()).toBe("60");
    // an override tween frame of one element re-renders that element only
    context.instances.get("other")!.setOverride("opacity", 0.5);
    await nextTick();
    expect(renders).toEqual({ static: 1, bound: 61, other: 2 });
    wrapper.unmount();
  });
});
