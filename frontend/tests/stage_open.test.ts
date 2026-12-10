// @vitest-environment jsdom
// WP17: `advance` decided by time (one advance(1.5) = advance(0.6) + advance(0.9); advance 0 does not
// loop), waiting for a video's cue playback, paused by a blank screen and the overview; a page
// opened at the very start plays stop 0; the capture `goto` can enter a slide forward; a page that
// opens at a position carries the params of the earlier slides (contract sections 5 and 10).
import { afterEach, describe, expect, it } from "vitest";
import { nextTick } from "vue";
import { mount, type VueWrapper } from "@vue/test-utils";
import { createPinia } from "pinia";
import type { StagekitDocument } from "@/contract/types";
import { PROP_DEFAULTS } from "@/contract/spec";
import { BufferCache } from "@/core/buffers";
import { busyEnd, installCaptureApi, ManualClock, setBusy, useManualClock, type CaptureApi } from "@/core/capture";
import { carriedParams, lastStop } from "@/core/deck";
import { PrintView } from "@/core/print";
import { Stage, type StageApi } from "@/core/stage";
import { useParamStore } from "@/core/store";
import "@/elements";

const manual = useManualClock(new ManualClock(0));
let wrapper: VueWrapper | null = null;
function release(): void {
  wrapper?.unmount();
  wrapper = null;
}
afterEach(() => {
  release();
  history.replaceState(null, "", "#");
});

const node = (type: string, name: string, props: Record<string, unknown> = {}, children: unknown[] = []) => ({
  type,
  name,
  props: { ...(PROP_DEFAULTS as Record<string, Record<string, unknown>>)[type], ...props },
  children,
});

interface SlideSpec {
  name: string;
  children: unknown[];
  steps?: unknown[];
  advance?: number;
  transition?: string;
  params?: Record<string, unknown>;
}

function deck(slides: SlideSpec[], params: Record<string, unknown> = {}, loop = false): StagekitDocument {
  return {
    stagekit: 1,
    title: "t",
    mode: "deck",
    size: [1600, 900],
    theme: JSON.parse(JSON.stringify(theme)),
    params,
    buffers: {},
    loop,
    slides: slides.map((s) => ({
      name: s.name,
      title: "",
      notes: "",
      transition: s.transition ?? "none",
      params: s.params ?? {},
      steps: s.steps ?? [],
      ...(s.advance === undefined ? {} : { advance: s.advance }),
      root: node("column", `${s.name}-root`, {}, s.children),
    })),
  } as unknown as StagekitDocument;
}

// the theme of a fixture: every token
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
const theme = (JSON.parse(readFileSync(resolve(__dirname, "../../tests/fixtures/timing.json"), "utf8")) as StagekitDocument).theme;

const step = (set: Record<string, unknown>, duration: number, extra: Record<string, unknown> = {}) => ({ set, duration, ease: "linear", ...extra });

/** A stage on the capture clock (capture: true) or in normal mode on the same manual clock (capture: false). */
async function boot(doc: StagekitDocument, hash = "#/1/0", capture = true): Promise<{ api: CaptureApi; stage: StageApi; store: ReturnType<typeof useParamStore> }> {
  history.replaceState(null, "", hash);
  const store = useParamStore(createPinia());
  store.init(doc.params);
  let stage: StageApi | null = null;
  const captured = installCaptureApi(manual, {
    slides: () => doc.slides.map((s) => ({ name: s.name, last: lastStop(s) })),
    position: () => stage?.position() ?? null,
    press: (delta) => stage!.press(delta),
    arrive: (slide, step, enter) => stage!.arrive(slide, step, enter),
    settled: () => stage!.settled(),
    idle: () => stage!.idle(),
    playTime: () => stage!.playTime(),
    wraps: () => stage!.wraps(),
    flush: () => nextTick(),
    drawn: () => nextTick(),
  });
  wrapper = mount(Stage, {
    props: { doc, store, buffers: new BufferCache(), capture, report: () => undefined, api: (a: StageApi) => (stage = a) },
    attachTo: document.body,
  });
  for (let i = 0; i < 10 && !wrapper.emitted("drawn"); i++) await nextTick();
  captured.open();
  await captured.api.ready;
  return { api: captured.api, stage: stage!, store };
}

