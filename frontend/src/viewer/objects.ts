// Scene objects of the viewer (contract section 7): mesh, lines, points, arrows, label.
// Each object owns its GPU resources, updates in place when a new spec with the same name and kind
// arrives (buffers are copied again only when their id changes), and disposes what it created.

import {
  BufferAttribute,
  BufferGeometry,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  Points,
  Vector3,
  Vector4,
  type Box3,
  type Camera,
  type Matrix4,
  type MeshLambertMaterial,
  type Object3D,
  type ShaderMaterial,
  type WebGLRenderer,
} from "three";
import type { ArrowsObject, LabelObject, LinesObject, MeshObject, ObjectStyle, PointsObject, SceneObject } from "@/contract/types";
import type { TypedArray } from "@/core/buffers";
import { lerpColor } from "@/core/resolve";
import type { LabelExtent } from "./camera";
import { SRGB_TO_LINEAR } from "./color";
import { EdgeLines, ORDER } from "./edges";
import { BufferField, paramDependencies, type FieldEnv } from "./fields";
import {
  ARROW_HEAD_SIDE,
  ARROW_SHAPE,
  createArrowsMaterial,
  createFaceMaterial,
  createPointsMaterial,
  setColor,
  setFaceOffset,
  setMaterialOpacity,
} from "./materials";
import type { ViewerTheme } from "./theme";

export type StyleMap = ReadonlyMap<string, ObjectStyle>;
export const NO_STYLES: StyleMap = new Map();

/** What a scene object needs from its viewer. */
export interface ItemEnv extends FieldEnv {
  theme: ViewerTheme;
  /** Device px per logical px. */
  pixelScale: number;
  hiddenEdges: boolean;
  /** Container of label elements (logical px of the viewer box). */
  labelLayer: HTMLElement | null;
}

/** Appearance inherited from a container (bodies) and style overrides that apply from above. */
export interface ParentLook {
  /** A style colour of a body or container (wins over the object's own colour). */
  color?: string;
  /** The container's own colour, used when the object's colour is null. */
  fallbackColor: string | null;
  opacity: number;
  visible: boolean;
}
export const ROOT_LOOK: ParentLook = { fallbackColor: null, opacity: 1, visible: true };

/** The resolved appearance of one object. */
export interface Look {
  color: string;
  opacity: number;
  visible: boolean;
}

/** How a style blend picks `visible`: from the start or the end state (contract: switch). */
export type VisibleFrom = "a" | "b";

export function blendLooks(a: Look, b: Look, p: number, visibleFrom: VisibleFrom): Look {
  return {
    color: p <= 0 || a.color === b.color ? a.color : p >= 1 ? b.color : lerpColor(a.color.slice(0, 7), b.color.slice(0, 7), p),
    opacity: a.opacity + (b.opacity - a.opacity) * p,
    visible: visibleFrom === "a" ? a.visible : b.visible,
  };
}

// ----------------------------------------------------------------------------------------------
// base
// ----------------------------------------------------------------------------------------------

export abstract class Item<S extends SceneObject = SceneObject> {
  readonly name: string;
  readonly kind: S["kind"];
  /** Parent of everything the object draws (identity matrix; a body group carries the pose). */
  readonly root = new Group();
  /** Params the object's fields depend on. */
  params: Set<string> = new Set();
  protected spec: S;
  protected look: Look | null = null;
  /** The look on screen when a style tween started: the tween blends from it (an interrupted tween continues). */
  protected heldLook: Look | null = null;

  constructor(
    spec: S,
    protected readonly env: ItemEnv,
    parent: Object3D,
  ) {
    this.name = spec.name;
    this.kind = spec.kind;
    this.spec = spec;
    this.root.matrixAutoUpdate = false;
    this.root.name = spec.name;
    parent.add(this.root);
  }

  /** A new spec with the same name and kind (also the first one). */
  update(spec: S): void {
    this.spec = spec;
    this.params = paramDependencies(spec);
    this.refresh();
    if (this.look) this.applyLook(this.look);
  }

  /** Params changed: re-read the dynamic fields. */
  sample(): void {
    this.refresh();
  }

  /** The object's appearance under a style map. */
  lookUnder(styles: StyleMap, parent: ParentLook): Look {
    const st = styles.get(this.name);
    return {
      color: st?.color ?? parent.color ?? this.spec.color ?? parent.fallbackColor ?? this.defaultColor(),
      opacity: (st?.opacity ?? this.spec.opacity) * parent.opacity,
      visible: (st?.visible ?? this.spec.visible) && parent.visible,
    };
  }

