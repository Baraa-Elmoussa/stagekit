// Slide transitions (docs/contract.md section 5): none, fade, slide, morph. Only `transform` and
// `opacity` are animated. Every box is measured once when the transition starts; the frame task
// only writes styles.

import type { Box, Ease, Transition } from "@/contract/types";
import { CONTAINER_TYPES } from "@/contract/spec";
import type { ElementType } from "@/contract/types";
import type { SlideContext } from "./slide";
import { scheduler as pageScheduler, Tween, type Scheduler } from "./tween";

export interface TransitionRun {
  /** Jump to the end now (a new navigation interrupts the transition). */
  finish(): void;
}

/** Inline styles written during a transition, restored when it ends. */
class StyleLog {
  private readonly saved: [HTMLElement | SVGElement, string, string][] = [];
  set(element: HTMLElement | SVGElement, property: string, value: string): void {
    if (!this.saved.some(([e, p]) => e === element && p === property)) {
      this.saved.push([element, property, element.style.getPropertyValue(property)]);
    }
    element.style.setProperty(property, value);
  }
  restore(): void {
    for (const [element, property, value] of this.saved) {
      if (value) element.style.setProperty(property, value);
      else element.style.removeProperty(property);
    }
    this.saved.length = 0;
  }
}

interface Item {
  name: string;
  type: ElementType | "title";
  element: HTMLElement;
  box: Box;
  opacity: number;
  snapshot?: unknown;
}

/** What the old slide looked like when a morph starts. */
export interface MorphCapture {
  items: Map<string, Item>;
}

function isLeaf(item: Item): boolean {
  return item.type === "title" || !CONTAINER_TYPES.includes(item.type as ElementType);
}

function opacityOf(value: unknown): number {
  return typeof value === "number" ? value : 1;
}

function collect(context: SlideContext, snapshots: boolean): Map<string, Item> {
  const items = new Map<string, Item>();
  for (const [name, element] of context.wrappers) {
    const instance = context.instances.get(name);
    if (!instance || instance.type === "connector") continue;
    const box = instance.box() ?? context.box(element);
    const item: Item = { name, type: instance.type, element, box, opacity: opacityOf(instance.props.value.opacity) };
    if (snapshots && instance.morph) {
      try {
        item.snapshot = instance.morph.snapshot();
      } catch (error) {
        context.report("error", `morph snapshot failed: ${error instanceof Error ? error.message : String(error)}`, name);
      }
    }
    items.set(name, item);
  }
  // titles pair only when they say the same thing; different titles cross-fade
  const title = context.layer.value?.querySelector<HTMLElement>(".sk-title");
  if (title) {
    const name = `__title:${title.textContent ?? ""}`;
    items.set(name, { name, type: "title", element: title, box: context.box(title), opacity: 1 });
  }
  return items;
}

/** Measure the old slide before the new state is applied (layout reads happen here, once). */
export function captureMorph(context: SlideContext): MorphCapture {
  return { items: collect(context, true) };
}

export interface TransitionOptions {
  kind: Transition;
  from: SlideContext;
  to: SlideContext;
  /** +1 going forward (the new slide enters from the right), -1 going back. */
  direction: 1 | -1;
  /** Seconds. */
  duration: number;
  ease?: Ease;
  capture?: MorphCapture | null;
  scheduler?: Scheduler;
  onDone: () => void;
}

/** Start a transition between two mounted, laid-out slide layers. */
export function runTransition(options: TransitionOptions): TransitionRun {
  const { from, to, onDone } = options;
  const oldLayer = from.layer.value;
  const newLayer = to.layer.value;
  const log = new StyleLog();
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    log.restore();
    oldLayer?.classList.remove("sk-morphing");
    newLayer?.classList.remove("sk-morphing");
    onDone();
  };
  if (options.kind === "none" || !oldLayer || !newLayer || options.duration <= 0) {
    end();
    return { finish: end };
  }
  const width = to.doc.size[0];
  let frame: (u: number) => void;

  if (options.kind === "fade") {
    log.set(newLayer, "opacity", "0");
    frame = (u) => {
      oldLayer.style.opacity = String(1 - u);
      newLayer.style.opacity = String(u);
    };
    log.set(oldLayer, "opacity", "1");
  } else if (options.kind === "slide") {
    const d = options.direction * width;
    log.set(oldLayer, "transform", "translate3d(0px, 0, 0)");
    log.set(newLayer, "transform", `translate3d(${d}px, 0, 0)`);
    frame = (u) => {
      oldLayer.style.transform = `translate3d(${-d * u}px, 0, 0)`;
      newLayer.style.transform = `translate3d(${d * (1 - u)}px, 0, 0)`;
    };
  } else {
    frame = morphFrames(options, log, oldLayer, newLayer);
  }
  frame(0);
  const tween = new Tween(
    {
      duration: options.duration,
      ease: options.ease ?? "inOut",
      apply: (u, done) => {
        if (!done) frame(u);
      },
      onDone: end,
    },
    options.scheduler ?? pageScheduler,
  );
  return { finish: () => tween.finish() };
}