function prop(stage: StageApi, slide: number, element: string, name: string): unknown {
  return stage.contexts().get(slide)!.instances.get(element)!.props.value[name];
}

function hidden(stage: StageApi, slide: number): string[] {
  return [...(stage.contexts().get(slide)?.hidden ?? [])].sort();
}

/** The opacity factor an effect gives an element now (1: none). */
function factor(stage: StageApi, slide: number, name: string): number {
  return stage.contexts().get(slide)?.effectOpacity.get(name) ?? 1;
}

// jsdom's media elements do not seek: a seek answers at once, as a loaded video does
Object.defineProperty(HTMLMediaElement.prototype, "currentTime", {
  configurable: true,
  get(this: HTMLMediaElement & { _t?: number }) {
    return this._t ?? 0;
  },
  set(this: HTMLMediaElement & { _t?: number }, value: number) {
    this._t = value;
    queueMicrotask(() => this.dispatchEvent(new Event("seeked")));
  },
});
HTMLMediaElement.prototype.pause = function () {};

/** Slide 1: one click step of 0.6 s and `advance`; slide 2: no transition. */
function span(advance: number): StagekitDocument {
  return deck([
    { name: "one", advance, children: [node("text", "t", { text: "t" })], steps: [step({ "t.opacity": 0.2 }, 0.6)] },
    { name: "two", children: [node("text", "u", { text: "u" })] },
  ]);
}

describe("advance is decided by time, not by frames", () => {
  it("one advance(1.5) and advance(0.6) + advance(0.9) reach the next slide at the same time", async () => {
    const { api } = await boot(span(0.5));
    api.play("next");
    const t0 = api.now();
    await api.advance(1.5); // the stop ends at 0.6, the wait at 1.1
    expect(api.position()).toEqual({ slide: 2, stop: 0 });
    await api.goto(1, 0);
    api.play("next");
    await api.advance(0.6);
    expect(api.position()).toEqual({ slide: 1, stop: 1 });
    await api.advance(0.49);
    expect(api.position()).toEqual({ slide: 1, stop: 1 });
    await api.advance(0.01);
    expect(api.position()).toEqual({ slide: 2, stop: 0 });
    expect(api.now() - t0).toBeCloseTo(1.5 + 1.1, 9);
  });

  it("advance 0 goes next when the stop ends, frame by frame as in one step, without looping", async () => {
    for (const frames of [true, false]) {
      const { api } = await boot(span(0));
      api.play("next");
      if (frames) {
        for (let i = 0; i < 40 && api.position().slide === 1; i++) await api.advance(1 / 30);
      } else await api.advance(1.5);
      expect(api.position()).toEqual({ slide: 2, stop: 0 });
      release();
    }
  });

  it("the wait counts from the end of a video's cue playback (what play() counts)", async () => {
    const doc = deck([
      {
        name: "video",
        advance: 0.3,
        children: [node("video", "v", { src: "data:video/webm;base64,", cues: [0, 3.5] })],
        steps: [step({ "v.cue": 1 }, 0.2)],
      },
      { name: "next", children: [node("text", "n", { text: "n" })] },
    ]);
    const { api } = await boot(doc);
    expect(api.play("next")).toBeCloseTo(3.5, 9);
    await api.advance(3.79);
    expect(api.position()).toEqual({ slide: 1, stop: 1 });
    await api.advance(0.02);
    expect(api.position()).toEqual({ slide: 2, stop: 0 });
  });

  it("a thing marked busy (a cue playback in real time) keeps the wait from starting until it ends", async () => {
    const { api } = await boot(span(0.5));
    api.play("next");
    const token = {};
    setBusy(token, true, manual.now() + 2000); // e.g. a video playing to a cue for 2 s
    try {
      await api.advance(2.49);
      expect(api.position()).toEqual({ slide: 1, stop: 1 });
      await api.advance(0.02);
      expect(api.position()).toEqual({ slide: 2, stop: 0 });
    } finally {
      setBusy(token, false);
    }
    expect(busyEnd()).toBe(-Infinity);
  });
});

