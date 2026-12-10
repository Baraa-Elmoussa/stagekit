// Presenter tools, the pure parts (docs/contract.md section 10): the tool keys, strokes per slide,
// canvas coordinates, the one-message-per-frame throttle, the presenter's clocks and the pace.
import { describe, expect, it } from "vitest";
import { toolKey, blankMode, type ToolState } from "@/core/blank";
import { cleanStrokes, StrokeStore, strokePath } from "@/core/pen";
import { clientToCanvas, frameThrottle, pointerOf, PointerSender, type PointerMessage } from "@/core/pointer";
import { behindBy, formatDuration, formatPace, Ledger, pictureUrl, Stopwatch, toolSizes } from "@/core/presenter";
import { checkedPosition } from "@/core/notes";
import type { StagekitDocument } from "@/contract/types";

const none: ToolState = { tool: null, blank: null };

describe("tool keys", () => {
  it("l and p switch one tool at a time, on and off", () => {
    expect(toolKey("l", none)).toEqual({ state: { tool: "laser", blank: null }, op: null });
    expect(toolKey("l", { tool: "laser", blank: null })!.state.tool).toBe(null);
    expect(toolKey("p", { tool: "laser", blank: null })!.state.tool).toBe("pen");
    expect(toolKey("p", { tool: "pen", blank: null })!.state.tool).toBe(null);
    expect(toolKey("l", { tool: "pen", blank: "black" })!.state).toEqual({ tool: "laser", blank: "black" });
  });

  it("e and c are stroke operations on the current slide, with or without a tool", () => {
    expect(toolKey("e", none)).toEqual({ state: none, op: "undo" });
    expect(toolKey("c", { tool: "pen", blank: null })).toEqual({ state: { tool: "pen", blank: null }, op: "clear" });
  });

  it("b and w toggle the blank screen and switch between black and white", () => {
    expect(toolKey("b", none)!.state.blank).toBe("black");
    expect(toolKey("b", { tool: null, blank: "black" })!.state.blank).toBe(null);
    expect(toolKey("b", { tool: null, blank: "white" })!.state.blank).toBe("black");
    expect(toolKey("w", none)!.state.blank).toBe("white");
    expect(toolKey("w", { tool: null, blank: "white" })!.state.blank).toBe(null);
    expect(toolKey("w", { tool: "laser", blank: "black" })!.state).toEqual({ tool: "laser", blank: "white" });
  });

  it("Escape leaves the tool and the blank screen; with neither it is not a tool key (the overview opens)", () => {
    expect(toolKey("Escape", { tool: "pen", blank: null })!.state).toEqual(none);
    expect(toolKey("Escape", { tool: null, blank: "white" })!.state).toEqual(none);
    expect(toolKey("Escape", { tool: "laser", blank: "black" })!.state).toEqual(none);
    expect(toolKey("Escape", none)).toBe(null);
  });

  it("navigation and other keys are never tool keys, whatever tool is on", () => {
    for (const state of [none, { tool: "laser", blank: null }, { tool: "pen", blank: "black" }] as ToolState[]) {
      for (const key of ["ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown", "PageDown", "PageUp", " ", "Home", "End", "Enter", "f", "o", "n", "L", "B"]) {
        expect(toolKey(key, state)).toBe(null);
      }
    }
  });

  it("reads blank modes from messages", () => {
    expect(blankMode("black")).toBe("black");
    expect(blankMode("white")).toBe("white");
    expect(blankMode(null)).toBe(null);
    expect(blankMode("red")).toBe(null);
  });
});

