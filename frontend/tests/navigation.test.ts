import { describe, expect, it } from "vitest";
import { elementState, formatHash, nextPosition, parseHash, previousPosition } from "@/core/deck";
import { loadFixture } from "./helpers";

describe("URL hash #/<slide>/<step> (contract section 10)", () => {
  const names = ["intro", "detail", "end"];
  const counts = [0, 3, 1];
  it.each([
    ["", { slide: 0, step: 0 }],
    ["#", { slide: 0, step: 0 }],
    ["#/", { slide: 0, step: 0 }],
    ["#/2", { slide: 1, step: 0 }],
    ["#/2/", { slide: 1, step: 0 }],
    ["#/2/1", { slide: 1, step: 1 }],
    ["#/2/3", { slide: 1, step: 3 }],
    ["#/2/9", { slide: 1, step: 3 }],
    ["#/detail/2", { slide: 1, step: 2 }],
    ["#/end", { slide: 2, step: 0 }],
    ["#/0/1", { slide: 0, step: 0 }],
    ["#/99/1", { slide: 2, step: 1 }],
    ["#/nope/1", { slide: 0, step: 0 }],
    ["#/2/x", { slide: 1, step: 0 }],
    ["#2/1", { slide: 1, step: 1 }],
    ["#/%64etail/1", { slide: 1, step: 1 }],
    ["#/%E0%A4%A/1", { slide: 0, step: 0 }],
  ])("parses %j", (hash, expected) => {
    expect(parseHash(hash, names, counts)).toEqual(expected);
  });

  it("formats 1-based slides and step counts, and round-trips", () => {
    expect(formatHash({ slide: 0, step: 0 })).toBe("#/1/0");
    expect(formatHash({ slide: 1, step: 2 })).toBe("#/2/2");
    for (let slide = 0; slide < 3; slide++) {
      for (let step = 0; step <= counts[slide]; step++) {
        expect(parseHash(formatHash({ slide, step }), names, counts)).toEqual({ slide, step });
      }
    }
  });
});

describe("next and previous", () => {
  const counts = [0, 2, 1];
  it("walks every step of every slide in order and back", () => {
    const forward = [];
    let p: { slide: number; step: number } | null = { slide: 0, step: 0 };
    while (p) {
      forward.push(p);
      p = nextPosition(p, counts);
    }
    expect(forward).toEqual([
      { slide: 0, step: 0 },
      { slide: 1, step: 0 },
      { slide: 1, step: 1 },
      { slide: 1, step: 2 },
      { slide: 2, step: 0 },
      { slide: 2, step: 1 },
    ]);
    const backward = [];
    p = { slide: 2, step: 1 };
    while (p) {
      backward.push(p);
      p = previousPosition(p, counts);
    }
    expect(backward).toEqual([...forward].reverse());
  });
});

describe("element state", () => {
  it("gives the overrides an element starts with on a slide at a step", () => {
    const doc = loadFixture("steps");
    expect(elementState(doc, 0, 0, "label")).toEqual({ text: "before", opacity: 1, align: "left" });
    expect(elementState(doc, 0, 3, "label")).toEqual({ text: "after", opacity: 0.5, align: "right" });
    expect(elementState(doc, 0, 1, "eq")).toEqual({ focus: "a" });
    expect(elementState(doc, 0, 3, "controls-1")).toEqual({});
  });
});
