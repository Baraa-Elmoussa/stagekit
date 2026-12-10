// Rigid bodies (contract section 7): N bodies whose geometry (rest coordinates) is uploaded once;
// afterwards only their matrices change. A pose track [S, N, 4, 4] is sampled straight into one
// persistent row-major array (screw interpolation), which is copied into the body matrices.

import { Box3, Group, Vector3, type Camera, type Matrix4, type Object3D } from "three";
import type { BodiesObject, Ease } from "@/contract/types";
import { easeValue, type LabelExtent } from "./camera";
import { BufferField, paramDependencies } from "./fields";
import { fillIdentity, setMatrixFromRowMajor } from "./matrix";
import { createLeaf, Item, LabelItem, type ItemEnv, type Look, type ParentLook, type StyleMap, type VisibleFrom } from "./objects";
import { screwInterpolateMany } from "./screw";

interface BodyEntry {
  name: string;
  group: Group;
  parts: Item[];
  /** Centre of the body's geometry in rest coordinates. */
  rest: Vector3;
  hasRest: boolean;
}

interface PoseMorph {
  from: Float32Array;
  out: Float32Array;
  start: number;
  duration: number;
  ease: Ease;
}

const _box = new Box3();

function signature(spec: BodiesObject): string {
  return spec.bodies.map((b) => b.name + ":" + b.objects.map((o) => o.kind + "/" + o.name).join(",")).join(";");
}

export class BodiesItem extends Item<BodiesObject> {
  private bodies: BodyEntry[] = [];
  private structure = "";
  private readonly fPoses = new BufferField();
  private identity = new Float32Array(0);
  /** The poses on screen, row-major [N, 4, 4] (a view of the sampled track, or the morph output). */
  private display: Float32Array = new Float32Array(0);
  private morph: PoseMorph | null = null;
  private lastStyles: [StyleMap, StyleMap, number, VisibleFrom] | null = null;
  private partParams = false;

  constructor(spec: BodiesObject, env: ItemEnv, parent: Object3D) {
    super(spec, env, parent);
  }

  get count(): number {
    return this.bodies.length;
  }

  override update(spec: BodiesObject): void {
    this.spec = spec;
    const structure = signature(spec);
    if (structure !== this.structure) {
      this.rebuild();
      this.structure = structure;
    } else {
      spec.bodies.forEach((body, n) => body.objects.forEach((part, k) => this.bodies[n].parts[k]?.update(part as never)));
    }
    this.params = paramDependencies(spec);
    this.partParams = this.bodies.some((b) => b.parts.some((p) => p.params.size > 0));
    this.readPoses(true);
    if (this.lastStyles) this.applyStyles(...this.lastStyles);
  }

  private rebuild(): void {
    for (const body of this.bodies) {
      body.parts.forEach((p) => p.dispose());
      body.group.removeFromParent();
    }
    this.bodies = this.spec.bodies.map((b) => {
      const group = new Group();
      group.name = b.name;
      group.matrixAutoUpdate = false;
      this.root.add(group);
      const parts = b.objects.map((o) => createLeaf(o, this.env, group)).filter((p): p is Item => p !== null);
      _box.makeEmpty();
      parts.forEach((p) => p.expandBounds(_box, null));
      const rest = new Vector3();
      const hasRest = !_box.isEmpty();
      if (hasRest) _box.getCenter(rest);
      return { name: b.name, group, parts, rest, hasRest };
    });
    const N = this.bodies.length;
    this.identity = new Float32Array(N * 16);
    fillIdentity(this.identity, N);
    this.display = this.identity;
    this.setPixelScale(this.env.pixelScale);
    this.setHiddenEdges(this.env.hiddenEdges);
  }

  /** Params changed: only the poses (and parts with dynamic fields) are read again. */
  override sample(): void {
    if (this.partParams) for (const body of this.bodies) for (const part of body.parts) if (part.params.size) part.sample();
    this.readPoses(false);
  }

  /** The current sampled poses (N * 16 numbers; identity when poses are null or too short). */
  private sampled(): Float32Array {
    const P = this.fPoses.array;
    const n = this.bodies.length * 16;
    if (P && P.data instanceof Float32Array && P.data.length >= n) return P.data.length === n ? P.data : P.data.subarray(0, n);
    return this.identity;
  }

  private readPoses(force: boolean): void {
    const changed = this.fPoses.read(this.spec.poses, this.env);
    const P = this.fPoses.array;
    if (changed && P && P.data.length < this.bodies.length * 16) {
      this.env.report("warn", `${this.name}: poses hold ${P.data.length / 16} matrices for ${this.bodies.length} bodies`);
    }
    if (!changed && !force) return;
    if (!this.morph) {
      this.display = this.sampled();
      this.applyPoses();
    }
  }

  private applyPoses(): void {
    const d = this.display;
    for (let n = 0; n < this.bodies.length; n++) {
      const g = this.bodies[n].group;
      setMatrixFromRowMajor(g.matrix, d, n * 16);
      g.matrixWorldNeedsUpdate = true;
    }
  }

  /** Copy of the poses on screen (morph snapshots). */
  snapshotPoses(): Float32Array {
    return this.display.slice();
  }

