// Effects (docs/contract.md section 5, "Effects"): presence, and enter / exit / emphasis effects
// on the `.sk-el` wrapper of an element. An effect writes only `transform`, `opacity` and
// `clip-path` of the wrapper (plus `transform-origin: 0 0` and a `will-change` hint while it runs);
// the wrapper's opacity is the element's own opacity times the effect's factor. Boxes are measured
// once, when the effect starts; the frame task only writes styles.

import type { Box, Ease, Effect } from "@/contract/types";
import { PULSE_SCALE } from "@/contract/spec";
import { ease, scheduler as pageScheduler, type FrameTask, type Scheduler } from "./tween";

/** What an effect does to the wrapper at one moment. Insets are wrapper-local px, null = no clip. */
export interface Channels {
  /** Translation (px). */
  tx: number;
  ty: number;
  /** Scale about the centre of the element's box B. */
  s: number;
  /** Opacity factor. */
  o: number;
  /** clip-path inset (top, right, bottom, left), wrapper-local px; null = none. */
  clip: [number, number, number, number] | null;
  /**
   * The sides the clip cuts (top, right, bottom, left); the others are not clipped at all, so what
   * the element draws beyond its wrapper there stays visible (a wipe cuts one side). Missing: all four.
   */
  cut?: [boolean, boolean, boolean, boolean];
}

export const IDENTITY: Readonly<Channels> = Object.freeze({ tx: 0, ty: 0, s: 1, o: 1, clip: null });

/** Where an effect plays: B (the element's box), the wrapper's box (both canvas px) and the canvas size. */
export interface EffectGeometry {
  box: Box;
  wrapper: Box;
  canvas: [number, number];
}

/**
 * A wipe at u: the visible part of B grows from its `side` edge. Only the opposite side is cut (its
 * inset, wrapper-local px, may be negative when B reaches beyond the wrapper); the three others are
 * not clipped at all (`cut`), so what the element draws beyond its box across the axis, or behind
 * the side it grows from (a rotated shape's corners), is not clipped.
 */
function wipeClip(side: Effect["side"], u: number, g: EffectGeometry): Pick<Channels, "clip" | "cut"> {
  const [bx, by, bw, bh] = g.box;
  const [wx, wy, ww, wh] = g.wrapper;
  switch (side ?? "left") {
    case "left":
      return { clip: [0, wx + ww - (bx + u * bw), 0, 0], cut: [false, true, false, false] };
    case "right":
      return { clip: [0, 0, 0, bx + bw - u * bw - wx], cut: [false, false, false, true] };
    case "top":
      return { clip: [0, 0, wy + wh - (by + u * bh), 0], cut: [false, false, true, false] };
    case "bottom":
      return { clip: [by + bh - u * bh - wy, 0, 0, 0], cut: [true, false, false, false] };
  }
}

/** The enter effect at u (0 = out, 1 = in place). */
function enterAt(effect: Effect, u: number, g: EffectGeometry): Channels {
  const [bx, by, bw, bh] = g.box;
  const [W, H] = g.canvas;
  switch (effect.effect) {
    case "fade":
      return { ...IDENTITY, o: u };
    case "fly": {
      const r = 1 - u;
      switch (effect.side ?? "bottom") {
        case "left":
          return { ...IDENTITY, tx: -(bx + bw) * r };
        case "right":
          return { ...IDENTITY, tx: (W - bx) * r };
        case "top":
          return { ...IDENTITY, ty: -(by + bh) * r };
        case "bottom":
          return { ...IDENTITY, ty: (H - by) * r };
      }
      return { ...IDENTITY };
    }
    case "zoom":
      return { ...IDENTITY, s: u, o: u };
    case "wipe":
      return { ...IDENTITY, ...wipeClip(effect.side, u, g) };
    default:
      return { ...IDENTITY };
  }
}

/** What an effect does at u, the eased progress of its step (contract section 5, "Geometry"). */
export function effectChannels(effect: Effect, u: number, g: EffectGeometry): Channels {
  if (effect.kind === "enter") return enterAt(effect, u, g);
  if (effect.kind === "exit") return enterAt(effect, 1 - u, g);
  if (effect.effect === "pulse") return { ...IDENTITY, s: 1 + (PULSE_SCALE - 1) * Math.sin(Math.PI * u) };
  if (effect.effect === "flash") return { ...IDENTITY, o: (1 + Math.cos(2 * Math.PI * u)) / 2 };
  return { ...IDENTITY };
}

function clipOf(c: Channels): [number, number, number, number] {
  return c.clip ?? [0, 0, 0, 0];
}

