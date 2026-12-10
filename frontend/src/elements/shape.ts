// shape: rect, ellipse, brace (box kinds: they fill their box, a layout slot or `at`); line, arrow,
// polygon, callout, highlight (canvas kinds: no layout space, drawn in an <svg> of the canvas size
// in canvas coordinates; the node view places their wrapper over the whole canvas). Geometry is in
// shapegeom.ts; docs/contract.md section 6, "Shapes", is the specification.
//
// Drawing is SVG. A shape whose props do not change does not render again; a change of one prop
// (a param-driven `points` or `progress`) rewrites only the attributes it changes: styles are
// strings and the text is a child component with primitive props, so Vue skips what is equal.
// Callouts to anchors and highlights measure their anchor after every render that bumps the
// slide's `layoutTick` (a post-render watcher: never a layout read in a frame task).

import { defineComponent, h, onBeforeUnmount, onMounted, ref, shallowRef, watch, type VNode } from "vue";
import type { Anchor, Box, Node, Vec2 } from "@/contract/types";
import { COLOR_PATTERN, isCanvasNode } from "@/contract/spec";
import { facingSide, sidePoint } from "@/core/geometry";
import { escapeHtml, formatValue, renderMarkdown } from "@/core/markdown";
import type { AnchorPoint } from "@/core/registry";
import { boxOf, useSlide, type SlideContext } from "@/core/slide";
import { elementProps, fontSize } from "./common";
import {
  anchorBox,
  boundsOf,
  braceLayout,
  braceOutline,
  calloutLeader,
  dashArray,
  ellipseOutline,
  fmt,
  growBox,
  headLength,
  headPath,
  lineDrawing,
  pathOf,
  pointsOf,
  polylineOutline,
  rectOutline,
  textArea,
  type Direction,
  type Heads,
  type Outline,
} from "./shapegeom";

// ----------------------------------------------------------------------------------------------
// values
// ----------------------------------------------------------------------------------------------

const num = (value: unknown, fallback: number) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

/** A colour `#rrggbb[aa]`, or null (anything else: the default). */
function colorOf(value: unknown): string | null {
  return typeof value === "string" && COLOR_PATTERN.test(value) ? value : null;
}

export { boxOf };

function isAnchor(value: unknown): value is Anchor {
  return !!value && typeof value === "object" && !Array.isArray(value) && typeof (value as Anchor).element === "string";
}

function isPoint(value: unknown): value is Vec2 {
  return Array.isArray(value) && value.length === 2 && value.every((v) => typeof v === "number" && Number.isFinite(v));
}

/** The text as HTML (Markdown with inline math, as `text` elements), or "" when there is none. */
export function textHtml(value: unknown): string {
  if (typeof value === "string") return value.trim() ? renderMarkdown(value) : "";
  const text = formatValue(value);
  return text.trim() ? escapeHtml(text) : "";
}

/** A number of the theme (documents carry every token; a fallback only keeps a broken one drawable). */
function token(slide: SlideContext, name: "line-width" | "font-size", fallback: number): number {
  return num((slide.doc.theme?.tokens as Record<string, unknown> | undefined)?.[name], fallback);
}

// ----------------------------------------------------------------------------------------------
// anchors (as connectors: docs/contract.md section 6, connector)
// ----------------------------------------------------------------------------------------------

interface End {
  point: AnchorPoint;
  box: Box | null;
  provided: boolean;
}

function resolveEnd(slide: SlideContext, anchor: Anchor, report: (message: string) => void): End | null {
  const instance = slide.instances.get(anchor.element);
  const wrapper = slide.wrappers.get(anchor.element);
  if (!instance || !wrapper) {
    report(`no element "${anchor.element}" on this slide`);
    return null;
  }
  const point = instance.anchor(anchor.part, anchor.point, anchor.side);
  if (point) return { point, box: null, provided: true };
  if (anchor.part !== null) report(`element "${anchor.element}" has no visible part "${anchor.part}"; using its box`);
  const box = instance.box() ?? slide.box(wrapper);
  return { point: sidePoint(box, anchor.side), box, provided: false };
}

