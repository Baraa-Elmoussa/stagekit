// Stops, positions and schedules (contract section 5) against Python's answers for every slide of
// every fixture (tests/fixtures/frames/timeline_cases.json, written by stagekit.document).
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  hiddenElements,
  lastStop,
  lastStops,
  nextPosition,
  previousPosition,
  slideStops,
  stopDuration,
  stopSchedule,
  stopStepList,
  stopSteps,
  type DeckPosition,
} from "@/core/deck";
import { FIXTURES, loadFixture } from "./helpers";

interface Case {
  fixture: string;
  slide: number;
  name: string;
  stops: number[][];
  schedules: [number, number][][];
  durations: number[];
  steps_applied: number[];
  hidden_before: string[];
  hidden: string[][];
}

const cases = (JSON.parse(readFileSync(`${FIXTURES}frames/timeline_cases.json`, "utf8")) as { cases: Case[] }).cases;

describe("stops of every fixture slide match Python", () => {
  it("covers the timing fixtures", () => {
    const fixtures = new Set(cases.map((c) => c.fixture));
    for (const name of ["timing", "effects", "advance_loop", "steps"]) expect(fixtures.has(name)).toBe(true);
  });

  it.each(cases.map((c) => [`${c.fixture} ${c.name}`, c] as const))("%s", (_label, c) => {
    const slide = loadFixture(c.fixture).slides[c.slide];
    expect(slide.name).toBe(c.name);
    expect(slideStops(slide)).toEqual(c.stops);
    expect(lastStop(slide)).toBe(c.stops.length - 1);
    c.stops.forEach((_stop, p) => {
      const schedule = stopSchedule(stopStepList(slide, p));
      expect(schedule.length).toBe(c.schedules[p].length);
      schedule.forEach(([start, end], j) => {
        expect(start).toBeCloseTo(c.schedules[p][j][0], 9);
        expect(end).toBeCloseTo(c.schedules[p][j][1], 9);
      });
      expect(stopDuration(schedule)).toBeCloseTo(c.durations[p], 9);
      expect(stopSteps(slide, p)).toBe(c.steps_applied[p]);
      expect([...hiddenElements(slide, stopSteps(slide, p))].sort()).toEqual([...c.hidden[p]].sort());
    });
    expect([...hiddenElements(slide, 0)].sort()).toEqual([...c.hidden_before].sort());
  });

  it("stopSteps refuses positions that do not exist", () => {
    const slide = loadFixture("timing").slides[0];
    expect(() => stopSteps(slide, 3)).toThrow(/0\.\.2/);
    expect(() => stopSteps(slide, -1)).toThrow();
  });

  it("a slide of click steps has one stop per step, as in 0.1", () => {
    const slide = loadFixture("steps").slides[0];
    expect(lastStop(slide)).toBe(slide.steps.length);
    for (let p = 0; p <= slide.steps.length; p++) expect(stopSteps(slide, p)).toBe(p);
  });
});

describe("positions count stops", () => {
  it("next and previous walk the stops of the timing fixture and wrap with loop", () => {
    const doc = loadFixture("timing");
    const counts = lastStops(doc);
    expect(counts).toEqual([2, 2, 0]);
    const forward: DeckPosition[] = [];
    let p: DeckPosition | null = { slide: 0, step: 0 };
    while (p) {
      forward.push(p);
      p = nextPosition(p, counts);
    }
    expect(forward.map((q) => `${q.slide}/${q.step}`)).toEqual(["0/0", "0/1", "0/2", "1/0", "1/1", "1/2", "2/0"]);
    expect(nextPosition({ slide: 2, step: 0 }, counts, true)).toEqual({ slide: 0, step: 0 });
    expect(previousPosition({ slide: 0, step: 0 }, counts, true)).toEqual({ slide: 2, step: 0 });
    expect(previousPosition({ slide: 0, step: 0 }, counts)).toBeNull();
    expect(previousPosition({ slide: 1, step: 0 }, counts)).toEqual({ slide: 0, step: 2 });
  });
});