/** a + w (b - c) per channel (the take-over offset of a new effect, see EffectRun). */
function addScaled(a: Channels, w: number, b: Channels, c: Channels): Channels {
  if (w === 0) return a;
  const ca = clipOf(a);
  const cb = clipOf(b);
  const cc = clipOf(c);
  const clip = ca.map((x, i) => x + w * (cb[i] - cc[i])) as [number, number, number, number];
  // a side is cut when any of the three cuts it (a run that takes over from a wipe keeps its cut)
  const sides = (x: Channels) => (x.clip ? (x.cut ?? [true, true, true, true]) : [false, false, false, false]);
  const [sa, sb, sc] = [sides(a), sides(b), sides(c)];
  return {
    tx: a.tx + w * (b.tx - c.tx),
    ty: a.ty + w * (b.ty - c.ty),
    s: a.s + w * (b.s - c.s),
    o: a.o + w * (b.o - c.o),
    clip: a.clip || b.clip || c.clip ? clip : null,
    cut: [0, 1, 2, 3].map((i) => sa[i] || sb[i] || sc[i]) as [boolean, boolean, boolean, boolean],
  };
}

/** The styles of the channels: transform (origin 0 0), opacity factor, clip-path. */
export function channelStyles(c: Channels, g: EffectGeometry): { transform: string; opacity: number; clipPath: string } {
  const [bx, by, bw, bh] = g.box;
  const [wx, wy] = g.wrapper;
  // scale about the centre of B, expressed in wrapper-local px with transform-origin 0 0
  const cx = bx + bw / 2 - wx;
  const cy = by + bh / 2 - wy;
  const dx = c.tx + cx * (1 - c.s);
  const dy = c.ty + cy * (1 - c.s);
  const transform = dx === 0 && dy === 0 && c.s === 1 ? "none" : `translate(${dx}px, ${dy}px) scale(${c.s})`;
  // the sides not cut are opened by the canvas's width plus height: nothing the element draws on the canvas is cut there
  let clipPath = "none";
  const cut = c.cut ?? [true, true, true, true];
  if (c.clip && c.clip.some((x, i) => cut[i] && Math.abs(x) > 1e-6)) {
    const open = -(g.canvas[0] + g.canvas[1]);
    const [t, r, b, l] = c.clip.map((x, i) => (cut[i] ? x : open));
    clipPath = `inset(${t}px ${r}px ${b}px ${l}px)`;
  }
  return { transform, opacity: Math.min(1, Math.max(0, c.o)), clipPath };
}

// ----------------------------------------------------------------------------------------------
// runs
// ----------------------------------------------------------------------------------------------

/** What the effect engine needs of the slides (the stage gives slide contexts; tests give fakes). */
export interface EffectHost {
  /** Logical canvas size. */
  size(): [number, number];
  /** The wrapper of an element and B (its box) and the wrapper's box in canvas px: layout reads, done when an effect starts. */
  measure(slide: number, name: string): { wrapper: HTMLElement | SVGElement; box: Box; wrapperBox: Box } | null;
  /** The element's own opacity (its resolved `opacity` prop). */
  baseOpacity(slide: number, name: string): number;
  /** Presence: hide or show an element (drawn as `visibility: hidden` while hidden). */
  setHidden(slide: number, name: string, hidden: boolean): void;
  /** The effect's opacity factor of an element (1 = none), kept for the node view's renders. */
  setFactor(slide: number, name: string, factor: number): void;
  /** Wrappers of the slide moved this frame (layoutTick). */
  moved(slide: number): void;
  /**
   * While an effect moves an element (fly, zoom, pulse), its ancestor wrappers must not clip it:
   * it flies from outside the canvas, not from the edge of its container. Counted (on / off).
   */
  unclip?(slide: number, name: string, on: boolean): void;
}

/** Effects that move the wrapper beyond its box. */
function moves(effect: Effect): boolean {
  return effect.effect === "fly" || effect.effect === "zoom" || effect.effect === "pulse";
}

export type EffectDirection = "forward" | "backward";

export interface EffectTiming {
  /** Seconds. */
  duration: number;
  ease: Ease;
  /** forward: the effect as written; backward: played back (the value at t is the forward value at D - t). */
  direction: EffectDirection;
  /** Start (ms, scheduler clock). */
  start: number;
}

/** Presence before and after an effect played in a direction (true = shown). */
function presenceAround(effect: Effect, direction: EffectDirection): [boolean, boolean] {
  if (effect.kind === "emphasis") return [true, true];
  const enterLike = (effect.kind === "enter") === (direction === "forward");
  return enterLike ? [false, true] : [true, false];
}

