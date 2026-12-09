import { describe, expect, it } from "vitest";
import { ease, easeBackward, Scheduler, switchValue, Tween, tweenValue, type FrameTask } from "@/core/tween";
import { manualScheduler } from "./wp3_helpers";

describe("easing (contract section 5)", () => {
  const cases: [Parameters<typeof ease>[0], number, number][] = [
    ["linear", 0.25, 0.25],
    ["in", 0.5, 0.125],
    ["in", 0.25, 0.015625],
    ["out", 0.5, 0.875],
    ["out", 0.25, 1 - 0.75 ** 3],
    ["inOut", 0.25, 4 * 0.25 ** 3],
    ["inOut", 0.5, 0.5],
    ["inOut", 0.75, 1 - (-2 * 0.75 + 2) ** 3 / 2],
  ];
  it.each(cases)("%s(%f) = %f", (name, u, expected) => {
    expect(ease(name, u)).toBeCloseTo(expected, 12);
  });
  it("is 0 and 1 at the ends and clamps outside", () => {
    for (const name of ["linear", "in", "out", "inOut"] as const) {
      expect(ease(name, 0)).toBe(0);
      expect(ease(name, 1)).toBe(1);
      expect(ease(name, -1)).toBe(0);
      expect(ease(name, 2)).toBe(1);
    }
  });
  it("plays backward as the mirrored curve: the value at t is the forward value at D - t", () => {
    for (const name of ["linear", "in", "out", "inOut"] as const) {
      for (const u of [0, 0.1, 0.3, 0.5, 0.8, 1]) {
        // forward a -> b at s = 1 - u, against backward b -> a at u
        const a = 2;
        const b = 10;
        const forward = a + (b - a) * ease(name, 1 - u);
        const backward = b + (a - b) * easeBackward(name, u);
        expect(backward).toBeCloseTo(forward, 12);
      }
    }
  });
});

describe("tween kinds", () => {
  it("number: linear, null switches", () => {
    expect(tweenValue("number", 0, 10, 0.25)).toBe(2.5);
    expect(tweenValue("number", null, 10, 0.25, "forward")).toBe(10);
    expect(tweenValue("number", 10, null, 0.25, "backward")).toBe(10);
    expect(tweenValue("number", 10, null, 1, "backward")).toBe(null);
  });

  it("numbers: element-wise for equal lengths, else switch", () => {
    expect(tweenValue("numbers", [0, 10, 20, 30], [10, 10, 40, 30], 0.5)).toEqual([5, 10, 30, 30]);
    expect(tweenValue("numbers", [1, 2], [1, 2, 3], 0.5)).toEqual([1, 2, 3]);
    expect(tweenValue("numbers", [1, 2], [1, 2, 3], 0.5, "backward")).toEqual([1, 2]);
    expect(tweenValue("numbers", null, [1, 2], 0.5, "forward")).toEqual([1, 2]);
  });

  it("color: per channel in sRGB, alpha too, null is the theme colour", () => {
    expect(tweenValue("color", "#000000", "#ffffff", 0.5)).toBe("#808080");
    expect(tweenValue("color", "#ff000000", "#ff0000ff", 0.5)).toBe("#ff000080");
    expect(tweenValue("color", null, "#ffffff", 0.5, "forward", { color: "#000000" })).toBe("#808080");
    expect(tweenValue("color", "#ffffff", null, 0.5, "forward", { color: "#000000" })).toBe("#808080");
    expect(tweenValue("color", "#ffffff", null, 1, "forward", { color: "#000000" })).toBe(null);
    expect(tweenValue("color", null, "#ffffff", 0.5, "forward")).toBe("#ffffff");
  });

  it("colors: each key as a colour; a missing key stands for its default", () => {
    const fg = "#111111";
    const value = tweenValue("colors", { w: "#0072b2" }, { w: "#0072b2", f: "#d55e00" }, 0.5, "forward", { keyColor: () => fg }) as Record<string, string>;
    expect(value.w).toBe("#0072b2");
    expect(value.f).toBe(tweenValue("color", fg, "#d55e00", 0.5));
    const back = tweenValue("colors", { a: "#000000" }, {}, 0.5, "backward", { keyColor: () => "#ffffff" });
    expect(back).toEqual({ a: "#808080" });
    expect(tweenValue("colors", { a: "#000000" }, {}, 1, "backward", { keyColor: () => "#ffffff" })).toEqual({});
  });

  it("camera: target linear, zoom geometric, azimuth on the shorter arc, elevation linear", () => {
    const a = { target: [0, 0, 0], zoom: 1, azimuth: 170, elevation: 0 };
    const b = { target: [2, 4, 6], zoom: 4, azimuth: -170, elevation: 90 };
    const mid = tweenValue("camera", a, b, 0.5) as typeof a;
    expect(mid.target).toEqual([1, 2, 3]);
    expect(mid.zoom).toBeCloseTo(2, 12);
    expect(Math.abs(mid.azimuth)).toBeCloseTo(180, 12);
    expect(mid.elevation).toBe(45);
    const quarter = tweenValue("camera", { ...a, azimuth: -45 }, { ...b, azimuth: 45 }, 0.25) as typeof a;
    expect(quarter.azimuth).toBeCloseTo(-22.5, 12);
    expect(quarter.zoom).toBeCloseTo(4 ** 0.25, 12);
  });

  it("camera: a null target stands for the scene centre, else it switches", () => {
    const a = { target: null, zoom: 1, azimuth: 0, elevation: 0 };
    const b = { target: [2, 2, 2], zoom: 1, azimuth: 0, elevation: 0 };
    expect((tweenValue("camera", a, b, 0.5, "forward", { target: [0, 0, 0] }) as typeof b).target).toEqual([1, 1, 1]);
    expect((tweenValue("camera", a, b, 0.5, "forward") as typeof b).target).toEqual([2, 2, 2]);
    expect((tweenValue("camera", b, a, 0.5, "backward") as typeof b).target).toEqual([2, 2, 2]);
  });

  it("styles: colour as colour, opacity as number, visible switches, missing keys stand for the object", () => {
    const own = (name: string, field: "color" | "opacity") => (field === "color" ? "#ffffff" : 1);
    const from = { a: { color: "#000000", opacity: 0 } };
    const to = { a: { color: "#ffffff", opacity: 1, visible: false }, b: { opacity: 0 } };
    const mid = tweenValue("styles", from, to, 0.5, "forward", { style: own }) as Record<string, Record<string, unknown>>;
    expect(mid.a).toEqual({ color: "#808080", opacity: 0.5, visible: false });
    expect(mid.b).toEqual({ opacity: 0.5 });
    const back = tweenValue("styles", to, from, 0.5, "backward", { style: own }) as Record<string, Record<string, unknown>>;
    expect(back.a.visible).toBe(false);
    expect(back.b).toEqual({ opacity: 0.5 });
    expect(tweenValue("styles", to, from, 1, "backward", { style: own })).toBe(from);
  });

  it("switch: forward at the start, backward at the end", () => {
    expect(tweenValue("switch", "a", "b", 0, "forward")).toBe("b");
    expect(tweenValue("switch", "a", "b", 0.99, "backward")).toBe("a");
    expect(tweenValue("switch", "a", "b", 1, "backward")).toBe("b");
    expect(switchValue("a", "b", 0.5, "set")).toBe("b");
  });

  it("returns the target itself at the end and on arrival", () => {
    const target = [1, 2, 3];
    expect(tweenValue("numbers", [0, 0, 0], target, 1)).toBe(target);
    expect(tweenValue("numbers", [0, 0, 0], target, 0.3, "set")).toBe(target);
  });
});