  /** Apply styles blended from `a` (or the held look) to `b` at p (p = 1: exactly `b`). */
  applyStyles(a: StyleMap, b: StyleMap, p: number, visibleFrom: VisibleFrom, parentA: ParentLook = ROOT_LOOK, parentB: ParentLook = parentA): void {
    const start = this.heldLook;
    let look: Look;
    if (start && p < 1) look = blendLooks(start, this.lookUnder(b, parentB), p, visibleFrom);
    else if (a === b && parentA === parentB) look = this.lookUnder(b, parentB);
    else look = blendLooks(this.lookUnder(a, parentA), this.lookUnder(b, parentB), p, visibleFrom);
    this.look = look;
    this.applyLook(look);
  }

  /** Keep the look on screen as the start of the next style tween. */
  holdLook(): void {
    this.heldLook = this.look ? { ...this.look } : null;
  }

  releaseLook(): void {
    this.heldLook = null;
  }

  get shown(): boolean {
    return this.look ? this.look.visible : this.spec.visible;
  }

  protected defaultColor(): string {
    return this.env.theme.fg;
  }

  protected abstract refresh(): void;
  protected abstract applyLook(look: Look): void;

  setPixelScale(_k: number): void {}
  setHiddenEdges(_on: boolean): void {}

  /** Expand `box` by the object's geometry, transformed by `matrix` (null = identity). */
  abstract expandBounds(box: Box3, matrix: Matrix4 | null): void;

  /** Centre in the root's frame (for anchors); false when there is no geometry. */
  abstract center(out: Vector3): boolean;

  /** Called after the camera moved: labels project their anchor here. */
  project(_camera: Camera, _width: number, _height: number): void {}

  /** Labels add their text box around their anchor (transformed by `matrix`), so fitting leaves room for them. */
  labelExtents(_out: LabelExtent[], _matrix: Matrix4 | null): void {}

  dispose(): void {
    this.root.removeFromParent();
  }
}

const _v = new Vector3();

/** Expand a box by xyz triples, optionally transformed. */
export function expandByPositions(box: Box3, data: ArrayLike<number>, matrix: Matrix4 | null): void {
  for (let k = 0; k + 2 < data.length; k += 3) {
    _v.set(data[k], data[k + 1], data[k + 2]);
    if (matrix) _v.applyMatrix4(matrix);
    box.expandByPoint(_v);
  }
}

/** Centre of the bounding box of xyz triples. */
export function centerOf(data: ArrayLike<number>, out: Vector3): boolean {
  if (data.length < 3) return false;
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let k = 0; k + 2 < data.length; k += 3) {
    const x = data[k], y = data[k + 1], z = data[k + 2];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
    if (z < z0) z0 = z;
    if (z > z1) z1 = z;
  }
  out.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  return true;
}

function copyInto(target: Float32Array, source: TypedArray): void {
  const n = Math.min(target.length, source.length);
  for (let k = 0; k < n; k++) target[k] = source[k];
}

// ----------------------------------------------------------------------------------------------
// mesh
// ----------------------------------------------------------------------------------------------

export class MeshItem extends Item<MeshObject> {
  private readonly fPositions = new BufferField();
  private readonly fTriangles = new BufferField();
  private readonly fFaces = new BufferField();
  private readonly fEdges = new BufferField();
  private readonly fMeshEdges = new BufferField();
  private readonly fColors = new BufferField();
  private readonly fScalars = new BufferField();
  private geometry: BufferGeometry | null = null;
  private material: MeshLambertMaterial | null = null;
  private mesh: Mesh | null = null;
  private layoutKey = "";
  private materialKey = "";
  private edges: EdgeLines | null = null;
  private meshEdges: EdgeLines | null = null;
  /** Triangle corners are separate vertices (per-face colours or scalars). */
  private expanded = false;

