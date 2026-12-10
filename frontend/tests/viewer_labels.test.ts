// @vitest-environment jsdom
// WP4: HTML labels positioned by projecting their anchor (also inside a posed body), and the pose
// morph of rigid bodies between two slides.
import { Group, Matrix4, OrthographicCamera, Scene } from "three";
import { describe, expect, it } from "vitest";
import type { BodiesObject, LabelObject } from "@/contract/types";
import { BufferCache } from "@/core/buffers";
import { resolve } from "@/core/resolve";
import { BodiesItem } from "@/viewer/bodies";
import { applyCamera } from "@/viewer/camera";
import { setMatrixFromRowMajor, writeRowMajor } from "@/viewer/matrix";
import { NO_STYLES, type ItemEnv } from "@/viewer/objects";
import { screwInterpolate } from "@/viewer/screw";
import { DEFAULT_THEME } from "@/viewer/theme";
import { createPinia, setActivePinia } from "pinia";
import { useParamStore } from "@/core/store";

function setup() {
  setActivePinia(createPinia());
  const params = useParamStore();
  params.init({});
  const buffers = new BufferCache();
  const layer = document.createElement("div");
  const env: ItemEnv = {
    params,
    buffers,
    resolve: (value) => resolve(value, { params, buffers }),
    report: () => {},
    theme: { ...DEFAULT_THEME, labelSize: 20 },
    pixelScale: 1,
    hiddenEdges: false,
    labelLayer: layer,
  };
  return { env, layer, buffers };
}

const label = (fields: Partial<LabelObject>): LabelObject => ({
  kind: "label", name: "tag", visible: true, opacity: 1, color: null, position: [1, 0, 0], text: "hinge", size: null, align: "center", offset: [0, 0], ...fields,
});

/** Row-major pose: rotation by `angle` about +z. */
function rotZ(angle: number): number[] {
  const out = new Array<number>(16);
  writeRowMajor(new Matrix4().makeRotationZ(angle), out);
  return out;
}

/** [x px, y px] of the top-left corner of a label's text box (its transform; CSS normalises "0px" away). */
function placement(el: HTMLElement): [number, number] {
  const [first] = el.style.transform.match(/translate\([^)]*\)/g)!;
  const px = first.slice(10, -1).split(",").map((v) => parseFloat(v));
  return [px[0], px[1] ?? 0];
}

function topCamera(): OrthographicCamera {
  const camera = new OrthographicCamera();
  // top view, target at the origin, fit 1, a 200 x 200 viewport: world (x, y) -> px (100 + 100x, 100 - 100y)
  applyCamera(camera, { target: [0, 0, 0], zoom: 1, azimuth: -90, elevation: 90 }, { center: [0, 0, 0], radius: 1 }, 200, 200, 1);
  return camera;
}

/** A plain label item projected with the top camera. */
function projected(fields: Partial<LabelObject>) {
  const { env, layer } = setup();
  const spec: BodiesObject = { kind: "bodies", name: "bb", visible: true, opacity: 1, color: null, bodies: [{ name: "b0", objects: [label(fields)] }], poses: null };
  const scene = new Scene();
  const item = new BodiesItem(spec, env, scene);
  item.update(spec);
  item.applyStyles(NO_STYLES, NO_STYLES, 1, "b");
  scene.updateMatrixWorld(true);
  item.project(topCamera(), 200, 200);
  return { el: layer.children[0] as HTMLElement, item };
}

