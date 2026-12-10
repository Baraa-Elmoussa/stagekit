// Stop timelines (contract section 5): one timeline per stop with `with` / `after` and delays,
// played back as the exact mirror, effects included; the rule for a click while a stop plays.
import { describe, expect, it } from "vitest";
import { SETTABLE } from "@/contract/spec";
import { hiddenElements, lastStop, slideNodes, slideStops, splitKey, stateAt, stopDuration, stopSchedule, stopStepList, stopSteps } from "@/core/deck";
import { ease } from "@/core/tween";
import { difference, rig, visibleLooks, type Rig } from "./timeline_helpers";

/** Arrive at position p-1 (stop 0: before any step), play stop p forward, sample at the given times (s). */
function forward(r: Rig, p: number, times: number[]): Record<string, unknown>[] {
  const slide = r.doc.slides[r.slide];
  r.engine.arrive(r.slide, p === 0 ? 0 : stopSteps(slide, p - 1));
  const t0 = r.clock.now();
  r.engine.playStop(r.slide, p, "forward", t0);
  return times.map((t) => {
    r.advance(t0 + t * 1000 - r.clock.now());
    return r.sample();
  });
}

/** Arrive at position p, play stop p backward, sample at the given times (s). */
function backward(r: Rig, p: number, times: number[]): Record<string, unknown>[] {
  r.engine.arrive(r.slide, stopSteps(r.doc.slides[r.slide], p));
  const t0 = r.clock.now();
  r.engine.playStop(r.slide, p, "backward", t0);
  return times.map((t) => {
    r.advance(t0 + t * 1000 - r.clock.now());
    return r.sample();
  });
}

function duration(r: Rig, p: number): number {
  return stopDuration(stopSchedule(stopStepList(r.doc.slides[r.slide], p)));
}

/** Times inside [0, T] that avoid the instants where steps start or end. */
function grid(T: number, n = 23): number[] {
  return Array.from({ length: n + 1 }, (_, i) => ((i + 0.37) * T) / (n + 1.37));
}

const MIRROR_CASES: [string, number][] = [
  ["timing", 0],
  ["timing", 1],
  ["timing", 2],
  ["effects", 0],
  ["effects", 1],
];

describe("the mirror property: backward at T - t equals forward at t", () => {
  for (const [fixture, slide] of MIRROR_CASES) {
    it(`${fixture} slide ${slide + 1}, every stop, every key and every effect look`, () => {
      const probe = rig(fixture, slide);
      const stops = slideStops(probe.doc.slides[slide]).length;
      let checked = 0;
      for (let p = 0; p < stops; p++) {
        const T = duration(probe, p);
        if (T === 0) continue;
        const times = grid(T);
        const f = forward(rig(fixture, slide), p, times);
        // the clock only moves forward: sample backward at T - t in increasing order
        const b = backward(
          rig(fixture, slide),
          p,
          [...times].reverse().map((t) => T - t),
        ).reverse();
        times.forEach((t, i) => {
          const d = difference(f[i], b[i]);
          expect(d, `stop ${p} at t = ${t.toFixed(4)} s`).toBeNull();
        });
        checked++;
      }
      expect(checked).toBeGreaterThan(0);
    });
  }

  it("forward and backward end exactly in the states of the positions", () => {
    for (const [fixture, slide] of MIRROR_CASES) {
      const probe = rig(fixture, slide);
      const s = probe.doc.slides[slide];
      for (let p = 0; p <= lastStop(s); p++) {
        const T = duration(probe, p);
        const f = rig(fixture, slide);
        const end = forward(f, p, [T + 0.001])[0];
        const fresh = rig(fixture, slide);
        fresh.engine.arrive(slide, stopSteps(s, p));
        expect(difference(end, fresh.sample()), `${fixture} ${slide} stop ${p} forward`).toBeNull();
        if (p === 0) continue;
        const b = rig(fixture, slide);
        const start = backward(b, p, [T + 0.001])[0];
        const before = rig(fixture, slide);
        before.engine.arrive(slide, stopSteps(s, p - 1));
        expect(difference(start, before.sample()), `${fixture} ${slide} stop ${p} backward`).toBeNull();
      }
    }
  });
});