  protected refresh(): void {
    const s = this.spec;
    const env = this.env;
    const pos = this.fPositions.read(s.positions, env);
    const tri = this.fTriangles.read(s.triangles, env);
    const fac = this.fFaces.read(s.triangle_faces, env);
    const col = this.fColors.read(s.colors ? s.colors.values : null, env);
    const sca = this.fScalars.read(s.scalars ? s.scalars.values : null, env);
    const edg = this.fEdges.read(s.edges, env);
    const med = this.fMeshEdges.read(s.mesh_edges, env);
    const P = this.fPositions.array;
    const T = this.fTriangles.array;
    if (!P) {
      this.clear();
      return;
    }
    const colorsOn = s.colors && this.fColors.array ? s.colors.on : null;
    const scalarsOn = s.scalars && this.fScalars.array ? s.scalars.on : null;
    this.expanded = colorsOn === "face" || scalarsOn === "face";
    const layoutKey = `${this.expanded}|${colorsOn}|${scalarsOn}|${P.data.length}|${T ? T.data.length : 0}`;
    if (!this.geometry || tri || fac || layoutKey !== this.layoutKey) {
      this.buildGeometry();
      this.layoutKey = layoutKey;
    } else {
      if (pos) this.writePositions();
      if (col) this.writeColors();
      if (sca) this.writeScalars();
    }
    const materialKey = `${colorsOn !== null && scalarsOn === null}|${scalarsOn !== null ? s.scalars!.colormap : ""}`;
    if (!this.material || materialKey !== this.materialKey) this.buildMaterial(materialKey);
    const uniforms = this.material!.userData.skUniforms as { skRange: { value: { set(a: number, b: number): void } } } | undefined;
    if (uniforms && s.scalars) uniforms.skRange.value.set(s.scalars.range[0], s.scalars.range[1]);
    this.edges = this.syncEdges(this.edges, this.fEdges, edg || pos, edg, false);
    this.meshEdges = this.syncEdges(this.meshEdges, this.fMeshEdges, med || pos, med, true);
  }

  private syncEdges(lines: EdgeLines | null, field: BufferField, moved: boolean, changed: boolean, thin: boolean): EdgeLines | null {
    const P = this.fPositions.array!;
    const pairs = field.array;
    if (!pairs || pairs.data.length === 0) {
      lines?.dispose();
      return null;
    }
    if (lines && !changed) {
      if (moved) lines.setPositions(P.data);
      return lines;
    }
    lines?.dispose();
    const theme = this.env.theme;
    const created = new EdgeLines(this.root, P.data, pairs.data, {
      color: this.spec.edge_color ?? theme.edge,
      width: thin ? theme.edgeWidth * 0.5 : theme.edgeWidth,
      opacity: this.look?.opacity ?? this.spec.opacity,
      dashed: false,
      hiddenColor: thin ? null : theme.hiddenEdge,
    });
    created.setPixelScale(this.env.pixelScale);
    created.setHiddenEdges(this.env.hiddenEdges);
    created.setShown(this.shown);
    return created;
  }

  private vertexCount(): number {
    const T = this.fTriangles.array;
    return this.expanded ? (T ? T.data.length : 0) : this.fPositions.array!.data.length / 3;
  }

  private buildGeometry(): void {
    this.geometry?.dispose();
    const geometry = new BufferGeometry();
    const n = this.vertexCount();
    geometry.setAttribute("position", new BufferAttribute(new Float32Array(n * 3), 3));
    const T = this.fTriangles.array;
    if (!this.expanded && T) geometry.setIndex(new BufferAttribute(T.data instanceof Uint32Array ? T.data : Uint32Array.from(T.data), 1));
    if (!T) geometry.setDrawRange(0, 0);
    if (this.fColors.array && !this.fScalars.array) geometry.setAttribute("color", new BufferAttribute(new Float32Array(n * 3), 3));
    if (this.fScalars.array) geometry.setAttribute("skScalar", new BufferAttribute(new Float32Array(n), 1));
    this.geometry = geometry;
    this.writePositions();
    this.writeColors();
    this.writeScalars();
    if (this.mesh) this.mesh.geometry = geometry;
  }

  private buildMaterial(key: string): void {
    const s = this.spec;
    const look = this.look ?? { color: s.color ?? this.env.theme.face, opacity: s.opacity, visible: s.visible };
    this.material?.dispose();
    const scalars = this.fScalars.array && s.scalars ? s.scalars : null;
    this.material = createFaceMaterial({
      color: look.color,
      opacity: look.opacity,
      vertexColors: !scalars && !!this.fColors.array,
      colormap: scalars ? scalars.colormap : null,
      range: scalars ? scalars.range : [0, 1],
    });
    this.material.depthWrite = look.opacity >= 1;
    setFaceOffset(this.material, this.env.theme.edgeWidth * this.env.pixelScale);
    this.materialKey = key;
    if (!this.mesh) {
      this.mesh = new Mesh(this.geometry!, this.material);
      this.mesh.renderOrder = ORDER.faces;
      this.mesh.frustumCulled = false;
      this.mesh.matrixAutoUpdate = false;
      this.root.add(this.mesh);
    } else this.mesh.material = this.material;
  }

