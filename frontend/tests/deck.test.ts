import { describe, expect, it } from "vitest";
import { formatHash, parseHash } from "@/core/deck";
import { ease } from "@/core/tween";
import { themeVars } from "@/core/theme";
import { slideState } from "@/core/stage";
import { loadFixture } from "./helpers";

describe("hash", () => {
  const names = ["intro", "detail", "end"];
  const counts = [0, 3, 1];
  it("parses index, name, defaults and clamps", () => {
    expect(parseHash("", names, counts)).toEqual({ slide: 0, step: 0 });
    expect(parseHash("#/2/1", names, counts)).toEqual({ slide: 1, step: 1 });
    expect(parseHash("#/detail/9", names, counts)).toEqual({ slide: 1, step: 3 });
    expect(parseHash("#/99", names, counts)).toEqual({ slide: 2, step: 0 });
    expect(formatHash({ slide: 1, step: 2 })).toBe("#/2/2");
  });
});

describe("easing", () => {
  it("matches the contract formulas", () => {
    for (const name of ["linear", "in", "out", "inOut"] as const) {
      expect(ease(name, 0)).toBe(0);
      expect(ease(name, 1)).toBe(1);
    }
    expect(ease("in", 0.5)).toBe(0.125);
    expect(ease("out", 0.5)).toBe(0.875);
    expect(ease("inOut", 0.25)).toBe(0.0625);
    expect(ease("inOut", 0.5)).toBe(0.5);
  });
});

describe("state of a slide", () => {
  it("is the initial state plus patches 1..k", () => {
    const doc = loadFixture("steps");
    expect(slideState(doc, 0, 0)).toEqual({ params: { t: 0, scale: 10, show: false }, props: {} });
    expect(slideState(doc, 0, 2)).toEqual({ params: { t: 4, scale: 50, show: false }, props: { "eq.focus": "a", "label.text": "after" } });
    expect(slideState(doc, 0, 3).props).toEqual({ "eq.focus": "b", "label.text": "after", "label.opacity": 0.5, "label.align": "right" });
  });
});

describe("theme", () => {
  it("maps tokens to CSS variables with units", () => {
    const vars = themeVars(loadFixture("element_text").theme);
    expect(vars["--sk-font-size"]).toBe("32px");
    expect(vars["--sk-line-height"]).toBe("1.35");
    expect(vars["--sk-transition-duration"]).toBe("0.4s");
    expect(vars["--sk-accent"]).toBe("#1f62c4");
    expect(vars["--sk-cursor"]).toBe("#111111");
  });
});
