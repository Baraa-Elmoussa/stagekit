// WP4: camera formulas (contract section 7) and colormaps.
import { OrthographicCamera, PerspectiveCamera, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { COLORMAPS, VIEWS } from "@/contract/spec";
import {
  angleDelta,
  applyCamera,
  cameraDirection,
  cameraRight,
  cameraUp,
  FIT_MARGIN,
  fitHalfHeight,
  lerpCamera,
  namedView,
  orthoHalfExtents,
  perspectiveDistance,
  tweenProgress,
  viewHalfExtents,
  zoomCameraAt,
  type Bounds,
  type CameraState,
} from "@/viewer/camera";
import { normalizeScalar, parseHex, sampleColormap, srgbToLinear } from "@/viewer/color";

const close = (a: ArrayLike<number>, b: ArrayLike<number>, tol = 1e-9) => {
  for (let i = 0; i < b.length; i++) expect(Math.abs(a[i] - b[i]), `index ${i}: ${a[i]} vs ${b[i]}`).toBeLessThan(tol);
};

const BOUNDS: Bounds = { center: [1, 2, 3], radius: 2 };

/** Project a world point with a camera posed from `state` on a w x h viewport: NDC [x, y]. */
function ndc(state: CameraState, p: [number, number, number], w = 1600, h = 900, perspective = false): [number, number] {
  const camera = perspective ? new PerspectiveCamera() : new OrthographicCamera();
  applyCamera(camera, state, BOUNDS, w, h);
  const v = new Vector3(...p).project(camera);
  return [v.x, v.y];
}

describe("camera", () => {
  it("uses the contract's direction and screen-up formulas", () => {
    for (const [az, el] of [[-45, 35.264], [10, 80], [200, -30], [-90, 90]]) {
      const a = (az * Math.PI) / 180;
      const e = (el * Math.PI) / 180;
      close(cameraDirection(az, el), [Math.cos(e) * Math.cos(a), Math.cos(e) * Math.sin(a), Math.sin(e)]);
      close(cameraUp(az, el), [-Math.sin(e) * Math.cos(a), -Math.sin(e) * Math.sin(a), Math.cos(e)]);
      // right, up, direction form a right-handed orthonormal frame
      const r = new Vector3(...cameraRight(az));
      const u = new Vector3(...cameraUp(az, el));
      const d = new Vector3(...cameraDirection(az, el));
      expect(Math.abs(r.dot(u))).toBeLessThan(1e-12);
      expect(Math.abs(u.dot(d))).toBeLessThan(1e-12);
      close(new Vector3().crossVectors(r, u).toArray(), d.toArray(), 1e-12);
    }
  });

  it("gives the named views of spec.ts their directions and screen-up", () => {
    const expected: Record<string, { dir: number[]; up: number[]; right: number[] }> = {
      front: { dir: [0, -1, 0], up: [0, 0, 1], right: [1, 0, 0] },
      back: { dir: [0, 1, 0], up: [0, 0, 1], right: [-1, 0, 0] },
      left: { dir: [-1, 0, 0], up: [0, 0, 1], right: [0, -1, 0] },
      right: { dir: [1, 0, 0], up: [0, 0, 1], right: [0, 1, 0] },
      top: { dir: [0, 0, 1], up: [0, 1, 0], right: [1, 0, 0] },
      iso: { dir: [1 / Math.sqrt(3), -1 / Math.sqrt(3), 1 / Math.sqrt(3)], up: [-1 / Math.sqrt(6), 1 / Math.sqrt(6), 2 / Math.sqrt(6)], right: [Math.SQRT1_2, Math.SQRT1_2, 0] },
    };
    expect(Object.keys(VIEWS).sort()).toEqual(Object.keys(expected).sort());
    for (const [name, e] of Object.entries(expected)) {
      const { azimuth, elevation } = namedView(name);
      close(cameraDirection(azimuth, elevation), e.dir, 1e-4);
      close(cameraUp(azimuth, elevation), e.up, 1e-4);
      close(cameraRight(azimuth), e.right, 1e-12);
    }
    expect(() => namedView("diagonal")).toThrow(/iso, front/);
  });

  it("shows +x to the right and +y up in the top view, +x right and +z up in the front view", () => {
    const top: CameraState = { target: [0, 0, 0], zoom: 1, ...namedView("top") };
    const [x1, y1] = ndc(top, [1, 0, 0]);
    expect(x1).toBeGreaterThan(0.1);
    expect(Math.abs(y1)).toBeLessThan(1e-9);
    const [x2, y2] = ndc(top, [0, 1, 0]);
    expect(Math.abs(x2)).toBeLessThan(1e-9);
    expect(y2).toBeGreaterThan(0.1);
    const front: CameraState = { target: [0, 0, 0], zoom: 1, ...namedView("front") };
    expect(ndc(front, [1, 0, 0])[0]).toBeGreaterThan(0.1);
    expect(ndc(front, [0, 0, 1])[1]).toBeGreaterThan(0.1);
    expect(Math.abs(ndc(front, [0, 5, 0])[0])).toBeLessThan(1e-9);
  });

  it("makes the orthographic half-height the fit divided by zoom", () => {
    expect(orthoHalfExtents(2, 1, 1600, 900)).toEqual([2 * (1600 / 900), 2]);
    expect(orthoHalfExtents(2, 4, 400, 800)).toEqual([0.25, 0.5]);
    // A point fit / zoom above the target sits on the top edge; null target = scene centre.
    const state: CameraState = { target: null, zoom: 2, azimuth: -90, elevation: 0 };
    const fit = fitHalfHeight(BOUNDS, -90, 0, 1600, 900);
    const [, y] = ndc(state, [1, 2, 3 + fit / 2]);
    close([y], [1], 1e-9);
    const [x] = ndc({ ...state, target: [1, 2, 3] }, [1 + (1600 / 900) * (fit / 2), 2, 3]);
    close([x], [1], 1e-9);
  });

  it("fits the projected bounding box to the viewport with a small margin; zoom multiplies", () => {
    // a long thin beam, 6 x 0.5 x 0.5, seen from the front on a wide viewport: it fills the width
    const beam: Bounds = { center: [3, 0, 0], radius: Math.hypot(6, 0.5, 0.5) / 2, min: [0, -0.25, -0.25], max: [6, 0.25, 0.25] };
    for (const [w, h] of [[1600, 900], [600, 900], [1600, 300]] as const) {
      const fit = fitHalfHeight(beam, -90, 0, w, h);
      const halfWidth = (fit * w) / h;
      // the tighter side is filled to 1 / (1 + margin), the other one less
      const used = Math.max(3 / halfWidth, 0.25 / fit);
      close([used], [1 / (1 + FIT_MARGIN)], 1e-9);
      const state: CameraState = { target: null, zoom: 1, azimuth: -90, elevation: 0 };
      const camera = new OrthographicCamera();
      applyCamera(camera, state, beam, w, h);
      const end = new Vector3(6, 0, 0.25).project(camera);
      expect(Math.max(Math.abs(end.x), Math.abs(end.y))).toBeCloseTo(1 / (1 + FIT_MARGIN), 9);
      // zoom 2 shows half as much
      applyCamera(camera, { ...state, zoom: 2 }, beam, w, h);
      const zoomed = new Vector3(4.5, 0, 0).project(camera);
      close([zoomed.x], [(1.5 * 2) / halfWidth], 1e-9);
    }
    // the box is projected for the view: the beam seen end-on (from the right) is small
    expect(fitHalfHeight(beam, 0, 0, 1600, 900)).toBeLessThan(fitHalfHeight(beam, -90, 0, 1600, 900) / 5);
  });

  it("leaves room for labels when fitting", () => {
    const box: Bounds = { center: [0, 0, 0], radius: Math.sqrt(3), min: [-1, -1, -1], max: [1, 1, 1] };
    const bare = fitHalfHeight(box, -90, 0, 800, 800);
    // a label at the right edge whose text (100 px wide) extends to the right of its anchor
    const label = { anchor: [1, 0, 0] as [number, number, number], minX: 0, maxX: 100, minY: -10, maxY: 10 };
    const fit = fitHalfHeight(box, -90, 0, 800, 800, "orthographic", [label]);
    expect(fit).toBeGreaterThan(bare);
    const s = 400 / fit; // px per world unit
    close([400 + 1 * s + 100], [800 - 400 * (1 - 1 / (1 + FIT_MARGIN))], 1e-9); // text ends at the margin
  });

  it("places the perspective eye so the projected box fits, divided by zoom", () => {
    const fit = fitHalfHeight(BOUNDS, 30, 20, 1600, 900, "perspective");
    const d = perspectiveDistance(fit, 1);
    close([d], [fit / Math.tan((15 * Math.PI) / 180)]);
    close([perspectiveDistance(fit, 2)], [d / 2]);
    const camera = new PerspectiveCamera();
    applyCamera(camera, { target: null, zoom: 1, azimuth: 30, elevation: 20 }, BOUNDS, 1600, 900);
    expect(camera.fov).toBe(30);
    close([camera.position.distanceTo(new Vector3(1, 2, 3))], [d], 1e-9);
    // every corner of the box is inside the view, one of them at the margin
    const r = 2 / Math.sqrt(3);
    let most = 0;
    for (const x of [-r, r]) for (const y of [-r, r]) for (const z of [-r, r]) {
      const v = new Vector3(1 + x, 2 + y, 3 + z).project(camera);
      most = Math.max(most, Math.abs(v.x), Math.abs(v.y));
    }
    close([most], [1 / (1 + FIT_MARGIN)], 1e-9);
    // The scene centre projects to the middle of the view.
    close(ndc({ target: null, zoom: 1, azimuth: 30, elevation: 20 }, [1, 2, 3], 1600, 900, true), [0, 0], 1e-9);
  });

  it("tweens target linearly, zoom geometrically, azimuth along the shorter arc", () => {
    const a: CameraState = { target: [0, 0, 0], zoom: 1, azimuth: 170, elevation: 10 };
    const b: CameraState = { target: [2, 4, 6], zoom: 4, azimuth: -170, elevation: 30 };
    const m = lerpCamera(a, b, 0.5, [0, 0, 0]);
    expect(m.target).toEqual([1, 2, 3]);
    close([m.zoom], [2]);
    close([angleDelta(180, m.azimuth)], [0]);
    close([m.elevation], [20]);
    // null targets stand for the scene centre
    const n = lerpCamera({ ...a, target: null }, b, 0.5, [2, 0, 0]);
    expect(n.target).toEqual([2, 2, 3]);
    expect(lerpCamera({ ...a, target: null }, { ...b, target: null }, 0.5, [9, 9, 9]).target).toBeNull();
    expect(lerpCamera(a, { ...b, target: null }, 1, [9, 9, 9]).target).toBeNull();
    expect(angleDelta(-90, 180)).toBe(-90);
    expect(angleDelta(350, 10)).toBe(20);
  });

  it("plays backward patches as the forward tween in reverse", () => {
    for (const ease of ["linear", "in", "out", "inOut"] as const) {
      for (const s of [0, 0.2, 0.5, 0.8, 1]) {
        // backward at s from k to k-1 == forward at 1-s from k-1 to k
        close([1 - tweenProgress(ease, s, "backward")], [tweenProgress(ease, 1 - s, "forward")], 1e-12);
      }
    }
    close([tweenProgress("inOut", 0.25, "forward")], [4 * 0.25 ** 3]);
  });

  it("zooms towards the pointer: the world point under it stays put", () => {
    const state: CameraState = { target: [1, 2, 3], zoom: 1.5, azimuth: -45, elevation: 35.264 };
    const [hw, hh] = viewHalfExtents(state, fitHalfHeight(BOUNDS, state.azimuth, state.elevation, 1600, 900), 1600, 900);
    const px = 0.4;
    const py = -0.3;
    const r = cameraRight(state.azimuth);
    const u = cameraUp(state.azimuth, state.elevation);
    const world: [number, number, number] = [0, 1, 2].map((k) => state.target![k] + r[k] * px * hw + u[k] * py * hh) as [number, number, number];
    close(ndc(state, world), [px, py], 1e-9);
    const zoomed = zoomCameraAt(state, 1.7, px, py, hw, hh, BOUNDS.center);
    close([zoomed.zoom], [1.5 * 1.7]);
    close(ndc(zoomed, world), [px, py], 1e-9);
  });
});

describe("colormaps", () => {
  it("hits the 9 stops of spec.ts, evenly spaced on [0, 1]", () => {
    for (const name of ["sequential", "diverging"]) {
      const stops = COLORMAPS[name];
      expect(stops).toHaveLength(9);
      stops.forEach((hex, i) => close(sampleColormap(name, i / 8, [0, 0, 0]), parseHex(hex)!, 1e-9));
    }
    expect(COLORMAPS.sequential[0]).toBe("#440154");
    expect(COLORMAPS.diverging[4]).toBe("#dddddd");
  });

  it("interpolates linearly in sRGB between stops and clamps outside [0, 1]", () => {
    const a = parseHex(COLORMAPS.sequential[0])!;
    const b = parseHex(COLORMAPS.sequential[1])!;
    close(sampleColormap("sequential", 1 / 16, [0, 0, 0]), a.map((c, k) => (c + b[k]) / 2), 1e-9);
    close(sampleColormap("diverging", -3, [0, 0, 0]), parseHex("#3b4cc0")!);
    close(sampleColormap("diverging", 7, [0, 0, 0]), parseHex("#b40426")!);
    expect(() => sampleColormap("jet", 0.5, [0, 0, 0])).toThrow(/sequential, diverging/);
  });

  it("maps scalars from the range onto [0, 1], clamped", () => {
    expect(normalizeScalar(5, 0, 10)).toBe(0.5);
    expect(normalizeScalar(-5, 0, 10)).toBe(0);
    expect(normalizeScalar(50, 0, 10)).toBe(1);
    expect(normalizeScalar(3, 2, 2)).toBe(0.5);
    close([srgbToLinear(1), srgbToLinear(0)], [1, 0]);
    close([srgbToLinear(0.5)], [0.21404114], 1e-7);
  });
});
