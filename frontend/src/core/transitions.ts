// Slide transitions (docs/contract.md section 5): none, fade, slide, morph. Only `transform` and
// `opacity` are animated. Every box is measured once when the transition starts; the frame task
// only writes styles.

import type { Box, Ease, Transition } from "@/contract/types";
import { CONTAINER_TYPES } from "@/contract/spec";
import type { ElementType } from "@/contract/types";
import { clock as pageClock, type Clock } from "./capture";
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
  /** The element's box: provided (`instance.box()`), else its wrapper's. */
  box: Box;
  /** The wrapper's box (the same as `box` when none is provided). */
  wrapper: Box;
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
    const provided = instance.box();
    const wrapper = context.box(element);
    const box = provided ?? wrapper;
    const item: Item = { name, type: instance.type, element, box, wrapper, opacity: opacityOf(instance.props.value.opacity) };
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
    const box = context.box(title);
    items.set(name, { name, type: "title", element: title, box, wrapper: box, opacity: 1 });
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
  /** Timers (default: the page clock's, unless a scheduler is given). */
  timers?: Pick<Clock, "setTimer" | "clearTimer">;
  /** Called once when it ends, with the time it ended (ms): its due end, or the moment it was finished early. */
  onDone: (time: number) => void;
}

/** Start a transition between two mounted, laid-out slide layers. */
export function runTransition(options: TransitionOptions): TransitionRun {
  const { from, to, onDone } = options;
  const oldLayer = from.layer.value;
  const newLayer = to.layer.value;
  const log = new StyleLog();
  const scheduler = options.scheduler ?? pageScheduler;
  const timers = options.timers ?? (options.scheduler ? null : pageClock);
  let ended = false;
  let timer: number | null = null;
  let tween: Tween | null = null;
  const end = () => {
    if (ended) return;
    ended = true;
    if (timer !== null) timers?.clearTimer(timer);
    log.restore();
    oldLayer?.classList.remove("sk-morphing");
    newLayer?.classList.remove("sk-morphing");
    // the wrappers are at rest: connectors, callouts and highlights measure once more
    options.to.touch?.();
    onDone(Math.min(scheduler.now(), tween?.endTime ?? Infinity));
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
    const morph = morphFrames(options, log, oldLayer, newLayer);
    // the new slide's wrappers move: connectors, callouts and highlights re-measure after each frame
    frame = (u) => {
      morph(u);
      options.to.touch?.();
    };
  }
  frame(0);
  // it starts now (not at its first frame), and a timer ends it at its due time: under the capture
  // clock that is exact, and stop 0 of the slide starts from it
  const running = new Tween(
    {
      duration: options.duration,
      ease: options.ease ?? "inOut",
      start: scheduler.now(),
      apply: (u, done) => {
        if (!done) frame(u);
      },
      onDone: end,
    },
    scheduler,
  );
  tween = running;
  if (timers) timer = timers.setTimer(() => running.finish(), options.duration * 1000);
  return { finish: () => running.finish() };
}

interface Flip {
  element: HTMLElement;
  dx: number;
  dy: number;
  sx: number;
  sy: number;
  o0: number;
  o1: number;
  /** The aspect ratio changes: the new element fades in from 0 (over the old one, which fades out). */
  fadeIn?: boolean;
}

/**
 * The old element of a pair whose box changes aspect ratio: it stays drawn and fades out while it
 * moves from its own box towards the new box: its centre from the old box's centre to the new one's
 * (as the new element's), its uniform scale from 1 to `k1`, the scale that fits the old box inside
 * the new one. It is never larger than the larger of the two boxes, and stays on the canvas.
 */
interface Follow {
  element: HTMLElement;
  /** Centres of the old box `a` and the new box `b`. */
  ax: number;
  ay: number;
  bx: number;
  by: number;
  /** The old wrapper's origin (its transform-origin is 0 0). */
  wx: number;
  wy: number;
  /** The old element's scale at u = 1 (from 1 at u = 0): the old box fitted inside the new one. */
  k1: number;
  o0: number;
}

