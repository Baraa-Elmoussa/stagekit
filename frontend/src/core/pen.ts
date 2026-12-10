// Presenter tools: pen strokes and the ink layer (docs/contract.md section 10, "Presenter tools").
//
// Strokes belong to a slide (by index), live in memory, and are lists of points in canvas px. The
// ink layer is one SVG in canvas coordinates (viewBox = the canvas): in the deck window it sits
// inside the scaled canvas, in the presenter view over the current-state picture, so strokes and
// the laser dot land on the same canvas point at any window size. It draws the strokes of one
// slide and the pointer dots, and with the pen on it turns presses into strokes.

import { defineComponent, h, onBeforeUnmount, shallowRef, type PropType } from "vue";
import { clientToCanvas, type CanvasPoint } from "./pointer";

export interface Stroke {
  /** `[x0, y0, x1, y1, ...]` in canvas px. */
  points: number[];
}

/** Points closer than this to the last one (canvas px) are not added to a stroke. */
const MIN_STEP = 0.75;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** A valid stroke list from a message (anything malformed is dropped). */
export function cleanStrokes(value: unknown): Stroke[] {
  if (!Array.isArray(value)) return [];
  const out: Stroke[] = [];
  for (const item of value) {
    const points = (item as Stroke | null)?.points;
    if (!Array.isArray(points) || points.length < 2) continue;
    const clean = points.filter((n) => typeof n === "number" && Number.isFinite(n));
    if (clean.length === points.length && clean.length % 2 === 0) out.push({ points: clean });
  }
  return out;
}

/** The strokes of every slide, and the one being drawn here. */
export class StrokeStore {
  /** Bumped on every change (renders read it). */
  readonly version = shallowRef(0);
  private readonly bySlide = new Map<number, Stroke[]>();
  private active: { slide: number; stroke: Stroke } | null = null;

  /** The strokes of a slide (the one being drawn last). */
  strokes(slide: number): readonly Stroke[] {
    void this.version.value;
    return this.bySlide.get(slide) ?? [];
  }

  /** Slides that have strokes, in order. */
  slides(): number[] {
    return [...this.bySlide.keys()].filter((s) => this.bySlide.get(s)!.length).sort((a, b) => a - b);
  }

  /** The slide of the stroke being drawn, or null. */
  get drawing(): number | null {
    return this.active?.slide ?? null;
  }

  private changed(): void {
    this.version.value++;
  }

  private list(slide: number): Stroke[] {
    let list = this.bySlide.get(slide);
    if (!list) this.bySlide.set(slide, (list = []));
    return list;
  }

  /** Start a stroke on a slide at a canvas point (ends one still being drawn). */
  begin(slide: number, x: number, y: number): void {
    this.end();
    const stroke: Stroke = { points: [round1(x), round1(y)] };
    this.list(slide).push(stroke);
    this.active = { slide, stroke };
    this.changed();
  }

  /** Add a point to the stroke being drawn; false when there is none or the point is too close. */
  extend(x: number, y: number): boolean {
    const active = this.active;
    if (!active) return false;
    const p = active.stroke.points;
    if (Math.hypot(x - p[p.length - 2], y - p[p.length - 1]) < MIN_STEP) return false;
    p.push(round1(x), round1(y));
    this.changed();
    return true;
  }

  /** End the stroke being drawn; returns its slide (null when none was drawn). */
  end(): number | null {
    const active = this.active;
    this.active = null;
    return active ? active.slide : null;
  }

  /** Remove the last stroke of a slide (`e`); false when it has none. */
  undo(slide: number): boolean {
    const list = this.bySlide.get(slide);
    if (!list?.length) return false;
    const removed = list.pop();
    if (this.active?.stroke === removed) this.active = null;
    this.changed();
    return true;
  }

  /** Remove every stroke of a slide (`c`); false when it has none. */
  clear(slide: number): boolean {
    const list = this.bySlide.get(slide);
    if (!list?.length) return false;
    if (this.active?.slide === slide) this.active = null;
    this.bySlide.delete(slide);
    this.changed();
    return true;
  }

