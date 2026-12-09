// Scale the rigid_bodies fixture up to N bodies for the 200-body scrub benchmark: copies of the
// row of blocks side by side in y, each copy's poses conjugated by its offset (T(o) P T(-o)).

import type { BodiesObject, MeshObject, Node, StagekitDocument } from "@/contract/types";
import { BufferCache } from "@/core/buffers";

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function findViewer(node: Node): Node | null {
  if (node.type === "viewer") return node;
  for (const child of node.children as Node[]) {
    const hit = findViewer(child);
    if (hit) return hit;
  }
  return null;
}

export function scaleBodies(doc: StagekitDocument, count: number): StagekitDocument {
  const viewer = findViewer(doc.slides[0].root)!;
  const objects = (viewer.props as { objects: BodiesObject[] }).objects;
  const bodies = objects[0];
  const cache = new BufferCache(doc.buffers);
  const track = bodies.poses as { $track: { values: { $ref: string } } };
  const poses = cache.get(track.$track.values.$ref);
  const [S, n] = poses.shape;
  const out = new Float32Array(S * count * 16);
  const list: BodiesObject["bodies"] = [];
  for (let b = 0; b < count; b++) {
    const src = b % n;
    const oy = Math.floor(b / n) * 1.6;
    const part = bodies.bodies[src].objects[0] as MeshObject;
    const rest = cache.get((part.positions as { $ref: string }).$ref).data;
    const shifted = Float32Array.from(rest, (v, k) => (k % 3 === 1 ? v + oy : v));
    const id = `scaled-pos-${b}`;
    doc.buffers[id] = { dtype: "float32", shape: [rest.length / 3, 3], data: toBase64(new Uint8Array(shifted.buffer)) };
    list.push({ name: `body${b}`, objects: [{ ...part, name: `mesh${b}`, positions: { $ref: id } }] });
    for (let s = 0; s < S; s++) {
      const i = (s * n + src) * 16;
      const o = (s * count + b) * 16;
      for (let k = 0; k < 16; k++) out[o + k] = poses.data[i + k];
      // t' = t + o - R o with o = (0, oy, 0)
      for (let r = 0; r < 3; r++) out[o + r * 4 + 3] = poses.data[i + r * 4 + 3] + (r === 1 ? oy : 0) - poses.data[i + r * 4 + 1] * oy;
    }
  }
  doc.buffers["scaled-poses"] = { dtype: "float32", shape: [S, count, 4, 4], data: toBase64(new Uint8Array(out.buffer)) };
  objects[0] = { ...bodies, bodies: list, poses: { $track: { ...track.$track, values: { $ref: "scaled-poses" } } } as BodiesObject["poses"] };
  return doc;
}
