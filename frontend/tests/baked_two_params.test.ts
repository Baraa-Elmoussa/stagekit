// A computed value baked over two params gives nested tracks (contract section 2): a step track over
// `a` whose list samples are linear tracks over `b`. Plot series and viewer fields both read them.
import { describe, expect, it } from "vitest";
import type { StagekitDocument } from "@/contract/types";
import { BufferCache } from "@/core/buffers";
import { resolve } from "@/core/resolve";
import { itemSamplesChanged, readSeries, sampleChannel, type DataEnv, type TrackChannel } from "@/plot/data";
import { BufferField } from "@/viewer/fields";
import { loadFixture, makeStore } from "./helpers";

function find(node: StagekitDocument["slides"][number]["root"], type: string): { props: Record<string, unknown> } | null {
  if (node.type === type) return node as never;
  for (const child of node.children) {
    const hit = find(child as never, type);
    if (hit) return hit;
  }
  return null;
}

function setup() {
  const doc = loadFixture("baked_two_params");
  const params = makeStore(doc.params);
  const buffers = new BufferCache(doc.buffers);
  const warnings: string[] = [];
  const env: DataEnv = {
    buffer: (id) => buffers.get(id),
    live: () => undefined,
    coordinate: (p) => params.coordinate(p),
    warn: (m) => warnings.push(m),
  };
  return { doc, params, buffers, warnings, env, root: doc.slides[0].root };
}

const line = (a: number, b: number) => [0, 0.25, 0.5, 0.75, 1].map((x) => a * x + b);

describe("a value baked over two params (nested tracks)", () => {
  it("is read by the plot: the inner track's param redraws, the outer one switches the data", () => {
    const { params, warnings, env, root } = setup();
    const items = find(root, "plot")!.props.series as unknown[];
    for (const [a, b] of [[0.5, 0.5], [1, 0.25], [0, 0.75], [0.5, 0.1]]) {
      params.set("a", a);
      params.set("b", b);
      const data = readSeries(items, env);
      expect(data.series).toHaveLength(1);
      const y = data.series[0].y as TrackChannel;
      expect(y.kind).toBe("track");
      expect(y.param).toBe("b");
      expect(data.series[0].params).toEqual(["b"]); // a tick of b redraws this series
      expect(data.dataParams.has("a")).toBe(true); // a change of a re-reads the data
      expect(Array.from(sampleChannel(y, params.coordinate("b")))).toEqual(line(a, b).map((v) => expect.closeTo(v, 5)));
      // the axes cover every sample of both params (they do not jump when a or b moves)
      expect(data.yExtent.min).toBeCloseTo(0);
      expect(data.yExtent.max).toBeCloseTo(2);
    }
    expect(warnings).toEqual([]);
    params.set("a", 0.5);
    const data = readSeries(items, env);
    params.set("a", 0.6); // same outer sample (step): no switch
    expect(itemSamplesChanged(items, data, env)).toBe(false);
    params.set("a", 1);
    expect(itemSamplesChanged(items, data, env)).toBe(true);
  });

  it("is read by the viewer's buffer fields", () => {
    const { params, buffers, root } = setup();
    const objects = find(root, "viewer")!.props.objects as { positions: unknown }[];
    const env = { params, buffers, resolve: (v: unknown) => resolve(v, { params, buffers }), report: () => {} };
    const field = new BufferField();
    for (const [a, b] of [[1, 0.25], [0.5, 0.5], [0, 1]]) {
      params.set("a", a);
      params.set("b", b);
      field.read(objects[0].positions, env);
      const z = Array.from(field.array!.data).filter((_, k) => k % 3 === 2);
      expect([...z].sort()).toEqual([0, 0, a, b].sort().map((v) => expect.closeTo(v, 5)));
    }
  });
});
