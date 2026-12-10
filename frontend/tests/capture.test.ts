// The capture clock (contract section 10): a manual clock behind every time reader, timers fired
// at their own due times, frames at the new time, CSS transitions seeked through the Web
// Animations API, things that keep idle() false; the un-clipping of moving effects.
import { describe, expect, it } from "vitest";
import { anyBusy, busyEnd, clock, installCaptureApi, ManualClock, setBusy, syncAnimations, useManualClock, useRealClock } from "@/core/capture";
import { EffectEngine } from "@/core/effects";
import { Scheduler, scheduler, Tween } from "@/core/tween";
import { FakeStyle } from "./timeline_helpers";

describe("ManualClock", () => {
  it("fires timers at their due times in order, then runs frames once at the new time", () => {
    const manual = new ManualClock(100);
    const log: string[] = [];
    manual.setTimer(() => log.push(`b@${manual.now()}`), 300);
    manual.setTimer(() => {
      log.push(`a@${manual.now()}`);
      manual.setTimer(() => log.push(`c@${manual.now()}`), 50); // set by a timer: due 250
    }, 100);
    manual.requestFrame((now) => {
      log.push(`frame@${now}`);
      manual.requestFrame(() => log.push("next frame"));
    });
    manual.advance(500);
    expect(log).toEqual(["a@200", "c@250", "b@400", "frame@600"]);
    expect(manual.pendingFrames).toBe(1);
    manual.advance(0);
    expect(log.at(-1)).toBe("next frame");
  });

  it("the page clock and the page scheduler follow it once it is in use", () => {
    const manual = useManualClock(new ManualClock(0));
    try {
      expect(clock.manual).toBe(true);
      const values: number[] = [];
      new Tween({ duration: 1, ease: "linear", start: clock.now(), apply: (u) => values.push(u) }, scheduler);
      manual.advance(250);
      manual.advance(250);
      expect(values).toEqual([0.25, 0.5]);
      manual.advance(1000);
      expect(scheduler.size).toBe(0);
    } finally {
      useRealClock();
    }
  });
});

describe("CSS transitions under the capture clock", () => {
  class FakeAnimation {
    currentTime: number | null = 0;
    paused = false;
    finished = false;
    constructor(private readonly end: number) {}
    effect = { getComputedTiming: () => ({ endTime: this.end, iterations: 1 }) };
    pause() {
      this.paused = true;
    }
    finish() {
      this.finished = true;
      this.currentTime = this.end;
    }
    cancel() {}
  }

  it("pauses each animation when first seen and seeks it to the clock time since then", () => {
    const manual = useManualClock(new ManualClock(1000));
    try {
      const first = new FakeAnimation(600);
      const list: FakeAnimation[] = [first];
      const root = { getAnimations: () => list } as unknown as Document;
      syncAnimations(root);
      expect(first.paused).toBe(true);
      expect(first.currentTime).toBe(0);
      manual.set(1250);
      const second = new FakeAnimation(600); // created by a style change at 1250
      list.push(second);
      syncAnimations(root);
      expect(first.currentTime).toBe(250);
      expect(second.currentTime).toBe(0);
      manual.set(1700);
      syncAnimations(root);
      expect(first.finished).toBe(true);
      expect(second.currentTime).toBe(450);
    } finally {
      useRealClock();
    }
  });

  it("does nothing on the real clock", () => {
    const animation = new FakeAnimation(600);
    syncAnimations({ getAnimations: () => [animation] } as unknown as Document);
    expect(animation.paused).toBe(false);
  });
});

describe("busy things and play durations", () => {
  it("a cue playback keeps idle() false until its end; its end counts in play()'s duration", () => {
    const token = {};
    expect(anyBusy()).toBe(false);
    setBusy(token, true, 2500);
    expect(anyBusy()).toBe(true);
    expect(busyEnd()).toBe(2500);
    setBusy(token, false);
    expect(anyBusy()).toBe(false);
    expect(busyEnd()).toBe(-Infinity);
  });
});

describe("moving effects are not clipped by their containers", () => {
  it("fly, zoom and pulse un-clip the ancestors while they run; fade and wipe do not", () => {
    const manual = new ManualClock(0);
    const calls: [string, boolean][] = [];
    const engine = new EffectEngine({
      size: () => [1600, 900],
      measure: () => ({ wrapper: { style: new FakeStyle() } as unknown as HTMLElement, box: [0, 0, 10, 10], wrapperBox: [0, 0, 10, 10] }),
      baseOpacity: () => 1,
      setHidden: () => undefined,
      setFactor: () => undefined,
      moved: () => undefined,
      unclip: (_slide, name, on) => calls.push([name, on]),
    }, new Scheduler({ requestFrame: (cb) => manual.requestFrame(cb), now: () => manual.now() }));
    engine.play(
      [
        { slide: 0, effect: { element: "a", kind: "enter", effect: "fly", side: "left" } },
        { slide: 0, effect: { element: "b", kind: "enter", effect: "fade", side: null } },
        { slide: 0, effect: { element: "c", kind: "enter", effect: "wipe", side: "top" } },
        { slide: 0, effect: { element: "d", kind: "enter", effect: "zoom", side: null } },
      ],
      { duration: 0.5, ease: "linear", direction: "forward", start: 0 },
    );
    expect(calls).toEqual([
      ["a", true],
      ["d", true],
    ]);
    manual.advance(600);
    expect(calls.slice(2)).toEqual([
      ["a", false],
      ["d", false],
    ]);
  });
});

describe("live values under the capture clock", () => {
  /** The capture API over a page with no slides of interest: the hooks record what they are asked. */
  function api(live: () => Promise<boolean>) {
    const manual = new ManualClock(0);
    const calls: string[] = [];
    const captured = installCaptureApi(manual, {
      slides: () => [{ name: "s", last: 1 }],
      position: () => ({ slide: 0, step: 0 }),
      press: () => 0,
      arrive: async () => void calls.push("arrive"),
      settled: async () => undefined,
      idle: () => true,
      playTime: () => [],
      flush: async () => undefined,
      drawn: async () => void calls.push("drawn"),
      live: async () => {
        calls.push("live");
        return live();
      },
    });
    captured.open();
    return { capture: captured.api, calls };
  }

  it("goto and advance resolve only once no live request is pending, and draw after the answer", async () => {
    let answer!: () => void;
    const { capture, calls } = api(() => new Promise<boolean>((resolve) => (answer = () => resolve(true))));
    const asked = async () => {
      for (let i = 0; i < 100 && !calls.includes("live"); i++) await Promise.resolve();
      for (let i = 0; i < 10; i++) await Promise.resolve();
    };
    let done = false;
    const going = capture.goto(1, 1).then(() => (done = true));
    await asked();
    expect(done).toBe(false);
    expect(calls).toEqual(["arrive", "live"]);
    answer();
    await going;
    expect(calls).toEqual(["arrive", "live", "drawn"]);
    calls.length = 0;
    const moving = capture.advance(0.5).then(() => (done = false));
    await asked();
    expect(done).toBe(true);
    expect(calls).toEqual(["live"]);
    answer();
    await moving;
    expect(calls).toEqual(["live", "drawn"]);
  });

  it("no answer in time: they reject with the error of the wait", async () => {
    const { capture } = api(() => Promise.reject(new Error("no answer from the live server after 15 s")));
    await expect(capture.advance(0.1)).rejects.toThrow("no answer from the live server after 15 s");
    await expect(capture.goto(1, 0)).rejects.toThrow("no answer from the live server after 15 s");
  });
});
