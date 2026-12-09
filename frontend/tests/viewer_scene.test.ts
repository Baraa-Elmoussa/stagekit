// WP4: scene objects without WebGL: field reading (buffer identity, track sampling into persistent
// arrays), dynamic objects lists, rigid bodies writing their matrices, in-place updates, dispose.
import { Box3, BufferAttribute, BufferGeometry, Group, Matrix4, Mesh, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import type { BodiesObject, MeshObject, SceneObject, StagekitDocument } from "@/contract/types";
import { BufferCache } from "@/core/buffers";
import { resolve } from "@/core/resolve";
import type { ParamStore } from "@/core/store";
import { BodiesItem } from "@/viewer/bodies";
import { BufferField, expandObjects, sameValue, type FieldEnv } from "@/viewer/fields";
import { poseIndex, setMatrixFromRowMajor } from "@/viewer/matrix";
import { createLeaf, NO_STYLES, type ItemEnv, type MeshItem } from "@/viewer/objects";
import { screwInterpolateMany } from "@/viewer/screw";
import { DEFAULT_THEME } from "@/viewer/theme";
import { loadFixture, makeStore } from "./helpers";
import "@/viewer";

function envFor(doc: StagekitDocument, params: ParamStore = makeStore(doc.params)): ItemEnv & { warnings: string[] } {
  const buffers = new BufferCache(doc.buffers);
  const warnings: string[] = [];
  return {
    params,
    buffers,
    resolve: (value) => resolve(value, { params, buffers }),
    report: (_level, message) => warnings.push(message),
    theme: { ...DEFAULT_THEME },
    pixelScale: 2,
    hiddenEdges: true,
    labelLayer: null,
    warnings,
  };
}

function viewerObjects(doc: StagekitDocument): SceneObject[] {
  const find = (node: { type: string; props: Record<string, unknown>; children: unknown[] }): SceneObject[] | null => {
    if (node.type === "viewer") return node.props.objects as SceneObject[];
    for (const child of node.children as (typeof node)[]) {
      const hit = find(child);
      if (hit) return hit;
    }
    return null;
  };
  return find(doc.slides[0].root as never)!;
}

describe("buffer fields", () => {
  it("keeps buffer identity: a $ref reads as changed only when its id changes", () => {
    const doc = loadFixture("element_viewer");
    const env: FieldEnv = envFor(doc);
    const ids = Object.keys(doc.buffers);
    const field = new BufferField();
    expect(field.read({ $ref: ids[0] }, env)).toBe(true);
    const first = field.array;
    expect(field.read({ $ref: ids[0] }, env)).toBe(false);
    expect(field.array).toBe(first);
    expect(field.read({ $ref: ids[1] }, env)).toBe(true);
    expect(field.read(null, env)).toBe(true);
    expect(field.array).toBeNull();
    expect(field.read(null, env)).toBe(false);
  });

  it("samples a [S, N, 4, 4] screw track straight into one persistent array", () => {
    const doc = loadFixture("rigid_bodies");
    const params = makeStore(doc.params);
    const env = envFor(doc, params);
    const bodies = viewerObjects(doc)[0] as BodiesObject;
    const track = bodies.poses as { $track: { values: { $ref: string } } };
    const values = env.buffers.get(track.$track.values.$ref);
    const N = values.shape[1];
    const field = new BufferField();
    params.set("increment", 5.25);
    expect(field.read(bodies.poses, env)).toBe(true);
    const data = field.array!.data;
    const expected = new Float32Array(N * 16);
    screwInterpolateMany(values.data, poseIndex(5, 0, N, 0, 0), values.data, poseIndex(6, 0, N, 0, 0), N, 0.25, expected, 0);
    expect([...data]).toEqual([...expected]);
    expect(field.read(bodies.poses, env)).toBe(false);
    params.set("increment", 12);
    expect(field.read(bodies.poses, env)).toBe(true);
    expect(field.array!.data).toBe(data);
    expect([...data]).toEqual([...values.data.subarray(poseIndex(12, 0, N, 0, 0), poseIndex(13, 0, N, 0, 0))]);
  });
});

describe("objects lists", () => {
  it("flattens literal objects, $track over lists of objects and $live values", () => {
    const doc = loadFixture("element_viewer");
    const params = makeStore({ k: { kind: "time", label: "k", value: 0, frames: 2, fps: 1, loop: false } });
    const env = envFor(doc, params);
    const [a, b] = viewerObjects(doc);
    const items = [a, { $track: { param: "k", at: [0, 1], values: [[b], [a, b]], interp: "step" } }, { $live: { id: "live-1", params: ["k"] } }];
    let out = expandObjects(items, env);
    expect(out.objects.map((o) => o.name)).toEqual([a.name, b.name]);
    expect([...out.params]).toEqual(["k"]);
    expect([...out.live]).toEqual(["live-1"]);
    params.set("k", 1);
    params.setLive("live-1", [{ ...b, name: "from-python" }]);
    out = expandObjects(items, env);
    expect(out.objects.map((o) => o.name)).toEqual([a.name, a.name, b.name, "from-python"]);
  });

  it("compares dynamic values by buffer id and content", () => {
    expect(sameValue({ $ref: "b1" }, { $ref: "b1" })).toBe(true);
    expect(sameValue({ $ref: "b1" }, { $ref: "b2" })).toBe(false);
    expect(sameValue({ a: [1, { $ref: "x" }] }, { a: [1, { $ref: "x" }] })).toBe(true);
    expect(sameValue({ target: null, zoom: 1 }, { target: [0, 0, 0], zoom: 1 })).toBe(false);
  });
});

describe("rigid bodies", () => {
  it("writes the sampled poses into the body matrices (row-major on the wire, column-major in three)", () => {
    const doc = loadFixture("rigid_bodies");
    const params = makeStore(doc.params);
    const env = envFor(doc, params);
    const spec = viewerObjects(doc)[0] as BodiesObject;
    const scene = new Group();
    const item = new BodiesItem(spec, env, scene);
    item.update(spec);
    item.applyStyles(NO_STYLES, NO_STYLES, 1, "b");
    const values = env.buffers.get((spec.poses as { $track: { values: { $ref: string } } }).$track.values.$ref);
    const N = spec.bodies.length;
    expect(item.count).toBe(N);
    const groups = item.root.children as Group[];
    expect(groups).toHaveLength(N);
    for (const x of [0, 7.5, 23]) {
      params.set("increment", x);
      item.sample();
      const i = Math.floor(x);
      const expected = new Float32Array(N * 16);
      if (x === i) expected.set(values.data.subarray(poseIndex(i, 0, N, 0, 0), poseIndex(i + 1, 0, N, 0, 0)));
      else screwInterpolateMany(values.data, poseIndex(i, 0, N, 0, 0), values.data, poseIndex(i + 1, 0, N, 0, 0), N, x - i, expected, 0);
      for (let n = 0; n < N; n++) {
        const m = setMatrixFromRowMajor(new Matrix4(), expected, n * 16);
        expect(groups[n].matrix.elements).toEqual(m.elements);
      }
    }
    // Geometry is created once: sampling poses does not touch it.
    const mesh = groups[0].children[0].children.find((c) => c instanceof Mesh) as Mesh;
    const geometry = mesh.geometry;
    params.set("increment", 3.3);
    item.sample();
    expect(mesh.geometry).toBe(geometry);
    // Anchors: a body's centre follows its pose.
    const c = new Vector3();
    expect(item.centerOfPart("body0", c)).toBe(true);
    const box = new Box3();
    item.expandBounds(box, null);
    expect(box.containsPoint(c)).toBe(true);
    let disposed = 0;
    geometry.addEventListener("dispose", () => disposed++);
    item.dispose();
    expect(disposed).toBe(1);
    expect(scene.children).toHaveLength(0);
  });

  it("applies body styles to the parts and keeps the container colour as fallback", () => {
    const doc = loadFixture("rigid_bodies");
    const env = envFor(doc);
    const spec = { ...(viewerObjects(doc)[0] as BodiesObject), color: "#336699" };
    const item = new BodiesItem(spec, env, new Group());
    item.update(spec);
    const styles = new Map([["body1", { color: "#ff0000", opacity: 0.5 }]]);
    item.applyStyles(styles, styles, 1, "b");
    const groups = item.root.children as Group[];
    const material = (g: Group) => ((g.children[0].children.find((c) => c instanceof Mesh) as Mesh).material as unknown as { color: { getHexString(): string }; opacity: number });
    expect(material(groups[0]).color.getHexString()).toBe("336699");
    expect(material(groups[1]).color.getHexString()).toBe("ff0000");
    expect(material(groups[1]).opacity).toBe(0.5);
    // halfway through a style tween from none to that style
    item.applyStyles(NO_STYLES, styles, 0.5, "b");
    expect(material(groups[1]).opacity).toBe(0.75);
  });

  it("an interrupted style tween continues from the look on screen, not from its old target", () => {
    const doc = loadFixture("rigid_bodies");
    const env = envFor(doc);
    const spec = viewerObjects(doc)[0] as BodiesObject;
    const item = new BodiesItem(spec, env, new Group());
    item.update(spec);
    const material = (g: Group) => ((g.children[0].children.find((c) => c instanceof Mesh) as Mesh).material as unknown as { opacity: number });
    const groups = item.root.children as Group[];
    const half = new Map([["body1", { opacity: 0.5 }]]);
    const zero = new Map([["body1", { opacity: 0 }]]);
    item.applyStyles(NO_STYLES, NO_STYLES, 1, "b");
    // a tween to opacity 0 is a quarter done (opacity 0.75) when a step back to 0.5 starts
    item.applyStyles(NO_STYLES, zero, 0.25, "b");
    expect(material(groups[1]).opacity).toBeCloseTo(0.75);
    item.holdLook();
    item.applyStyles(zero, half, 0, "a");
    expect(material(groups[1]).opacity).toBeCloseTo(0.75); // no jump to 0 (the old target)
    item.applyStyles(zero, half, 0.5, "a");
    expect(material(groups[1]).opacity).toBeCloseTo(0.625);
    item.applyStyles(zero, half, 1, "a");
    expect(material(groups[1]).opacity).toBeCloseTo(0.5);
    item.releaseLook();
    item.applyStyles(half, half, 1, "b");
    expect(material(groups[1]).opacity).toBeCloseTo(0.5);
  });
});

describe("meshes", () => {
  it("builds faces, per-face colours, scalars and edges from the element_viewer fixture", () => {
    const doc = loadFixture("element_viewer");
    const env = envFor(doc);
    const scene = new Group();
    const objects = viewerObjects(doc);
    const items = objects.map((o) => createLeaf(o as never, env, scene)!);
    expect(items.map((i) => i.kind)).toEqual(["mesh", "mesh", "mesh", "lines", "points", "arrows", "label"]);
    const geometryOf = (name: string) => (scene.getObjectByName(name)!.children.find((c) => c instanceof Mesh) as Mesh).geometry as BufferGeometry;
    // mesh0: 8 vertices indexed by 12 triangles
    expect(geometryOf("mesh0").getAttribute("position").count).toBe(8);
    expect(geometryOf("mesh0").getIndex()!.count).toBe(36);
    // plate: per-vertex scalars as an attribute (colormap in the shader)
    expect(geometryOf("plate").getAttribute("skScalar").count).toBe(4);
    // painted: per-face colours expand triangle corners
    const painted = geometryOf("painted");
    expect(painted.getIndex()).toBeNull();
    expect(painted.getAttribute("position").count).toBe(6);
    expect(painted.getAttribute("color").count).toBe(6);
    // edges are fat line segments plus a hidden pass
    const mesh0 = scene.getObjectByName("mesh0")!;
    expect(mesh0.children.filter((c) => c.type === "LineSegments2" || (c as { isLineSegments2?: boolean }).isLineSegments2)).toHaveLength(2);
    expect(env.warnings).toEqual([]);
  });

  it("updates in place: same ids keep the GPU buffers, a new positions id rewrites one attribute", () => {
    const doc = loadFixture("element_viewer");
    const env = envFor(doc);
    const scene = new Group();
    const spec = viewerObjects(doc)[0] as MeshObject;
    const item = createLeaf(spec, env, scene) as MeshItem;
    const geometry = (scene.getObjectByName("mesh0")!.children.find((c) => c instanceof Mesh) as Mesh).geometry;
    const position = geometry.getAttribute("position") as BufferAttribute;
    const version = position.version;
    item.update({ ...spec });
    expect(position.version).toBe(version);
    // another buffer of the same size: the attribute is rewritten, the geometry kept
    const other = Object.entries(doc.buffers).find(([id, b]) => id !== (spec.positions as { $ref: string }).$ref && b.dtype === "float32" && b.shape.join() === "8,3")![0];
    item.update({ ...spec, positions: { $ref: other } });
    const now = (scene.getObjectByName("mesh0")!.children.find((c) => c instanceof Mesh) as Mesh).geometry;
    expect(now).toBe(geometry);
    expect(position.version).toBeGreaterThan(version);
    const p = env.buffers.get(other).data;
    expect([...(position.array as Float32Array).subarray(0, 3)]).toEqual([p[0], p[1], p[2]]);
    item.dispose();
    expect(scene.children).toHaveLength(0);
  });
});

describe("baked fields (tracks inside scene-object fields)", () => {
  type Param = Parameters<typeof makeStore>[0][string];
  const PARAMS: Record<string, Param> = {
    t: { kind: "slider", label: "t", value: 0, min: 0, max: 1, step: 0.1 },
    mode: { kind: "toggle", label: "mode", value: false },
  };

  function setup() {
    const params = makeStore(PARAMS);
    const buffers = new BufferCache();
    const quad = (z: number) => new Float32Array([0, 0, z, 1, 0, z, 1, 1, z, 0, 1, z]);
    const P = new Float32Array(24);
    P.set(quad(0), 0);
    P.set(quad(1), 12);
    buffers.put("P", "float32", [2, 4, 3], P);
    buffers.put("Q", "float32", [4, 3], quad(5));
    buffers.put("A", "float32", [4, 3], quad(0));
    buffers.put("B", "float32", [4, 3], quad(4));
    buffers.put("T1", "uint32", [2, 3], new Uint32Array([0, 1, 2, 0, 2, 3]));
    buffers.put("T2", "uint32", [1, 3], new Uint32Array([0, 1, 2]));
    buffers.put("E", "uint32", [4, 2], new Uint32Array([0, 1, 1, 2, 2, 3, 3, 0]));
    buffers.put("E2", "uint32", [1, 2], new Uint32Array([0, 2]));
    const env: ItemEnv = {
      params,
      buffers,
      resolve: (value) => resolve(value, { params, buffers }),
      report: () => {},
      theme: { ...DEFAULT_THEME },
      pixelScale: 1,
      hiddenEdges: false,
      labelLayer: null,
    };
    return { params, env };
  }

  const mesh = (fields: Partial<MeshObject>): MeshObject => ({
    kind: "mesh", name: "m", visible: true, opacity: 1, color: null,
    positions: { $ref: "A" }, triangles: { $ref: "T1" }, triangle_faces: null, edges: { $ref: "E" },
    mesh_edges: null, edge_color: null, colors: null, scalars: null, ...fields,
  });
  const faces = (scene: Group) => (scene.getObjectByName("m")!.children.find((c) => c instanceof Mesh) as Mesh).geometry;
  const edgeZ = (scene: Group) => {
    const lines = scene.getObjectByName("m")!.children.find((c) => (c as { isLineSegments2?: boolean }).isLineSegments2) as Mesh;
    const data = (lines.geometry.getAttribute("instanceStart") as unknown as { data: { array: Float32Array } }).data.array;
    return [...data].filter((_, k) => k % 3 === 2);
  };

  it("moves the static edges with a deforming positions track", () => {
    const { params, env } = setup();
    const scene = new Group();
    const item = createLeaf(mesh({ positions: { $track: { param: "t", at: [0, 1], values: { $ref: "P" }, interp: "linear" } } }), env, scene)!;
    expect([...item.params]).toEqual(["t"]);
    params.set("t", 0.25);
    item.sample();
    const pos = faces(scene).getAttribute("position") as BufferAttribute;
    expect([...(pos.array as Float32Array)].filter((_, k) => k % 3 === 2)).toEqual([0.25, 0.25, 0.25, 0.25]);
    expect(new Set(edgeZ(scene))).toEqual(new Set([0.25]));
    const version = pos.version;
    item.sample(); // params unchanged: nothing is uploaded again
    expect(pos.version).toBe(version);
  });

  it("resolves step tracks over lists of $refs and nested tracks, re-reading only what changed", () => {
    const { params, env } = setup();
    const scene = new Group();
    const spec = mesh({
      positions: {
        $track: {
          param: "mode", at: [0, 1], interp: "step",
          values: [{ $track: { param: "t", at: [0, 1], values: { $ref: "P" }, interp: "linear" } }, { $ref: "Q" }],
        },
      },
      triangles: { $track: { param: "mode", at: [0, 1], interp: "step", values: [{ $ref: "T1" }, { $ref: "T2" }] } },
      edges: { $track: { param: "mode", at: [0, 1], interp: "step", values: [{ $ref: "E" }, { $ref: "E2" }] } },
    });
    const item = createLeaf(spec, env, scene)!;
    expect([...item.params].sort()).toEqual(["mode", "t"]);
    params.set("t", 0.5);
    item.sample();
    expect(faces(scene).getIndex()!.count).toBe(6);
    expect(new Set(edgeZ(scene))).toEqual(new Set([0.5]));
    const before = faces(scene);
    params.set("mode", true);
    item.sample();
    const after = faces(scene);
    expect(after).not.toBe(before); // topology changed: geometry rebuilt
    expect(after.getIndex()!.count).toBe(3);
    expect(edgeZ(scene)).toEqual([5, 5]);
    const position = after.getAttribute("position") as BufferAttribute;
    const version = position.version;
    params.set("t", 0.9); // the inner param does not matter in this branch
    item.sample();
    expect(faces(scene)).toBe(after);
    expect(position.version).toBe(version);
  });

  it("a step buffer track reports no change (no geometry rebuild) while the sample index stays", () => {
    const { params, env } = setup();
    env.buffers.put("TT", "uint32", [2, 2, 3], new Uint32Array([0, 1, 2, 0, 2, 3, 0, 1, 3, 1, 2, 3]));
    const triangles = { $track: { param: "t", at: [0, 0.5], interp: "step" as const, values: { $ref: "TT" } } };
    const field = new BufferField();
    params.set("t", 0.1);
    expect(field.read(triangles, env)).toBe(true);
    params.set("t", 0.2); // a slider tick inside sample 0
    expect(field.read(triangles, env)).toBe(false);
    const scene = new Group();
    const item = createLeaf(mesh({ triangles }), env, scene)!;
    const before = faces(scene);
    params.set("t", 0.3);
    item.sample();
    expect(faces(scene)).toBe(before);
    params.set("t", 0.6); // sample 1: the index buffer changes
    item.sample();
    expect(faces(scene)).not.toBe(before);
    expect([...faces(scene).getIndex()!.array]).toEqual([0, 1, 3, 1, 2, 3]);
  });

  it("interpolates a linear track between two $ref samples into one persistent array", () => {
    const { params, env } = setup();
    const field = new BufferField();
    const value = { $track: { param: "t", at: [0, 1], interp: "linear" as const, values: [{ $ref: "A" }, { $ref: "B" }] } };
    params.set("t", 0.25);
    expect(field.read(value, env)).toBe(true);
    const data = field.array!.data;
    expect([...data].filter((_, k) => k % 3 === 2)).toEqual([1, 1, 1, 1]);
    expect(field.read(value, env)).toBe(false);
    params.set("t", 0);
    expect(field.read(value, env)).toBe(true);
    expect(field.array!.data).toBe(env.buffers.get("A").data); // u = 0: the sample itself
  });

  it("samples a nested pose track (step over a toggle, screw over a slider) into the body matrices", () => {
    const { params, env } = setup();
    const rot = (angle: number) => {
      const m = new Matrix4().makeRotationY(angle).setPosition(1 - Math.cos(angle), 0, Math.sin(angle));
      return [...m.clone().transpose().elements];
    };
    const S = new Float32Array(32);
    S.set(rot(0), 0);
    S.set(rot(0.6), 16);
    env.buffers.put("S", "float32", [2, 1, 4, 4], S);
    env.buffers.put("F", "float32", [1, 4, 4], new Float32Array(rot(-1)));
    const spec: BodiesObject = {
      kind: "bodies", name: "bb", visible: true, opacity: 1, color: null,
      bodies: [{ name: "b0", objects: [mesh({ name: "part" })] }],
      poses: {
        $track: {
          param: "mode", at: [0, 1], interp: "step",
          values: [{ $track: { param: "t", at: [0, 1], values: { $ref: "S" }, interp: "screw" } }, { $ref: "F" }],
        },
      },
    };
    const item = new BodiesItem(spec, env, new Group());
    item.update(spec);
    params.set("t", 0.5);
    item.sample();
    const g = item.root.children[0] as Group;
    const expected = setMatrixFromRowMajor(new Matrix4(), rot(0.3));
    g.matrix.elements.forEach((v, k) => expect(Math.abs(v - expected.elements[k])).toBeLessThan(1e-6));
    params.set("mode", true);
    item.sample();
    const flipped = setMatrixFromRowMajor(new Matrix4(), rot(-1));
    g.matrix.elements.forEach((v, k) => expect(Math.abs(v - flipped.elements[k])).toBeLessThan(1e-6));
  });
});

describe("live updates keep geometry", () => {
  it("a live update that changes only poses (re-sending the geometry buffer ids) creates no new geometry", async () => {
    const { createTransport } = await import("@/core/transport");
    const { encodeFrame } = await import("@/contract/protocol");
    const params = makeStore({ r: { kind: "slider", label: "r", value: 0, min: 0, max: 1, step: 0.1 } });
    const buffers = new BufferCache();
    let socket: { onopen: ((e: unknown) => void) | null; onmessage: ((e: { data: unknown }) => void) | null } | null = null;
    const transport = createTransport(params, buffers, () => undefined, {
      params: ["r"],
      url: "ws://test/ws",
      requestFrame: (cb) => cb(),
      createSocket: () => {
        const s = { binaryType: "", readyState: 1, send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null };
        socket = s;
        return s;
      },
    });
    transport.connect();
    socket!.onopen!({});
    const quad = () => new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
    const geometry = () => ({
      P: { dtype: "float32" as const, shape: [4, 3], data: quad() },
      T: { dtype: "uint32" as const, shape: [2, 3], data: new Uint32Array([0, 1, 2, 0, 2, 3]) },
      E: { dtype: "uint32" as const, shape: [4, 2], data: new Uint32Array([0, 1, 1, 2, 2, 3, 3, 0]) },
    });
    const pose = (x: number) => {
      const m = new Float32Array([1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
      return { dtype: "float32" as const, shape: [1, 4, 4], data: m };
    };
    const spec = (poses: string): BodiesObject => ({
      kind: "bodies", name: "blocks", visible: true, opacity: 1, color: null, poses: { $ref: poses },
      bodies: [{ name: "b0", objects: [{
        kind: "mesh", name: "b0-mesh", visible: true, opacity: 1, color: null, positions: { $ref: "P" }, triangles: { $ref: "T" },
        triangle_faces: null, edges: { $ref: "E" }, mesh_edges: null, edge_color: null, colors: null, scalars: null,
      } as MeshObject] }],
    });
    // frame 1, then frame 2: the same geometry ids (fresh typed arrays, as a server re-sending them) and new poses
    socket!.onmessage!({ data: encodeFrame(0, { "live-1": [spec("Q0")] }, { ...geometry(), Q0: pose(0) }) });
    const env: ItemEnv = {
      params, buffers, resolve: (value) => resolve(value, { params, buffers }), report: () => {},
      theme: { ...DEFAULT_THEME }, pixelScale: 1, hiddenEdges: false, labelLayer: null,
    };
    const scene = new Group();
    const current = () => (params.getLive("live-1") as BodiesObject[])[0];
    const item = new BodiesItem(current(), env, scene);
    item.update(current());
    const part = item.root.children[0].children[0];
    const mesh = part.children.find((c) => c instanceof Mesh) as Mesh;
    const faces = mesh.geometry;
    const edges = part.children.find((c) => (c as { isLineSegments2?: boolean }).isLineSegments2);
    const P = buffers.get("P");
    socket!.onmessage!({ data: encodeFrame(1, { "live-1": [spec("Q1")] }, { ...geometry(), Q1: pose(2) }) });
    expect(buffers.get("P")).toBe(P); // a known id keeps its array
    item.update(current());
    expect(mesh.geometry).toBe(faces);
    expect(part.children.find((c) => (c as { isLineSegments2?: boolean }).isLineSegments2)).toBe(edges);
    expect(item.root.children[0].matrix.elements[12]).toBe(2); // the pose moved
  });
});
