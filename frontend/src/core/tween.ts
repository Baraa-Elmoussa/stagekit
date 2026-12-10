// Tweens and the one animation-frame scheduler (docs/contract.md section 5).
//
// Everything that moves (step tweens, param tweens, Time playback, slide transitions, effects)
// runs as a FrameTask of the shared `scheduler`: one frame loop on the page clock (`capture.ts`:
// requestAnimationFrame, or the capture clock), no layout reads.

import type { Camera, Ease, TweenKind, Vec3 } from "@/contract/types";
import { COLOR_PATTERN } from "@/contract/spec";
import { clock } from "./capture";
import { lerpColor } from "./resolve";

// ----------------------------------------------------------------------------------------------
// easing
// ----------------------------------------------------------------------------------------------

/** Easing of normalised time u in [0, 1]. */
export function ease(name: Ease, u: number): number {
  const t = Math.min(1, Math.max(0, u));
  switch (name) {
    case "linear":
      return t;
    case "in":
      return t * t * t;
    case "out":
      return 1 - (1 - t) ** 3;
    case "inOut":
      return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
  }
}

/**
 * Progress of a step played back: the value at time t is the forward value at duration - t, so
 * going from the current value to the previous state the progress is 1 - ease(1 - u).
 */
export function easeBackward(name: Ease, u: number): number {
  return 1 - ease(name, 1 - u);
}

/** The progress curve (normalised time -> progress) of a step played forward or backward. */
export function easeCurve(name: Ease, direction: TweenDirection = "forward"): (t: number) => number {
  return direction === "backward" ? (t) => easeBackward(name, t) : (t) => ease(name, t);
}

/** CSS timing functions close to the contract's cubic easings (for elements animating with CSS). */
export const CSS_EASE: Record<Ease, string> = {
  linear: "linear",
  in: "cubic-bezier(0.32, 0, 0.67, 0)",
  out: "cubic-bezier(0.33, 1, 0.68, 1)",
  inOut: "cubic-bezier(0.65, 0, 0.35, 1)",
};

/** The CSS timing function of a patch: a backward step plays the mirrored curve. */
export function cssEase(name: Ease, direction: TweenDirection): string {
  if (direction !== "backward" || name === "linear" || name === "inOut") return CSS_EASE[name];
  return CSS_EASE[name === "in" ? "out" : "in"];
}

// ----------------------------------------------------------------------------------------------
// values
// ----------------------------------------------------------------------------------------------

export type TweenDirection = "forward" | "backward" | "set";

/** What null or missing values stand for in a tween (theme colours, an object's own style). */
export interface TweenDefaults {
  /** `color`: the colour a null colour stands for. */
  color?: string | null;
  /** `colors`: the colour a missing key stands for. */
  keyColor?: (key: string) => string | null | undefined;
  /** `styles`: an object's own value of `color` or `opacity` (a missing key stands for it). */
  style?: (name: string, field: "color" | "opacity") => unknown;
  /** `camera`: the target a null target stands for (the scene centre), when known. */
  target?: Vec3 | null;
}

function isColor(value: unknown): value is string {
  return typeof value === "string" && COLOR_PATTERN.test(value);
}

function isNumberArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((x) => typeof x === "number");
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * A value that cannot be interpolated switches: forward the new value applies at the start of the
 * step, played back it applies at the end (contract section 5).
 */
export function switchValue(from: unknown, to: unknown, u: number, direction: TweenDirection): unknown {
  if (direction === "backward") return u >= 1 ? to : from;
  return to;
}

function lerp(a: number, b: number, u: number): number {
  return a + (b - a) * u;
}

function colorOr(value: unknown, fallback: string | null | undefined): unknown {
  return value === null || value === undefined ? (fallback ?? value) : value;
}

function tweenColor(from: unknown, to: unknown, u: number, direction: TweenDirection, fallback?: string | null): unknown {
  const a = colorOr(from, fallback);
  const b = colorOr(to, fallback);
  return isColor(a) && isColor(b) ? lerpColor(a, b, u) : switchValue(from, to, u, direction);
}

