/// <reference types="node" />
// WP4: screw interpolation of row-major poses and the row-major <-> three.js conversion.
import { existsSync, readFileSync } from "node:fs";
import { Matrix4, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { BufferCache } from "@/core/buffers";
import { getInterpolator, sampleTrack } from "@/core/resolve";
import { FIXTURES, loadFixture, makeStore } from "./helpers";
import { fillIdentity, poseIndex, setMatrixFromRowMajor, transformPoint, writeRowMajor } from "@/viewer/matrix";
import { screwArrayInterpolator, screwInterpolate, screwInterpolateMany } from "@/viewer/screw";
import "@/viewer";

type M = number[];

/** Row-major 4x4 of a rotation by `angle` about the axis through `point` with direction `axis`, then a slide `d` along it. */
function screwPose(axis: [number, number, number], angle: number, point: [number, number, number], d = 0): M {
  const k = new Vector3(...axis).normalize();
  const m = new Matrix4().makeRotationAxis(k, angle);
  const p = new Vector3(...point);
  const t = p.clone().sub(p.clone().applyMatrix4(m)).addScaledVector(k, d);
  m.setPosition(t);
  const out = new Array<number>(16);
  writeRowMajor(m, out);
  return out;
}

function multiply(a: M, b: M): M {
  const out = new Array<number>(16).fill(0);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) out[i * 4 + j] += a[i * 4 + k] * b[k * 4 + j];
  return out;
}

function interp(a: M, b: M, u: number): M {
  const out = new Array<number>(16).fill(NaN);
  screwInterpolate(a, 0, b, 0, u, out, 0);
  return out;
}

function apply(m: M, p: [number, number, number]): [number, number, number] {
  const o = { x: 0, y: 0, z: 0 };
  transformPoint(m, 0, p[0], p[1], p[2], o);
  return [o.x, o.y, o.z];
}

function expectClose(a: ArrayLike<number>, b: ArrayLike<number>, tol = 1e-9) {
  expect(a.length).toBe(b.length);
  for (let i = 0; i < a.length; i++) expect(Math.abs(a[i] - b[i]), `index ${i}: ${a[i]} vs ${b[i]}`).toBeLessThanOrEqual(tol);
}

function expectRigid(m: M, tol = 1e-9) {
  const r = new Matrix4();
  setMatrixFromRowMajor(r, m);
  const x = new Vector3().setFromMatrixColumn(r, 0);
  const y = new Vector3().setFromMatrixColumn(r, 1);
  const z = new Vector3().setFromMatrixColumn(r, 2);
  expect(Math.abs(x.length() - 1)).toBeLessThan(tol);
  expect(Math.abs(y.length() - 1)).toBeLessThan(tol);
  expect(Math.abs(x.dot(y))).toBeLessThan(tol);
  expect(Math.abs(new Vector3().crossVectors(x, y).distanceTo(z))).toBeLessThan(tol);
  expect(m.slice(12)).toEqual([0, 0, 0, 1]);
}

const I: M = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const US = [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1];