describe("a stop's timeline", () => {
  it("starts with steps at their delays, `with` after the start and `after` after the end of the step before", () => {
    // timing slide 1, stop 1: c.opacity over [0, 1], t over [0, 1] (with), e.opacity over [1.5, 2] (after, delay 0.5)
    const r = rig("timing");
    const at = (t: number) => forward(rig("timing"), 1, [t])[0];
    expect(at(0.5)["c.opacity"]).toBeCloseTo(1 + (0.5 - 1) * ease("inOut", 0.5), 9);
    expect(at(0.5).t).toBeCloseTo(9 * ease("inOut", 0.5), 9);
    expect(at(1.25)["c.opacity"]).toBe(0.5);
    expect(at(1.25)["e.opacity"]).toBe(1);
    expect(at(1.75)["e.opacity"]).toBeCloseTo(1 + (0.5 - 1) * ease("inOut", 0.5), 9);
    expect(at(2.01)["e.opacity"]).toBe(0.5);
    // stop 0 begins with an `after` step: it starts at its own delay (0), the `with` step 0.25 later
    expect(forward(r, 0, [0.4])[0]["b.opacity"]).toBeCloseTo(1 + (0.5 - 1) * ease("inOut", 0.15 / 0.5), 9);
  });

  it("schedules no frame while waiting for a delayed step, and one timer", () => {
    // timing slide 3, stop 0: y.opacity starts after 0.5 s
    const r = rig("timing", 2);
    r.engine.arrive(2, 0);
    r.engine.playStop(2, 0, "forward");
    expect(r.scheduler.size).toBe(0);
    expect(r.clock.pendingTimers).toBe(1);
    r.advance(600);
    expect(r.scheduler.size).toBeGreaterThan(0);
    r.advance(2000);
    expect(r.scheduler.size).toBe(0);
    expect(r.clock.pendingTimers).toBe(0);
    expect(r.engine.idle()).toBe(true);
  });

  it("a timer that fires late starts the step at its due time (the value is where it would be)", () => {
    const r = rig("timing", 2);
    r.engine.arrive(2, 0);
    const t0 = r.clock.now();
    r.engine.playStop(2, 0, "forward", t0);
    // one jump of the clock past the due time of both steps: each starts at its own time
    r.advance(1400);
    expect(r.sample()["y.opacity"]).toBeCloseTo(0.5 + (0 - 0.5) * ease("inOut", 0.3 / 0.6), 9);
  });

  it("effects: enter fly starts outside the canvas on its side and lands in place; presence follows", () => {
    const r = rig("effects", 0);
    const [sample] = forward(r, 1, [0.4]);
    const look = sample["look:fly-left"] as { transform: string };
    const u = ease("inOut", 0.5);
    // fly-left is element 3 of the slide: B = [550, 260, 120, 60]; it starts at dx = -(bx + bw)
    expect(look.transform).toBe(`translate(${-(550 + 120) * (1 - u)}px, 0px) scale(1)`);
    expect(sample["look:zoom"]).toBe("hidden");
    r.advance(500);
    expect(r.sample()["look:fly-left"]).toEqual({ transform: "none", clip: "none", opacity: 1 });
    expect(r.scheduler.size).toBe(0);
  });

  it("effects: wipe clips the moving edge, zoom scales about the centre of B, pulse and flash", () => {
    const r = rig("effects", 0);
    const [s] = forward(r, 2, [0.25]);
    const u = ease("inOut", 0.5);
    // wipe-left (element 7): B = [1150, 340, 120, 60] (its wrapper's box): visible up to bx + u bw.
    // What it draws beyond its wrapper above, below and on the left (a rotated shape's corners, a
    // descender) is not clipped; on the right, nothing beyond the moving edge is drawn.
    const inset = (s["look:wipe-left"] as { clip: string }).clip;
    const shows = (x: number, y: number) => insetContains(inset, [120, 60], x, y); // wrapper-local px
    expect(shows(10, 30)).toBe(true);
    expect(shows(u * 120 - 1, 30)).toBe(true);
    expect(shows(u * 120 + 1, 30)).toBe(false);
    expect(shows(10, -40)).toBe(true); // above the wrapper
    expect(shows(10, 60 + 40)).toBe(true); // below it
    expect(shows(-30, 30)).toBe(true); // left of it, behind the side it grows from
    expect(shows(u * 120 + 1, -40)).toBe(false); // the cut runs across the whole canvas
    // zoom (element 6): scale u about (60, 30) in wrapper px
    const zoom = s["look:zoom"] as { transform: string; opacity: number };
    expect(zoom.transform).toBe(`translate(${60 * (1 - u)}px, ${30 * (1 - u)}px) scale(${u})`);
    expect(zoom.opacity).toBeCloseTo(u, 12);
    const e = rig("effects", 0);
    const [p] = forward(e, 3, [0.3]);
    const v = ease("inOut", 0.5);
    const scale = 1 + 0.1 * Math.sin(Math.PI * v);
    expect((p["look:fade"] as { transform: string }).transform).toBe(`translate(${60 * (1 - scale)}px, ${30 * (1 - scale)}px) scale(${scale})`);
    expect((p["look:zoom"] as { opacity: number }).opacity).toBeCloseTo((1 + Math.cos(2 * Math.PI * v)) / 2, 12);
  });

  it("presence: forward an enter shows at its start, an exit hides at its end; backward the mirror", () => {
    const r = rig("effects", 1);
    // stop 1: `old` exits by fly right, `again` enters by fade, over [0, 0.8]
    const [a, b] = forward(r, 1, [0.01, 0.79]);
    expect(a["look:again"]).not.toBe("hidden");
    expect(b["look:old"]).not.toBe("hidden");
    r.advance(20);
    expect(r.hidden.has("old")).toBe(true);
    const back = rig("effects", 1);
    const [c, d] = backward(back, 1, [0.01, 0.79]);
    expect(c["look:old"]).not.toBe("hidden"); // the exit played back shows it at its start
    expect(d["look:again"]).not.toBe("hidden");
    back.advance(20);
    expect(back.hidden.has("again")).toBe(true);
  });
});