  private writePositions(): void {
    const attr = this.geometry!.getAttribute("position") as BufferAttribute;
    const out = attr.array as Float32Array;
    const P = this.fPositions.array!.data;
    if (!this.expanded) copyInto(out, P);
    else {
      const T = this.fTriangles.array!.data;
      for (let c = 0; c < T.length; c++) {
        const v = T[c] * 3;
        out[c * 3] = P[v];
        out[c * 3 + 1] = P[v + 1];
        out[c * 3 + 2] = P[v + 2];
      }
    }
    attr.needsUpdate = true;
  }

  /** Index of the colour / scalar entry of triangle corner c. */
  private entryOf(on: "vertex" | "face", c: number): number {
    const T = this.fTriangles.array!.data;
    if (on === "vertex") return T[c];
    const t = (c / 3) | 0;
    const F = this.fFaces.array;
    return F ? F.data[t] : t;
  }

  private writeColors(): void {
    const attr = this.geometry?.getAttribute("color") as BufferAttribute | undefined;
    const C = this.fColors.array;
    if (!attr || !C || !this.spec.colors) return;
    const out = attr.array as Float32Array;
    const data = C.data;
    const lut = data instanceof Uint8Array ? SRGB_TO_LINEAR : null;
    const n = out.length / 3;
    const on = this.spec.colors.on;
    for (let c = 0; c < n; c++) {
      const e = (this.expanded ? this.entryOf(on, c) : c) * 3;
      for (let k = 0; k < 3; k++) out[c * 3 + k] = lut ? lut[data[e + k]] : SRGB_TO_LINEAR[Math.max(0, Math.min(255, Math.round(data[e + k])))];
    }
    attr.needsUpdate = true;
  }

  private writeScalars(): void {
    const attr = this.geometry?.getAttribute("skScalar") as BufferAttribute | undefined;
    const S = this.fScalars.array;
    if (!attr || !S || !this.spec.scalars) return;
    const out = attr.array as Float32Array;
    const on = this.spec.scalars.on;
    for (let c = 0; c < out.length; c++) out[c] = S.data[this.expanded ? this.entryOf(on, c) : c];
    attr.needsUpdate = true;
  }

  protected override defaultColor(): string {
    return this.env.theme.face;
  }

  protected applyLook(look: Look): void {
    if (this.material) {
      if (!this.fColors.array && !this.fScalars.array) setColor(this.material.color, look.color);
      setMaterialOpacity(this.material, look.opacity);
      this.material.depthWrite = look.opacity >= 1;
    }
    if (this.mesh) this.mesh.visible = look.visible;
    const edgeColor = this.spec.edge_color ?? this.env.theme.edge;
    for (const lines of [this.edges, this.meshEdges]) {
      if (!lines) continue;
      lines.setColor(edgeColor, this.env.theme.hiddenEdge);
      lines.setOpacity(look.opacity);
      lines.setShown(look.visible);
    }
  }

  override setPixelScale(k: number): void {
    this.edges?.setPixelScale(k);
    this.meshEdges?.setPixelScale(k);
    if (this.material) setFaceOffset(this.material, this.env.theme.edgeWidth * k);
  }

  override setHiddenEdges(on: boolean): void {
    this.edges?.setHiddenEdges(on);
  }

  expandBounds(box: Box3, matrix: Matrix4 | null): void {
    const P = this.fPositions.array;
    if (P) expandByPositions(box, P.data, matrix);
  }

  center(out: Vector3): boolean {
    const P = this.fPositions.array;
    return P ? centerOf(P.data, out) : false;
  }

  private clear(): void {
    this.edges?.dispose();
    this.meshEdges?.dispose();
    this.edges = this.meshEdges = null;
    if (this.mesh) this.mesh.removeFromParent();
    this.mesh = null;
    this.geometry?.dispose();
    this.material?.dispose();
    this.geometry = null;
    this.material = null;
    this.layoutKey = this.materialKey = "";
  }

  override dispose(): void {
    this.clear();
    super.dispose();
  }
}

