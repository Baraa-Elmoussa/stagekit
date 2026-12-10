// @vitest-environment jsdom
// The deck on the capture clock (contract sections 5 and 10): positions count stops, stop 0 plays
// after the transition on forward entry only, `advance` and `loop` with their cancellations, and
// window.__stagekit_capture (goto, play, advance, idle, position, now).
import { afterEach, describe, expect, it } from "vitest";
import { nextTick } from "vue";
import { mount, type VueWrapper } from "@vue/test-utils";
import { createPinia } from "pinia";
import type { StagekitDocument } from "@/contract/types";
import { paramAnimator } from "@/core/animate";
import { BufferCache } from "@/core/buffers";
import { installCaptureApi, ManualClock, useManualClock, type CaptureApi } from "@/core/capture";
import { lastStop, stateAt, stopSteps } from "@/core/deck";
import { PROP_DEFAULTS } from "@/contract/spec";
import { Stage, type StageApi } from "@/core/stage";
import { useParamStore } from "@/core/store";
import "@/elements";
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// tests/helpers.ts reads fixture paths from import.meta.url, which is not a file URL under jsdom
function loadFixture(name: string): StagekitDocument {
  return JSON.parse(readFileSync(resolve(__dirname, `../../tests/fixtures/${name}.json`), "utf8")) as StagekitDocument;
}

// one capture clock for the file, switched to once (as the boot does): times below are relative to api.now()
const manual = useManualClock(new ManualClock(0));
let wrapper: VueWrapper | null = null;
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  history.replaceState(null, "", "#");
});

async function boot(doc: StagekitDocument, hash = "#/1/0"): Promise<{ api: CaptureApi; stage: StageApi; doc: StagekitDocument; store: ReturnType<typeof useParamStore> }> {
  history.replaceState(null, "", hash);
  const store = useParamStore(createPinia());
  store.init(doc.params);
  let stage: StageApi | null = null;
  const captured = installCaptureApi(manual, {
    slides: () => doc.slides.map((s) => ({ name: s.name, last: lastStop(s) })),
    position: () => stage?.position() ?? null,
    press: (delta) => stage!.press(delta),
    arrive: (slide, step) => stage!.arrive(slide, step),
    settled: () => stage!.settled(),
    idle: () => stage!.idle(),
    playTime: () => stage!.playTime(),
    flush: () => nextTick(),
    drawn: () => nextTick(),
  });
  wrapper = mount(Stage, {
    props: { doc, store, buffers: new BufferCache(), capture: true, report: () => undefined, api: (a: StageApi) => (stage = a) },
    attachTo: document.body,
  });
  for (let i = 0; i < 10 && !wrapper.emitted("drawn"); i++) await nextTick();
  captured.open();
  await captured.api.ready;
  return { api: captured.api, stage: stage!, doc, store };
}

function hidden(stage: StageApi, slide: number): string[] {
  return [...(stage.contexts().get(slide)?.hidden ?? [])].sort();
}

function prop(stage: StageApi, slide: number, element: string, name: string): unknown {
  return stage.contexts().get(slide)!.instances.get(element)!.props.value[name];
}

describe("positions count stops", () => {
  it("the hash names a position; arriving sets the state after its stops", async () => {
    const { stage, api } = await boot(loadFixture("timing"), "#/1/1");
    expect(api.position()).toEqual({ slide: 1, stop: 1 });
    const state = stateAt(loadFixture("timing"), 0, stopSteps(loadFixture("timing").slides[0], 1));
    expect(prop(stage, 0, "c", "opacity")).toBe(state.get("c.opacity"));
    expect(prop(stage, 0, "e", "opacity")).toBe(0.5);
    expect(api.idle()).toBe(true);
    expect(location.hash).toBe("#/1/1");
  });
});

