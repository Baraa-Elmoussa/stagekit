import { describe, expect, it } from "vitest";
import { effectScope, computed } from "vue";
import type { Param } from "@/contract/types";
import { makeStore } from "./helpers";

const params: Record<string, Param> = {
  rise: { kind: "slider", label: "Rise", value: 1, min: 0.5, max: 2, step: 0.05 },
  t: { kind: "time", label: "t", value: 0, frames: 11, fps: 5, loop: false },
  mode: { kind: "select", label: "mode", value: "a", options: ["a", "b"] },
  on: { kind: "toggle", label: "on", value: false },
};

describe("param store", () => {
  it("get, set with clamping, validation with choices", () => {
    const store = makeStore(params);
    expect(store.names()).toEqual(["rise", "t", "mode", "on"]);
    expect(store.set("rise", 5)).toBe(2);
    expect(store.set("t", 3.5)).toBe(3.5);
    expect(store.set("t", -1)).toBe(0);
    expect(() => store.set("mode", "c")).toThrow(/one of \["a","b"\]/);
    expect(() => store.set("on", 1)).toThrow(/true or false/);
    expect(() => store.get("nope")).toThrow(/unknown param "nope"; params: rise, t, mode, on/);
  });

  it("subscribe, coordinates, reset, values", () => {
    const store = makeStore(params);
    const seen: string[] = [];
    const off = store.subscribe("rise", (name, value, previous) => seen.push(`${name}:${previous}->${value}`));
    const all: string[] = [];
    store.subscribe("*", (name) => all.push(name));
    store.set("rise", 1.5);
    store.set("rise", 1.5);
    store.set("mode", "b");
    off();
    store.set("rise", 1.2);
    expect(seen).toEqual(["rise:1->1.5"]);
    expect(all).toEqual(["rise", "mode", "rise"]);
    expect(store.coordinate("mode")).toBe(1);
    expect(store.coordinate("on", true)).toBe(1);
    store.reset();
    expect(store.values()).toEqual({ rise: 1, t: 0, mode: "a", on: false });
  });

  it("reads are reactive", () => {
    const store = makeStore(params);
    const scope = effectScope();
    scope.run(() => {
      const doubled = computed(() => (store.get("rise") as number) * 2);
      const live = computed(() => store.getLive("c1"));
      expect(doubled.value).toBe(2);
      store.set("rise", 1.5);
      expect(doubled.value).toBe(3);
      expect(live.value).toBeUndefined();
      store.setLive("c1", 42);
      expect(live.value).toBe(42);
    });
    scope.stop();
  });
});
