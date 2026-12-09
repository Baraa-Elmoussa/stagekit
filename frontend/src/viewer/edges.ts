// Edges as fat line segments (three's LineSegments2 / LineMaterial): constant width in logical px,
// optional dashes, and for mesh edges an optional hidden pass (inverted depth test, dashed).

import type { Object3D } from "three";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import type { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import type { TypedArray } from "@/core/buffers";
import { createLineMaterial, scaleLineMaterial, setColor, setMaterialOpacity } from "./materials";

/** Draw order: faces, then hidden edges (so visible edges cover them), then visible edges, then the rest. */
export const ORDER = { faces: 0, hidden: 1, edges: 2, lines: 3, points: 4, arrows: 4 } as const;

export interface EdgeLinesOptions {
  color: string;
  /** Logical px. */
  width: number;
  opacity: number;
  dashed: boolean;
  /** Colour of the hidden pass; null = no hidden pass. */
  hiddenColor: string | null;
}

/** Gather segment end points: out[6e..6e+6] = positions[pairs[2e]], positions[pairs[2e+1]]. */
export function gatherSegments(positions: TypedArray, pairs: TypedArray, out: Float32Array): void {
  const n = pairs.length;
  for (let k = 0; k < n; k++) {
    const v = pairs[k] * 3;
    out[k * 3] = positions[v];
    out[k * 3 + 1] = positions[v + 1];
    out[k * 3 + 2] = positions[v + 2];
  }
}

export class EdgeLines {
  readonly geometry = new LineSegmentsGeometry();
  readonly visible: LineSegments2;
  readonly hidden: LineSegments2 | null = null;
  private readonly segments: Float32Array;
  private readonly pairs: TypedArray;
  private hiddenEnabled = false;
  private shown = true;

  constructor(parent: Object3D, positions: TypedArray, pairs: TypedArray, options: EdgeLinesOptions) {
    this.pairs = pairs;
    this.segments = new Float32Array(pairs.length * 3);
    gatherSegments(positions, pairs, this.segments);
    this.geometry.setPositions(this.segments);
    this.visible = this.makeLines(createLineMaterial({ color: options.color, width: options.width, dashed: options.dashed, opacity: options.opacity }), ORDER.edges);
    parent.add(this.visible);
    if (options.hiddenColor !== null) {
      this.hidden = this.makeLines(
        createLineMaterial({ color: options.hiddenColor, width: options.width, dashed: true, opacity: options.opacity, hidden: true }),
        ORDER.hidden,
      );
      this.hidden.visible = false;
      parent.add(this.hidden);
    }
  }

  private makeLines(material: LineMaterial, order: number): LineSegments2 {
    const lines = new LineSegments2(this.geometry, material);
    lines.renderOrder = order;
    lines.frustumCulled = false;
    lines.matrixAutoUpdate = false;
    return lines;
  }

  /** Same number of vertices, new coordinates (a deforming mesh). */
  setPositions(positions: TypedArray): void {
    gatherSegments(positions, this.pairs, this.segments);
    const start = this.geometry.attributes.instanceStart as unknown as { data: { needsUpdate: boolean } };
    start.data.needsUpdate = true;
  }

  setColor(color: string, hiddenColor: string | null): void {
    setColor((this.visible.material as LineMaterial).color, color);
    if (this.hidden && hiddenColor) setColor((this.hidden.material as LineMaterial).color, hiddenColor);
  }

  setOpacity(opacity: number): void {
    setMaterialOpacity(this.visible.material as LineMaterial, opacity);
    if (this.hidden) setMaterialOpacity(this.hidden.material as LineMaterial, opacity);
  }

  setWidth(width: number, k: number): void {
    for (const lines of [this.visible, this.hidden]) {
      if (!lines) continue;
      const m = lines.material as LineMaterial;
      m.userData.skWidth = width;
      scaleLineMaterial(m, k);
    }
  }

  setDashed(dashed: boolean): void {
    (this.visible.material as LineMaterial).dashed = dashed;
  }

  setShown(shown: boolean): void {
    this.shown = shown;
    this.visible.visible = shown;
    if (this.hidden) this.hidden.visible = shown && this.hiddenEnabled;
  }

  setHiddenEdges(on: boolean): void {
    this.hiddenEnabled = on;
    if (this.hidden) this.hidden.visible = this.shown && on;
  }

  setPixelScale(k: number): void {
    scaleLineMaterial(this.visible.material as LineMaterial, k);
    if (this.hidden) scaleLineMaterial(this.hidden.material as LineMaterial, k);
  }

  dispose(): void {
    this.visible.removeFromParent();
    this.hidden?.removeFromParent();
    this.geometry.dispose();
    (this.visible.material as LineMaterial).dispose();
    (this.hidden?.material as LineMaterial | undefined)?.dispose();
  }
}