describe("screw interpolation", () => {
  it("is the identity between identities", () => {
    for (const u of US) expect(interp(I, I, u)).toEqual(I);
  });

  it("interpolates a pure translation linearly with A's rotation", () => {
    const r = screwPose([1, 2, 3], 0.7, [0, 0, 0]);
    const a = [...r];
    const b = [...r];
    a[3] = 1; a[7] = 2; a[11] = 3;
    b[3] = 4; b[7] = 6; b[11] = 8;
    for (const u of US) {
      const m = interp(a, b, u);
      expectClose([m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]], [a[0], a[1], a[2], a[4], a[5], a[6], a[8], a[9], a[10]], 1e-6);
      expectClose([m[3], m[7], m[11]], [1 + 3 * u, 2 + 4 * u, 3 + 5 * u], 1e-6);
    }
  });

  it("keeps the edge still when a block rocks about it, for every u", () => {
    // A block in some pose A rocks by 0.4 rad about its edge x = 1, z = 0 (direction y).
    const a = multiply(screwPose([0, 0, 1], 0.3, [0, 0, 0]), I);
    a[3] = 0.5; a[7] = -0.2; a[11] = 0.1;
    const edge0: [number, number, number] = [1, 0, 0];
    const edge1: [number, number, number] = [1, 1, 0];
    const w0 = apply(a, edge0);
    const w1 = apply(a, edge1);
    const dir: [number, number, number] = [w1[0] - w0[0], w1[1] - w0[1], w1[2] - w0[2]];
    const b = multiply(screwPose(dir, 0.4, w0), a);
    for (const u of [...US, 0.33, 0.66]) {
      const m = interp(a, b, u);
      expectRigid(m);
      expectClose(apply(m, edge0), w0, 1e-12);
      expectClose(apply(m, edge1), w1, 1e-12);
      // A point off the edge turns by u * 0.4 about it.
      const corner = apply(m, [0, 0, 2]);
      const corner0 = apply(a, [0, 0, 2]);
      const v0 = new Vector3(...corner0).sub(new Vector3(...w0));
      const v = new Vector3(...corner).sub(new Vector3(...w0));
      expect(Math.abs(v.angleTo(v0) - 0.4 * u)).toBeLessThan(1e-9);
    }
    expectClose(interp(a, b, 1), b, 1e-12);
    expectClose(interp(a, b, 0), a, 0);
  });

  it("follows the screw: rotation about the axis plus the slide along it", () => {
    const a = screwPose([0, 1, 0], -0.2, [3, 0, 1]);
    const rel = screwPose([1, 1, 0], 1.1, [0.5, -1, 2], 0.8);
    const b = multiply(rel, a);
    for (const u of US) {
      const m = interp(a, b, u);
      const expected = multiply(screwPose([1, 1, 0], 1.1 * u, [0.5, -1, 2], 0.8 * u), a);
      expectClose(m, expected, 1e-12);
    }
  });

  it("stays finite and exact for a rotation by nearly pi and by pi", () => {
    for (const angle of [Math.PI - 1e-7, Math.PI - 1e-12, Math.PI]) {
      const b = screwPose([1, 2, 3], angle, [1, -1, 0.5], 0.3);
      for (const u of US) {
        const m = interp(I, b, u);
        expect(m.every(Number.isFinite)).toBe(true);
        expectRigid(m, 1e-9);
      }
      expectClose(interp(I, b, 1), b, 1e-9);
      // Halfway the axis point has only slid along the axis.
      const k = new Vector3(1, 2, 3).normalize();
      const mid = apply(interp(I, b, 0.5), [1, -1, 0.5]);
      const expectedMid = new Vector3(1, -1, 0.5).addScaledVector(k, 0.15);
      expectClose(mid, [expectedMid.x, expectedMid.y, expectedMid.z], 1e-9);
    }
  });

  it("falls back to linear near zero rotation without NaN", () => {
    for (const angle of [0, 1e-12, 1e-9, 1e-8, 1e-6]) {
      const b = screwPose([0, 0, 1], angle, [5, 0, 0]);
      b[3] += 2;
      for (const u of US) {
        const m = interp(I, b, u);
        expect(m.every(Number.isFinite)).toBe(true);
        expectClose([m[3], m[7], m[11]], [b[3] * u, b[7] * u, b[11] * u], 1e-6);
      }
    }
  });

  it("is registered as the 'screw' interpolator and samples [S, N, 4, 4] tracks per matrix", () => {
    expect(getInterpolator("screw")).toBe(screwArrayInterpolator);
    const S = 3;
    const N = 4;
    const values = new Float32Array(S * N * 16);
    for (let s = 0; s < S; s++) {
      for (let n = 0; n < N; n++) values.set(screwPose([n, 1, 1], 0.3 * s + 0.1 * n, [n, 0, 1], 0.1 * s), poseIndex(s, n, N, 0, 0));
    }
    const out = new Float32Array(N * 16);
    screwArrayInterpolator(values, N * 16, 1, 0.3, out);
    for (let n = 0; n < N; n++) {
      const expected = new Float64Array(16);
      screwInterpolate(values, poseIndex(1, n, N, 0, 0), values, poseIndex(2, n, N, 0, 0), 0.3, expected, 0);
      expectClose(out.subarray(n * 16, n * 16 + 16), expected, 1e-6);
    }
    // Through core's sampleTrack: a screw track resolves with this interpolator.
    const buffers = new BufferCache();
    buffers.put("poses", "float32", [S, N, 4, 4], values);
    const params = makeStore({ t: { kind: "time", label: "t", value: 1.3, frames: 3, fps: 1, loop: false } });
    const sampled = sampleTrack({ param: "t", at: [0, 1, 2], values: { $ref: "poses" }, interp: "screw" }, 1.3, { params, buffers }) as { data: Float32Array };
    expectClose(sampled.data, out, 1e-6);
  });

  it("matches WP2's Python reference (tests/fixtures/frames/screw_cases.json)", () => {
    const path = `${FIXTURES}frames/screw_cases.json`;
    expect(existsSync(path)).toBe(true);
    const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
    const cases = (Array.isArray(raw) ? raw : ((raw as { cases?: unknown[] }).cases ?? [])) as Record<string, unknown>[];
    expect(cases.length).toBeGreaterThan(0);
    const flat = (m: unknown) => (m as number[][] | number[]).flat() as number[];
    for (const c of cases) {
      const a = flat(c.a ?? c.A);
      const b = flat(c.b ?? c.B);
      const u = c.u as number;
      const expected = flat(c.result ?? c.expected ?? c.out);
      // Same steps as Python (Shepperd quaternion, w >= 0): agrees to ~1e-15, float32 cases included.
      expectClose(interp(a, b, u), expected, 1e-9);
    }
  });
});

