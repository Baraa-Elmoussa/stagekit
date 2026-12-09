// connector: a line or arrow between two anchors of the slide, drawn in the slide's SVG overlay
// (no layout space). Endpoints are measured after each render in which anchors may have moved
// (layout reads in a post-render watcher, never in a frame task).
//
// Anchor resolution: with a `part` or `point`, the element's anchor provider is asked; side "auto"
// asks for the centre first, then the engine picks the side facing the other end and asks again.
// Without a provider (or when it returns null) the element's box is used.

import { defineComponent, h, onBeforeUnmount, onMounted, shallowRef, Teleport, watch } from "vue";
import type { Anchor, Box } from "@/contract/types";
import { facingSide, sidePoint } from "@/core/geometry";
import type { AnchorPoint } from "@/core/registry";
import { useSlide, type SlideContext } from "@/core/slide";
import { elementProps } from "./common";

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
  // providers may answer for the whole element too (text: the box of the text itself)
  const point = instance.anchor(anchor.part, anchor.point, anchor.side);
  if (point) return { point, box: null, provided: true };
  if (anchor.part !== null) report(`element "${anchor.element}" has no visible part "${anchor.part}"; using its box`);
  const box = instance.box() ?? slide.box(wrapper);
  return { point: sidePoint(box, anchor.side), box, provided: false };
}

/** The endpoint of one end once the other end is known (side "auto": the side facing it). */
function settle(slide: SlideContext, anchor: Anchor, end: End, other: AnchorPoint): AnchorPoint {
  if (anchor.side !== "auto") return end.point;
  if (!end.provided) return end.box ? sidePoint(end.box, facingSide(end.point, other, end.box)) : end.point;
  const instance = slide.instances.get(anchor.element);
  return instance?.anchor(anchor.part, anchor.point, facingSide(end.point, other)) ?? end.point;
}

interface Geometry {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

const GAP = 6;

export const ConnectorElement = defineComponent({
  name: "SkConnector",
  props: elementProps<"connector">(),
  setup(props) {
    const slide = useSlide();
    const geometry = shallowRef<Geometry | null>(null);
    const warned = new Set<string>();
    const report = (message: string) => {
      if (warned.has(message)) return;
      warned.add(message);
      props.ctx.report("warn", message);
    };

    function measure(): void {
      if (!slide.layer.value) return;
      const { source, target } = props.props;
      const a = resolveEnd(slide, source, report);
      const b = resolveEnd(slide, target, report);
      if (!a || !b) {
        geometry.value = null;
        return;
      }
      const p = settle(slide, source, a, b.point);
      const q = settle(slide, target, b, p);
      const length = Math.hypot(q.x - p.x, q.y - p.y);
      const gap = length > 4 * GAP ? GAP : 0;
      const ux = length > 0 ? (q.x - p.x) / length : 0;
      const uy = length > 0 ? (q.y - p.y) / length : 0;
      const next = { x1: p.x + ux * gap, y1: p.y + uy * gap, x2: q.x - ux * gap, y2: q.y - uy * gap };
      const last = geometry.value;
      if (!last || Math.abs(last.x1 - next.x1) + Math.abs(last.y1 - next.y1) + Math.abs(last.x2 - next.x2) + Math.abs(last.y2 - next.y2) > 0.05) {
        geometry.value = next;
      }
    }

    let observer: ResizeObserver | null = null;
    onMounted(() => {
      measure();
      // web fonts move text anchors without resizing any wrapper
      void (document as Document & { fonts?: FontFaceSet }).fonts?.ready.then(() => slide.touch());
      if (typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver(() => slide.touch());
        for (const name of [props.props.source.element, props.props.target.element]) {
          const wrapper = slide.wrappers.get(name);
          if (wrapper) observer.observe(wrapper);
        }
      }
    });
    onBeforeUnmount(() => observer?.disconnect());
    watch(() => slide.layoutTick.value, measure, { flush: "post" });
    // params move content (texts, tracks): re-measure after the render they cause
    const off = slide.store.subscribe("*", () => slide.touch());
    onBeforeUnmount(off);

    return () => {
      const overlay = slide.overlay.value;
      const g = geometry.value;
      if (!overlay || !g) return null;
      const p = props.props;
      const color = p.color ?? "var(--sk-fg)";
      const width = typeof p.width === "number" ? p.width : null;
      const strokeWidth = width ?? "var(--sk-line-width)";
      const w = width ?? 2;
      const head = Math.max(10, 4.5 * w);
      const angle = Math.atan2(g.y2 - g.y1, g.x2 - g.x1);
      const arrowAt = (x: number, y: number, a: number) => {
        const c = Math.cos(a);
        const s = Math.sin(a);
        const bx = x - c * head;
        const by = y - s * head;
        const hw = head * 0.45;
        return `M${x},${y} L${bx - s * hw},${by + c * hw} L${bx + s * hw},${by - c * hw} Z`;
      };
      const start = p.arrow === "start" || p.arrow === "both";
      const end = p.arrow === "end" || p.arrow === "both";
      const shorten = (head * 0.8) / Math.max(1, Math.hypot(g.x2 - g.x1, g.y2 - g.y1));
      const lx1 = start ? g.x1 + (g.x2 - g.x1) * shorten : g.x1;
      const ly1 = start ? g.y1 + (g.y2 - g.y1) * shorten : g.y1;
      const lx2 = end ? g.x2 - (g.x2 - g.x1) * shorten : g.x2;
      const ly2 = end ? g.y2 - (g.y2 - g.y1) * shorten : g.y2;
      const opacity = typeof p.opacity === "number" ? p.opacity : 1;
      const group = h(
        "g",
        {
          class: "sk-connector",
          "data-sk-name": props.node.name,
          style: { color, opacity: String(opacity), visibility: p.visible === false ? "hidden" : "" },
        },
        [
          h("line", {
            x1: lx1,
            y1: ly1,
            x2: lx2,
            y2: ly2,
            stroke: "currentColor",
            "stroke-width": strokeWidth,
            "stroke-linecap": "round",
            "stroke-dasharray": p.dashed ? `${3 * w} ${2.5 * w}` : undefined,
            style: { strokeWidth },
          }),
          start ? h("path", { d: arrowAt(g.x1, g.y1, angle + Math.PI), fill: "currentColor" }) : null,
          end ? h("path", { d: arrowAt(g.x2, g.y2, angle), fill: "currentColor" }) : null,
          p.label
            ? h(
                "text",
                { class: "sk-connector-label", x: (g.x1 + g.x2) / 2, y: (g.y1 + g.y2) / 2, "text-anchor": "middle", "dominant-baseline": "central" },
                p.label,
              )
            : null,
        ],
      );
      return h(Teleport, { to: overlay }, [group]);
    };
  },
});