describe("stop 0 and advance (advance_loop.json, loop: true)", () => {
  it("waits `advance` after arriving at N, enters the next slide forward, plays stop 0 after the transition", async () => {
    const { api, stage } = await boot(loadFixture("advance_loop"));
    const t0 = api.now();
    // arrived at slide 1, position 0 = N: nothing plays, sub is shown, the wait runs
    expect(hidden(stage, 0)).toEqual([]);
    expect(api.idle()).toBe(false);
    await api.advance(1.99);
    expect(api.position()).toEqual({ slide: 1, stop: 0 });
    await api.advance(0.01);
    // slide 2 entered forward at 2.0: its stop 0 is empty; the fade runs 0.4 s
    expect(api.position()).toEqual({ slide: 2, stop: 0 });
    expect(api.idle()).toBe(false);
    await api.advance(0.4);
    expect(api.idle()).toBe(true); // N = 1 is not reached: no wait
    expect(api.play("next")).toBeCloseTo(0.6, 9);
    await api.advance(0.6);
    expect(api.position()).toEqual({ slide: 2, stop: 1 });
    await api.advance(0.49);
    expect(api.position()).toEqual({ slide: 2, stop: 1 });
    await api.advance(0.01);
    expect(api.position()).toEqual({ slide: 3, stop: 0 });
    // slide 3: transition `slide` 0.4 s, then 3 s, then the loop wraps to slide 1 (entered forward)
    await api.advance(3.39);
    expect(api.position()).toEqual({ slide: 3, stop: 0 });
    await api.advance(0.01);
    expect(api.position()).toEqual({ slide: 1, stop: 0 });
    // entered forward: state(0) at once (sub hidden), stop 0 starts when the fade ends (0.4 s), sub after 0.5 s more
    expect(hidden(stage, 0)).toEqual(["sub"]);
    await api.advance(0.4 + 0.5 - 0.01);
    expect(hidden(stage, 0)).toEqual(["sub"]);
    await api.advance(0.02);
    expect(hidden(stage, 0)).toEqual([]);
    expect(api.now() - t0).toBeCloseTo(7.81, 9);
  });

  it("any navigation cancels the wait; previous at the start wraps to the last slide's last position", async () => {
    const { api } = await boot(loadFixture("advance_loop"));
    await api.advance(1.0);
    expect(api.play("previous")).toBe(0.4); // the wrap uses slides[0].transition (fade), nothing plays
    await api.advance(0.4);
    expect(api.position()).toEqual({ slide: 3, stop: 0 });
    await api.advance(2.99); // slide 3 waits 3 s from its arrival, not slide 1's 2 s
    expect(api.position()).toEqual({ slide: 3, stop: 0 });
    await api.advance(0.01);
    expect(api.position()).toEqual({ slide: 1, stop: 0 });
  });

  it("without loop, `advance` on the last slide and next at the end do nothing", async () => {
    const doc = loadFixture("advance_loop");
    delete doc.loop;
    const { api } = await boot(doc, "#/3/0");
    expect(api.idle()).toBe(true);
    expect(api.play("next")).toBe(0);
    await api.advance(10);
    expect(api.position()).toEqual({ slide: 3, stop: 0 });
  });

  it("arriving (goto) plays nothing, stop 0 included, and finishes what plays", async () => {
    const { api, stage } = await boot(loadFixture("advance_loop"), "#/3/0");
    const t0 = api.now();
    await api.goto(1, 0);
    expect(hidden(stage, 0)).toEqual([]);
    expect(api.position()).toEqual({ slide: 1, stop: 0 });
    expect(api.now()).toBe(t0); // the clock does not move
    await expect(api.goto(4, 0)).rejects.toThrow(/1\.\.3/);
    await expect(api.goto(2, 2)).rejects.toThrow(/0\.\.1/);
    await expect(api.goto("nope", 0)).rejects.toThrow(/slide-1/);
    await api.goto("slide-2", 1);
    expect(api.position()).toEqual({ slide: 2, stop: 1 });
  });
});