describe("advance is paused by a blank screen and by the overview", () => {
  async function key(key: string) {
    window.dispatchEvent(new KeyboardEvent("keydown", { key }));
    await nextTick();
    await nextTick();
  }

  it("the wait stops while the screen is blank and starts again from zero when it is left", async () => {
    const { api } = await boot(span(1.0), "#/1/1", false);
    await api.advance(0.5);
    await key("b");
    await api.advance(5);
    expect(api.position()).toEqual({ slide: 1, stop: 1 });
    await key("b");
    await api.advance(0.99);
    expect(api.position()).toEqual({ slide: 1, stop: 1 });
    await api.advance(0.02);
    expect(api.position()).toEqual({ slide: 2, stop: 0 });
  });

  it("the same while the overview is open", async () => {
    const { api } = await boot(span(1.0), "#/1/1", false);
    await api.advance(0.5);
    await key("o");
    await api.advance(5);
    expect(api.position()).toEqual({ slide: 1, stop: 1 });
    await key("Escape");
    await api.advance(0.99);
    expect(api.position()).toEqual({ slide: 1, stop: 1 });
    await api.advance(0.02);
    expect(api.position()).toEqual({ slide: 2, stop: 0 });
  });
});

/** Slide 1 builds on entry: stop 0 enters `a` over 1 s. */
function building(): StagekitDocument {
  return deck([
    {
      name: "one",
      children: [node("text", "a", { text: "a" }), node("text", "b", { text: "b" })],
      steps: [{ ...step({}, 1.0, { trigger: "with" }), effects: [{ element: "a", kind: "enter", effect: "fade", side: null }] }, step({ "b.opacity": 0.5 }, 0.5)],
    },
    {
      name: "two",
      transition: "fade",
      children: [node("text", "c", { text: "c" })],
      steps: [{ ...step({}, 1.0, { trigger: "with" }), effects: [{ element: "c", kind: "enter", effect: "fade", side: null }] }],
    },
  ]);
}

describe("a page opened at the very start enters the first slide forward", () => {
  it("normal mode at #/1/0 (or no hash) plays stop 0 of slide 1, without a transition", async () => {
    for (const hash of ["#/1/0", "#"]) {
      const { api, stage } = await boot(building(), hash, false);
      // state(0), then stop 0 from the load: the fade of a starts at once (shown, at opacity 0)
      expect(hidden(stage, 0)).toEqual([]);
      expect(factor(stage, 0, "a")).toBe(0);
      expect(api.idle()).toBe(false);
      await api.advance(0.5);
      expect(factor(stage, 0, "a")).toBeCloseTo(0.5, 9);
      await api.advance(0.5);
      expect(factor(stage, 0, "a")).toBe(1);
      expect(api.idle()).toBe(true);
      expect(api.position()).toEqual({ slide: 1, stop: 0 });
      release();
    }
  });

  it("every other load arrives: another slide, another position, and the capture clock", async () => {
    const at = await boot(building(), "#/2/0", false);
    expect(hidden(at.stage, 1)).toEqual([]);
    expect(at.api.idle()).toBe(true);
    release();
    const capture = await boot(building(), "#/1/0", true);
    expect(hidden(capture.stage, 0)).toEqual([]);
    expect(capture.api.idle()).toBe(true);
  });
});