describe("strokes per slide", () => {
  it("keeps strokes by slide in canvas px, the one being drawn last", () => {
    const store = new StrokeStore();
    store.begin(2, 10, 20);
    expect(store.drawing).toBe(2);
    expect(store.extend(30.04, 40.06)).toBe(true);
    expect(store.extend(30.2, 40.2)).toBe(false); // closer than 0.75 px to the last point
    expect(store.end()).toBe(2);
    expect(store.end()).toBe(null);
    expect(store.extend(1, 1)).toBe(false); // no stroke being drawn
    store.begin(2, 0, 0);
    store.end();
    store.begin(0, 5, 5);
    store.end();
    expect(store.strokes(2)).toEqual([{ points: [10, 20, 30, 40.1] }, { points: [0, 0] }]);
    expect(store.strokes(0)).toEqual([{ points: [5, 5] }]);
    expect(store.strokes(1)).toEqual([]);
    expect(store.slides()).toEqual([0, 2]);
  });

  it("e removes a slide's last stroke and c clears a slide, leaving the other slides", () => {
    const store = new StrokeStore();
    for (const slide of [1, 1, 3]) {
      store.begin(slide, slide, slide);
      store.end();
    }
    expect(store.undo(1)).toBe(true);
    expect(store.strokes(1)).toHaveLength(1);
    expect(store.undo(2)).toBe(false);
    expect(store.clear(1)).toBe(true);
    expect(store.clear(1)).toBe(false);
    expect(store.slides()).toEqual([3]);
    expect(store.strokes(3)).toHaveLength(1);
  });

  it("replaces a slide's strokes from a message, keeping a stroke being drawn here", () => {
    const store = new StrokeStore();
    store.begin(0, 1, 1);
    store.extend(5, 5);
    store.replace(0, [{ points: [9, 9, 10, 10] }]);
    expect(store.strokes(0)).toEqual([{ points: [9, 9, 10, 10] }, { points: [1, 1, 5, 5] }]);
    store.extend(8, 8); // still drawing the same stroke
    expect(store.strokes(0)[1].points).toEqual([1, 1, 5, 5, 8, 8]);
    store.end();
    store.replace(0, []);
    expect(store.strokes(0)).toEqual([]);
    expect(store.slides()).toEqual([]);
  });

  it("snapshots are copies, and a replace does not keep the sender's arrays", () => {
    const store = new StrokeStore();
    const sent = [{ points: [1, 2, 3, 4] }];
    store.replace(1, sent);
    sent[0].points.push(5, 6);
    expect(store.strokes(1)[0].points).toEqual([1, 2, 3, 4]);
    const snap = store.snapshot(1);
    snap[0].points.length = 0;
    expect(store.strokes(1)[0].points).toEqual([1, 2, 3, 4]);
  });

  it("bumps its version on every change (renders follow it)", () => {
    const store = new StrokeStore();
    const v0 = store.version.value;
    store.begin(0, 0, 0);
    store.extend(5, 5);
    store.undo(0);
    expect(store.version.value).toBe(v0 + 3);
  });

  it("draws a stroke as a polyline and a single point as a dot", () => {
    expect(strokePath([1, 2, 3, 4, 5, 6])).toBe("M1 2L3 4L5 6");
    expect(strokePath([7, 8])).toBe("M7 8L7 8");
    expect(strokePath([])).toBe("");
  });

  it("drops malformed strokes of a message", () => {
    expect(cleanStrokes([{ points: [1, 2, 3, 4] }, { points: [1, 2, 3] }, { points: [1, "a"] }, null, { points: [] }, { points: [0, 0] }])).toEqual([
      { points: [1, 2, 3, 4] },
      { points: [0, 0] },
    ]);
    expect(cleanStrokes("nope")).toEqual([]);
  });
});

describe("canvas coordinates", () => {
  const size: [number, number] = [1600, 900];

  it("map a client point through a box of the canvas's aspect ratio", () => {
    const box = { left: 100, top: 50, width: 800, height: 450 };
    expect(clientToCanvas(100, 50, box, size)).toEqual([0, 0]);
    expect(clientToCanvas(500, 275, box, size)).toEqual([800, 450]);
    expect(clientToCanvas(900, 500, box, size)).toEqual([1600, 900]);
  });

  it("put the same canvas point under the same fraction of the canvas at any window size", () => {
    for (const scale of [0.25, 0.6, 1.3]) {
      const box = { left: 7, top: 3, width: 1600 * scale, height: 900 * scale };
      expect(clientToCanvas(7 + 400 * scale, 3 + 300 * scale, box, size)).toEqual([400, 300]);
    }
  });

  it("follow a letterboxed canvas (meet) and give null outside it, or clamp", () => {
    const box = { left: 0, top: 0, width: 1000, height: 1000 }; // canvas 1000 x 562.5, centred
    expect(clientToCanvas(500, 500, box, size)).toEqual([800, 450]);
    expect(clientToCanvas(500, 100, box, size)).toBe(null);
    expect(clientToCanvas(500, 100, box, size, true)).toEqual([800, 0]);
    expect(clientToCanvas(5, 5, { left: 0, top: 0, width: 0, height: 0 }, size)).toBe(null);
  });
});

describe("one pointer message per animation frame", () => {
  function frames() {
    const queue: (() => void)[] = [];
    return { schedule: (fn: () => void) => queue.push(fn), run: () => queue.splice(0).forEach((fn) => fn()), get pending() { return queue.length; } };
  }

  it("sends the latest value once per frame", () => {
    const f = frames();
    const sent: number[] = [];
    const throttle = frameThrottle<number>((v) => sent.push(v), f.schedule);
    throttle.push(1);
    throttle.push(2);
    throttle.push(3);
    expect(f.pending).toBe(1);
    expect(sent).toEqual([]);
    f.run();
    expect(sent).toEqual([3]);
    f.run();
    expect(sent).toEqual([3]);
    throttle.push(4);
    throttle.flush();
    f.run();
    expect(sent).toEqual([3, 4]);
    throttle.push(5);
    throttle.cancel();
    f.run();
    expect(sent).toEqual([3, 4]);
  });

  it("hides at once, once, and drops a move still waiting for its frame", () => {
    const f = frames();
    const sent: PointerMessage[] = [];
    const pointer = new PointerSender((m) => sent.push(m), f.schedule);
    pointer.hide(0); // never shown: nothing to hide
    expect(sent).toEqual([]);
    pointer.move(1, [10, 20]);
    pointer.move(1, [11, 21]);
    f.run();
    expect(sent).toEqual([{ type: "pointer", slide: 1, x: 11, y: 21 }]);
    pointer.move(1, [12, 22]);
    pointer.hide(1);
    pointer.hide(1);
    f.run();
    expect(sent).toEqual([
      { type: "pointer", slide: 1, x: 11, y: 21 },
      { type: "pointer", slide: 1, x: null, y: null },
    ]);
  });

  it("reads a pointer from a message", () => {
    expect(pointerOf({ x: 1, y: 2 })).toEqual([1, 2]);
    expect(pointerOf({ x: null, y: null })).toBe(null);
    expect(pointerOf({ x: 1, y: "2" })).toBe(null);
    expect(pointerOf({ x: NaN, y: 2 })).toBe(null);
  });
});

