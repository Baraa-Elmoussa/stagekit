import { describe, expect, it } from "vitest";
import type { Param } from "@/contract/types";
import { ParamAnimator } from "@/core/animate";
import { makeStore } from "./helpers";
import { manualScheduler } from "./wp3_helpers";

const params: Record<string, Param> = {
  rise: { kind: "slider", label: "Rise", value: 1, min: 0, max: 2, step: 0.1 },
  t: { kind: "time", label: "t", value: 0, frames: 11, fps: 10, loop: false },
  spin: { kind: "time", label: "spin", value: 0, frames: 4, fps: 2, loop: true },
  mode: { kind: "select", label: "mode", value: "a", options: ["a", "b"] },
};

function setup() {
  const store = makeStore(params);
  const scheduler = manualScheduler();
  return { store, scheduler, animator: new ParamAnimator(store, scheduler) };
}

describe("param tweens", () => {
  it("tweenTo moves a param through the store and resolves at the end", async () => {
    const { store, scheduler, animator } = setup();
    const seen: number[] = [];
    store.subscribe("rise", (_n, v) => seen.push(v as number));
    let finished = false;
    const done = animator.tweenTo("rise", 2, 1, "linear").then(() => (finished = true));
    scheduler.tick(0);
    scheduler.tick(250);
    expect(store.get("rise")).toBeCloseTo(1.25, 12);
    expect(animator.isTweening("rise")).toBe(true);
    scheduler.tick(1000);
    await done;
    expect(finished).toBe(true);
    expect(store.get("rise")).toBe(2);
    expect(seen.at(-1)).toBe(2);
    expect(animator.isTweening("rise")).toBe(false);
  });

  it("selects switch: forward at the start, backward at the end", () => {
    const { store, scheduler, animator } = setup();
    void animator.tweenTo("mode", "b", 1, "linear");
    expect(store.get("mode")).toBe("b");
    void animator.tweenTo("mode", "a", 1, "linear", "backward");
    scheduler.tick(0);
    scheduler.tick(900);
    expect(store.get("mode")).toBe("b");
    scheduler.tick(1000);
    expect(store.get("mode")).toBe("a");
  });

  it("cancel keeps the current value; a set by hand cancels too; finishAll jumps to the end", () => {
    const { store, scheduler, animator } = setup();
    void animator.tweenTo("rise", 2, 1, "linear");
    scheduler.tick(0);
    scheduler.tick(500);
    animator.cancel("rise");
    scheduler.tick(1000);
    expect(store.get("rise")).toBeCloseTo(1.5, 12);
    void animator.tweenTo("rise", 0, 1, "linear");
    scheduler.tick(1000);
    store.set("rise", 0.7);
    scheduler.tick(1500);
    expect(store.get("rise")).toBe(0.7);
    void animator.tweenTo("rise", 2, 1, "linear");
    animator.finishAll();
    expect(store.get("rise")).toBe(2);
  });
});

describe("time playback", () => {
  it("advances fps frames per second, frame-rate independent, and stops at the end", () => {
    const { store, scheduler, animator } = setup();
    animator.play("t");
    expect(animator.isPlaying("t")).toBe(true);
    scheduler.tick(1000);
    scheduler.tick(1250);
    expect(store.get("t")).toBeCloseTo(2.5, 12);
    scheduler.tick(1300);
    scheduler.tick(1310);
    scheduler.tick(1500);
    expect(store.get("t")).toBeCloseTo(5, 12);
    scheduler.tick(2500);
    expect(store.get("t")).toBe(10);
    expect(animator.isPlaying("t")).toBe(false);
    animator.play("t");
    expect(store.get("t")).toBe(0);
  });

  it("wraps when it loops", () => {
    const { store, scheduler, animator } = setup();
    animator.play("spin");
    scheduler.tick(0);
    scheduler.tick(1500);
    expect(store.get("spin")).toBeCloseTo(3, 12);
    scheduler.tick(2250);
    expect(store.get("spin")).toBeCloseTo(0.5, 12);
    expect(animator.isPlaying("spin")).toBe(true);
  });

  it("pauses when the param is set by hand or by a tween", () => {
    const { store, scheduler, animator } = setup();
    animator.play("t");
    scheduler.tick(0);
    store.set("t", 4);
    expect(animator.isPlaying("t")).toBe(false);
    animator.toggle("t");
    expect(animator.isPlaying("t")).toBe(true);
    void animator.tweenTo("t", 0, 1);
    expect(animator.isPlaying("t")).toBe(false);
    expect(() => animator.play("rise")).toThrow(/only time params play/);
  });
});
