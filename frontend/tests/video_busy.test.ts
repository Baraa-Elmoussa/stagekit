// @vitest-environment jsdom
// WP17: a video's cue playback in real time (no capture clock) is busy until it reaches its cue, so
// the `advance` wait counts from its end, as under the capture clock (contract section 10).
import { afterEach, describe, expect, it } from "vitest";
import { nextTick } from "vue";
import { mount, type VueWrapper } from "@vue/test-utils";
import { createPinia } from "pinia";
import type { StagekitDocument } from "@/contract/types";
import { PROP_DEFAULTS } from "@/contract/spec";
import { BufferCache } from "@/core/buffers";
import { anyBusy, busyEnd, clock } from "@/core/capture";
import { Stage, type StageApi } from "@/core/stage";
import { useParamStore } from "@/core/store";
import "@/elements";
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const loadFixture = (name: string) => JSON.parse(readFileSync(resolve(__dirname, `../../tests/fixtures/${name}.json`), "utf8")) as StagekitDocument;

let wrapper: VueWrapper | null = null;
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  history.replaceState(null, "", "#");
});

// jsdom's media elements do not play: play() resolves, the time stays where it is
HTMLMediaElement.prototype.play = function () {
  return Promise.resolve();
};
HTMLMediaElement.prototype.pause = function () {};

const node = (type: string, name: string, props: Record<string, unknown> = {}, children: unknown[] = []) => ({
  type,
  name,
  props: { ...(PROP_DEFAULTS as Record<string, Record<string, unknown>>)[type], ...props },
  children,
});

describe("a cue playback in real time", () => {
  it("is busy until the time its cue is due, and no longer once the slide is left", async () => {
    const base = loadFixture("timing");
    const doc = {
      ...base,
      params: {},
      loop: false,
      slides: [
        {
          name: "video",
          title: "",
          notes: "",
          transition: "none",
          params: {},
          advance: 0.3,
          steps: [{ set: { "v.cue": 1 }, duration: 0.2, ease: "linear" }],
          root: node("column", "root", {}, [node("video", "v", { src: "data:video/webm;base64,", cues: [0, 3.5] })]),
        },
        { name: "two", title: "", notes: "", transition: "none", params: {}, steps: [], root: node("column", "root2") },
      ],
    } as unknown as StagekitDocument;
    history.replaceState(null, "", "#/1/0");
    const store = useParamStore(createPinia());
    store.init(doc.params);
    let stage: StageApi | null = null;
    wrapper = mount(Stage, {
      props: { doc, store, buffers: new BufferCache(), report: () => undefined, api: (a: StageApi) => (stage = a) },
      attachTo: document.body,
    });
    for (let i = 0; i < 10 && !wrapper.emitted("drawn"); i++) await nextTick();
    expect(clock.manual).toBe(false);
    const before = clock.now();
    await stage!.next();
    expect(anyBusy()).toBe(true);
    expect(busyEnd()).toBeGreaterThanOrEqual(before + 3500);
    expect(busyEnd()).toBeLessThanOrEqual(clock.now() + 3500);
    expect(stage!.idle()).toBe(false);
    await stage!.go(1, 0);
    expect(anyBusy()).toBe(false);
  });
});