describe("labels", () => {
  it("sit on the projected anchor of a posed body, written as a transform only", () => {
    const { env, layer, buffers } = setup();
    buffers.put("pose", "float32", [1, 4, 4], new Float32Array(rotZ(Math.PI / 2)));
    const spec: BodiesObject = {
      kind: "bodies", name: "bb", visible: true, opacity: 1, color: null,
      bodies: [{ name: "b0", objects: [label({ align: "center", position: [0.5, 0, 0] }), label({ name: "up", align: "above", offset: [5, 0], text: "up", position: [0.5, 0, 0] })] }],
      poses: { $ref: "pose" },
    };
    const scene = new Scene();
    const item = new BodiesItem(spec, env, scene);
    item.update(spec);
    item.applyStyles(NO_STYLES, NO_STYLES, 1, "b");
    scene.updateMatrixWorld(true);
    item.project(topCamera(), 200, 200);
    const [center, above] = [...layer.children] as HTMLElement[];
    expect(center.textContent).toBe("hinge");
    // rest (0.5, 0, 0) rotated by 90 degrees about z is (0, 0.5, 0): px (100, 50); the text box
    // (no layout in jsdom: 0.6 x size per character by 1.2 x size, 60 x 24) is centred on it
    expect(placement(center)).toEqual([70, 38]);
    // above: the box (24 x 24) ends a small gap (0.3 x size) above the anchor; offset in logical px
    expect(placement(above)).toEqual([105 - 12, 50 - 6 - 24]);
    expect(center.style.fontSize).toBe("20px");
    expect(center.style.color).toBe("rgb(17, 17, 17)");
    item.dispose();
    expect(layer.children).toHaveLength(0);
  });

  it("hide with their object's style and come back", () => {
    const { env, layer } = setup();
    const scene = new Scene();
    const item = new BodiesItem({ kind: "bodies", name: "bb", visible: true, opacity: 1, color: null, bodies: [{ name: "b0", objects: [label({})] }], poses: null }, env, scene);
    item.update({ kind: "bodies", name: "bb", visible: true, opacity: 1, color: null, bodies: [{ name: "b0", objects: [label({})] }], poses: null });
    const styles = new Map([["b0", { visible: false, color: "#ff0000" }]]);
    item.applyStyles(styles, styles, 1, "b");
    const el = layer.children[0] as HTMLElement;
    expect(el.style.visibility).toBe("hidden");
    expect(el.style.color).toBe("rgb(255, 0, 0)");
    item.applyStyles(NO_STYLES, NO_STYLES, 1, "b");
    // shown = no inline visibility at all (it inherits): an explicit "visible" would show the
    // label through a hidden slide
    expect(el.style.visibility).toBe("");
  });

  it("never write visibility: visible, so a hidden slide hides them", () => {
    const { el } = projected({ position: [0.5, 0, 0] });
    expect(el.style.visibility).toBe("");
    const layer = document.createElement("div");
    layer.style.visibility = "hidden";
    layer.appendChild(el);
    document.body.appendChild(layer);
    expect(getComputedStyle(el).visibility).toBe("hidden");
    layer.remove();
  });
});

describe("labels at the edge of the viewer", () => {
  it("keep their text inside the viewer box when the anchor is inside", () => {
    // the anchor (1, 0, 0) is on the right edge (px 200, 100): the centred box would stick out by 30 px
    const right = projected({ position: [1, 0, 0] });
    expect(right.el.style.visibility).toBe("");
    expect(placement(right.el)).toEqual([200 - 60, 100 - 12]);
    // at the top left corner the box is pushed right and down
    const corner = projected({ position: [-1, 1, 0], align: "left" });
    expect(placement(corner.el)).toEqual([0, 0]);
  });

  it("hide when the anchor projects outside the viewer box", () => {
    const outside = projected({ position: [1.2, 0, 0] });
    expect(outside.el.style.visibility).toBe("hidden");
    const above = projected({ position: [0, 1.01, 0] });
    expect(above.el.style.visibility).toBe("hidden");
  });

  it("report their text box for fitting", () => {
    const { item } = projected({ position: [0.5, 0, 0], align: "right", offset: [2, 0] });
    const out: import("@/viewer/camera").LabelExtent[] = [];
    item.labelExtents(out, null);
    // right: the text starts a gap (6 px) right of the anchor, offset by 2 px; 60 x 24
    expect(out).toEqual([{ anchor: [0.5, 0, 0], minX: 8, maxX: 68, minY: -12, maxY: 12 }]);
  });
});

