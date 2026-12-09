// Boxes and anchor points in logical canvas px (connectors, morph, overflow).

import type { Box } from "@/contract/types";
import type { AnchorPoint, AnchorSide } from "./registry";

/** The box of a DOM element in logical px of a layer `width` px wide (a layout read). */
export function canvasBoxOf(element: Element, layer: Element, width: number): Box {
  const base = layer.getBoundingClientRect();
  const scale = base.width / width || 1;
  const rect = element.getBoundingClientRect();
  return [(rect.left - base.left) / scale, (rect.top - base.top) / scale, rect.width / scale, rect.height / scale];
}

/** The midpoint of one side of a box; "auto" gives the centre. */
export function sidePoint(box: Box, side: AnchorSide): AnchorPoint {
  const [x, y, w, h] = box;
  switch (side) {
    case "left":
      return { x, y: y + h / 2 };
    case "right":
      return { x: x + w, y: y + h / 2 };
    case "top":
      return { x: x + w / 2, y };
    case "bottom":
      return { x: x + w / 2, y: y + h };
    default:
      return { x: x + w / 2, y: y + h / 2 };
  }
}

/** The side of a box (or of a point) facing another point. */
export function facingSide(from: AnchorPoint, to: AnchorPoint, box?: Box): Exclude<AnchorSide, "auto"> {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const hw = box ? Math.max(box[2] / 2, 1) : 1;
  const hh = box ? Math.max(box[3] / 2, 1) : 1;
  if (Math.abs(dx) / hw >= Math.abs(dy) / hh) return dx >= 0 ? "right" : "left";
  return dy >= 0 ? "bottom" : "top";
}

/**
 * The CSS scale of the logical canvas an element is drawn on (window px per logical px). Unlike
 * `element.getBoundingClientRect().width / element.clientWidth`, it ignores the transforms the
 * engine puts on `.sk-el` wrappers and slide layers during morph and slide transitions.
 */
export function canvasScale(element: Element): number {
  const canvas = element.closest<HTMLElement>(".sk-canvas");
  if (!canvas || !canvas.offsetWidth) return 1;
  return canvas.getBoundingClientRect().width / canvas.offsetWidth || 1;
}