describe("clocks and pace", () => {
  it("the elapsed time pauses, resumes and resets", () => {
    const watch = new Stopwatch(1000);
    expect(watch.elapsed(4000)).toBe(3000);
    watch.pause(4000);
    expect(watch.running).toBe(false);
    expect(watch.elapsed(9000)).toBe(3000);
    watch.toggle(10000);
    expect(watch.elapsed(12000)).toBe(5000);
    watch.reset(12000);
    expect(watch.elapsed(12500)).toBe(500);
    watch.pause(13000);
    watch.reset(14000);
    expect(watch.elapsed(20000)).toBe(0);
    expect(watch.running).toBe(false);
  });

  it("the time per slide is summed over visits", () => {
    const ledger = new Ledger();
    ledger.move("0", 0);
    ledger.move("1", 10);
    ledger.move("0", 25);
    expect(ledger.total("0", 30)).toBe(15);
    expect(ledger.total("1", 30)).toBe(15);
    ledger.move("0", 31); // a duplicate position: same key, nothing lost
    expect(ledger.total("0", 40)).toBe(25);
    ledger.reset(0);
    expect(ledger.total("0", 4)).toBe(4);
    expect(ledger.total("1", 4)).toBe(0);
  });

  it("behind = elapsed - (planned before + min(on this slide, planned here)); null without a plan", () => {
    const planned = [60, undefined, 120, 30];
    // on slide 2 for 50 s after 200 s: due 60 + 0 + 50
    expect(behindBy(planned, 2, 50, 200)).toBe(90);
    // on slide 2 for 150 s (over its 120): due 60 + 120
    expect(behindBy(planned, 2, 150, 170)).toBe(-10);
    // on slide 0, ahead
    expect(behindBy(planned, 0, 20, 20)).toBe(0);
    // a slide without a time counts 0: all time on it is behind
    expect(behindBy(planned, 1, 30, 90)).toBe(30);
    expect(behindBy([undefined, undefined], 1, 5, 10)).toBe(null);
    expect(behindBy([], 0, 5, 10)).toBe(null);
  });

  it("formats durations and the pace", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(65.9)).toBe("1:05");
    expect(formatDuration(3599)).toBe("59:59");
    expect(formatDuration(3725)).toBe("1:02:05");
    expect(formatDuration(-3)).toBe("0:00");
    expect(formatPace(90)).toBe("behind 1:30");
    expect(formatPace(-40.2)).toBe("ahead 0:40");
    expect(formatPace(0.4)).toBe("on time");
  });
});

describe("presenter view helpers", () => {
  it("checks positions from messages against the stops of the deck", () => {
    const counts = [2, 0, 1];
    expect(checkedPosition({ slide: 0, step: 2 }, counts)).toEqual({ slide: 0, step: 2 });
    expect(checkedPosition({ slide: 0, step: 7 }, counts)).toEqual({ slide: 0, step: 2 });
    expect(checkedPosition({ slide: 3, step: 0 }, counts)).toBe(null);
    expect(checkedPosition({ slide: -1, step: 0 }, counts)).toBe(null);
    expect(checkedPosition({ slide: 1.5, step: 0 }, counts)).toBe(null);
    expect(checkedPosition({ slide: "1", step: 0 }, counts)).toBe(null);
  });

  it("builds the picture URL of a page: file and http, other flags kept, notes dropped", () => {
    expect(pictureUrl("file:///talks/a%20b/deck.html?notes=1#/3/1", { slide: 1, step: 2 })).toBe("file:///talks/a%20b/deck.html?picture=1#/2/2");
    expect(pictureUrl("http://127.0.0.1:8813/?notes=1&_sk=4#/1/0", { slide: 0, step: 0 })).toBe("http://127.0.0.1:8813/?_sk=4&picture=1#/1/0");
  });

  it("takes the tool sizes from the theme, with the contract's defaults for older documents", () => {
    const doc = (tokens: Record<string, unknown>) => ({ theme: { base: "light", tokens } }) as unknown as StagekitDocument;
    expect(toolSizes(doc({ "pen-width": 6, "pointer-size": 20 }))).toEqual({ penWidth: 6, pointerSize: 20 });
    expect(toolSizes(doc({}))).toEqual({ penWidth: 4, pointerSize: 16 });
  });
});
