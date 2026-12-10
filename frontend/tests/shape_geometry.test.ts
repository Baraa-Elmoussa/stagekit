// Geometry of the shape element (docs/contract.md section 6, "Shapes"): outlines, where progress
// starts and which way it runs, heads, dashes, text areas, callout leaders and highlight boxes.
import { describe, expect, it } from "vitest";
import { SHAPE_TEXT_INSET } from "@/contract/spec";
import {
  anchorBox,
  boundsOf,
  braceLayout,
  braceOutline,
  calloutLeader,
  cutPolyline,
  dashArray,
  DASH_OFF,
  DASH_ON,
  ellipseOutline,
  growBox,
  HEAD_HALF_WIDTH,
  HEAD_SHORTEN,
  headLength,
  headPath,
  lineDrawing,
  pointsOf,
  polylineLength,
  polylineOutline,
  rectOutline,
  textArea,
} from "@/elements/shapegeom";

/** Points of an SVG path made of M, L, H, V, A and Z commands (absolute): the end point of every command. */
function vertices(d: string): [number, number][] {
  const out: [number, number][] = [];
  let x = 0;
  let y = 0;
  const re = /([MLHVAZ])([^MLHVAZ]*)/g;
  for (const m of d.matchAll(re)) {
    const n = m[2].trim() ? m[2].trim().split(/[\s,]+/).map(Number) : [];
    switch (m[1]) {
      case "M":
      case "L":
        [x, y] = n;
        break;
      case "H":
        x = n[0];
        break;
      case "V":
        y = n[0];
        break;
      case "A":
        x = n[5];
        y = n[6];
        break;
      case "Z":
        continue;
    }
    out.push([x, y]);
  }
  return out;
}

/** The sweep flags of the arcs of a path. */
function sweeps(d: string): number[] {
  return [...d.matchAll(/A([^MLHVAZ]*)/g)].map((m) => Number(m[1].trim().split(/[\s,]+/)[4]));
}

const close = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

describe("rect outline", () => {
  it("starts at the top left corner and runs clockwise on screen", () => {
    const o = rectOutline([10, 20, 200, 100], 0);
    expect(vertices(o.d)).toEqual([
      [10, 20],
      [210, 20],
      [210, 120],
      [10, 120],
    ]);
    expect(o.d.endsWith("Z")).toBe(true);
    expect(o.length).toBe(600);
  });

  it("rounds corners by radius, at most half the shorter side, and still starts at the top left", () => {
    const o = rectOutline([0, 0, 200, 100], 10);
    const v = vertices(o.d);
    expect(v[0]).toEqual([10, 0]); // the end of the top left corner
    expect(v[1]).toEqual([190, 0]); // along the top edge first: clockwise
    expect(v[2]).toEqual([200, 10]);
    expect(v[v.length - 1]).toEqual([10, 0]);
    expect(sweeps(o.d)).toEqual([1, 1, 1, 1]); // clockwise arcs
    expect(close(o.length, 2 * 180 + 2 * 80 + 2 * Math.PI * 10)).toBe(true);
    const capped = rectOutline([0, 0, 200, 100], 500);
    expect(vertices(capped.d)[0]).toEqual([50, 0]);
    expect(close(capped.length, 2 * 100 + 2 * Math.PI * 50)).toBe(true);
    expect(rectOutline([0, 0, 200, 100], -3).length).toBe(600);
  });
});

describe("ellipse outline", () => {
  it("starts at the top point and runs clockwise: top, right, bottom, left", () => {
    const o = ellipseOutline([0, 0, 200, 100]);
    expect(vertices(o.d)).toEqual([
      [100, 0],
      [200, 50],
      [100, 100],
      [0, 50],
      [100, 0],
    ]);
    expect(sweeps(o.d)).toEqual([1, 1, 1, 1]);
  });

  it("has the length of the ellipse (exact for a circle)", () => {
    expect(close(ellipseOutline([0, 0, 100, 100]).length, Math.PI * 100)).toBe(true);
    // a 2:1 ellipse with semi-axes 100 and 50: 484.4224
    expect(Math.abs(ellipseOutline([0, 0, 200, 100]).length - 484.42241) < 1e-3).toBe(true);
  });
});