/** The point of an anchor once the other end is known (side "auto": the side facing it). */
function settle(slide: SlideContext, anchor: Anchor, end: End, other: AnchorPoint): AnchorPoint {
  if (anchor.side !== "auto") return end.point;
  if (!end.provided) return end.box ? sidePoint(end.box, facingSide(end.point, other, end.box)) : end.point;
  return slide.instances.get(anchor.element)?.anchor(anchor.part, anchor.point, facingSide(end.point, other)) ?? end.point;
}

/**
 * The box a highlight frames: the box the element provides for the part (a viewer: a label's text
 * box, an object's or a body's projected bounding box), else the box of the anchor points asked on
 * the left, top, right and bottom sides, as a connector attaches to them: a part, a point, or the whole element (whose
 * provider answers with its content: a text its lines, an svg its drawing); when the provider
 * answers null, the element's box.
 */
function framedBox(slide: SlideContext, anchor: Anchor, report: (message: string) => void): Box | null {
  const instance = slide.instances.get(anchor.element);
  const wrapper = slide.wrappers.get(anchor.element);
  if (!instance || !wrapper) {
    report(`no element "${anchor.element}" on this slide`);
    return null;
  }
  // a part with a box of its own (a viewer label's text, an object's projected bounding box)
  const own = instance.partBox(anchor.part, anchor.point);
  if (own) return own;
  const l = instance.anchor(anchor.part, anchor.point, "left");
  const t = l && instance.anchor(anchor.part, anchor.point, "top");
  const r = t && instance.anchor(anchor.part, anchor.point, "right");
  const b = r && instance.anchor(anchor.part, anchor.point, "bottom");
  if (l && t && r && b) return anchorBox(l, t, r, b);
  if (anchor.part !== null) report(`element "${anchor.element}" has no visible part "${anchor.part}"; framing its box`);
  return instance.box() ?? slide.box(wrapper);
}

const moved = (a: Box | AnchorPoint | null, b: Box | AnchorPoint | null) => {
  if (!a || !b) return a !== b;
  const x = Object.values(a) as number[];
  const y = Object.values(b) as number[];
  return x.some((v, i) => Math.abs(v - y[i]) > 0.05);
};

// ----------------------------------------------------------------------------------------------
// the text: a child component with primitive props (re-renders only when they change)
// ----------------------------------------------------------------------------------------------

/**
 * Text centred at (x, y) (the centre of its area, in the coordinates of the shape's root), at most
 * `width` px wide, rotated by `rotation` degrees about (x + ox, y + oy), clipped to the shape's box
 * (`clip`: the box relative to the centre: x0, y0, x1, y1). Only the text's own box takes part in
 * the wrapper's scroll size, so text that does not fit is reported as overflow (shot mode) and a
 * rotation alone is not.
 */
export const ShapeText = defineComponent({
  name: "SkShapeText",
  props: {
    html: { type: String, required: true },
    size: { type: String, required: true },
    color: { type: String, required: true },
    x: { type: Number, required: true },
    y: { type: Number, required: true },
    width: { type: Number, required: true },
    rotation: { type: Number, default: 0 },
    ox: { type: Number, default: 0 },
    oy: { type: Number, default: 0 },
    clip: { type: String, required: true },
  },
  setup(props) {
    return () => {
      const anchor = `left:${fmt(props.x)}px;top:${fmt(props.y)}px` + (props.rotation ? `;transform:rotate(${fmt(props.rotation)}deg);transform-origin:${fmt(props.ox)}px ${fmt(props.oy)}px` : "");
      const body = `font-size:${props.size};color:${props.color};max-width:${fmt(Math.max(0, props.width))}px;clip-path:${props.clip}`;
      return h("div", { class: "sk-shape-text", style: anchor }, [h("div", { class: "sk-text sk-shape-body", style: body, innerHTML: props.html })]);
    };
  },
});

/** The clip of the text: `box` relative to the centre (cx, cy) of the text, as a CSS polygon on the text's own box. */
function clipOf(box: Box, cx: number, cy: number): string {
  const [x, y, w, h] = box;
  const offset = (d: number) => `calc(50% ${d < 0 ? "-" : "+"} ${fmt(Math.abs(d))}px)`;
  const at = (px: number, py: number) => `${offset(px - cx)} ${offset(py - cy)}`;
  return `polygon(${at(x, y)}, ${at(x + w, y)}, ${at(x + w, y + h)}, ${at(x, y + h)})`;
}

// ----------------------------------------------------------------------------------------------
// the element
// ----------------------------------------------------------------------------------------------