  /**
   * Replace the strokes of a slide with the ones another window sent. A stroke being drawn here on
   * that slide stays (last), so two people drawing at once do not wipe each other's stroke.
   */
  replace(slide: number, strokes: Stroke[]): void {
    const list = strokes.map((s) => ({ points: [...s.points] }));
    if (this.active?.slide === slide) list.push(this.active.stroke);
    if (list.length) this.bySlide.set(slide, list);
    else this.bySlide.delete(slide);
    this.changed();
  }

  /** The message form of a slide's strokes (copies). */
  snapshot(slide: number): Stroke[] {
    return (this.bySlide.get(slide) ?? []).map((s) => ({ points: [...s.points] }));
  }
}

/** SVG path data of a stroke: a polyline; one point draws a dot (round caps). */
export function strokePath(points: readonly number[]): string {
  if (points.length < 2) return "";
  let d = `M${points[0]} ${points[1]}`;
  if (points.length === 2) return `${d}L${points[0]} ${points[1]}`;
  for (let i = 2; i + 1 < points.length; i += 2) d += `L${points[i]} ${points[i + 1]}`;
  return d;
}

export interface InkHandlers {
  /** A press on the canvas with the pen on. */
  down(point: CanvasPoint): void;
  /** The pointer moved with the pen pressed. */
  move(point: CanvasPoint): void;
  /** The press ended (or was cancelled). */
  up(): void;
}

/**
 * The ink layer: an SVG over a canvas of `size` (viewBox in canvas px) drawing `strokes`, the
 * pointer `dots`, and with `pen` on taking presses (mouse, pen or touch) as strokes.
 */
export const InkLayer = defineComponent({
  name: "SkInk",
  props: {
    size: { type: Array as unknown as PropType<[number, number]>, required: true },
    strokes: { type: Array as PropType<readonly Stroke[]>, required: true },
    dots: { type: Array as PropType<readonly (CanvasPoint | null)[]>, default: () => [] },
    penWidth: { type: Number, default: 4 },
    pointerSize: { type: Number, default: 16 },
    /** The pen is on: presses draw. */
    pen: { type: Boolean, default: false },
    handlers: { type: Object as PropType<InkHandlers | null>, default: null },
  },
  setup(props) {
    const svg = shallowRef<SVGSVGElement | null>(null);
    let pointerId: number | null = null;
    const point = (event: PointerEvent): CanvasPoint | null => {
      const element = svg.value;
      if (!element) return null;
      return clientToCanvas(event.clientX, event.clientY, element.getBoundingClientRect(), props.size, pointerId !== null);
    };
    const onDown = (event: PointerEvent) => {
      if (!props.pen || !props.handlers || (event.pointerType === "mouse" && event.button !== 0)) return;
      const p = point(event);
      if (!p) return;
      pointerId = event.pointerId;
      svg.value?.setPointerCapture?.(event.pointerId);
      props.handlers.down(p);
      event.preventDefault();
    };
    const onMove = (event: PointerEvent) => {
      if (pointerId === null || event.pointerId !== pointerId || !props.handlers) return;
      const events = typeof event.getCoalescedEvents === "function" ? event.getCoalescedEvents() : [];
      for (const e of events.length ? events : [event]) {
        const p = point(e);
        if (p) props.handlers.move(p);
      }
    };
    const onUp = (event: PointerEvent) => {
      if (pointerId === null || event.pointerId !== pointerId) return;
      pointerId = null;
      props.handlers?.up();
    };
    onBeforeUnmount(() => {
      if (pointerId !== null) props.handlers?.up();
    });
    return () => {
      const [w, hgt] = props.size;
      const r = props.pointerSize / 2;
      return h(
        "svg",
        {
          ref: svg,
          class: ["sk-ink", { "sk-ink-pen": props.pen }],
          viewBox: `0 0 ${w} ${hgt}`,
          preserveAspectRatio: "xMidYMid meet",
          "aria-hidden": "true",
          onPointerdown: onDown,
          onPointermove: onMove,
          onPointerup: onUp,
          onPointercancel: onUp,
          onLostpointercapture: onUp,
        },
        [
          h(
            "g",
            { class: "sk-ink-strokes", "stroke-width": props.penWidth },
            props.strokes.map((stroke, i) => h("path", { key: i, d: strokePath(stroke.points) })),
          ),
          ...props.dots.map((dot, i) => (dot ? h("circle", { key: `dot-${i}`, class: "sk-ink-dot", cx: dot[0], cy: dot[1], r }) : null)),
        ],
      );
    };
  },
});