interface Flip {
  element: HTMLElement;
  dx: number;
  dy: number;
  sx: number;
  sy: number;
  o0: number;
  o1: number;
}

function morphFrames(options: TransitionOptions, log: StyleLog, oldLayer: HTMLElement, newLayer: HTMLElement): (u: number) => void {
  const old = options.capture?.items ?? collect(options.from, false);
  const next = collect(options.to, false);
  oldLayer.classList.add("sk-morphing");
  newLayer.classList.add("sk-morphing");
  const flips: Flip[] = [];
  const fadesOut: Flip[] = [];
  const fadesIn: Flip[] = [];

  for (const item of next.values()) {
    if (!isLeaf(item)) continue;
    const before = old.get(item.name);
    if (before && isLeaf(before)) {
      const [ax, ay, aw, ah] = before.box;
      const [bx, by, bw, bh] = item.box;
      let sx = bw > 0 && aw > 0 ? aw / bw : 1;
      let sy = bh > 0 && ah > 0 ? ah / bh : 1;
      let dx = ax - bx;
      let dy = ay - by;
      if (Math.abs(Math.log(sx / sy)) > 0.01) {
        // the aspect ratio changes: scale uniformly (content is never distorted), centres aligned
        sx = sy = Math.min(sx, sy);
        dx = ax + aw / 2 - (bx + (bw * sx) / 2);
        dy = ay + ah / 2 - (by + (bh * sy) / 2);
      }
      const flip: Flip = { element: item.element, dx, dy, sx, sy, o0: before.opacity, o1: item.opacity };
      log.set(item.element, "transform-origin", "0 0");
      log.set(item.element, "transform", "none");
      log.set(item.element, "opacity", String(item.opacity));
      log.set(before.element, "opacity", "0");
      flips.push(flip);
      const instance = options.to.instances.get(item.name);
      if (before.snapshot !== undefined && instance?.morph) {
        try {
          instance.morph.morphFrom(before.snapshot, options.duration, options.ease ?? "inOut");
        } catch (error) {
          options.to.report("error", `morph failed: ${error instanceof Error ? error.message : String(error)}`, item.name);
        }
      }
    } else {
      log.set(item.element, "opacity", "0");
      fadesIn.push({ element: item.element, dx: 0, dy: 0, sx: 1, sy: 1, o0: 0, o1: item.opacity });
    }
  }
  for (const item of old.values()) {
    if (!isLeaf(item)) continue;
    const after = next.get(item.name);
    if (after && isLeaf(after)) continue;
    log.set(item.element, "opacity", String(item.opacity));
    fadesOut.push({ element: item.element, dx: 0, dy: 0, sx: 1, sy: 1, o0: item.opacity, o1: 0 });
  }
  const oldOverlay = options.from.overlay.value;
  const newOverlay = options.to.overlay.value;
  if (oldOverlay) log.set(oldOverlay, "opacity", "1");
  if (newOverlay) log.set(newOverlay, "opacity", "0");

  return (u) => {
    const r = 1 - u;
    for (let i = 0; i < flips.length; i++) {
      const f = flips[i];
      const sx = f.sx + (1 - f.sx) * u;
      const sy = f.sy + (1 - f.sy) * u;
      f.element.style.transform = `translate(${f.dx * r}px, ${f.dy * r}px) scale(${sx}, ${sy})`;
      f.element.style.opacity = String(f.o0 + (f.o1 - f.o0) * u);
    }
    for (let i = 0; i < fadesIn.length; i++) fadesIn[i].element.style.opacity = String(fadesIn[i].o1 * u);
    for (let i = 0; i < fadesOut.length; i++) fadesOut[i].element.style.opacity = String(fadesOut[i].o0 * r);
    if (oldOverlay) oldOverlay.style.opacity = String(r);
    if (newOverlay) newOverlay.style.opacity = String(u);
  };
}
