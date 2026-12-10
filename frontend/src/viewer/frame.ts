// The frame of a viewer (docs/contract.md section 7, "Framing"; 0.2.0). The camera fits the scene
// bounds, measured once; they are measured on the geometry of position 0 of the viewer's slide (the
// slide's initial state) whatever position the page arrives at, so a shot, a print page, a
// presenter picture or a reload at a later position frames as the deck reached by clicking does.
// When the param values the page arrived with differ from the initial ones, the bounds come from the
// scene objects read at the initial values in scratch items (nothing is drawn, nothing is set).

import { Box3, Group, Vector3 } from "three";
import type { SceneObject } from "@/contract/types";
import { resolve } from "@/core/resolve";
import type { ParamValue } from "@/core/store";
import { BodiesItem } from "./bodies";
import type { Bounds } from "./camera";
import { expandObjects, type FieldEnv } from "./fields";
import { createLeaf, type Item, type ItemEnv, type LeafObject } from "./objects";

/** The bounds of what items hold now (their axis-aligned box, centre and half diagonal); null when empty. */
export function boundsOf(items: Iterable<Item>): Bounds | null {
  const box = new Box3();
  for (const item of items) item.expandBounds(box, null);
  if (box.isEmpty()) return null;
  const center = box.getCenter(new Vector3());
  const radius = box.min.distanceTo(box.max) / 2;
  return {
    center: [center.x, center.y, center.z],
    radius: radius > 1e-9 ? radius : 1,
    min: [box.min.x, box.min.y, box.min.z],
    max: [box.max.x, box.max.y, box.max.z],
  };
}

const own = (values: Record<string, ParamValue>, name: string) => Object.prototype.hasOwnProperty.call(values, name);

/** A read-only view of the params that gives `values` for the params they name and the store's values for the others. */
export function paramsAt(params: FieldEnv["params"], values: Record<string, ParamValue>): FieldEnv["params"] {
  const get = (name: string): ParamValue => (own(values, name) ? values[name] : params.get(name));
  return {
    get,
    coordinate: (name, value) => params.coordinate(name, value === undefined ? get(name) : value),
    getLive: (id) => params.getLive(id),
  };
}

/** True when a param named in `values` holds another value in `params`. */
export function differsFrom(params: FieldEnv["params"], values: Record<string, ParamValue>): boolean {
  for (const name of Object.keys(values)) {
    try {
      if (params.get(name) !== values[name]) return true;
    } catch {
      // a param the store does not know: nothing to compare
    }
  }
  return false;
}

/**
 * The bounds of a viewer's `objects` read at the param values `values` (the others at the store's):
 * scratch items are created, measured and disposed; nothing is drawn and no param is set. Null when
 * the objects hold no geometry there.
 */
export function boundsAt(objects: unknown, env: ItemEnv, values: Record<string, ParamValue>): Bounds | null {
  const params = paramsAt(env.params, values);
  const scratch: ItemEnv = {
    ...env,
    params,
    resolve: (value) => resolve(value, { params, buffers: env.buffers }),
    report: () => undefined, // the real items report their own problems
    labelLayer: null,
  };
  const group = new Group();
  const items: Item[] = [];
  try {
    for (const spec of expandObjects(objects, scratch).objects as SceneObject[]) {
      if (spec.kind === "bodies") {
        const item = new BodiesItem(spec, scratch, group);
        item.update(spec);
        items.push(item);
      } else {
        const item = createLeaf(spec as LeafObject, scratch, group);
        if (item) items.push(item);
      }
    }
    return boundsOf(items);
  } finally {
    for (const item of items) item.dispose();
  }
}