describe("pose morph", () => {
  it("screws every body from the old viewer's poses to its own and ends exactly there", () => {
    const { env, buffers } = setup();
    const target = rotZ(1.2);
    target[3] = 2;
    buffers.put("pose", "float32", [1, 4, 4], new Float32Array(target));
    const spec: BodiesObject = { kind: "bodies", name: "bb", visible: true, opacity: 1, color: null, bodies: [{ name: "b0", objects: [label({})] }], poses: { $ref: "pose" } };
    const item = new BodiesItem(spec, env, new Group());
    item.update(spec);
    const from = new Float32Array(rotZ(0));
    expect(item.morphFrom(from, 1000, "linear", 0)).toBe(true);
    expect(item.stepMorph(500)).toBe(true);
    const half = new Float64Array(16);
    screwInterpolate(from, 0, new Float32Array(target), 0, 0.5, half, 0);
    const g = item.root.children[0] as Group;
    const expected = setMatrixFromRowMajor(new Matrix4(), half);
    g.matrix.elements.forEach((v, k) => expect(Math.abs(v - expected.elements[k])).toBeLessThan(1e-6));
    expect(item.stepMorph(1000)).toBe(false);
    const end = setMatrixFromRowMajor(new Matrix4(), new Float32Array(target));
    expect(g.matrix.elements).toEqual(end.elements);
    expect([...item.snapshotPoses()]).toEqual([...new Float32Array(target)]);
    // a snapshot of another body count does not pair
    expect(item.morphFrom(new Float32Array(32), 1000, "linear", 0)).toBe(false);
  });
});

describe("the box a highlight frames around a part of a viewer (WP17)", () => {
  it("a label: its text box as drawn; a body: its posed bounding box; a world box projected and cut to the viewport", async () => {
    const { Box3, Vector3 } = await import("three");
    const { projectedBox } = await import("@/viewer/controller");
    const { LabelItem } = await import("@/viewer/objects");
    const { env, buffers } = setup();
    buffers.put("pose", "float32", [1, 4, 4], new Float32Array(rotZ(Math.PI / 2)));
    const spec: BodiesObject = {
      kind: "bodies", name: "bb", visible: true, opacity: 1, color: null,
      bodies: [{ name: "b0", objects: [label({ name: "tip", position: [0.5, 0, 0] }), label({ name: "far", position: [0.9, 0, 0], text: "x" })] }],
      poses: { $ref: "pose" },
    };
    const scene = new Scene();
    const item = new BodiesItem(spec, env, scene);
    item.update(spec);
    item.applyStyles(NO_STYLES, NO_STYLES, 1, "b");
    scene.updateMatrixWorld(true);
    const tip = item.labelPart("tip")!;
    expect(tip).toBeInstanceOf(LabelItem);
    expect(tip.screenBox()).toBeNull(); // not projected yet
    item.project(topCamera(), 200, 200);
    // as in "labels": the text box 60 x 24 centred on px (100, 50)
    expect(tip.screenBox()).toEqual([70, 38, 60, 24]);
    expect(item.labelPart("b0")).toBeNull();
    // the body's bounding box, posed: its labels' anchors (0.5, 0, 0) and (0.9, 0, 0) turned about z
    const box = new Box3();
    expect(item.boundsOfPart("b0", box)).toBe(true);
    expect(box.min.toArray().map((v) => +v.toFixed(6))).toEqual([0, 0.5, 0]);
    expect(box.max.toArray().map((v) => +v.toFixed(6))).toEqual([0, 0.9, 0]);
    expect(item.boundsOfPart("nope", new Box3())).toBe(false);
    // projected with the top camera into a 200 x 200 viewer at (300, 100) of the canvas
    const near = (box: number[] | null) => box?.map((v) => +v.toFixed(6));
    expect(near(projectedBox(new Box3(new Vector3(-0.5, -0.25, 0), new Vector3(0.5, 0.25, 1)), topCamera(), [300, 100], 200, 200))).toEqual([350, 175, 100, 50]);
    // cut to the viewer box
    expect(near(projectedBox(new Box3(new Vector3(0.5, -0.5, 0), new Vector3(3, 0.5, 0)), topCamera(), [0, 0], 200, 200))).toEqual([150, 50, 50, 100]);
    expect(projectedBox(new Box3(new Vector3(5, 5, 0), new Vector3(6, 6, 0)), topCamera(), [0, 0], 200, 200)).toBeNull();
  });
});
