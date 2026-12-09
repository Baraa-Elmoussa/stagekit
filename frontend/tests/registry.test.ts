import { afterEach, describe, expect, it } from "vitest";
import { defineComponent, effectScope, h } from "vue";
import type { Node, Param } from "@/contract/types";
import { BufferCache } from "@/core/buffers";
import { clearRegistry, ElementInstance, getElement, registeredTypes, registerElement } from "@/core/registry";
import { makeStore } from "./helpers";

const Dummy = defineComponent({ props: ["node", "props", "ctx"], setup: () => () => h("div") });

const params: Record<string, Param> = { rise: { kind: "slider", label: "rise", value: 1, min: 0, max: 2, step: 0.1 } };

const text: Node = {
  type: "text",
  name: "t1",
  props: { text: { $param: "rise" }, format: "plain", size: null, align: "left", color: null, visible: true, opacity: 1, at: null },
  children: [],
};

describe("registry", () => {
  afterEach(() => clearRegistry());

  it("registers known types once", () => {
    registerElement({ type: "text", component: Dummy });
    expect(getElement("text")?.component).toBe(Dummy);
    expect(registeredTypes()).toEqual(["text"]);
    expect(() => registerElement({ type: "text", component: Dummy })).toThrow(/already registered/);
    registerElement({ type: "text", component: Dummy }, { replace: true });
    expect(() => registerElement({ type: "txt" as "text", component: Dummy })).toThrow(/valid types: text, svg/);
  });

  it("instances resolve props reactively with overrides and raw props", () => {
    registerElement({ type: "text", component: Dummy, raw: ["text"] });
    const store = makeStore(params);
    const scope = effectScope();
    scope.run(() => {
      const raw = new ElementInstance(text, { slide: 0, params: store, buffers: new BufferCache() });
      expect(raw.props.value.text).toEqual({ $param: "rise" });
      clearRegistry();
      const instance = new ElementInstance(text, { slide: 0, params: store, buffers: new BufferCache() });
      expect(instance.props.value.text).toBe(1);
      store.set("rise", 1.5);
      expect(instance.props.value.text).toBe(1.5);
      instance.setOverride("opacity", 0.25);
      expect(instance.props.value.opacity).toBe(0.25);
      instance.clearOverrides();
      expect(instance.props.value.opacity).toBe(1);
    });
    scope.stop();
  });

  it("patches, lifecycle, anchors, box, morph, report", () => {
    const store = makeStore(params);
    const reports: string[] = [];
    const instance = new ElementInstance(text, {
      slide: 2,
      params: store,
      buffers: new BufferCache(),
      report: (level, message, element) => reports.push(`${level}:${element}:${message}`),
    });
    expect(instance.applyPatch({ prop: "opacity", from: 1, to: 0, duration: 1, ease: "inOut", direction: "forward" })).toBe(false);
    instance.onPatch((patch) => patch.prop === "text");
    expect(instance.applyPatch({ prop: "text", from: "a", to: "b", duration: 1, ease: "linear", direction: "forward" })).toBe(true);
    expect(instance.overrides.text).toBe("b");
    const events: string[] = [];
    instance.onSlideEnter(() => events.push("enter"));
    instance.onSlideLeave(() => events.push("leave"));
    instance.enter();
    instance.leave();
    expect(events).toEqual(["enter", "leave"]);
    expect(instance.anchor(null, null, "auto")).toBeNull();
    instance.provideAnchors((part) => (part === "3" ? { x: 10, y: 20 } : null));
    expect(instance.anchor("3", null, "auto")).toEqual({ x: 10, y: 20 });
    expect(instance.box()).toBeNull();
    instance.provideBox(() => [1, 2, 3, 4]);
    expect(instance.box()).toEqual([1, 2, 3, 4]);
    instance.provideMorph({ snapshot: () => 7, morphFrom: () => undefined });
    expect(instance.morph?.snapshot()).toBe(7);
    instance.report("warn", "careful");
    expect(reports).toEqual(["warn:t1:careful"]);
    expect(instance.slide).toBe(2);
  });
});