// ----------------------------------------------------------------------------------------------
// lines
// ----------------------------------------------------------------------------------------------

export class LinesItem extends Item<LinesObject> {
  private readonly fPositions = new BufferField();
  private readonly fSegments = new BufferField();
  private lines: EdgeLines | null = null;
  private count = -1;

  protected refresh(): void {
    const s = this.spec;
    const pos = this.fPositions.read(s.positions, this.env);
    const seg = this.fSegments.read(s.segments, this.env);
    const P = this.fPositions.array;
    const E = this.fSegments.array;
    if (!P || !E || E.data.length === 0) {
      this.lines?.dispose();
      this.lines = null;
      return;
    }
    if (!this.lines || seg || P.data.length !== this.count) {
      this.lines?.dispose();
      const look = this.look ?? this.lookUnder(NO_STYLES, ROOT_LOOK);
      this.lines = new EdgeLines(this.root, P.data, E.data, { color: look.color, width: s.width, opacity: look.opacity, dashed: s.dashed, hiddenColor: null });
      this.lines.setPixelScale(this.env.pixelScale);
      this.lines.setShown(look.visible);
      this.lines.visible.renderOrder = ORDER.lines;
      this.count = P.data.length;
    } else if (pos) this.lines.setPositions(P.data);
    this.lines.setWidth(s.width, this.env.pixelScale);
    this.lines.setDashed(s.dashed);
  }

  protected applyLook(look: Look): void {
    if (!this.lines) return;
    this.lines.setColor(look.color, null);
    this.lines.setOpacity(look.opacity);
    this.lines.setShown(look.visible);
  }

  override setPixelScale(k: number): void {
    this.lines?.setPixelScale(k);
  }

  expandBounds(box: Box3, matrix: Matrix4 | null): void {
    const P = this.fPositions.array;
    if (P) expandByPositions(box, P.data, matrix);
  }

  center(out: Vector3): boolean {
    const P = this.fPositions.array;
    return P ? centerOf(P.data, out) : false;
  }

  override dispose(): void {
    this.lines?.dispose();
    super.dispose();
  }
}

// ----------------------------------------------------------------------------------------------
// points
// ----------------------------------------------------------------------------------------------

export class PointsItem extends Item<PointsObject> {
  private readonly fPositions = new BufferField();
  private readonly fColors = new BufferField();
  private geometry: BufferGeometry | null = null;
  private material: ShaderMaterial | null = null;
  private points: Points | null = null;
  private key = "";

  protected refresh(): void {
    const s = this.spec;
    const pos = this.fPositions.read(s.positions, this.env);
    const col = this.fColors.read(s.colors, this.env);
    const P = this.fPositions.array;
    if (!P) {
      this.clear();
      return;
    }
    const perPoint = !!this.fColors.array;
    const key = `${P.data.length}|${perPoint}`;
    if (!this.points || key !== this.key) {
      this.clear();
      const look = this.look ?? this.lookUnder(NO_STYLES, ROOT_LOOK);
      this.geometry = new BufferGeometry();
      this.geometry.setAttribute("position", new BufferAttribute(new Float32Array(P.data.length), 3));
      if (perPoint) this.geometry.setAttribute("skColor", new BufferAttribute(new Float32Array(P.data.length), 3));
      this.material = createPointsMaterial(look.color, s.size, look.opacity, perPoint);
      this.points = new Points(this.geometry, this.material);
      this.points.renderOrder = ORDER.points;
      this.points.frustumCulled = false;
      this.points.matrixAutoUpdate = false;
      this.points.visible = look.visible;
      this.root.add(this.points);
      this.key = key;
      this.writePositions();
      this.writeColors();
    } else {
      if (pos) this.writePositions();
      if (col) this.writeColors();
    }
    this.material!.userData.skSize = s.size;
    this.setPixelScale(this.env.pixelScale);
  }

  private writePositions(): void {
    const attr = this.geometry!.getAttribute("position") as BufferAttribute;
    copyInto(attr.array as Float32Array, this.fPositions.array!.data);
    attr.needsUpdate = true;
  }

  private writeColors(): void {
    const attr = this.geometry?.getAttribute("skColor") as BufferAttribute | undefined;
    const C = this.fColors.array;
    if (!attr || !C) return;
    const out = attr.array as Float32Array;
    for (let k = 0; k < out.length && k < C.data.length; k++) out[k] = SRGB_TO_LINEAR[Math.max(0, Math.min(255, Math.round(C.data[k])))];
    attr.needsUpdate = true;
  }

