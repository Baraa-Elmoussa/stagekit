// WP7: the outgoing slide of a transition looks frozen although the param store is global.
import { describe, expect, it } from "vitest";
import { computed } from "vue";
import { paramAnimator } from "@/core/animate";
import { baseStore, freezableStore } from "@/core/freeze";
import { makeStore } from "./helpers";

const params = {
  rise: { kind: "slider", label: "", value: 1, min: 0, max: 2, step: 0.1 },
  t: { kind: "time", label: "", value: 0, frames: 10, fps: 10, loop: false },
} as const;

describe("a slide's freezable view of the param store", () => {
  it("reads the values of the moment it froze, writes through, and catches up on thaw", () => {
    const store = makeStore(params as never);
    const view = freezableStore(store);
    const heard: [string, unknown, unknown][] = [];
    view.subscribe("*", (name, value, previous) => heard.push([name, value, previous]));
    const shown = computed(() => `${view.get("rise")} @ ${view.coordinate("t")}`);
    expect(shown.value).toBe("1 @ 0");
    view.freeze();
    store.set("rise", 2);
    store.set("t", 4);
    expect(view.get("rise")).toBe(1);
    expect(shown.value).toBe("1 @ 0"); // the outgoing slide does not jump
    expect(view.values()).toMatchObject({ rise: 1, t: 0 });
    expect(heard).toEqual([]);
    view.set("rise", 1.5); // writes go to the store
    expect(store.get("rise")).toBe(1.5);
    view.thaw();
    expect(shown.value).toBe("1.5 @ 4");
    expect(heard).toEqual([
      ["rise", 1.5, 1],
      ["t", 4, 0],
    ]);
    store.set("t", 5);
    expect(heard.at(-1)).toEqual(["t", 5, 4]);
  });

  it("holds live values too, and shares the animator of its store", () => {
    const store = makeStore(params as never);
    store.setLive("live-1", "a");
    const view = freezableStore(store);
    view.freeze();
    expect(view.getLive("live-1")).toBe("a");
    store.setLive("live-1", "b");
    expect(view.getLive("live-1")).toBe("a");
    view.thaw();
    expect(view.getLive("live-1")).toBe("b");
    expect(baseStore(view)).toBe(store);
    expect(paramAnimator(view)).toBe(paramAnimator(store));
  });

  it("snapshots every live value at freeze, also those first read after a new value landed", () => {
    const store = makeStore(params as never);
    store.setLive("live-1", "f(1)");
    const view = freezableStore(store);
    const shown = computed(() => view.getLive("live-1"));
    expect(shown.value).toBe("f(1)");
    view.freeze();
    store.set("rise", 2);
    store.setLive("live-1", "f(2)"); // the server answers during the transition
    store.setLive("live-2", "new"); // an id the frozen slide never had
    expect(shown.value).toBe("f(1)");
    expect(view.getLive("live-2")).toBeUndefined();
    view.thaw();
    expect(shown.value).toBe("f(2)");
    expect(view.getLive("live-2")).toBe("new");
  });
});
