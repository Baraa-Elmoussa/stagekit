// The frame of a viewer (contract section 7, 0.2.0): the scene bounds the camera fits are measured
// on the geometry of position 0 of the viewer's slide, whatever position the page arrives at, so a
// shot, a print page or a picture of a later position frames as the deck reached by clicking does.
// The bounds come from the scene objects read at the slide's initial param values, without drawing.
import { Group } from "three";
import { describe, expect, it } from "vitest";
import type { SceneObject, StagekitDocument } from "@/contract/types";
import { BufferCache } from "@/core/buffers";
import { slideState } from "@/core/deck";
import { resolve } from "@/core/resolve";
import type { ParamStore } from "@/core/store";
import { BodiesItem } from "@/viewer/bodies";
import { expandObjects } from "@/viewer/fields";
import { boundsAt, boundsOf, paramsAt } from "@/viewer/frame";
import { createLeaf, type Item, type ItemEnv } from "@/viewer/objects";
import { DEFAULT_THEME } from "@/viewer/theme";
import { loadFixture, makeStore } from "./helpers";
import "@/viewer";

function envFor(doc: StagekitDocument, params: ParamStore): ItemEnv {
  const buffers = new BufferCache(doc.buffers);
  return {
    params,
    buffers,
    resolve: (value) => resolve(value, { params, buffers }),
    report: () => undefined,
    theme: { ...DEFAULT_THEME },
    pixelScale: 1,
    hiddenEdges: false,
    labelLayer: null,
  };
}

function objectsOf(doc: StagekitDocument): unknown {
  const find = (node: { type: string; props: Record<string, unknown>; children: unknown[] }): unknown => {
    if (node.type === "viewer") return node.props.objects;
    for (const child of node.children as (typeof node)[]) {
      const hit = find(child);
      if (hit) return hit;
    }
    return null;
  };
  return find(doc.slides[0].root as never);
}

/** The items of a viewer as it draws them at the store's current values. */
function itemsAt(objects: unknown, env: ItemEnv): Item[] {
  const group = new Group();
  return expandObjects(objects, env).objects.map((spec: SceneObject) => {
    if (spec.kind === "bodies") {
      const item = new BodiesItem(spec, env, group);
      item.update(spec);
      return item;
    }
    return createLeaf(spec as never, env, group)!;
  });
}

describe("the frame of a viewer", () => {
  it("is measured at the slide's initial param values, not at the values the page arrived with", () => {
    const doc = loadFixture("rigid_bodies"); // a step plays `increment` to its last frame: the blocks move
    const store = makeStore(doc.params);
    const env = envFor(doc, store);
    const objects = objectsOf(doc);
    const atStart = boundsOf(itemsAt(objects, env))!;
    store.set("increment", 23); // arrived at position 1
    const atEnd = boundsOf(itemsAt(objects, env))!;
    expect(atEnd.center).not.toEqual(atStart.center); // the geometry moved: the old frame depended on it
    const initial = slideState(doc, 0, 0).params;
    expect(initial).toEqual({ increment: 0 });
    const framed = boundsAt(objects, env, initial)!;
    expect(framed.center).toEqual(atStart.center);
    expect(framed.radius).toBeCloseTo(atStart.radius, 12);
    expect(framed.min).toEqual(atStart.min);
    expect(framed.max).toEqual(atStart.max);
    expect(store.get("increment")).toBe(23); // nothing was set
  });

  it("paramsAt reads the given values, the store for the others", () => {
    const store = makeStore({
      a: { kind: "slider", label: "a", value: 0.5, min: 0, max: 1, step: 0.1 },
      s: { kind: "select", label: "s", value: "x", options: ["x", "y", "z"] },
    });
    store.set("a", 0.9);
    const view = paramsAt(store, { s: "z" });
    expect(view.get("a")).toBe(0.9);
    expect(view.get("s")).toBe("z");
    expect(view.coordinate("s")).toBe(2);
    expect(view.coordinate("a")).toBe(0.9);
    expect(view.coordinate("s", "y")).toBe(1);
  });

  it("an empty scene has no bounds", () => {
    const doc = loadFixture("rigid_bodies");
    const env = envFor(doc, makeStore(doc.params));
    expect(boundsAt([], env, {})).toBeNull();
    expect(boundsOf([])).toBeNull();
  });
});