  protected applyLook(look: Look): void {
    if (!this.material || !this.points) return;
    setColor(this.material.uniforms.uColor.value, look.color);
    this.material.uniforms.uOpacity.value = look.opacity;
    setMaterialOpacity(this.material, look.opacity);
    this.points.visible = look.visible;
  }

  override setPixelScale(k: number): void {
    if (this.material) this.material.uniforms.uSize.value = (this.material.userData.skSize as number) * k;
  }

  expandBounds(box: Box3, matrix: Matrix4 | null): void {
    const P = this.fPositions.array;
    if (P) expandByPositions(box, P.data, matrix);
  }

  center(out: Vector3): boolean {
    const P = this.fPositions.array;
    return P ? centerOf(P.data, out) : false;
  }

  private clear(): void {
    this.points?.removeFromParent();
    this.geometry?.dispose();
    this.material?.dispose();
    this.points = null;
    this.geometry = null;
    this.material = null;
    this.key = "";
  }

  override dispose(): void {
    this.clear();
    super.dispose();
  }
}

// ----------------------------------------------------------------------------------------------
// arrows
// ----------------------------------------------------------------------------------------------

const _viewport = new Vector4();

export class ArrowsItem extends Item<ArrowsObject> {
  private readonly fOrigins = new BufferField();
  private readonly fVectors = new BufferField();
  private geometry: InstancedBufferGeometry | null = null;
  private material: ShaderMaterial | null = null;
  private mesh: Mesh | null = null;
  private count = -1;
  private lastScale = NaN;

  protected refresh(): void {
    const s = this.spec;
    const o = this.fOrigins.read(s.origins, this.env);
    const v = this.fVectors.read(s.vectors, this.env);
    const O = this.fOrigins.array;
    const V = this.fVectors.array;
    if (!O || !V) {
      this.clear();
      return;
    }
    const count = Math.min(O.data.length, V.data.length) / 3;
    if (!this.mesh || count !== this.count) {
      this.clear();
      const look = this.look ?? this.lookUnder(NO_STYLES, ROOT_LOOK);
      const geometry = new InstancedBufferGeometry();
      geometry.setAttribute("position", new BufferAttribute(ARROW_SHAPE, 3));
      geometry.setAttribute("aHead", new BufferAttribute(ARROW_HEAD_SIDE, 1));
      geometry.setAttribute("iTail", new InstancedBufferAttribute(new Float32Array(count * 3), 3));
      geometry.setAttribute("iTip", new InstancedBufferAttribute(new Float32Array(count * 3), 3));
      geometry.instanceCount = count;
      this.geometry = geometry;
      this.material = createArrowsMaterial(look.color, s.width, s.head_size, look.opacity);
      const mesh = new Mesh(geometry, this.material);
      mesh.renderOrder = ORDER.arrows;
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      mesh.visible = look.visible;
      const uniforms = this.material.uniforms;
      mesh.onBeforeRender = (renderer: WebGLRenderer) => {
        renderer.getViewport(_viewport);
        (uniforms.uResolution.value as { set(x: number, y: number): void }).set(_viewport.z, _viewport.w);
      };
      this.mesh = mesh;
      this.root.add(mesh);
      this.count = count;
      this.writeArrows();
    } else if (o || v || s.scale !== this.lastScale) this.writeArrows();
    this.material!.userData.skWidth = s.width;
    this.material!.userData.skHead = s.head_size;
    this.setPixelScale(this.env.pixelScale);
  }

  private writeArrows(): void {
    const O = this.fOrigins.array!.data;
    const V = this.fVectors.array!.data;
    const tail = this.geometry!.getAttribute("iTail") as InstancedBufferAttribute;
    const tip = this.geometry!.getAttribute("iTip") as InstancedBufferAttribute;
    const t0 = tail.array as Float32Array;
    const t1 = tip.array as Float32Array;
    const scale = this.spec.scale;
    for (let k = 0; k < this.count * 3; k++) {
      t0[k] = O[k];
      t1[k] = O[k] + V[k] * scale;
    }
    tail.needsUpdate = true;
    tip.needsUpdate = true;
    this.lastScale = scale;
  }

  protected applyLook(look: Look): void {
    if (!this.material || !this.mesh) return;
    setColor(this.material.uniforms.uColor.value, look.color);
    this.material.uniforms.uOpacity.value = look.opacity;
    setMaterialOpacity(this.material, look.opacity);
    this.mesh.visible = look.visible;
  }