describe("the capture clock", () => {
  it("play returns what a key starts: a stop's T, a transition plus stop 0, 0 at the end", async () => {
    const { api } = await boot(loadFixture("timing"));
    expect(api.play("next")).toBeCloseTo(2.0, 9); // stop 1 of slide 1
    await api.advance(0.5);
    // a click while stop 1 plays: it hurries (e starts now: 0.5 s), stop 2 starts now (2.0 s)
    expect(api.play("next")).toBeCloseTo(2.0, 9);
    await api.advance(2.0);
    expect(api.idle()).toBe(true);
    expect(api.play("next")).toBeCloseTo(0.4, 9); // slide 2: fade, empty stop 0
    await api.advance(0.4);
    expect(api.position()).toEqual({ slide: 2, stop: 0 });
    await api.goto(2, 2);
    expect(api.play("next")).toBeCloseTo(0.4 + 1.7, 9); // slide 3: fade, then stop 0 (1.7 s)
    await api.advance(0.4 + 1.7);
    expect(api.idle()).toBe(true);
    expect(api.play("next")).toBe(0);
  });

  it("previous while a stop plays turns it around: the duration is the time played so far", async () => {
    const { api, stage } = await boot(loadFixture("timing"));
    api.play("next");
    await api.advance(0.7);
    const c = prop(stage, 0, "c", "opacity") as number;
    expect(api.play("previous")).toBeCloseTo(0.7, 9);
    await api.advance(0);
    expect(prop(stage, 0, "c", "opacity")).toBeCloseTo(c, 12);
    await api.advance(0.7);
    expect(prop(stage, 0, "c", "opacity")).toBe(1);
    expect(api.position()).toEqual({ slide: 1, stop: 0 });
    expect(api.idle()).toBe(true);
  });

  it("timers due during one advance fire at their own times, in order", async () => {
    const { api, stage } = await boot(loadFixture("timing"));
    api.play("next");
    // e (after c, +0.5 s) starts at 1.5; one advance to 1.75 shows it halfway
    await api.advance(1.75);
    const e = prop(stage, 0, "e", "opacity") as number;
    expect(e).toBeCloseTo(0.75, 9);
  });

  it("advance refuses a negative time; idle is false while a Time param plays without loop", async () => {
    const { api, store } = await boot(loadFixture("timing"));
    await expect(api.advance(-1)).rejects.toThrow(/>= 0/);
    expect(() => api.play("up" as "next")).toThrow(/next/);
    expect(api.idle()).toBe(true);
    const animator = paramAnimator(store);
    animator.play("t"); // 10 frames at 10 fps, no loop: 0.9 s
    expect(api.idle()).toBe(false);
    await api.advance(0.45);
    expect(store.get("t")).toBeCloseTo(4.5, 9);
    await api.advance(0.45);
    expect(api.idle()).toBe(true);
  });
});

describe("playTime (the video export's --seconds)", () => {
  const node = (type: string, name: string, props: Record<string, unknown> = {}) => ({
    type,
    name,
    props: { ...(PROP_DEFAULTS as Record<string, Record<string, unknown>>)[type], ...props },
    children: [],
  });
  const time = (frames: number, loop = false) => ({ kind: "time", label: "", value: 0, frames, fps: 10, loop });
  function deck(): StagekitDocument {
    const slide = (name: string, children: unknown[]) => ({
      name,
      title: "",
      notes: "",
      transition: "none",
      params: {},
      steps: [],
      root: { ...node("column", `${name}-root`), children },
    });
    const track = (param: string) => ({ $track: { param, at: [0, 9], values: ["first", "last"], interp: "step" } });
    return {
      ...loadFixture("timing"),
      params: { a: time(10), b: time(10, true), c: time(10), unused: time(10) },
      slides: [
        // a Controls lists a; a text reads c through a track
        slide("one", [node("controls", "ctl", { params: ["a"] }), node("text", "t1", { text: track("c") })]),
        // no Controls: a text reads b
        slide("two", [node("text", "t2", { text: track("b") })]),
      ],
    } as unknown as StagekitDocument;
  }

  it("starts the Time params the current slide lists or reads that do not play yet, and returns their names", async () => {
    const { api, store } = await boot(deck());
    expect(api.playTime()).toEqual(["a", "c"]);
    expect(api.idle()).toBe(false);
    await api.advance(0.5);
    expect(store.get("a")).toBeCloseTo(5, 9);
    expect(store.get("c")).toBeCloseTo(5, 9);
    expect(store.get("b")).toBe(0);
    expect(api.playTime()).toEqual([]); // already playing
    await api.advance(0.4);
    expect(api.idle()).toBe(true); // no loop: they stop at their last frame
    // at the last frame without loop, they play again from 0 (as the play button does)
    expect(api.playTime()).toEqual(["a", "c"]);
    await api.goto(2, 0);
    expect(api.playTime()).toEqual(["b"]);
    await api.advance(1.5);
    expect(store.get("b")).toBeCloseTo(5, 9); // b loops over 10 frames
    expect(store.get("unused")).toBe(0);
  });
});