function morphFrames(options: TransitionOptions, log: StyleLog, oldLayer: HTMLElement, newLayer: HTMLElement): (u: number) => void {
  const old = options.capture?.items ?? collect(options.from, false);
  const next = collect(options.to, false);
  oldLayer.classList.add("sk-morphing");
  newLayer.classList.add("sk-morphing");
  const flips: Flip[] = [];
  const follows: Follow[] = [];
  const fadesOut: Flip[] = [];
  const fadesIn: Flip[] = [];

  for (const item of next.values()) {
    if (!isLeaf(item)) continue;
    const before = old.get(item.name);
    if (before && isLeaf(before)) {
      const [ax, ay, aw, ah] = before.box;
      const [bx, by, bw, bh] = item.box;
      const [wx, wy] = item.wrapper;
      let sx = bw > 0 && aw > 0 ? aw / bw : 1;
      let sy = bh > 0 && ah > 0 ? ah / bh : 1;
      // with transform-origin 0 0 on the new wrapper w, the new box b lands on the old box a when
      // d = a - w - s (b - w) per axis (b is the provided box when there is one, e.g. a canvas shape)
      let dx = ax - wx - sx * (bx - wx);
      let dy = ay - wy - sy * (by - wy);
      const reshaped = Math.abs(Math.log(sx / sy)) > 0.01;
      if (reshaped) {
        // the aspect ratio changes: scale uniformly (content is never distorted), centres aligned
        sx = sy = Math.min(sx, sy);
        dx = ax + aw / 2 - wx - sx * (bx + bw / 2 - wx);
        dy = ay + ah / 2 - wy - sy * (by + bh / 2 - wy);
      }
      const flip: Flip = { element: item.element, dx, dy, sx, sy, o0: before.opacity, o1: item.opacity, fadeIn: reshaped };
      log.set(item.element, "transform-origin", "0 0");
      log.set(item.element, "transform", "none");
      if (reshaped) {
        // the new element (drawn in its new box: a viewer in its new canvas) would show its content
        // cropped or padded in the old box; the old one stays drawn under it, fading out, moving with it
        log.set(item.element, "opacity", "0");
        log.set(before.element, "transform-origin", "0 0");
        log.set(before.element, "transform", "none");
        log.set(before.element, "opacity", String(before.opacity));
        const [ox, oy] = before.wrapper;
        const k1 = aw > 0 && ah > 0 ? Math.min(bw / aw, bh / ah) : 1;
        follows.push({ element: before.element, ax: ax + aw / 2, ay: ay + ah / 2, bx: bx + bw / 2, by: by + bh / 2, wx: ox, wy: oy, k1, o0: before.opacity });
      } else {
        log.set(item.element, "opacity", String(item.opacity));
        log.set(before.element, "opacity", "0");
      }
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
      f.element.style.opacity = String(f.fadeIn ? f.o1 * u : f.o0 + (f.o1 - f.o0) * u);
    }
    for (let i = 0; i < follows.length; i++) {
      const f = follows[i];
      // the old one's scale goes 1 -> k1 (fitted inside the new box) while its centre moves with the new one's
      const k = 1 + (f.k1 - 1) * u;
      const ex = f.ax * r + f.bx * u - f.wx - k * (f.ax - f.wx);
      const ey = f.ay * r + f.by * u - f.wy - k * (f.ay - f.wy);
      f.element.style.transform = `translate(${ex}px, ${ey}px) scale(${k})`;
      f.element.style.opacity = String(f.o0 * r);
    }
    for (let i = 0; i < fadesIn.length; i++) fadesIn[i].element.style.opacity = String(fadesIn[i].o1 * u);
    for (let i = 0; i < fadesOut.length; i++) fadesOut[i].element.style.opacity = String(fadesOut[i].o0 * r);
    if (oldOverlay) oldOverlay.style.opacity = String(r);
    if (newOverlay) newOverlay.style.opacity = String(u);
  };
}