  override setPixelScale(k: number): void {
    if (!this.material) return;
    this.material.uniforms.uWidth.value = (this.material.userData.skWidth as number) * k;
    this.material.uniforms.uHead.value = (this.material.userData.skHead as number) * k;
  }

  expandBounds(box: Box3, matrix: Matrix4 | null): void {
    if (!this.geometry) return;
    expandByPositions(box, (this.geometry.getAttribute("iTail") as InstancedBufferAttribute).array, matrix);
    expandByPositions(box, (this.geometry.getAttribute("iTip") as InstancedBufferAttribute).array, matrix);
  }

  center(out: Vector3): boolean {
    const O = this.fOrigins.array;
    return O ? centerOf(O.data, out) : false;
  }

  private clear(): void {
    this.mesh?.removeFromParent();
    this.geometry?.dispose();
    this.material?.dispose();
    this.mesh = null;
    this.geometry = null;
    this.material = null;
    this.count = -1;
  }

  override dispose(): void {
    this.clear();
    super.dispose();
  }
}

// ----------------------------------------------------------------------------------------------
// label
// ----------------------------------------------------------------------------------------------

/** Translation of the label box relative to the projected anchor, and the gap direction. */
/** Per align: the fraction of the text box left of / above the point, and the gap direction. */
const ALIGN: Record<LabelObject["align"], [number, number, number, number]> = {
  center: [0.5, 0.5, 0, 0],
  left: [1, 0.5, -1, 0],
  right: [0, 0.5, 1, 0],
  above: [0.5, 1, 0, -1],
  below: [0.5, 0, 0, 1],
};

const _p = new Vector3();

export class LabelItem extends Item<LabelObject> {
  private readonly fPosition = new BufferField();
  private readonly anchor = new Vector3();
  private hasAnchor = false;
  private readonly el: HTMLDivElement | null = null;
  private transform = "";
  private onScreen = true;
  /** The text box drawn at the last projection, in px of the viewer box (top left origin), or null when hidden. */
  private drawnBox: [number, number, number, number] | null = null;
  /** The text box in logical px (measured once per text and size; estimated where there is no layout). */
  private boxSize: [number, number] | null = null;

  constructor(spec: LabelObject, env: ItemEnv, parent: Object3D) {
    super(spec, env, parent);
    if (env.labelLayer && typeof document !== "undefined") {
      const el = document.createElement("div");
      el.className = "sk-viewer-label";
      el.dataset.skName = spec.name;
      Object.assign(el.style, {
        position: "absolute",
        left: "0",
        top: "0",
        whiteSpace: "pre",
        pointerEvents: "none",
        lineHeight: "1.2",
        fontFamily: "var(--sk-font-body, system-ui, sans-serif)",
        willChange: "transform",
      });
      env.labelLayer.appendChild(el);
      this.el = el;
    }
  }

  protected refresh(): void {
    const s = this.spec;
    if (Array.isArray(s.position)) {
      this.anchor.set(s.position[0], s.position[1], s.position[2]);
      this.hasAnchor = true;
    } else {
      this.fPosition.read(s.position, this.env);
      const P = this.fPosition.array;
      this.hasAnchor = !!P && P.data.length >= 3;
      if (P && this.hasAnchor) this.anchor.set(P.data[0], P.data[1], P.data[2]);
    }
    if (this.el) {
      if (this.el.textContent !== s.text) this.el.textContent = s.text;
      const size = s.size ?? this.env.theme.labelSize;
      this.el.style.fontSize = `${size}px`;
      this.transform = "";
    }
    this.boxSize = null;
  }

  /** Width and height of the text in logical px. */
  textSize(): [number, number] {
    if (this.boxSize) return this.boxSize;
    const size = this.spec.size ?? this.env.theme.labelSize;
    const w = this.el?.offsetWidth ?? 0;
    const h = this.el?.offsetHeight ?? 0;
    if (w > 0 && h > 0) return (this.boxSize = [w, h]);
    // no layout (not in a document yet, or tests): an estimate, not cached
    const lines = this.spec.text.split("\n");
    return [0.6 * size * Math.max(...lines.map((line) => line.length)), 1.2 * size * lines.length];
  }