function tweenCamera(from: unknown, to: unknown, u: number, direction: TweenDirection, defaults: TweenDefaults): unknown {
  if (!isObject(from) || !isObject(to)) return switchValue(from, to, u, direction);
  const a = from as Camera;
  const b = to as Camera;
  let target: Vec3 | null;
  const ta = a.target ?? defaults.target ?? null;
  const tb = b.target ?? defaults.target ?? null;
  if (ta && tb) target = [lerp(ta[0], tb[0], u), lerp(ta[1], tb[1], u), lerp(ta[2], tb[2], u)];
  else target = switchValue(a.target, b.target, u, direction) as Vec3 | null;
  const zoom = a.zoom > 0 && b.zoom > 0 ? a.zoom ** (1 - u) * b.zoom ** u : (switchValue(a.zoom, b.zoom, u, direction) as number);
  const arc = ((((b.azimuth - a.azimuth) % 360) + 540) % 360) - 180;
  return { target, zoom, azimuth: a.azimuth + arc * u, elevation: lerp(a.elevation, b.elevation, u) } satisfies Camera;
}

function tweenStyles(from: unknown, to: unknown, u: number, direction: TweenDirection, defaults: TweenDefaults): unknown {
  const a = isObject(from) ? from : {};
  const b = isObject(to) ? to : {};
  const out: Record<string, Record<string, unknown>> = {};
  for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const sa = (isObject(a[name]) ? a[name] : {}) as Record<string, unknown>;
    const sb = (isObject(b[name]) ? b[name] : {}) as Record<string, unknown>;
    const style: Record<string, unknown> = {};
    if ("color" in sa || "color" in sb) {
      const ca = "color" in sa ? sa.color : defaults.style?.(name, "color");
      const cb = "color" in sb ? sb.color : defaults.style?.(name, "color");
      style.color = isColor(ca) && isColor(cb) ? lerpColor(ca, cb, u) : switchValue(sa.color, sb.color, u, direction);
    }
    if ("opacity" in sa || "opacity" in sb) {
      const oa = "opacity" in sa ? sa.opacity : (defaults.style?.(name, "opacity") ?? 1);
      const ob = "opacity" in sb ? sb.opacity : (defaults.style?.(name, "opacity") ?? 1);
      style.opacity = typeof oa === "number" && typeof ob === "number" ? lerp(oa, ob, u) : switchValue(sa.opacity, sb.opacity, u, direction);
    }
    if ("visible" in sa || "visible" in sb) {
      const v = switchValue(sa.visible, sb.visible, u, direction);
      if (v !== undefined) style.visible = v;
    }
    for (const key of Object.keys(style)) if (style[key] === undefined) delete style[key];
    out[name] = style;
  }
  return out;
}

/**
 * The value of a prop of tween kind `kind` at progress `u` (already eased) from `from` to `to`.
 * At u >= 1 the result is `to` itself, so a finished tween leaves exactly the target state.
 */
export function tweenValue(
  kind: TweenKind,
  from: unknown,
  to: unknown,
  u: number,
  direction: TweenDirection = "forward",
  defaults: TweenDefaults = {},
): unknown {
  if (u >= 1 || direction === "set") return to;
  switch (kind) {
    case "number":
      return typeof from === "number" && typeof to === "number" ? lerp(from, to, u) : switchValue(from, to, u, direction);
    case "numbers":
      if (isNumberArray(from) && isNumberArray(to) && from.length === to.length) return from.map((x, k) => lerp(x, to[k], u));
      return switchValue(from, to, u, direction);
    case "color":
      return tweenColor(from, to, u, direction, defaults.color);
    case "colors": {
      const a = isObject(from) ? from : {};
      const b = isObject(to) ? to : {};
      const out: Record<string, unknown> = {};
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        const fallback = defaults.keyColor?.(key) ?? null;
        const value = tweenColor(a[key], b[key], u, direction, fallback);
        if (value !== undefined && value !== null) out[key] = value;
      }
      return out;
    }
    case "camera":
      return tweenCamera(from, to, u, direction, defaults);
    case "styles":
      return tweenStyles(from, to, u, direction, defaults);
    case "switch":
      return switchValue(from, to, u, direction);
  }
}

// ----------------------------------------------------------------------------------------------
// the scheduler
// ----------------------------------------------------------------------------------------------

/** Work done once per animation frame. Return false to be removed. */
export interface FrameTask {
  frame(now: number): boolean | void;
}

export interface SchedulerOptions {
  requestFrame?: (callback: (now: number) => void) => unknown;
  now?: () => number;
}

/**
 * One requestAnimationFrame loop for everything that animates. It runs only while tasks exist,
 * iterates a plain array (no per-frame allocation) and never reads layout.
 */
export class Scheduler {
  /** Tasks in insertion order; removed tasks are dropped from it at the end of the next frame. */
  private readonly tasks: FrameTask[] = [];
  private readonly alive = new Set<FrameTask>();
  private requested = false;
  private readonly requestFrame: (callback: (now: number) => void) => unknown;
  private readonly clock: () => number;
  private readonly loop = (now: number) => this.tick(now);