describe("scheduler", () => {
  it("runs tasks once per frame until they stop, without timers", () => {
    let requests = 0;
    const scheduler = new Scheduler({ requestFrame: () => requests++, now: () => 0 });
    const seen: number[] = [];
    const task: FrameTask = { frame: (now) => (seen.push(now), now < 32) };
    scheduler.add(task);
    scheduler.add(task);
    expect(requests).toBe(1);
    scheduler.tick(16);
    scheduler.tick(32);
    scheduler.tick(48);
    expect(seen).toEqual([16, 32]);
    expect(scheduler.size).toBe(0);
  });

  it("adds during a frame run from the next frame; removed tasks stop", () => {
    const scheduler = manualScheduler();
    const seen: string[] = [];
    const late: FrameTask = { frame: () => void seen.push("late") };
    const first: FrameTask = {
      frame: () => {
        seen.push("first");
        scheduler.add(late);
      },
    };
    scheduler.add(first);
    scheduler.tick(1);
    expect(seen).toEqual(["first"]);
    scheduler.remove(first);
    scheduler.tick(2);
    expect(seen).toEqual(["first", "late"]);
    scheduler.remove(late);
    scheduler.add(late);
    scheduler.tick(3);
    expect(seen).toEqual(["first", "late", "late"]);
  });

  it("tweens by elapsed time: the same value at the same time whatever the frame rate", () => {
    const values = (frames: number[]) => {
      const scheduler = manualScheduler();
      const out: number[] = [];
      new Tween({ duration: 1, ease: "inOut", apply: (u) => out.push(u) }, scheduler);
      for (const t of frames) scheduler.tick(t);
      return out;
    };
    const fast = values([100, 116, 133, 350, 600, 1100, 1200]);
    const slow = values([100, 350, 600, 1100, 1200]);
    expect(fast[3]).toBeCloseTo(slow[1], 12);
    expect(fast[4]).toBeCloseTo(slow[2], 12);
    expect(fast.at(-1)).toBe(1);
    expect(slow).toHaveLength(4);
  });

  it("finish jumps to the end, cancel keeps the current value", () => {
    const scheduler = manualScheduler();
    const out: [number, boolean][] = [];
    let done = 0;
    const tween = new Tween({ duration: 1, ease: "linear", apply: (u, last) => out.push([u, last]), onDone: () => done++ }, scheduler);
    scheduler.tick(0);
    scheduler.tick(500);
    tween.finish();
    tween.finish();
    expect(out).toEqual([
      [0, false],
      [0.5, false],
      [1, true],
    ]);
    expect(done).toBe(1);
    const other = new Tween({ duration: 1, ease: "linear", apply: (u) => out.push([u, false]) }, scheduler);
    scheduler.tick(1000);
    other.cancel();
    scheduler.tick(1500);
    expect(out).toHaveLength(4);
  });
});