describe("brace", () => {
  it("down: ends on the top edge, tip at the middle of the bottom edge, drawn from the left end to the right end", () => {
    const o = braceOutline([0, 0, 400, 40], "down");
    const v = vertices(o.d);
    expect(v[0]).toEqual([0, 0]);
    expect(v[v.length - 1]).toEqual([400, 0]);
    expect(v).toContainEqual([200, 40]);
    // every point lies in the band
    for (const [x, y] of v) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(400);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(40);
    }
    // four quarter arcs of radius depth/2 and the straight parts between them
    expect(close(o.length, 2 * Math.PI * 20 + 400 - 4 * 20)).toBe(true);
  });

  it("up: ends on the bottom edge, tip at the middle of the top edge, from left to right", () => {
    const v = vertices(braceOutline([0, 0, 400, 40], "up").d);
    expect(v[0]).toEqual([0, 40]);
    expect(v[v.length - 1]).toEqual([400, 40]);
    expect(v).toContainEqual([200, 0]);
  });

  it("right and left: from the top end to the bottom end, tip in the middle of the far edge", () => {
    const r = vertices(braceOutline([100, 200, 60, 300], "right").d);
    expect(r[0]).toEqual([100, 200]);
    expect(r[r.length - 1]).toEqual([100, 500]);
    expect(r).toContainEqual([160, 350]);
    const l = vertices(braceOutline([100, 200, 60, 300], "left").d);
    expect(l[0]).toEqual([160, 200]);
    expect(l[l.length - 1]).toEqual([160, 500]);
    expect(l).toContainEqual([100, 350]);
  });

  it("mirrored directions mirror the arcs", () => {
    expect(sweeps(braceOutline([0, 0, 400, 40], "down").d)).toEqual([0, 1, 1, 0]);
    expect(sweeps(braceOutline([0, 0, 400, 40], "up").d)).toEqual([1, 0, 0, 1]);
    // right: (u, v) -> (v, u) is a reflection; left: (u, v) -> (-v, u) a rotation
    expect(sweeps(braceOutline([0, 0, 40, 400], "right").d)).toEqual([1, 0, 0, 1]);
    expect(sweeps(braceOutline([0, 0, 40, 400], "left").d)).toEqual([0, 1, 1, 0]);
  });

  it("a brace deeper than half its length keeps its ends and tip (straight runs fill the depth)", () => {
    const o = braceOutline([0, 0, 40, 100], "down");
    const v = vertices(o.d);
    expect(v[0]).toEqual([0, 0]);
    expect(v[1]).toEqual([0, 80]); // a straight run at each end takes the extra depth
    expect(v).toContainEqual([20, 100]);
    expect(v[v.length - 1]).toEqual([40, 0]);
    // radius = length / 4 = 10: arcs 2 pi 10, no horizontal run, two end runs of 100 - 20
    expect(close(o.length, 2 * Math.PI * 10 + 2 * 80)).toBe(true);
  });

  it("with text: the band runs along the edge opposite to direction, as deep as the font size, the text beyond the tip", () => {
    expect(braceLayout([0, 0, 400, 200], "down", 32, true)).toEqual({ band: [0, 0, 400, 32], rest: [0, 32, 400, 168] });
    expect(braceLayout([0, 0, 400, 200], "up", 32, true)).toEqual({ band: [0, 168, 400, 32], rest: [0, 0, 400, 168] });
    expect(braceLayout([0, 0, 200, 400], "right", 32, true)).toEqual({ band: [0, 0, 32, 400], rest: [32, 0, 168, 400] });
    expect(braceLayout([0, 0, 200, 400], "left", 32, true)).toEqual({ band: [168, 0, 32, 400], rest: [0, 0, 168, 400] });
    // at most the whole box; without text the band is the whole box
    expect(braceLayout([0, 0, 400, 20], "down", 32, true)).toEqual({ band: [0, 0, 400, 20], rest: [0, 20, 400, 0] });
    expect(braceLayout([0, 0, 400, 200], "down", 32, false)).toEqual({ band: [0, 0, 400, 200], rest: null });
  });
});