/**
 * One effect playing on one element. Its playhead `x` (seconds, 0..D) moves at +1 (or -1 once
 * turned around) from `x0` at time `t1`; the effect's u is `ease(x / D)` forward and
 * `ease(1 - x / D)` backward. A run that took over from another one on the same element starts
 * from what the other one showed: the difference fades out linearly over the run.
 */
export class EffectRun implements FrameTask {
  readonly key: string;
  private x0 = 0;
  private sign: 1 | -1 = 1;
  private t1: number;
  private finished = false;
  /** Take-over offset (what was on screen minus this run's start) and its weight at playhead x. */
  private offset: { from: Channels; base: Channels; weight: (x: number) => number } | null = null;
  private readonly before: boolean;
  private readonly after: boolean;
  private lastX = -1;

  constructor(
    private readonly engine: EffectEngine,
    readonly slide: number,
    readonly name: string,
    readonly effect: Effect,
    readonly timing: EffectTiming,
    readonly geometry: EffectGeometry,
    readonly wrapper: HTMLElement | SVGElement,
  ) {
    this.key = `${slide}/${name}`;
    this.t1 = timing.start;
    [this.before, this.after] = presenceAround(effect, timing.direction);
  }

  get done(): boolean {
    return this.finished;
  }

  /** Seconds. */
  get duration(): number {
    return this.timing.duration;
  }

  /** The playhead (s) at `now`, clamped. */
  playhead(now: number): number {
    const x = this.x0 + (this.sign * (now - this.t1)) / 1000;
    return Math.min(this.timing.duration, Math.max(0, x));
  }

  /** When it ends (ms). */
  get endTime(): number {
    const d = this.timing.duration;
    return this.t1 + (this.sign > 0 ? d - this.x0 : this.x0) * 1000;
  }

  /** The effect's u at playhead x. */
  u(x: number): number {
    const d = this.timing.duration;
    const t = d > 0 ? x / d : 1;
    return this.timing.direction === "forward" ? ease(this.timing.ease, t) : ease(this.timing.ease, 1 - t);
  }

  /** What the wrapper shows at `now`. */
  channelsAt(now: number): Channels {
    const x = this.playhead(now);
    const own = effectChannels(this.effect, this.u(x), this.geometry);
    return this.offset ? addScaled(own, this.offset.weight(x), this.offset.from, this.offset.base) : own;
  }

  /** Start from what another run on the same element shows now (take-over: no jump). */
  takeOver(from: Channels): void {
    const base = effectChannels(this.effect, this.u(0), this.geometry);
    const d = this.timing.duration;
    this.offset = { from, base, weight: (x) => (d > 0 ? Math.max(0, 1 - x / d) : 0) };
  }

  /** Play back from where it is: at s seconds after `now` it shows what it showed s seconds before `now`. */
  turnaround(now: number): void {
    const x = this.playhead(now);
    this.x0 = x;
    this.t1 = now;
    this.sign = this.sign > 0 ? -1 : 1;
    if (this.offset) {
      // what is left of a take-over offset fades out over the way back
      const bound = this.sign > 0 ? this.timing.duration : 0;
      const span = Math.abs(bound - x);
      const weight = this.offset.weight;
      this.offset = { ...this.offset, weight: (p) => (span > 0 ? weight(p) * Math.max(0, Math.abs(bound - p) / span) : 0) };
    }
    this.lastX = -1;
    this.engine.scheduler.add(this);
  }

  /** Is the playhead at its end (natural end, or back at the start once turned around)? */
  private ended(now: number): boolean {
    const x = this.playhead(now);
    return this.sign > 0 ? x >= this.timing.duration : x <= 0;
  }

  frame(now: number): boolean {
    if (this.finished) return false;
    if (this.ended(now)) {
      this.finish();
      return false;
    }
    this.write(now);
    return true;
  }

  /** Write the styles of `now` (shown while it plays). */
  write(now: number): void {
    const x = this.playhead(now);
    if (x === this.lastX) return;
    this.lastX = x;
    const styles = channelStyles(this.channelsAt(now), this.geometry);
    const base = this.engine.host.baseOpacity(this.slide, this.name);
    const style = this.wrapper.style;
    style.transformOrigin = "0 0";
    style.transform = styles.transform;
    style.clipPath = styles.clipPath;
    style.opacity = String(base * styles.opacity);
    this.engine.host.setFactor(this.slide, this.name, styles.opacity);
    this.engine.host.setHidden(this.slide, this.name, false);
    this.engine.host.moved(this.slide);
  }