/** Whether a point (px, local to a box of size `size`) lies inside the region `clip-path: inset(t r b l)` keeps. */
function insetContains(clip: string, size: [number, number], x: number, y: number): boolean {
  if (clip === "none") return true;
  const match = clip.match(/^inset\((-?[\d.e-]+)px (-?[\d.e-]+)px (-?[\d.e-]+)px (-?[\d.e-]+)px\)$/);
  expect(match, clip).not.toBeNull();
  const [t, r, b, l] = match!.slice(1).map(Number);
  return x >= l && x <= size[0] - r && y >= t && y <= size[1] - b;
}

describe("a click while a stop plays", () => {
  /** Every key and look just before and just after the click, at the same clock time. */
  function noJump(r: Rig, click: () => void): void {
    const look = () => visibleLooks(r.sample(), r.names);
    const before = look();
    click();
    expect(difference(look(), before), "at the click").toBeNull();
    r.advance(0);
    expect(difference(look(), before), "first frame after the click").toBeNull();
  }

  it("previous turns the stop around: what has played plays back mirrored, steps not started are dropped", () => {
    const tau = 1.25; // c and t done, e waits for 1.5
    const r = rig("timing");
    r.engine.arrive(0, stopSteps(r.doc.slides[0], 0));
    const t0 = r.clock.now();
    r.engine.click(0, 1, "forward", t0);
    r.advance(tau * 1000);
    noJump(r, () => r.engine.click(0, 1, "backward"));
    const turned = r.clock.now();
    for (const s of [0.1, 0.3, 0.6, 0.9, 1.2]) {
      r.advance(turned + s * 1000 - r.clock.now());
      const reference = forward(rig("timing"), 1, [tau - s])[0];
      expect(difference(r.sample(), reference), `s = ${s}`).toBeNull();
    }
    r.advance(1000);
    const fresh = rig("timing");
    fresh.engine.arrive(0, stopSteps(fresh.doc.slides[0], 0));
    expect(difference(r.sample(), fresh.sample())).toBeNull();
    expect(r.engine.idle()).toBe(true);
  });

  it("previous while steps run plays them back from where they are", () => {
    const tau = 0.4;
    const r = rig("timing");
    r.engine.arrive(0, 2);
    r.engine.click(0, 1, "forward");
    const t0 = r.clock.now();
    r.advance(tau * 1000);
    noJump(r, () => r.engine.click(0, 1, "backward"));
    for (const s of [0.05, 0.2, 0.35]) {
      r.advance(t0 + (tau + s) * 1000 - r.clock.now());
      const reference = forward(rig("timing"), 1, [tau - s])[0];
      expect(difference(r.sample(), reference), `s = ${s}`).toBeNull();
    }
    r.advance(500);
    expect(r.sample()["c.opacity"]).toBe(1);
    expect(r.sample().t).toBe(0);
  });

  it("previous then next resumes the stop where it was (a double turnaround is exact)", () => {
    const r = rig("timing");
    r.engine.arrive(0, 2);
    const t0 = r.clock.now();
    r.engine.click(0, 1, "forward", t0);
    r.advance(600);
    r.engine.click(0, 1, "backward");
    r.advance(200); // back at forward time 0.4
    noJump(r, () => r.engine.click(0, 1, "forward"));
    // forward again from 0.4: at 0.3 s later it is where the stop is at 0.7
    r.advance(300);
    expect(difference(r.sample(), forward(rig("timing"), 1, [0.7])[0])).toBeNull();
    r.advance(3000);
    const fresh = rig("timing");
    fresh.engine.arrive(0, 5);
    expect(difference(r.sample(), fresh.sample())).toBeNull();
  });

  it("next hurries the playing stop: running steps go on, waiting ones start now, the next stop starts now", () => {
    const r = rig("timing");
    r.engine.arrive(0, 2);
    r.engine.click(0, 1, "forward");
    r.advance(500); // c and t halfway, e waits for 1.5
    const c = r.sample()["c.opacity"] as number;
    noJump(r, () => r.engine.click(0, 2, "forward"));
    r.advance(100);
    // c goes on at its own pace; e started at the click
    expect(r.sample()["c.opacity"]).toBeCloseTo(1 + (0.5 - 1) * ease("inOut", 0.6), 9);
    expect(r.sample()["c.opacity"]).toBeLessThan(c);
    expect(r.sample()["e.opacity"]).toBeCloseTo(1 + (0.5 - 1) * ease("inOut", 0.1 / 0.5), 9);
    r.advance(5000);
    const fresh = rig("timing");
    fresh.engine.arrive(0, 7);
    expect(difference(r.sample(), fresh.sample())).toBeNull();
  });

  it("a key taken over by the next stop tweens on from its value on screen", () => {
    // timing slide 1: stop 1 sets c.opacity 1 -> 0.5 over [0, 1]; stop 2 sets it back to 1 after 1.6 s
    const r = rig("timing");
    r.engine.arrive(0, 2);
    r.engine.click(0, 1, "forward");
    r.advance(300);
    r.engine.click(0, 2, "forward");
    r.advance(1250); // c's own step ended at 1.0; stop 2's c step starts at 1.6 - 0.3
    expect(r.sample()["c.opacity"]).toBe(0.5);
    r.advance(400);
    const v = r.sample()["c.opacity"] as number;
    expect(v).toBeGreaterThan(0.5);
    expect(v).toBeLessThan(1);
  });

  it("random clicks at random times never make anything jump and end in the state of the position", () => {
    let seed = 7;
    const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    for (const [fixture, slide] of [
      ["timing", 0],
      ["effects", 0],
      ["effects", 1],
    ] as const) {
      for (let run = 0; run < 12; run++) {
        const r = rig(fixture, slide);
        const s = r.doc.slides[slide];
        const N = lastStop(s);
        let p = 0;
        r.engine.arrive(slide, stopSteps(s, 0));
        for (let i = 0; i < 10; i++) {
          r.advance(random() * 900);
          const next = random() < 0.6;
          if (next && p < N) {
            noJump(r, () => r.engine.click(slide, p + 1, "forward"));
            p++;
          } else if (!next && p > 0) {
            noJump(r, () => r.engine.click(slide, p, "backward"));
            p--;
          }
        }
        r.advance(10000);
        const fresh = rig(fixture, slide);
        fresh.engine.arrive(slide, stopSteps(s, p));
        expect(difference(r.sample(), fresh.sample()), `${fixture} ${slide} run ${run} at position ${p}`).toBeNull();
        expect([...r.hidden].sort()).toEqual([...hiddenElements(s, stopSteps(s, p))].sort());
        expect(r.engine.idle()).toBe(true);
      }
    }
  });

  it("stress: 14 random clicks, 80 runs on each slide of timing, effects and steps", () => {
    let seed = 12345;
    const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    const cases = [["timing", 0], ["timing", 1], ["timing", 2], ["effects", 0], ["effects", 1], ["steps", 0]] as const;
    for (const [fixture, slide] of cases) {
      for (let run = 0; run < 80; run++) {
        const r = rig(fixture, slide);
        const s = r.doc.slides[slide];
        // keys that change at once by definition: zero-duration steps and switches
        const nodes = slideNodes(s);
        const instant = new Set<string>();
        for (const step of s.steps) {
          for (const key of Object.keys(step.set)) {
            const split = splitKey(key);
            const param = r.doc.params[key];
            const kind = split ? SETTABLE[nodes.get(split[0])!.type][split[1]] : param.kind === "slider" || param.kind === "time" ? "number" : "switch";
            if (step.duration === 0 || kind === "switch") instant.add(key);
          }
        }
        const look = () => {
          const out = visibleLooks(r.sample(), r.names);
          for (const key of instant) delete out[key];
          return out;
        };
        const N = lastStop(s);
        let p = Math.floor(random() * (N + 1));
        r.engine.arrive(slide, stopSteps(s, p));
        const spread = random() < 0.5 ? 200 : 1200;
        for (let i = 0; i < 14; i++) {
          r.advance(random() * spread);
          const next = random() < 0.55;
          const before = look();
          if (next && p < N) r.engine.click(slide, ++p, "forward");
          else if (!next && p > 0) r.engine.click(slide, p--, "backward");
          expect(difference(look(), before), `${fixture} ${slide} run ${run} click ${i}`).toBeNull();
        }
        r.advance(20000);
        const fresh = rig(fixture, slide);
        fresh.engine.arrive(slide, stopSteps(s, p));
        expect(difference(r.sample(), fresh.sample()), `${fixture} ${slide} run ${run} end`).toBeNull();
        expect([...r.hidden].sort()).toEqual([...hiddenElements(s, stopSteps(s, p))].sort());
        expect(r.engine.idle()).toBe(true);
      }
    }
  });

  it("an effect turned around retraces its path and ends hidden again", () => {
    const r = rig("effects", 0);
    r.engine.arrive(0, 1);
    r.engine.click(0, 1, "forward");
    const t0 = r.clock.now();
    r.advance(300);
    r.engine.click(0, 1, "backward");
    r.advance(t0 + 450 - r.clock.now()); // forward time 0.15
    const reference = forward(rig("effects", 0), 1, [0.15])[0];
    expect(difference(r.sample()["look:fly-top"], reference["look:fly-top"])).toBeNull();
    r.advance(200);
    expect(r.hidden.has("fly-top")).toBe(true);
    expect(stateAt(r.doc, 0, 1).size).toBe(0);
  });
});