describe("polylines", () => {
  const pts = [0, 0, 300, 0, 300, 400];

  it("reads number lists and typed arrays; bounds of the points", () => {
    expect(pointsOf([1, 2, 3, 4])).toEqual([1, 2, 3, 4]);
    expect(pointsOf({ data: new Float32Array([1, 2, 3, 4]), shape: [4], dtype: "float32" })).toEqual([1, 2, 3, 4]);
    expect(pointsOf([1, 2, 3])).toBeNull();
    expect(pointsOf(null)).toBeNull();
    expect(pointsOf([1, "a", 3, 4])).toBeNull();
    expect(boundsOf(pts)).toEqual([0, 0, 300, 400]);
  });

  it("lengths, open and closed", () => {
    expect(polylineLength(pts, false)).toBe(700);
    expect(polylineLength(pts, true)).toBe(1200);
    const closed = polylineOutline(pts, true);
    expect(closed.d).toBe("M0,0 L300,0 L300,400 Z");
    expect(closed.length).toBe(1200);
    expect(polylineOutline(pts, false).d).toBe("M0,0 L300,0 L300,400");
  });

  it("cuts a polyline between two arc lengths", () => {
    expect(cutPolyline(pts, 0, 700)).toEqual(pts);
    expect(cutPolyline(pts, 0, 150)).toEqual([0, 0, 150, 0]);
    expect(cutPolyline(pts, 100, 500)).toEqual([100, 0, 300, 0, 300, 200]);
    expect(cutPolyline(pts, 300, 700)).toEqual([300, 0, 300, 400]);
    expect(cutPolyline(pts, 400, 300)).toEqual([]);
  });
});

describe("heads and dashes (as connectors)", () => {
  it("head length is max(10, 4.5 w), half-width 0.45 L, the line shortened by 0.8 L", () => {
    expect(headLength(1)).toBe(10);
    expect(headLength(2)).toBe(10);
    expect(headLength(4)).toBe(18);
    expect(HEAD_HALF_WIDTH).toBe(0.45);
    expect(HEAD_SHORTEN).toBe(0.8);
    // a head pointing right with its tip at (100, 50): base 18 behind, half-width 8.1
    expect(vertices(headPath({ x: 100, y: 50 }, 0, 18))).toEqual([
      [100, 50],
      [82, 58.1],
      [82, 41.9],
    ]);
  });

  it("dashes are 3 w on and 2.5 w off", () => {
    expect(DASH_ON).toBe(3);
    expect(DASH_OFF).toBe(2.5);
    expect(dashArray(100, 1, 2, true)).toBe("6 5");
    expect(dashArray(100, 1, 2, false)).toBeNull();
  });

  it("progress draws the first fraction of the outline; with dashes the pattern stops there", () => {
    expect(dashArray(600, 0.25, 2, false)).toBe("150 600");
    expect(dashArray(600, 0, 2, false)).toBe("0 600");
    // 14 px of a 2 px dashed outline: 6 on, 5 off, 3 on (the dash cut there), then off for the rest
    expect(dashArray(600, 14 / 600, 2, true)).toBe("6 5 3 600");
    expect(dashArray(600, 13 / 600, 2, true)).toBe("6 5 2 600");
    // ending inside a gap: the last dash is whole
    expect(dashArray(600, 20 / 600, 2, true)).toBe("6 5 6 600");
    expect(dashArray(600, 8 / 600, 2, true)).toBe("6 600");
  });
});

describe("line and arrow drawing", () => {
  it("heads at the ends named, pointing along the first or last segment; the line shortened under them", () => {
    const g = lineDrawing([0, 0, 100, 0, 100, 100], 1, "both", 2);
    const L = 10;
    expect(g.shaft).toEqual([0.8 * L, 0, 100, 0, 100, 100 - 0.8 * L]);
    expect(g.heads).toHaveLength(2);
    const [start, end] = g.heads;
    expect(start.tip).toEqual({ x: 0, y: 0 });
    expect(close(start.angle, Math.PI)).toBe(true); // points back along the first segment
    expect(end.tip).toEqual({ x: 100, y: 100 });
    expect(close(end.angle, Math.PI / 2)).toBe(true); // along the last segment (down)
    expect(lineDrawing([0, 0, 100, 0], 1, "none", 2).heads).toEqual([]);
    expect(lineDrawing([0, 0, 100, 0], 1, "none", 2).shaft).toEqual([0, 0, 100, 0]);
    expect(lineDrawing([0, 0, 100, 0], 1, "start", 2).heads.map((h) => h.tip)).toEqual([{ x: 0, y: 0 }]);
  });

  it("progress draws from the first point; heads sit at the ends of the drawn part, none at 0", () => {
    const g = lineDrawing([0, 0, 100, 0, 100, 100], 0.75, "end", 2);
    expect(g.heads.map((h) => h.tip)).toEqual([{ x: 100, y: 50 }]);
    expect(close(g.heads[0].angle, Math.PI / 2)).toBe(true);
    expect(g.shaft).toEqual([0, 0, 100, 0, 100, 42]);
    const zero = lineDrawing([0, 0, 100, 0], 0, "both", 2);
    expect(zero.heads).toEqual([]);
    expect(zero.shaft).toEqual([]);
    // shorter than the heads: no shaft, the heads still drawn
    const tiny = lineDrawing([0, 0, 100, 0], 0.1, "both", 2);
    expect(tiny.shaft).toEqual([]);
    expect(tiny.heads).toHaveLength(2);
  });

  it("skips zero-length segments when finding a head's direction", () => {
    const g = lineDrawing([0, 0, 0, 0, 0, 100, 0, 100], 1, "both", 2);
    expect(close(g.heads[0].angle, -Math.PI / 2)).toBe(true);
    expect(close(g.heads[1].angle, Math.PI / 2)).toBe(true);
  });
});

