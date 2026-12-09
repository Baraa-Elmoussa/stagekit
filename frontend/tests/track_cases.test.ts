// Python's Track.sample is the reference of sampleTrack (docs/contract.md section 2): the cases in
// tests/fixtures/frames/track_cases.json are written by tests/make_fixtures.py from Python.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BufferCache, type NDArray } from "@/core/buffers";
import { sampleTrack } from "@/core/resolve";
import type { Buffer as BufferEntry, TrackBody } from "@/contract/types";
import { FIXTURES, makeStore } from "./helpers";

interface Case {
  name: string;
  track: TrackBody;
  x: number;
  expected: unknown;
}

const raw = JSON.parse(readFileSync(`${FIXTURES}frames/track_cases.json`, "utf8")) as {
  buffers: Record<string, BufferEntry>;
  cases: Case[];
};

describe("sampleTrack agrees with Python's Track.sample", () => {
  const buffers = new BufferCache(raw.buffers);
  const params = makeStore({ r: { kind: "slider", label: "", value: 0, min: 0, max: 4, step: 0.1 } });
  it("has cases for buffers of every kind, lists, colours and steps", () => {
    expect(new Set(raw.cases.map((c) => c.name)).size).toBeGreaterThanOrEqual(12);
  });
  for (const c of raw.cases) {
    it(`${c.name} at ${c.x}`, () => {
      const got = sampleTrack(c.track, c.x, { params, buffers });
      const expected = c.expected as { dtype?: string; shape?: number[]; data?: number[] };
      if (expected && typeof expected === "object" && "dtype" in expected) {
        const array = got as NDArray;
        expect(array.dtype).toBe(expected.dtype);
        expect([...array.shape]).toEqual(expected.shape);
        const data = Array.from(array.data as ArrayLike<number>);
        expect(data.length).toBe(expected.data!.length);
        data.forEach((v, k) => expect(v).toBeCloseTo(expected.data![k], 6));
      } else if (typeof c.expected === "number") {
        expect(got as number).toBeCloseTo(c.expected, 9);
      } else {
        expect(got).toEqual(c.expected);
      }
    });
  }
});