describe("the capture goto can enter a slide forward", () => {
  it("goto(slide, 0, {enter: true}) sets state(0) and plays stop 0 from now, with no transition", async () => {
    const { api, stage } = await boot(building(), "#/1/1");
    await api.goto(2, 0, { enter: true });
    expect(api.position()).toEqual({ slide: 2, stop: 0 });
    expect(factor(stage, 1, "c")).toBe(0); // stop 0 starts now: c fades in from 0
    expect(api.idle()).toBe(false);
    await api.advance(0.5);
    expect(factor(stage, 1, "c")).toBeCloseTo(0.5, 9); // no transition before it
    await api.advance(0.5);
    expect(factor(stage, 1, "c")).toBe(1);
    expect(api.idle()).toBe(true);
    await api.goto(1, 0, { enter: true }); // the slide shown too
    expect(factor(stage, 0, "a")).toBe(0);
    await api.advance(1.0);
    expect(factor(stage, 0, "a")).toBe(1);
    await expect(api.goto(1, 1, { enter: true })).rejects.toThrow(/position 0/);
    await api.goto(2, 0); // without enter: arrived at, as before
    expect(hidden(stage, 1)).toEqual([]);
    expect(api.idle()).toBe(true);
  });

  it("wraps() counts the times next went through the loop seam, a one-slide deck included", async () => {
    const one = deck([{ name: "only", advance: 1.0, children: [node("text", "t", { text: "t" })] }], {}, true);
    const { api } = await boot(one);
    expect(api.wraps()).toBe(0);
    await api.advance(1.0);
    expect(api.position()).toEqual({ slide: 1, stop: 0 });
    expect(api.wraps()).toBe(1);
  });
});

describe("a page that opens at a position carries the params of the slides before it", () => {
  const slider = (value: number) => ({ kind: "slider", label: "", value, min: 0, max: 100, step: 1 });
  function carry(): StagekitDocument {
    return deck(
      [
        { name: "one", children: [node("text", "v1", { text: { $param: "x" } })], steps: [step({ x: 90 }, 0.5)] },
        { name: "two", children: [node("text", "v2", { text: { $param: "x" } })], params: { y: 7 } },
        { name: "three", children: [node("text", "v3", { text: { $param: "x" } })], steps: [step({ x: 20 }, 0.5), step({ y: 3 }, 0.5)] },
      ],
      { x: slider(10), y: slider(1) },
    );
  }

  it("carriedParams: the document values, then each earlier slide's params and step values in order", () => {
    const doc = carry();
    expect(carriedParams(doc, 0)).toEqual({ x: 10, y: 1 });
    expect(carriedParams(doc, 1)).toEqual({ x: 90, y: 1 });
    expect(carriedParams(doc, 2)).toEqual({ x: 90, y: 7 });
  });

  it("a load at a hash, and the capture goto, give the values clicking through from the start gives", async () => {
    const played = await boot(carry());
    played.api.play("next");
    await played.api.advance(0.5);
    played.api.play("next");
    await played.api.advance(1);
    expect(played.api.position()).toEqual({ slide: 2, stop: 0 });
    expect(played.store.get("x")).toBe(90);
    expect(played.store.get("y")).toBe(7);
    release();
    for (const capture of [false, true]) {
      const opened = await boot(carry(), "#/2/0", capture);
      expect(opened.store.get("x")).toBe(90);
      expect(opened.store.get("y")).toBe(7);
      expect(prop(opened.stage, 1, "v2", "text")).toBe(90);
      // slide 3 sets x and y by steps: its state(0) holds their document values, as when entered
      await opened.api.goto(3, 0);
      expect([opened.store.get("x"), opened.store.get("y")]).toEqual([10, 1]);
      // moved by hand, then opened elsewhere: the carried values again (a page that opens is not a session)
      opened.store.set("y", 50);
      await opened.api.goto(2, 0);
      expect([opened.store.get("x"), opened.store.get("y")]).toEqual([90, 7]);
      release();
    }
  });

  it("print: each page's store holds the carried values, then the slide's state", async () => {
    wrapper = mount(PrintView, { props: { doc: carry(), buffers: new BufferCache(), report: () => undefined }, attachTo: document.body });
    await nextTick();
    const text = (page: string, name: string) => document.querySelector(`[data-sk-page="${page}"] [data-sk-name="${name}"]`)?.textContent?.trim();
    expect(text("1/0", "v1")).toBe("10");
    expect(text("1/1", "v1")).toBe("90");
    expect(text("2/0", "v2")).toBe("90"); // slide 1's step moved x; slide 2 does not set it
    expect(text("3/0", "v3")).toBe("10"); // slide 3's steps set x: state(0) is its document value
    expect(text("3/1", "v3")).toBe("20");
  });
});