const BOX_KINDS = new Set(["rect", "ellipse", "brace"]);

export const ShapeElement = defineComponent({
  name: "SkShape",
  props: elementProps<"shape">(),
  setup(props) {
    const slide = useSlide();
    const node = props.node;
    const kind = node.props.kind;
    const onCanvas = isCanvasNode(node);
    const [W, H] = slide.doc.size;
    const root = ref<HTMLElement | null>(null);
    const warned = new Set<string>();
    const report = (message: string) => {
      if (warned.has(message)) return;
      warned.add(message);
      props.ctx.report("warn", message);
    };

    const strokeWidth = () => {
      const w = props.props.stroke_width;
      return typeof w === "number" && Number.isFinite(w) && w >= 0 ? w : token(slide, "line-width", 2);
    };
    const fontPx = () => (typeof props.props.size === "number" ? props.props.size : token(slide, "font-size", 32));
    const pointList = () => {
      const points = pointsOf(props.props.points);
      const min = kind === "polygon" ? 6 : 4;
      if (!points || points.length < min) {
        report(`points must hold ${min / 2} points or more ([x0, y0, x1, y1, ...] in canvas px)`);
        return null;
      }
      return points;
    };

    // -- the box of a box kind: `at`, else the size of the layout slot --------------------------
    const slot = shallowRef<[number, number] | null>(null);
    if (BOX_KINDS.has(kind)) {
      let observer: ResizeObserver | null = null;
      const read = () => {
        const el = root.value;
        if (!el) return;
        const next: [number, number] = [el.offsetWidth, el.offsetHeight];
        if (!slot.value || slot.value[0] !== next[0] || slot.value[1] !== next[1]) slot.value = next;
      };
      onMounted(() => {
        read();
        if (typeof ResizeObserver !== "undefined" && root.value) {
          observer = new ResizeObserver(read);
          observer.observe(root.value);
        }
      });
      onBeforeUnmount(() => observer?.disconnect());
    }
    /** The size of a box kind's box (local coordinates [0, 0, w, h]), or null before it is known. */
    const boxSize = (): [number, number] | null => {
      const at = boxOf(props.props.at);
      if (at) return [Math.max(0, at[2]), Math.max(0, at[3])];
      return slot.value;
    };

    // -- what a callout points at and what a highlight frames, measured after renders ----------
    const target = shallowRef<AnchorPoint | null>(null);
    const framed = shallowRef<Box | null>(null);
    const anchor: Anchor | null =
      kind === "callout" && isAnchor(node.props.target) ? node.props.target : kind === "highlight" && isAnchor(node.props.around) ? node.props.around : null;
    if (kind === "highlight" && !anchor) report("a highlight needs `around`, the anchor it frames");

    // the anchor's element and the containers holding it: while one of them is hidden (by presence or
    // `visible: false`), a highlight draws no frame and a callout no leader (contract section 6)
    const holders: string[] = [];
    if (anchor) {
      const path = (node: Node, trail: string[]): string[] | null => {
        if (node.name === anchor.element) return [...trail, node.name];
        for (const child of node.children) {
          const found = path(child, [...trail, node.name]);
          if (found) return found;
        }
        return null;
      };
      holders.push(...(path(slide.slide.root, []) ?? [anchor.element]));
    }
    function anchorHidden(): boolean {
      for (const name of holders) {
        if (slide.hidden.has(name)) return true;
        const instance = slide.instances.get(name);
        if (!instance) void slide.layoutTick.value; // mounted later: look again after the next render
        else if (instance.props.value.visible === false) return true;
      }
      return false;
    }
    if (kind === "callout" && !anchor && !isPoint(node.props.target)) report("a callout needs `target`: an anchor or [x, y] in canvas px");

    function measure(): void {
      if (!anchor || !slide.layer.value) return;
      if (kind === "highlight") {
        const next = framedBox(slide, anchor, report);
        if (moved(next, framed.value)) framed.value = next;
        return;
      }
      const box = boxOf(props.props.at);
      const end = box && resolveEnd(slide, anchor, report);
      const next = box && end ? settle(slide, anchor, end, sidePoint(box, "auto")) : null;
      if (moved(next, target.value)) target.value = next;
    }

    if (anchor) {
      let observer: ResizeObserver | null = null;
      onMounted(() => {
        measure();
        // web fonts move text anchors without resizing any wrapper
        void (document as Document & { fonts?: FontFaceSet }).fonts?.ready.then(() => slide.touch());
        const wrapper = slide.wrappers.get(anchor.element);
        if (typeof ResizeObserver !== "undefined" && wrapper) {
          observer = new ResizeObserver(() => slide.touch());
          observer.observe(wrapper);
        }
      });
      onBeforeUnmount(() => observer?.disconnect());
      watch(() => slide.layoutTick.value, measure, { flush: "post" });
      // a callout's leader leaves the side of its box facing the anchor: its own box matters too
      if (kind === "callout") watch(() => boxOf(props.props.at)?.join(","), measure, { flush: "post" });
      // params move content (texts, tracks, viewer labels): re-measure after the render they cause
      onBeforeUnmount(slide.store.subscribe("*", () => slide.touch()));
    }

    // shot mode: a callout's text that does not fit its box is found by the overflow report, which
    // measures the text (`.sk-shape-body`) against the callout's own box (core/shot.ts)

    // -- the box the engine morphs and gives effects (section 6: Box) -------------------------
    props.ctx.provideBox(() => {
      if (kind === "highlight") return null;
      if (kind === "line" || kind === "arrow" || kind === "polygon") {
        const points = pointsOf(props.props.points);
        return points ? boundsOf(points) : null;
      }
      return boxOf(props.props.at);
    });

    // -- drawing --------------------------------------------------------------------------------

    /** The path of an outline drawn in part (`progress`) and maybe dashed, with its fill. */
    function outlinePath(outline: Outline, fill: string): VNode {
      const p = props.props;
      const w = strokeWidth();
      const progress = clamp01(num(p.progress, 1));
      const stroke = colorOf(p.stroke) ?? (kind === "highlight" ? "var(--sk-accent)" : "var(--sk-fg)");
      const drawn = progress > 0 && w > 0;
      const dash = drawn ? dashArray(outline.length, progress, w, p.dashed === true) : null;
      return h("path", {
        class: "sk-shape-outline",
        d: outline.d,
        pathLength: dash && progress < 1 ? fmt(outline.length) : undefined,
        "stroke-dasharray": dash ?? undefined,
        style: `fill:${fill};stroke:${drawn ? stroke : "none"};stroke-width:${fmt(w)}px`,
      });
    }

    function text(box: Box, area: Box, rotation: number): VNode | null {
      const p = props.props;
      const html = textHtml(p.text);
      if (!html) return null;
      const cx = area[0] + area[2] / 2;
      const cy = area[1] + area[3] / 2;
      return h(ShapeText, {
        html,
        size: fontSize(p.size),
        color: colorOf(p.color) ?? "var(--sk-fg)",
        x: cx,
        y: cy,
        width: area[2],
        rotation,
        ox: box[0] + box[2] / 2 - cx,
        oy: box[1] + box[3] / 2 - cy,
        clip: clipOf(box, cx, cy),
      });
    }

    function drawBoxKind(): VNode[] {
      const size = boxSize();
      // nothing to draw before the slot is measured (or in a slot of no area)
      if (!size || (size[0] <= 0 && size[1] <= 0)) return [];
      const p = props.props;
      const [w, hh] = size;
      const box: Box = [0, 0, w, hh];
      const rotation = num(p.rotation, 0);
      const direction = (p.direction ?? "down") as Direction;
      const html = textHtml(p.text);
      let outline: Outline;
      if (kind === "rect") outline = rectOutline(box, num(p.radius, 0));
      else if (kind === "ellipse") outline = ellipseOutline(box);
      else outline = braceOutline(braceLayout(box, direction, fontPx(), html !== "").band, direction);
      const fill = kind === "brace" ? "none" : (colorOf(p.fill) ?? "none");
      const transform = rotation ? `rotate(${fmt(rotation)} ${fmt(w / 2)} ${fmt(hh / 2)})` : undefined;
      return [
        h("svg", { class: "sk-shape-svg", width: fmt(w), height: fmt(hh), "aria-hidden": "true" }, [h("g", { transform }, [outlinePath(outline, fill)])]),
        text(box, textArea(kind, box, fontPx(), direction, html !== ""), rotation),
      ].filter((v): v is VNode => v !== null);
    }

    function drawLine(): VNode[] {
      const points = pointList();
      if (!points) return [];
      const p = props.props;
      const w = strokeWidth();
      if (w <= 0) return [];
      const stroke = colorOf(p.stroke) ?? "var(--sk-fg)";
      const progress = clamp01(num(p.progress, 1));
      const g = lineDrawing(points, progress, (p.head ?? "none") as Heads, w);
      const L = headLength(w);
      const dash = p.dashed === true ? dashArray(0, 1, w, true) : null;
      const children: VNode[] = [];
      if (g.shaft.length >= 4) {
        children.push(h("path", { class: "sk-shape-outline", d: pathOf(g.shaft), "stroke-dasharray": dash ?? undefined, style: `fill:none;stroke:${stroke};stroke-width:${fmt(w)}px` }));
      }
      for (const head of g.heads) children.push(h("path", { class: "sk-shape-head", d: headPath(head.tip, head.angle, L), style: `fill:${stroke};stroke:none` }));
      return [h("g", { transform: rotateAbout(points) }, children)];
    }

    function rotateAbout(points: number[]): string | undefined {
      const rotation = num(props.props.rotation, 0);
      if (!rotation) return undefined;
      const [x, y, w, hh] = boundsOf(points);
      return `rotate(${fmt(rotation)} ${fmt(x + w / 2)} ${fmt(y + hh / 2)})`;
    }

    function drawPolygon(): VNode[] {
      const points = pointList();
      if (!points) return [];
      return [h("g", { transform: rotateAbout(points) }, [outlinePath(polylineOutline(points, true), colorOf(props.props.fill) ?? "none")])];
    }

    function drawCallout(): VNode[] {
      const p = props.props;
      const box = boxOf(p.at);
      if (!box) {
        report("a callout needs `at`, the box of its text");
        return [];
      }
      const point = isPoint(node.props.target) ? { x: node.props.target[0], y: node.props.target[1] } : target.value;
      const w = strokeWidth();
      const stroke = colorOf(p.stroke) ?? "var(--sk-fg)";
      const progress = clamp01(num(p.progress, 1));
      const parts: VNode[] = [];
      if (point && progress > 0 && w > 0 && !(anchor && anchorHidden())) {
        const leader = calloutLeader(box, point, progress);
        parts.push(
          h("path", {
            class: "sk-shape-leader",
            d: pathOf([leader.x1, leader.y1, leader.x2, leader.y2]),
            "stroke-dasharray": p.dashed === true ? (dashArray(0, 1, w, true) ?? undefined) : undefined,
            style: `fill:none;stroke:${stroke};stroke-width:${fmt(w)}px`,
          }),
        );
      }
      // the box is drawn in full whatever the progress (progress is the leader's)
      const outline = rectOutline(box, num(p.radius, 0));
      const dash = p.dashed === true && w > 0 ? dashArray(outline.length, 1, w, true) : null;
      parts.push(
        h("path", {
          class: "sk-shape-outline",
          d: outline.d,
          "stroke-dasharray": dash ?? undefined,
          style: `fill:${colorOf(p.fill) ?? "none"};stroke:${w > 0 ? stroke : "none"};stroke-width:${fmt(w)}px`,
        }),
      );
      return parts;
    }

    function drawHighlight(): VNode[] {
      const box = framed.value;
      if (!box || anchorHidden()) return [];
      const p = props.props;
      const frame = growBox(box, num(p.pad, 0));
      return [outlinePath(rectOutline(frame, num(p.radius, 0)), colorOf(p.fill) ?? "none")];
    }

    return () => {
      if (!onCanvas) return h("div", { class: ["sk-shape", `sk-shape-${kind}`], ref: root }, drawBoxKind());
      const children = kind === "callout" ? drawCallout() : kind === "highlight" ? drawHighlight() : kind === "polygon" ? drawPolygon() : drawLine();
      const svg = h("svg", { class: "sk-shape-svg", width: W, height: H, viewBox: `0 0 ${W} ${H}`, "aria-hidden": "true" }, children);
      let callout: VNode | null = null;
      if (kind === "callout") {
        const box = boxOf(props.props.at);
        if (box) callout = text(box, textArea("callout", box, fontPx(), "down", true), 0);
      }
      return h("div", { class: ["sk-shape", `sk-shape-${kind}`], ref: root }, callout ? [svg, callout] : [svg]);
    };
  },
});