  /** Tween the poses from `from` (another viewer's snapshot) to the current ones by screw motion. */
  morphFrom(from: Float32Array, durationMs: number, ease: Ease, now: number): boolean {
    const n = this.bodies.length * 16;
    if (from.length !== n || durationMs <= 0) return false;
    this.morph = { from: from.slice(), out: new Float32Array(n), start: now, duration: durationMs, ease };
    this.display = this.morph.out;
    screwInterpolateMany(this.morph.from, 0, this.sampled(), 0, this.bodies.length, 0, this.morph.out, 0);
    this.applyPoses();
    return true;
  }

  /** Advance a pose morph; true while it runs. */
  stepMorph(now: number): boolean {
    const m = this.morph;
    if (!m) return false;
    const s = (now - m.start) / m.duration;
    if (s >= 1) {
      this.morph = null;
      this.display = this.sampled();
      this.applyPoses();
      return false;
    }
    screwInterpolateMany(m.from, 0, this.sampled(), 0, this.bodies.length, easeValue(m.ease, s), m.out, 0);
    this.applyPoses();
    return true;
  }

  cancelMorph(): void {
    if (!this.morph) return;
    this.morph = null;
    this.display = this.sampled();
    this.applyPoses();
  }

  // -- styles: container, then body, then part -------------------------------------------------

  private containerLook(styles: StyleMap): ParentLook {
    const st = styles.get(this.name);
    return { color: st?.color, fallbackColor: this.spec.color, opacity: st?.opacity ?? this.spec.opacity, visible: st?.visible ?? this.spec.visible };
  }

  private bodyLook(styles: StyleMap, container: ParentLook, name: string): ParentLook {
    const st = styles.get(name);
    return {
      color: st?.color ?? container.color,
      fallbackColor: container.fallbackColor,
      opacity: container.opacity * (st?.opacity ?? 1),
      visible: container.visible && (st?.visible ?? true),
    };
  }

  override applyStyles(a: StyleMap, b: StyleMap, p: number, visibleFrom: VisibleFrom): void {
    this.lastStyles = [a, b, p, visibleFrom];
    const ca = this.containerLook(a);
    const cb = a === b ? ca : this.containerLook(b);
    for (const body of this.bodies) {
      const pa = this.bodyLook(a, ca, body.name);
      const pb = a === b ? pa : this.bodyLook(b, cb, body.name);
      for (const part of body.parts) part.applyStyles(a, b, p, visibleFrom, pa, pb);
    }
  }

  override holdLook(): void {
    for (const body of this.bodies) for (const part of body.parts) part.holdLook();
  }

  override releaseLook(): void {
    for (const body of this.bodies) for (const part of body.parts) part.releaseLook();
  }

  protected refresh(): void {}
  protected applyLook(_look: Look): void {}

  override lookUnder(): Look {
    return { color: this.spec.color ?? this.env.theme.face, opacity: this.spec.opacity, visible: this.spec.visible };
  }

  override setPixelScale(k: number): void {
    for (const body of this.bodies) for (const part of body.parts) part.setPixelScale(k);
  }

  override setHiddenEdges(on: boolean): void {
    for (const body of this.bodies) for (const part of body.parts) part.setHiddenEdges(on);
  }

  expandBounds(box: Box3, _matrix: Matrix4 | null): void {
    for (const body of this.bodies) for (const part of body.parts) part.expandBounds(box, body.group.matrix);
  }

  override labelExtents(out: LabelExtent[], _matrix: Matrix4 | null): void {
    if (!this.shown) return;
    for (const body of this.bodies) for (const part of body.parts) part.labelExtents(out, body.group.matrix);
  }

  center(out: Vector3): boolean {
    _box.makeEmpty();
    this.expandBounds(_box, null);
    if (_box.isEmpty()) return false;
    _box.getCenter(out);
    return true;
  }

  /** Expand `box` by a body (by name) or a part inside a body, posed (world coordinates); false if unknown. */
  boundsOfPart(name: string, box: Box3): boolean {
    for (const body of this.bodies) {
      if (body.name === name) {
        for (const part of body.parts) part.expandBounds(box, body.group.matrix);
        return true;
      }
      for (const part of body.parts) {
        if (part.name === name) {
          part.expandBounds(box, body.group.matrix);
          return true;
        }
      }
    }
    return false;
  }

  /** A label part of a body (by name), or null. */
  labelPart(name: string): LabelItem | null {
    for (const body of this.bodies) for (const part of body.parts) if (part.name === name && part instanceof LabelItem) return part;
    return null;
  }

  /** World centre of a body (by name) or of a part inside a body; false if unknown. */
  centerOfPart(name: string, out: Vector3): boolean {
    for (const body of this.bodies) {
      if (body.name === name) {
        if (!body.hasRest) return false;
        out.copy(body.rest).applyMatrix4(body.group.matrix);
        return true;
      }
      for (const part of body.parts) {
        if (part.name === name && part.center(out)) {
          out.applyMatrix4(body.group.matrix);
          return true;
        }
      }
    }
    return false;
  }

  override project(camera: Camera, width: number, height: number): void {
    for (const body of this.bodies) for (const part of body.parts) part.project(camera, width, height);
  }

  override dispose(): void {
    for (const body of this.bodies) body.parts.forEach((p) => p.dispose());
    this.bodies = [];
    super.dispose();
  }
}