  /** Jump to the end: the wrapper loses the effect's styles and takes the presence of the end reached. */
  finish(): void {
    if (this.finished) return;
    const shown = this.sign > 0 ? this.after : this.before;
    this.stop();
    this.engine.host.setHidden(this.slide, this.name, !shown);
    this.engine.host.moved(this.slide);
  }

  /** Stop without touching presence (another run on the element takes over, or the slide is reset). */
  cancel(): void {
    if (this.finished) return;
    this.stop();
    this.engine.host.moved(this.slide);
  }

  private stop(): void {
    this.finished = true;
    this.engine.scheduler.remove(this);
    this.engine.release(this);
    if (moves(this.effect)) this.engine.host.unclip?.(this.slide, this.name, false);
    clearEffectStyles(this.wrapper, this.engine.host.baseOpacity(this.slide, this.name));
    this.engine.host.setFactor(this.slide, this.name, 1);
  }
}

/** Remove what an effect wrote on a wrapper (the element's own opacity stays). */
export function clearEffectStyles(wrapper: HTMLElement | SVGElement, baseOpacity: number): void {
  const style = wrapper.style;
  style.removeProperty("transform");
  style.removeProperty("transform-origin");
  style.removeProperty("clip-path");
  style.removeProperty("will-change");
  style.opacity = String(baseOpacity);
}

export interface EffectRequest {
  slide: number;
  effect: Effect;
}

/** Every effect run of the page (one at most per element), and presence changes. */
export class EffectEngine {
  private readonly runs = new Map<string, EffectRun>();

  constructor(
    readonly host: EffectHost,
    readonly scheduler: Scheduler = pageScheduler,
  ) {}

  /** The run of an element, if one plays. */
  runOf(slide: number, name: string): EffectRun | undefined {
    return this.runs.get(`${slide}/${name}`);
  }

  /** Every run playing. */
  all(): EffectRun[] {
    return [...this.runs.values()];
  }

  get busy(): boolean {
    return this.runs.size > 0;
  }

  /** The latest end (ms) of the runs playing, or -Infinity. */
  endTime(): number {
    let end = -Infinity;
    for (const run of this.runs.values()) end = Math.max(end, run.endTime);
    return end;
  }

  /** Called by a run that stops. */
  release(run: EffectRun): void {
    if (this.runs.get(run.key) === run) this.runs.delete(run.key);
  }

  /**
   * Start effects (one step's, all at `timing.start`): every box is measured first, then the runs
   * start. A run on an element that already has one takes over from what it shows.
   */
  play(requests: readonly EffectRequest[], timing: EffectTiming): EffectRun[] {
    const [W, H] = this.host.size();
    const measured = requests.map((request) => {
      const old = this.runOf(request.slide, request.effect.element);
      if (old) return { request, old, wrapper: old.wrapper, geometry: old.geometry };
      const m = this.host.measure(request.slide, request.effect.element);
      return m ? { request, old, wrapper: m.wrapper, geometry: { box: m.box, wrapper: m.wrapperBox, canvas: [W, H] as [number, number] } } : null;
    });
    const out: EffectRun[] = [];
    for (const item of measured) {
      if (!item) continue;
      const { request, old } = item;
      const run = new EffectRun(this, request.slide, request.effect.element, request.effect, timing, item.geometry, item.wrapper);
      if (old) {
        run.takeOver(old.channelsAt(timing.start));
        old.cancel();
      }
      this.runs.set(run.key, run);
      if (moves(request.effect)) this.host.unclip?.(request.slide, request.effect.element, true);
      item.wrapper.style.willChange = "transform, opacity";
      run.write(Math.max(timing.start, this.scheduler.now()));
      this.scheduler.add(run);
      out.push(run);
    }
    return out;
  }

  /** Finish the runs that end at or before `time` (ms). */
  finishEnded(time: number): void {
    for (const run of [...this.runs.values()]) if (run.endTime <= time) run.finish();
  }

  /** Every run jumps to its end (presence included). Of one slide, or all. */
  finishAll(slide?: number): void {
    for (const run of [...this.runs.values()]) if (slide === undefined || run.slide === slide) run.finish();
  }

  /** Every run stops where it is, its styles removed, presence untouched. */
  cancelAll(slide?: number): void {
    for (const run of [...this.runs.values()]) if (slide === undefined || run.slide === slide) run.cancel();
  }
}