  /** The text box relative to the projected anchor, logical px, y down. */
  private extent(): [number, number, number, number] {
    const s = this.spec;
    const [w, h] = this.textSize();
    const [fx, fy, gx, gy] = ALIGN[s.align] ?? ALIGN.center;
    const gap = 0.3 * (s.size ?? this.env.theme.labelSize);
    const x = s.offset[0] + gx * gap - fx * w;
    const y = s.offset[1] + gy * gap - fy * h;
    return [x, x + w, y, y + h];
  }

  override labelExtents(out: LabelExtent[], matrix: Matrix4 | null): void {
    if (!this.hasAnchor || !this.shown) return;
    _p.copy(this.anchor);
    if (matrix) _p.applyMatrix4(matrix);
    const [minX, maxX, minY, maxY] = this.extent();
    out.push({ anchor: [_p.x, _p.y, _p.z], minX, maxX, minY, maxY });
  }

  protected applyLook(look: Look): void {
    if (!this.el) return;
    this.el.style.color = look.color;
    this.el.style.opacity = String(look.opacity);
    this.el.style.visibility = look.visible && this.onScreen ? "" : "hidden"; // "" inherits: hidden slides stay hidden
  }

  /**
   * Project the anchor (through the root's world matrix) and move the element. A label whose
   * anchor is outside the viewer box is hidden; otherwise its text is kept inside the box.
   */
  override project(camera: Camera, width: number, height: number): void {
    if (!this.el || !this.hasAnchor) return;
    _p.copy(this.anchor).applyMatrix4(this.root.matrixWorld);
    _p.applyMatrix4(camera.matrixWorldInverse).applyMatrix4(camera.projectionMatrix);
    const inside = (v: number) => v >= -1 - 1e-9 && v <= 1 + 1e-9;
    const onScreen = inside(_p.x) && inside(_p.y) && inside(_p.z);
    if (onScreen !== this.onScreen) {
      this.onScreen = onScreen;
      this.el.style.visibility = onScreen && this.shown ? "" : "hidden";
    }
    if (!onScreen) {
      this.drawnBox = null;
      return;
    }
    const [minX, maxX, minY, maxY] = this.extent();
    const ax = ((_p.x + 1) / 2) * width;
    const ay = ((1 - _p.y) / 2) * height;
    // the text box, moved back inside the viewer box where it would stick out (never past its far side)
    const x = Math.max(0, Math.min(ax + minX, width - (maxX - minX)));
    const y = Math.max(0, Math.min(ay + minY, height - (maxY - minY)));
    this.drawnBox = [x, y, maxX - minX, maxY - minY];
    const transform = `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px)`;
    if (transform !== this.transform) {
      this.el.style.transform = transform;
      this.transform = transform;
    }
  }

  /**
   * The label's text box as drawn at the last projection, in px of the viewer box (what a highlight
   * around the label frames); null before the first projection, or while the label is not drawn.
   */
  screenBox(): [number, number, number, number] | null {
    return this.shown && this.hasAnchor ? this.drawnBox : null;
  }

  expandBounds(box: Box3, matrix: Matrix4 | null): void {
    if (!this.hasAnchor) return;
    _p.copy(this.anchor);
    if (matrix) _p.applyMatrix4(matrix);
    box.expandByPoint(_p);
  }

  center(out: Vector3): boolean {
    if (!this.hasAnchor) return false;
    out.copy(this.anchor);
    return true;
  }

  override dispose(): void {
    this.el?.remove();
    super.dispose();
  }
}

// ----------------------------------------------------------------------------------------------
// factory
// ----------------------------------------------------------------------------------------------

export type LeafObject = MeshObject | LinesObject | PointsObject | ArrowsObject | LabelObject;

/** Create the object for a (non-bodies) spec under `parent`; null for unknown kinds. */
export function createLeaf(spec: LeafObject, env: ItemEnv, parent: Object3D): Item | null {
  let item: Item | null = null;
  switch (spec.kind) {
    case "mesh":
      item = new MeshItem(spec, env, parent);
      break;
    case "lines":
      item = new LinesItem(spec, env, parent);
      break;
    case "points":
      item = new PointsItem(spec, env, parent);
      break;
    case "arrows":
      item = new ArrowsItem(spec, env, parent);
      break;
    case "label":
      item = new LabelItem(spec, env, parent);
      break;
    default:
      env.report("warn", `unknown scene object kind ${JSON.stringify((spec as { kind: unknown }).kind)}`);
      return null;
  }
  item.update(spec as never);
  return item;
}