describe("row-major poses", () => {
  it("converts to three.js column-major exactly as Matrix4.set does", () => {
    const rm = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 0, 0, 0, 1];
    const viaSet = new Matrix4().set(...(rm as [number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number]));
    const viaTranspose = new Matrix4().fromArray(rm).transpose();
    const ours = setMatrixFromRowMajor(new Matrix4(), rm);
    expect(ours.elements).toEqual(viaSet.elements);
    expect(ours.elements).toEqual(viaTranspose.elements);
    // translation is (P[0][3], P[1][3], P[2][3])
    expect(new Vector3().setFromMatrixPosition(ours).toArray()).toEqual([4, 8, 12]);
    const back = new Array<number>(16);
    writeRowMajor(ours, back);
    expect(back).toEqual(rm);
  });

  it("indexes [S, N, 4, 4] buffers as ((s * N + n) * 4 + i) * 4 + j", () => {
    expect(poseIndex(0, 0, 5, 0, 3)).toBe(3);
    expect(poseIndex(2, 3, 5, 1, 2)).toBe(((2 * 5 + 3) * 4 + 1) * 4 + 2);
    const ids = new Float32Array(32);
    fillIdentity(ids, 2);
    expect([...ids.subarray(16)]).toEqual(I);
  });

  it("moves the rigid_bodies fixture blocks like x_world = P @ [x_rest, 1]", () => {
    const doc = loadFixture("rigid_bodies");
    const buffers = new BufferCache(doc.buffers);
    const viewer = doc.slides[0].root.children[0] as unknown as { props: { objects: { bodies: { objects: { positions: { $ref: string } }[] }[]; poses: { $track: { values: { $ref: string } } } }[] } };
    const bodies = viewer.props.objects[0];
    const poses = buffers.get(bodies.poses.$track.values.$ref);
    const [S, N] = poses.shape;
    expect(poses.shape).toEqual([S, N, 4, 4]);
    const m = new Matrix4();
    for (const n of [0, N - 1]) {
      setMatrixFromRowMajor(m, poses.data, poseIndex(S - 1, n, N, 0, 0));
      const rest = buffers.get(bodies.bodies[n].objects[0].positions.$ref).data;
      for (let v = 0; v < rest.length / 3; v++) {
        const viaThree = new Vector3(rest[v * 3], rest[v * 3 + 1], rest[v * 3 + 2]).applyMatrix4(m);
        const o = { x: 0, y: 0, z: 0 };
        transformPoint(poses.data, poseIndex(S - 1, n, N, 0, 0), rest[v * 3], rest[v * 3 + 1], rest[v * 3 + 2], o);
        expectClose(viaThree.toArray(), [o.x, o.y, o.z], 1e-5);
      }
    }
  });
});

describe("screw on many matrices", () => {
  it("writes count matrices with offsets", () => {
    const a = new Float32Array(48);
    const b = new Float32Array(48);
    fillIdentity(a, 3);
    for (let n = 0; n < 3; n++) b.set(screwPose([0, 0, 1], 0.5 * (n + 1), [n, 0, 0]), n * 16);
    const out = new Float32Array(48);
    screwInterpolateMany(a, 0, b, 0, 3, 1, out, 0);
    expectClose(out, b, 1e-6);
  });
});
