// Rehearsal (docs/contract.md section 10): the time between one `position` message and the next goes
// to the position the first one named, summed over visits; the presenter's pauses do not count;
// numbers have one decimal, a slide's seconds are summed before rounding; the JSON is
// JSON.stringify(timings, null, 1) and the snippet deck.apply_timings(<one-line JSON>).
// tests/test_rehearsal.py checks that Deck.apply_timings accepts the same expected files.
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { Stopwatch } from "@/core/presenter";
import { Rehearsal, round1, timingsJson, timingsSnippet } from "@/core/rehearse";
import { loadFixture } from "./helpers";

const DATA = fileURLToPath(new URL("./data/", import.meta.url));
const read = (name: string) => readFileSync(`${DATA}${name}`, "utf8");

/** A scripted rehearsal of the `timing` fixture (stops per slide: 3, 3, 1), on a real-time clock with a pause. */
function scriptedRun() {
  const doc = loadFixture("timing");
  const watch = new Stopwatch(0);
  const rehearsal = new Rehearsal(doc);
  const at = (now: number) => watch.elapsed(now);
  const position = (now: number, slide: number, step: number) => rehearsal.position({ slide, step }, at(now));
  rehearsal.start(at(0)); // the jump to 0/0 is sent; counting starts at once
  position(120, 0, 0); // the deck's answer to the jump
  position(5040, 0, 1);
  position(5041, 0, 1); // the same message through the other transport
  position(17470, 0, 2);
  position(23510, 1, 0); // slide 1: 5.04 + 12.43 + 6.04 = 23.51 s
  position(26510, 1, 1);
  position(31010, 1, 2);
  position(31110, 1, 1); // back one stop
  position(31610, 1, 2);
  watch.pause(32000); // 8 s of pause do not count
  watch.resume(40000);
  return rehearsal.stop(at(41500)); // slide 2: 3.0 + (4.5 + 0.5) + (0.1 + 0.39 + 1.5) = 9.99 s
}

describe("rehearsal", () => {
  it("gives exactly the expected JSON and Python snippet for a scripted run", () => {
    const timings = scriptedRun();
    expect(timingsJson(timings) + "\n").toBe(read("rehearsal_timings.json"));
    expect(timingsSnippet(timings)).toBe(read("rehearsal_snippet.txt"));
    // the example of the contract has the same shape
    const example = JSON.parse(readFileSync(fileURLToPath(new URL("../../tests/fixtures/frames/timings.json", import.meta.url)), "utf8"));
    expect(Object.keys(timings)).toEqual(Object.keys(example));
    expect(timings.slides.map((s) => [s.name, s.stops.length])).toEqual(example.slides.map((s: { name: string; stops: number[] }) => [s.name, s.stops.length]));
  });

  it("the contract's example file is exactly what the presenter view writes for it", () => {
    const text = readFileSync(fileURLToPath(new URL("../../tests/fixtures/frames/timings.json", import.meta.url)), "utf8");
    expect(timingsJson(JSON.parse(text))).toBe(text);
  });

  it("sums a slide before rounding and rounds to one decimal", () => {
    const timings = scriptedRun();
    expect(timings.slides[0].stops.reduce((a, b) => a + b, 0)).toBeCloseTo(23.4);
    expect(timings.slides[0].seconds).toBe(23.5);
    expect(round1(0.05)).toBe(0.1);
    expect(round1(12.449)).toBe(12.4);
  });

  it("counts from the start at the first position, whether or not the deck answers the jump", () => {
    const doc = loadFixture("steps");
    const rehearsal = new Rehearsal(doc);
    rehearsal.start(1000);
    rehearsal.position({ slide: 0, step: 1 }, 3000);
    const timings = rehearsal.stop(4000);
    expect(timings.slides.map((s) => s.stops)).toEqual([[2, 1, 0, 0], [0, 0]]);
    expect(timings.title).toBe(doc.title);
    expect(timings.slides.map((s) => s.name)).toEqual(doc.slides.map((s) => s.name));
  });

  it("starting again clears the record; positions outside a rehearsal are not counted", () => {
    const doc = loadFixture("steps");
    const rehearsal = new Rehearsal(doc);
    rehearsal.position({ slide: 1, step: 1 }, 0);
    rehearsal.start(0);
    rehearsal.position({ slide: 1, step: 0 }, 1000);
    rehearsal.start(5000);
    expect(rehearsal.active).toBe(true);
    const timings = rehearsal.stop(5500);
    expect(rehearsal.active).toBe(false);
    expect(timings.slides.map((s) => s.stops)).toEqual([[0.5, 0, 0, 0], [0, 0]]);
    rehearsal.position({ slide: 1, step: 1 }, 9000);
    expect(rehearsal.timings(9500).slides[1].stops).toEqual([0, 0]);
  });
});