  constructor(options: SchedulerOptions = {}) {
    this.requestFrame = options.requestFrame ?? ((cb) => clock.requestFrame(cb));
    this.clock = options.now ?? (() => clock.now());
  }

  now(): number {
    return this.clock();
  }

  add(task: FrameTask): void {
    if (this.alive.has(task)) return;
    this.alive.add(task);
    if (!this.tasks.includes(task)) this.tasks.push(task);
    this.request();
  }

  remove(task: FrameTask): void {
    this.alive.delete(task);
  }

  has(task: FrameTask): boolean {
    return this.alive.has(task);
  }

  get size(): number {
    return this.alive.size;
  }

  private request(): void {
    if (this.requested) return;
    this.requested = true;
    this.requestFrame(this.loop);
  }

  /** Run one frame at time `now` (ms). Called by the loop; tests call it directly. */
  tick(now: number): void {
    this.requested = false;
    const tasks = this.tasks;
    const n = tasks.length;
    for (let i = 0; i < n; i++) {
      const task = tasks[i];
      if (!this.alive.has(task)) continue;
      let keep = true;
      try {
        keep = task.frame(now) !== false;
      } catch (error) {
        keep = false;
        console.error(error);
      }
      if (!keep) this.alive.delete(task);
    }
    let kept = 0;
    for (let i = 0; i < tasks.length; i++) if (this.alive.has(tasks[i])) tasks[kept++] = tasks[i];
    tasks.length = kept;
    if (kept) this.request();
  }
}

/** The scheduler of the page. */
export const scheduler = new Scheduler();

// ----------------------------------------------------------------------------------------------
// tween
// ----------------------------------------------------------------------------------------------

export interface TweenOptions {
  /** Seconds; 0 finishes on the first frame. */
  duration: number;
  ease: Ease;
  direction?: TweenDirection;
  /** Write the value for progress u (eased, in [0, 1]); `done` on the last call. */
  apply: (u: number, done: boolean) => void;
  onDone?: () => void;
  /** Start time (ms, the scheduler's clock); default: the time of its first frame. */
  start?: number;
  /** Progress at normalised time t in [0, 1] (default: the ease, mirrored when backward). */
  curve?: (t: number) => number;
}

/** A tween over time, run by a scheduler. Progress is computed from elapsed time (frame-rate independent). */
export class Tween implements FrameTask {
  private start: number;
  private finished = false;
  private readonly options: TweenOptions;
  private readonly scheduler: Scheduler;
  /** Progress at normalised time t in [0, 1]. */
  readonly curve: (t: number) => number;

  constructor(options: TweenOptions, on: Scheduler = scheduler) {
    this.options = options;
    this.scheduler = on;
    this.start = options.start ?? -1;
    this.curve = options.curve ?? easeCurve(options.ease, options.direction);
    on.add(this);
  }

  get done(): boolean {
    return this.finished;
  }

  /** Seconds. */
  get duration(): number {
    return this.options.duration;
  }

  get direction(): TweenDirection {
    return this.options.direction ?? "forward";
  }

  /** Start time (ms), or -1 before its first frame when none was given. */
  get startTime(): number {
    return this.start;
  }

  /** End time (ms), or Infinity while the start is not known. */
  get endTime(): number {
    return this.start < 0 ? Infinity : this.start + this.options.duration * 1000;
  }

  /** Normalised time at `now` (0..1). */
  timeAt(now: number): number {
    if (this.finished) return 1;
    if (this.start < 0) return 0;
    const d = this.options.duration;
    return d > 0 ? Math.min(1, Math.max(0, (now - this.start) / (d * 1000))) : 1;
  }

  frame(now: number): boolean {
    if (this.finished) return false;
    if (this.start < 0) this.start = now;
    const { duration } = this.options;
    const t = duration > 0 ? (now - this.start) / (duration * 1000) : 1;
    if (t >= 1) {
      this.finish();
      return false;
    }
    this.options.apply(this.curve(Math.max(0, t)), false);
    return true;
  }

  /** Jump to the end now. */
  finish(): void {
    if (this.finished) return;
    this.finished = true;
    this.scheduler.remove(this);
    this.options.apply(1, true);
    this.options.onDone?.();
  }

  /** Stop where it is (the value stays at its current frame). */
  cancel(): void {
    if (this.finished) return;
    this.finished = true;
    this.scheduler.remove(this);
    this.options.onDone?.();
  }
}