describe("text areas", () => {
  const i = SHAPE_TEXT_INSET * 32;
  it("a rect: the box inset by 0.3 times the font size", () => {
    expect(SHAPE_TEXT_INSET).toBe(0.3);
    expect(textArea("rect", [0, 0, 200, 100], 32, "down", true)).toEqual([i, i, 200 - 2 * i, 100 - 2 * i]);
  });
  it("an ellipse: the rectangle w / sqrt 2 by h / sqrt 2 centred in the box, inset", () => {
    const [x, y, w, h] = textArea("ellipse", [0, 0, 200, 100], 32, "down", true);
    expect(close(w, 200 / Math.SQRT2 - 2 * i)).toBe(true);
    expect(close(h, 100 / Math.SQRT2 - 2 * i)).toBe(true);
    expect(close(x + w / 2, 100)).toBe(true);
    expect(close(y + h / 2, 50)).toBe(true);
  });
  it("a brace: the rest of the box beyond the tip, inset", () => {
    expect(textArea("brace", [0, 0, 400, 200], 32, "down", true)).toEqual([i, 32 + i, 400 - 2 * i, 168 - 2 * i]);
  });
  it("never negative", () => {
    expect(textArea("rect", [0, 0, 10, 10], 32, "down", true)).toEqual([5, 5, 0, 0]);
  });
});

describe("callout leader", () => {
  const box: [number, number, number, number] = [100, 100, 400, 100];
  it("from the midpoint of the side of the box that faces the target point", () => {
    expect(calloutLeader(box, { x: 900, y: 160 }, 1)).toEqual({ x1: 500, y1: 150, x2: 900, y2: 160 });
    expect(calloutLeader(box, { x: 0, y: 140 }, 1)).toEqual({ x1: 100, y1: 150, x2: 0, y2: 140 });
    expect(calloutLeader(box, { x: 300, y: 600 }, 1)).toEqual({ x1: 300, y1: 200, x2: 300, y2: 600 });
    // a wide box: a target below and to the right is reached through the bottom side
    expect(calloutLeader(box, { x: 600, y: 350 }, 1)).toEqual({ x1: 300, y1: 200, x2: 600, y2: 350 });
  });
  it("progress draws it from the box towards the target", () => {
    expect(calloutLeader(box, { x: 900, y: 150 }, 0.5)).toEqual({ x1: 500, y1: 150, x2: 700, y2: 150 });
  });
});

describe("highlight box", () => {
  it("the box of l, t, r, b anchor points; grown by pad", () => {
    expect(anchorBox({ x: 10, y: 25 }, { x: 50, y: 20 }, { x: 90, y: 25 }, { x: 50, y: 30 })).toEqual([10, 20, 80, 10]);
    expect(growBox([10, 20, 80, 10], 8)).toEqual([2, 12, 96, 26]);
    // a point gives a zero-size box: the frame is 2 pad square
    expect(growBox(anchorBox({ x: 5, y: 5 }, { x: 5, y: 5 }, { x: 5, y: 5 }, { x: 5, y: 5 }), 8)).toEqual([-3, -3, 16, 16]);
  });
});
