// The viewer camera (docs/contract.md section 7): an orbit camera around a target, z up.
// Pure math on CameraState plus one function that poses a three.js camera from it.

import { Matrix4, OrthographicCamera, PerspectiveCamera, Vector3 } from "three";
import type { Ease, Vec3 } from "@/contract/types";
import { VIEWS } from "@/contract/spec";

export interface CameraState {
  /** null = centre of the scene bounds. */
  target: Vec3 | null;
  zoom: number;
  /** Degrees in the xy-plane from +x towards +y. */
  azimuth: number;
  /** Degrees above the xy-plane. */
  elevation: number;
}

/** Scene bounds as first drawn: the axis-aligned box, its centre and R = half its diagonal. */
export interface Bounds {
  center: Vec3;
  radius: number;
  /** Box corners (default: the cube of half-side R around the centre). */
  min?: Vec3;
  max?: Vec3;
}

/** A label's text box around its projected anchor, in logical px, y down (fitting leaves room for it). */
export interface LabelExtent {
  anchor: Vec3;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export type Projection = "orthographic" | "perspective";

const DEG = Math.PI / 180;
/** Vertical field of view of the perspective projection, degrees. */
export const PERSPECTIVE_FOV = 30;
/** near/far planes leave this many R around the scene, so moving parts are not clipped. */
const DEPTH_MARGIN = 3;

/** Easing of normalised time (contract section 5). */
export function easeValue(name: Ease, u: number): number {
  const t = Math.min(1, Math.max(0, u));
  switch (name) {
    case "linear":
      return t;
    case "in":
      return t * t * t;
    case "out":
      return 1 - (1 - t) ** 3;
    case "inOut":
      return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
  }
}

/** Progress of a tween at normalised time s: forward eases, backward plays the forward tween in reverse. */
export function tweenProgress(ease: Ease, s: number, direction: "forward" | "backward" | "set"): number {
  if (direction === "backward") return 1 - easeValue(ease, 1 - s);
  return easeValue(ease, s);
}

/** Unit vector from the target towards the camera. */
export function cameraDirection(azimuth: number, elevation: number): Vec3 {
  const a = azimuth * DEG;
  const e = elevation * DEG;
  return [Math.cos(e) * Math.cos(a), Math.cos(e) * Math.sin(a), Math.sin(e)];
}

/** Screen-up; +z at elevation 0 and still defined at +-90. */
export function cameraUp(azimuth: number, elevation: number): Vec3 {
  const a = azimuth * DEG;
  const e = elevation * DEG;
  return [-Math.sin(e) * Math.cos(a), -Math.sin(e) * Math.sin(a), Math.cos(e)];
}

/** Screen-right = up x direction = (-sin az, cos az, 0). */
export function cameraRight(azimuth: number): Vec3 {
  const a = azimuth * DEG;
  return [-Math.sin(a), Math.cos(a), 0];
}

/** A named view (spec.ts VIEWS) as azimuth and elevation. */
export function namedView(name: string): { azimuth: number; elevation: number } {
  const view = VIEWS[name];
  if (!view) throw new Error(`unknown view ${JSON.stringify(name)}; views: ${Object.keys(VIEWS).join(", ")}`);
  return { azimuth: view[0], elevation: view[1] };
}

/** Room left around the fitted scene: it spans 1 / (1 + FIT_MARGIN) of the viewport along its tighter side. */
export const FIT_MARGIN = 0.08;

function boxCorners(bounds: Bounds): Vec3[] {
  const r = bounds.radius / Math.sqrt(3);
  const c = bounds.center;
  const lo = bounds.min ?? [c[0] - r, c[1] - r, c[2] - r];
  const hi = bounds.max ?? [c[0] + r, c[1] + r, c[2] + r];
  const out: Vec3[] = [];
  for (const x of [lo[0], hi[0]]) for (const y of [lo[1], hi[1]]) for (const z of [lo[2], hi[2]]) out.push([x, y, z]);
  return out;
}

/**
 * The fit of a view (contract section 7): the half-height, at the target and in world units, of
 * the view at zoom 1. The scene's bounding box, projected for this view direction and centred on
 * the viewport, fits the viewport with FIT_MARGIN to spare, and so do the labels' text boxes
 * (logical px, `labels`) around their projected anchors. Perspective: the eye is placed so the
 * projected box corners fit; the fit is then the half-height at the target.
 */
export function fitHalfHeight(
  bounds: Bounds,
  azimuth: number,
  elevation: number,
  width: number,
  height: number,
  projection: Projection = "orthographic",
  labels: readonly LabelExtent[] = [],
): number {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const aspect = w / h;
  const right = cameraRight(azimuth);
  const up = cameraUp(azimuth, elevation);
  const dir = cameraDirection(azimuth, elevation);
  const c = bounds.center;
  const dot = (p: Vec3, v: Vec3) => (p[0] - c[0]) * v[0] + (p[1] - c[1]) * v[1] + (p[2] - c[2]) * v[2];
  const corners = boxCorners(bounds);
  let hx = 0;
  let hy = 0;
  for (const p of corners) {
    hx = Math.max(hx, Math.abs(dot(p, right)));
    hy = Math.max(hy, Math.abs(dot(p, up)));
  }
  const tiny = bounds.radius * 1e-6 || 1e-9;
  // Orthographic: the half-height H of the view; px per world unit s = (h / 2) / H.
  const halfW = w / 2 / (1 + FIT_MARGIN);
  const halfH = h / 2 / (1 + FIT_MARGIN);
  let s = Math.min(hx > tiny ? halfW / hx : Infinity, hy > tiny ? halfH / hy : Infinity);
  for (const label of labels) {
    const x = dot(label.anchor, right);
    const y = -dot(label.anchor, up); // screen y is down
    for (const [a, b] of [
      [x, halfW - label.maxX],
      [-x, halfW + label.minX],
      [y, halfH - label.maxY],
      [-y, halfH + label.minY],
    ]) {
      if (a > tiny && b > 0) s = Math.min(s, b / a);
    }
  }
  if (!Number.isFinite(s) || s <= 0) s = halfH / (bounds.radius || 1);
  const ortho = h / 2 / s;
  if (projection === "orthographic") return ortho;
  // Perspective: the nearest distance from the centre at which every corner projects inside.
  const tanV = Math.tan((PERSPECTIVE_FOV / 2) * DEG) / (1 + FIT_MARGIN);
  let distance = 0;
  for (const p of corners) {
    const z = dot(p, dir);
    distance = Math.max(distance, z + Math.abs(dot(p, up)) / tanV, z + Math.abs(dot(p, right)) / (tanV * aspect), z + tiny);
  }
  const box = (h / 2) / Math.min(hx > tiny ? halfW / hx : Infinity, hy > tiny ? halfH / hy : Infinity);
  if (Number.isFinite(box) && box > 0) distance *= Math.max(1, ortho / box); // room for the labels
  return distance * Math.tan((PERSPECTIVE_FOV / 2) * DEG);
}

/** Half extents [halfWidth, halfHeight] of an orthographic view: the fit divided by zoom. */
export function orthoHalfExtents(fit: number, zoom: number, width: number, height: number): [number, number] {
  const half = fit / zoom;
  return [(half * width) / Math.max(1, height), half];
}

/** Distance from target to eye in perspective: the fit's half-height seen under the vertical field of view, divided by zoom. */
export function perspectiveDistance(fit: number, zoom: number): number {
  return fit / Math.tan((PERSPECTIVE_FOV / 2) * DEG) / zoom;
}

/** Visible half extents at the target (world units), for panning and zooming at the pointer. */
export function viewHalfExtents(state: CameraState, fit: number, width: number, height: number): [number, number] {
  return orthoHalfExtents(fit, state.zoom, width, height);
}

const _basis = new Matrix4();
const _x = new Vector3();
const _y = new Vector3();
const _z = new Vector3();

/**
 * Pose a three.js camera (orthographic or perspective) from a camera state and the viewport size.
 * `fit` is the half-height of the view at zoom 1 (default: fitHalfHeight of the bounds for this view).
 */
export function applyCamera(
  camera: OrthographicCamera | PerspectiveCamera,
  state: CameraState,
  bounds: Bounds,
  width: number,
  height: number,
  fit?: number,
): void {
  const R = bounds.radius;
  const c = bounds.center;
  const t = state.target ?? c;
  const d = cameraDirection(state.azimuth, state.elevation);
  const up = cameraUp(state.azimuth, state.elevation);
  const right = cameraRight(state.azimuth);
  const off = Math.hypot(t[0] - c[0], t[1] - c[1], t[2] - c[2]);
  const perspective = !!(camera as PerspectiveCamera).isPerspectiveCamera;
  const f = fit ?? fitHalfHeight(bounds, state.azimuth, state.elevation, width, height, perspective ? "perspective" : "orthographic");
  let distance: number;
  if (perspective) {
    const cam = camera as PerspectiveCamera;
    distance = perspectiveDistance(f, state.zoom);
    cam.fov = PERSPECTIVE_FOV;
    cam.aspect = width / height;
  } else {
    const cam = camera as OrthographicCamera;
    const [hw, hh] = orthoHalfExtents(f, state.zoom, width, height);
    cam.left = -hw;
    cam.right = hw;
    cam.top = hh;
    cam.bottom = -hh;
    cam.zoom = 1;
    distance = (DEPTH_MARGIN + 1) * R + off;
  }
  // Depth of the scene centre along the view direction, and planes around it.
  const depth = distance + (t[0] - c[0]) * d[0] + (t[1] - c[1]) * d[1] + (t[2] - c[2]) * d[2];
  camera.near = Math.max(depth - DEPTH_MARGIN * R, (camera as PerspectiveCamera).isPerspectiveCamera ? distance * 0.01 : R * 1e-3);
  camera.far = Math.max(depth + DEPTH_MARGIN * R, camera.near + R);
  camera.position.set(t[0] + d[0] * distance, t[1] + d[1] * distance, t[2] + d[2] * distance);
  _basis.makeBasis(_x.set(right[0], right[1], right[2]), _y.set(up[0], up[1], up[2]), _z.set(d[0], d[1], d[2]));
  camera.quaternion.setFromRotationMatrix(_basis);
  camera.up.set(up[0], up[1], up[2]);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
}

/** Signed shortest angular difference b - a in degrees, in (-180, 180]. */
export function angleDelta(a: number, b: number): number {
  let d = (b - a) % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

/**
 * Camera tween (contract section 5): target linearly (null = scene centre), zoom geometrically,
 * azimuth along the shorter arc, elevation linearly.
 */
export function lerpCamera(a: CameraState, b: CameraState, u: number, center: Vec3): CameraState {
  let target: Vec3 | null;
  if (a.target === null && b.target === null) target = null;
  else if (u >= 1) target = b.target ? [...b.target] : null;
  else {
    const ta = a.target ?? center;
    const tb = b.target ?? center;
    target = [ta[0] + (tb[0] - ta[0]) * u, ta[1] + (tb[1] - ta[1]) * u, ta[2] + (tb[2] - ta[2]) * u];
  }
  return {
    target,
    zoom: a.zoom ** (1 - u) * b.zoom ** u,
    azimuth: a.azimuth + angleDelta(a.azimuth, b.azimuth) * u,
    elevation: a.elevation + (b.elevation - a.elevation) * u,
  };
}

export function cloneCamera(c: CameraState): CameraState {
  return { target: c.target ? [c.target[0], c.target[1], c.target[2]] : null, zoom: c.zoom, azimuth: c.azimuth, elevation: c.elevation };
}

export function cameraEquals(a: CameraState | null | undefined, b: CameraState | null | undefined): boolean {
  if (!a || !b) return a === b;
  if (a.zoom !== b.zoom || a.azimuth !== b.azimuth || a.elevation !== b.elevation) return false;
  if (a.target === null || b.target === null) return a.target === b.target;
  return a.target[0] === b.target[0] && a.target[1] === b.target[1] && a.target[2] === b.target[2];
}

/** Orbit by a pointer drag of (dx, dy) logical px: dragging right turns the scene right, down tilts it towards the viewer. */
export function orbitCamera(state: CameraState, dx: number, dy: number, degreesPerPx = 0.4): CameraState {
  return {
    ...state,
    azimuth: state.azimuth - dx * degreesPerPx,
    elevation: Math.min(90, Math.max(-90, state.elevation + dy * degreesPerPx)),
  };
}

/** Pan by a drag of (dx, dy) logical px, y down; `worldPerPx` world units per logical px at the target. */
export function panCamera(state: CameraState, dx: number, dy: number, worldPerPx: number, center: Vec3): CameraState {
  const t = state.target ?? center;
  const r = cameraRight(state.azimuth);
  const up = cameraUp(state.azimuth, state.elevation);
  const sx = -dx * worldPerPx;
  const sy = dy * worldPerPx;
  return { ...state, target: [t[0] + r[0] * sx + up[0] * sy, t[1] + r[1] * sx + up[1] * sy, t[2] + r[2] * sx + up[2] * sy] };
}

/**
 * Zoom by `factor` keeping the world point under the pointer still. (ndcX, ndcY) in [-1, 1] is the
 * pointer in the viewport, y up; halfW / halfH the visible half extents before the zoom.
 */
export function zoomCameraAt(state: CameraState, factor: number, ndcX: number, ndcY: number, halfW: number, halfH: number, center: Vec3): CameraState {
  const zoom = Math.min(1e4, Math.max(1e-3, state.zoom * factor));
  const keep = 1 - state.zoom / zoom;
  const t = state.target ?? center;
  const r = cameraRight(state.azimuth);
  const up = cameraUp(state.azimuth, state.elevation);
  const ox = ndcX * halfW * keep;
  const oy = ndcY * halfH * keep;
  return { ...state, zoom, target: [t[0] + r[0] * ox + up[0] * oy, t[1] + r[1] * ox + up[1] * oy, t[2] + r[2] * ox + up[2] * oy] };
}
