// The step state machine of a slide (docs/contract.md section 5).
//
// state(k) = state(0) + patches 1..k. A stop (a click step and the `with` / `after` steps after it)
// plays as one timeline: forward, each step tweens its keys from their value on screen to state(k)
// and plays its effects over its [start, end]; backward, the whole timeline is mirrored. Arriving
// sets state(k) at once, presence included. A new tween on a key starts from the key's current
// value, so an interrupted tween continues smoothly.
//
// A click while a stop still plays (contract section 5): in the same direction the playing stop
// hurries (its running steps go on, its waiting steps start at once) and the clicked stop starts;
// in the other direction the playing stop turns around (what has played so far plays back,
// mirrored, from where it is).

import type { Ease, ElementType, Node, SceneObject, StagekitDocument, Step, Theme, TweenKind } from "@/contract/types";
import { SETTABLE } from "@/contract/spec";
import type { ParamAnimator } from "./animate";
import { clock as pageClock, type Clock } from "./capture";
import { hiddenElements, slideStops, splitKey, stateAt, stopSchedule } from "./deck";
import type { EffectEngine, EffectRun } from "./effects";
import type { PropPatch, ReportLevel } from "./registry";
import type { ParamValue } from "./store";
import { ease, scheduler as pageScheduler, Tween, tweenValue, type Scheduler, type TweenDefaults, type TweenDirection } from "./tween";

/** What the engine needs of an element instance (ElementInstance implements it). */
export interface PatchTarget {
  readonly type: ElementType;
  readonly node: Node;
  readonly overrides: Record<string, unknown>;
  applyPatch(patch: PropPatch): boolean;
  setOverride(prop: string, value: unknown): void;
  clearOverrides(): void;
}

export interface StepHost {
  document(): StagekitDocument;
  animator: ParamAnimator;
  scheduler?: Scheduler;
  /** The mounted elements of a slide: name -> instance (undefined when the slide is not mounted). */
  instances(slide: number): ReadonlyMap<string, PatchTarget> | undefined;
  report(level: ReportLevel, message: string): void;
  /** Called whenever a step writes element props (connectors re-measure). */
  changed?(): void;
  /** Effects and presence; without it, effects of steps are ignored. */
  effects?: EffectEngine;
  /** Timers for steps that start later (default: the page clock). */
  timers?: Pick<Clock, "setTimer" | "clearTimer">;
}

/** The current value of a prop: its override (step state or tween frame), else the node's value. */
export function currentProp(target: PatchTarget, prop: string): unknown {
  return prop in target.overrides ? target.overrides[prop] : (target.node.props as Record<string, unknown>)[prop];
}

type Tokens = Theme["tokens"];

function objectStyle(node: Node, name: string, field: "color" | "opacity", tokens: Tokens): unknown {
  if (node.type !== "viewer") return undefined;
  const objects = node.props.objects.filter((o): o is SceneObject => o !== null && typeof o === "object" && "kind" in o);
  for (const object of objects) {
    const own = (o: { color: string | null; opacity: number; kind: string }) =>
      field === "opacity" ? o.opacity : (o.color ?? (o.kind === "mesh" || o.kind === "bodies" ? tokens["viewer-face"] : tokens.fg));
    if (object.name === name) return own(object);
    if (object.kind === "bodies") {
      const body = object.bodies.find((b) => b.name === name);
      if (body) {
        if (field === "opacity") return object.opacity;
        return object.color ?? body.objects.find((p) => p.color)?.color ?? tokens["viewer-face"];
      }
    }
  }
  return undefined;
}

/** What null and missing values stand for when a prop of `node` tweens. */
export function tweenDefaults(node: Node, prop: string, tokens: Tokens): TweenDefaults {
  if (prop === "background") return { color: tokens["viewer-bg"] };
  if (prop === "colors") return { keyColor: () => tokens.fg };
  if (prop === "styles") return { style: (name, field) => objectStyle(node, name, field, tokens) };
  if (node.type === "shape") {
    // a null fill is no fill: no stand-in colour, so a tween between null and a colour switches
    if (prop === "fill") return { color: null };
    if (prop === "stroke") return { color: (node.props as { kind?: string }).kind === "highlight" ? tokens.accent : tokens.fg };
  }
  return { color: tokens.fg };
}

type Direction = "forward" | "backward";

function flip(direction: Direction): Direction {
  return direction === "forward" ? "backward" : "forward";
}

/** Plain-data equality (numbers with a tolerance): is a value on screen the state's value? */
export function sameValue(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return a === b || (a == null && b == null);
}

/**
 * One key of one step playing: a playhead `x` (seconds into the step, 0..D) over the step's own
 * forward curve between `a` (the value before the step) and `b` (after it). Forward it moves from
 * 0 to D, backward from D to 0; turned around, it moves back. A run that started from the state's
 * value is `clean`: turned around it retraces its path exactly and ends on a state value. One that
 * started from elsewhere (a key taken over mid-tween) turns around as an approach: from the value
 * on screen to the state value at the end it heads for, along the step's curve.
 */
export class KeyRun {
  /** Playhead (s) at `t1` (ms), moving at `sign`. */
  x0: number;
  sign: 1 | -1;
  t1: number;
  /** Instead of a..b: from `v` (at playhead `x0`) to `target` (at the end it heads for). */
  approach: { v: unknown; target: unknown; from: number; to: number } | null = null;
  /** The tween that writes it (null: switched at once, or the element animates it). */
  tween: Tween | null = null;
  handled = false;

  constructor(
    readonly id: string,
    readonly key: { param?: string; element?: string; prop?: string },
    readonly kind: TweenKind,
    public a: unknown,
    public b: unknown,
    readonly duration: number,
    readonly ease: Ease,
    readonly defaults: TweenDefaults,
    direction: Direction,
    start: number,
    public clean: boolean,
  ) {
    this.sign = direction === "forward" ? 1 : -1;
    this.x0 = direction === "forward" ? 0 : duration;
    this.t1 = start;
  }

  get direction(): Direction {
    return this.sign > 0 ? "forward" : "backward";
  }

  playhead(now: number): number {
    const x = this.x0 + (this.sign * (now - this.t1)) / 1000;
    return Math.min(this.duration, Math.max(0, x));
  }

  /** The end the playhead heads for (s) and the value there. */
  get end(): number {
    return this.sign > 0 ? this.duration : 0;
  }

  get endValue(): unknown {
    if (this.approach) return this.approach.target;
    return this.sign > 0 ? this.b : this.a;
  }

  /** When it reaches its end (ms). */
  get endTime(): number {
    return this.t1 + Math.abs(this.end - this.x0) * 1000;
  }

  /** The value at playhead x (s). */
  valueAt(x: number): unknown {
    const D = this.duration;
    const p = (s: number) => (D > 0 ? ease(this.ease, s / D) : 1);
    const ap = this.approach;
    if (ap) {
      const p0 = p(ap.from);
      const p1 = p(ap.to);
      const q = p1 === p0 ? 1 : Math.min(1, Math.max(0, (p(x) - p0) / (p1 - p0)));
      return tweenValue(this.kind, ap.v, ap.target, q, this.direction, this.defaults);
    }
    // during the step a switch shows its new value (applied at the start, taken back at the end played back)
    return tweenValue(this.kind, this.a, this.b, p(x), "forward", this.defaults);
  }

  /** Normalised playhead of the driving tween: t in [0, 1] of the tween -> x / D. */
  curve(): (t: number) => number {
    const x0 = this.x0;
    const span = this.end - x0;
    const D = this.duration || 1;
    return (t) => (x0 + span * Math.min(1, Math.max(0, t))) / D;
  }

  /** Seconds from the playhead now to its end. */
  get remaining(): number {
    return Math.abs(this.end - this.x0);
  }
}

/** One step of a stop's timeline. */
interface Entry {
  /** 1-based step index. */
  k: number;
  step: Step;
  /** Window in seconds from the play's start (the stop's schedule, mirrored when backward). */
  start: number;
  end: number;
  direction: Direction;
  /** pending: not started; running: started (its runs may have ended); done: never played in this direction (nothing to do). */
  status: "pending" | "running" | "done";
  runs: KeyRun[];
  effects: EffectRun[];
}

/** One stop playing as one timeline (forward, or mirrored backward), every step of it. */
export class StopPlay {
  timer: number | null = null;
  cancelled = false;

  constructor(
    readonly slide: number,
    readonly stop: number,
    readonly direction: Direction,
    /** Start of the timeline (ms; in the past for a play that was turned around). */
    readonly t0: number,
    /** Duration (s). */
    readonly duration: number,
    readonly entries: Entry[],
  ) {}

  get pending(): boolean {
    return this.entries.some((e) => e.status === "pending");
  }

  /** When everything it started or will start has ended (ms). */
  get endTime(): number {
    let end = this.t0 + this.duration * 1000;
    for (const e of this.entries) {
      if (e.status === "pending") end = Math.max(end, this.t0 + e.end * 1000);
      for (const run of e.runs) end = Math.max(end, run.endTime);
      for (const run of e.effects) if (!run.done) end = Math.max(end, run.endTime);
    }
    return end;
  }

  /** Still playing at `now`: a step waits to start or its timeline has not ended. */
  playing(now: number): boolean {
    return !this.cancelled && (this.pending || now < this.endTime);
  }
}

export class StepEngine {
  private readonly tweens = new Map<string, Tween>();
  /** Key id -> the run that set it last (a later step on a key takes it over). */
  private readonly owner = new Map<string, KeyRun>();
  private readonly plays = new Set<StopPlay>();
  /** The stop played last by a click or an entry (the one a click may hurry or turn around). */
  private current: StopPlay | null = null;
  private readonly host: StepHost;

  constructor(host: StepHost) {
    this.host = host;
  }

  private get scheduler(): Scheduler {
    return this.host.scheduler ?? pageScheduler;
  }

  private get timers(): Pick<Clock, "setTimer" | "clearTimer"> {
    return this.host.timers ?? pageClock;
  }

  private now(): number {
    return this.scheduler.now();
  }

  private report(error: unknown): void {
    this.host.report("error", error instanceof Error ? error.message : String(error));
  }

  private setParam(name: string, value: unknown): void {
    try {
      this.host.animator.store.set(name, value as ParamValue);
    } catch (error) {
      this.report(error);
    }
  }

  /** Every element named by an effect of a slide. */
  private effectElements(slide: number): Set<string> {
    const names = new Set<string>();
    for (const step of this.host.document().slides[slide]?.steps ?? []) for (const e of step.effects ?? []) names.add(e.element);
    return names;
  }

  /** Set presence of a slide's effect elements at once (state(steps)). */
  setPresence(slide: number, steps: number): void {
    const effects = this.host.effects;
    const doc = this.host.document();
    if (!effects || !doc.slides[slide]) return;
    const hidden = new Set(hiddenElements(doc.slides[slide], steps));
    for (const name of this.effectElements(slide)) effects.host.setHidden(slide, name, hidden.has(name));
  }

  /** Set the state after `step` steps of a slide at once (arrival). Running tweens are finished first. */
  arrive(slide: number, step: number): void {
    this.finishAll();
    const doc = this.host.document();
    const state = stateAt(doc, slide, step);
    for (const [key, value] of state) if (!splitKey(key)) this.setParam(key, value);
    this.setPresence(slide, step);
    const instances = this.host.instances(slide);
    if (!instances) return;
    const before = new Map<PatchTarget, Record<string, unknown>>();
    for (const target of instances.values()) {
      before.set(target, { ...target.overrides });
      target.clearOverrides();
    }
    for (const [key, to] of state) {
      const split = splitKey(key);
      const target = split && instances.get(split[0]);
      if (!split || !target) continue;
      const prop = split[1];
      const previous = before.get(target)!;
      const from = prop in previous ? previous[prop] : (target.node.props as Record<string, unknown>)[prop];
      const patch: PropPatch = { prop, from, to, duration: 0, ease: "linear", direction: "set" };
      if (!target.applyPatch(patch)) target.setOverride(prop, to);
    }
    this.host.changed?.();
  }

  /** Go from step k-1 to step k of a slide (tweens; one step on its own). */
  forward(slide: number, k: number): void {
    this.playStep(slide, k, "forward");
  }

  /** Go from step k back to step k-1 of a slide (the same tweens reversed; one step on its own). */
  backward(slide: number, k: number): void {
    this.playStep(slide, k, "backward");
  }

  private playStep(slide: number, k: number, direction: Direction): void {
    const step = this.host.document().slides[slide]?.steps[k - 1];
    if (!step) return;
    this.startEntry(slide, this.entry(k, step, 0, step.duration, direction), undefined);
  }

  private entry(k: number, step: Step, start: number, end: number, direction: Direction): Entry {
    return { k, step, start, end, direction, status: "pending", runs: [], effects: [] };
  }

  // -- stops --------------------------------------------------------------------------------------

  /** The entries of stop `p` of a slide in a direction: every step with its window (mirrored backward). */
  private entries(slide: number, p: number, direction: Direction): { entries: Entry[]; duration: number } {
    const s = this.host.document().slides[slide];
    const indices = s ? (slideStops(s)[p] ?? []) : [];
    const steps = indices.map((i) => s.steps[i]);
    const schedule = stopSchedule(steps);
    const T = schedule.reduce((m, [, end]) => Math.max(m, end), 0);
    const entries = indices.map((i, j) =>
      direction === "forward"
        ? this.entry(i + 1, steps[j], schedule[j][0], schedule[j][1], "forward")
        : this.entry(i + 1, steps[j], T - schedule[j][1], T - schedule[j][0], "backward"),
    );
    // mirrored, later steps come first; ties keep the mirror of the list order
    if (direction === "backward") entries.reverse();
    entries.sort((a, b) => a.start - b.start);
    return { entries, duration: T };
  }

  private addPlay(play: StopPlay): StopPlay {
    const now = this.now();
    for (const old of [...this.plays]) if (!old.playing(now)) this.plays.delete(old);
    this.plays.add(play);
    this.current = play;
    this.wake(play);
    return play;
  }

  /**
   * Play stop `p` of a slide as one timeline starting at `t0` (ms; default now): forward towards
   * position p, or mirrored backward towards position p-1. Returns the play.
   */
  playStop(slide: number, p: number, direction: Direction, t0 = this.now()): StopPlay {
    const { entries, duration } = this.entries(slide, p, direction);
    return this.addPlay(new StopPlay(slide, p, direction, t0, duration, entries));
  }

  /**
   * A click that plays stop `p` in `direction` (next: forward, previous: backward) at `now`.
   * When the stop played last on this slide still plays: same direction, it hurries (its running
   * steps go on, its waiting steps start now) and stop `p` starts; other direction (it is stop
   * `p` itself), it turns around: what has played of it plays back, mirrored, from where it is.
   */
  click(slide: number, p: number, direction: Direction, now = this.now()): StopPlay {
    const playing = this.playing(slide, now);
    if (playing && playing.direction !== direction && playing.stop === p) return this.turnaround(playing, now);
    if (playing) this.hurry(playing, now);
    return this.playStop(slide, p, direction, now);
  }

  /** The stop playing on a slide at `now`, if any. */
  playing(slide: number, now = this.now()): StopPlay | null {
    return this.current && this.current.slide === slide && this.current.playing(now) ? this.current : null;
  }

  /** Start the entries of a play that are due, then wait for the next one. */
  private wake(play: StopPlay): void {
    if (play.cancelled) return;
    if (play.timer !== null) this.timers.clearTimer(play.timer);
    play.timer = null;
    const now = this.now();
    for (const entry of play.entries) {
      if (entry.status !== "pending") continue;
      const due = play.t0 + entry.start * 1000;
      if (due > now + 1e-6) continue;
      this.startEntry(play.slide, entry, due);
    }
    let next = Infinity;
    for (const entry of play.entries) if (entry.status === "pending") next = Math.min(next, play.t0 + entry.start * 1000);
    if (next < Infinity) play.timer = this.timers.setTimer(() => this.wake(play), next - now);
  }

  /** The playing stop's waiting steps start now; the running ones go on. */
  private hurry(play: StopPlay, now: number): void {
    this.wake(play);
    for (const entry of play.entries) if (entry.status === "pending") this.startEntry(play.slide, entry, now);
    if (play.timer !== null) this.timers.clearTimer(play.timer);
    play.timer = null;
  }

  /**
   * Turn a playing stop around at `now`, `tau` seconds into its timeline: the same stop in the other
   * direction, its timeline placed so that its playhead is where the old one was (it ends `tau`
   * seconds from now). A step running now turns around from where it is; a step that has played
   * plays back over its mirrored window; a step that had not started has nothing to undo.
   */
  private turnaround(play: StopPlay, now: number): StopPlay {
    this.wake(play);
    const T = play.duration;
    const tau = Math.min(T, Math.max(0, (now - play.t0) / 1000));
    const direction = flip(play.direction);
    const { entries } = this.entries(play.slide, play.stop, direction);
    const old = new Map(play.entries.map((e) => [e.k, e]));
    const turned: Entry[] = [];
    for (const entry of entries) {
      const before = old.get(entry.k);
      if (!before || before.status === "pending") entry.status = "done";
      else if (before.status === "running" && play.t0 + before.end * 1000 > now + 1e-6) {
        entry.status = "running";
        turned.push(entry);
        entry.runs = before.runs;
        entry.effects = before.effects;
      }
      // a step that has played (or was done) waits for its mirrored window
    }
    play.cancelled = true;
    if (play.timer !== null) this.timers.clearTimer(play.timer);
    play.timer = null;
    this.plays.delete(play);
    for (const entry of turned) this.turn(play.slide, entry, now);
    return this.addPlay(new StopPlay(play.slide, play.stop, direction, now - (T - tau) * 1000, T, entries));
  }

  /** The value a step's key goes to: state(k) forward, state(k-1) backward. */
  private targets(slide: number, k: number, direction: Direction): Map<string, unknown> {
    return stateAt(this.host.document(), slide, direction === "forward" ? k : k - 1);
  }

  /** Start one step of a play at `at` (ms; undefined: at its first frame, as a step on its own). */
  private startEntry(slide: number, entry: Entry, at: number | undefined): void {
    if (at !== undefined) this.finishEnded(at);
    const { step, direction, k } = entry;
    const start = at ?? this.now();
    entry.status = "running";
    const state = this.targets(slide, k, direction);
    const other = this.targets(slide, k, flip(direction));
    for (const key of Object.keys(step.set)) {
      const run = this.startKey(slide, key, state.get(key), other.get(key), step, direction, start, at === undefined);
      if (run) entry.runs.push(run);
    }
    const effects = this.host.effects;
    if (effects && step.effects?.length) {
      entry.effects = effects.play(
        step.effects.map((effect) => ({ slide, effect })),
        { duration: step.duration, ease: step.ease, direction, start },
      );
    }
  }

  /** The current value of a key and what null stands for when it tweens. */
  private keyInfo(slide: number, key: string): { value: unknown; kind: TweenKind; defaults: TweenDefaults; target?: PatchTarget } | null {
    const split = splitKey(key);
    if (!split) {
      const store = this.host.animator.store;
      if (!store.has(key)) return null;
      const spec = store.spec(key);
      return { value: store.get(key), kind: spec.kind === "slider" || spec.kind === "time" ? "number" : "switch", defaults: {} };
    }
    const target = this.host.instances(slide)?.get(split[0]);
    if (!target) return null;
    return {
      value: currentProp(target, split[1]),
      kind: SETTABLE[target.type]?.[split[1]] ?? "switch",
      defaults: tweenDefaults(target.node, split[1], this.host.document().theme.tokens),
      target,
    };
  }

  /**
   * Start one key of a step from its value on screen: forward to `to` (state(k)), backward to
   * `to` (state(k-1)); `other` is the state value at the other end (to tell a clean start).
   */
  private startKey(slide: number, key: string, to: unknown, other: unknown, step: Step, direction: Direction, start: number, lazy: boolean): KeyRun | null {
    const info = this.keyInfo(slide, key);
    const split = splitKey(key);
    if (!info) {
      if (!split) this.report(`unknown param ${key}`);
      return null;
    }
    const v = info.value;
    const [a, b] = direction === "forward" ? [v, to] : [to, v];
    const id = split ? `${slide}/${key}` : `param:${key}`;
    const run = new KeyRun(
      id,
      split ? { element: split[0], prop: split[1] } : { param: key },
      info.kind,
      a,
      b,
      step.duration,
      step.ease,
      info.defaults,
      direction,
      start,
      sameValue(v, other),
    );
    this.drive(slide, run, lazy ? undefined : start);
    return run;
  }

  /** Write a run from its playhead to its end: a tween, a switch at once, or the element's own animation. */
  private drive(slide: number, run: KeyRun, start: number | undefined): void {
    this.owner.set(run.id, run);
    const duration = run.remaining;
    const valueAt = (u: number) => run.valueAt(u * (run.duration || 1));
    const timing = { start, curve: run.curve(), valueAt };
    if (run.key.param) {
      const name = run.key.param;
      try {
        if (duration <= 0) void this.host.animator.tweenTo(name, run.endValue as ParamValue, 0);
        else {
          void this.host.animator.tweenTo(name, run.endValue as ParamValue, duration, run.ease, run.direction, timing as never);
          run.tween = this.host.animator.tweenOf(name) ?? null;
        }
      } catch (error) {
        this.report(error);
      }
      return;
    }
    const target = this.host.instances(slide)?.get(run.key.element!);
    if (!target) return;
    const prop = run.key.prop!;
    this.tweens.get(run.id)?.cancel();
    this.tweens.delete(run.id);
    const from = currentProp(target, prop);
    if (target.applyPatch({ prop, from, to: run.endValue, duration, ease: run.ease, direction: run.direction })) {
      run.handled = true;
      this.host.changed?.();
      return;
    }
    // a switch applies at the start of a forward step (it shows the new value while it plays): nothing to animate
    if (duration <= 0 || (run.kind === "switch" && run.sign > 0)) {
      target.setOverride(prop, duration <= 0 ? run.endValue : run.valueAt(run.x0));
      this.host.changed?.();
      return;
    }
    target.setOverride(prop, run.valueAt(run.x0));
    const tween: Tween = new Tween(
      {
        duration,
        ease: run.ease,
        direction: run.direction,
        start,
        curve: timing.curve,
        apply: (u, done) => {
          target.setOverride(prop, done ? run.endValue : valueAt(u));
          this.host.changed?.();
        },
        onDone: () => {
          if (this.tweens.get(run.id) === tween) this.tweens.delete(run.id);
        },
      },
      this.scheduler,
    );
    this.tweens.set(run.id, tween);
    run.tween = tween;
  }

  /** A running step plays back from where it is: its keys and its effects turn around. */
  private turn(slide: number, entry: Entry, now: number): void {
    const state = this.targets(slide, entry.k, entry.direction);
    for (const run of entry.runs) {
      if (this.owner.get(run.id) !== run) continue; // taken over by a later step
      const x = run.playhead(now);
      if (run.clean && !run.approach) {
        // it started from the state's value: retrace the same path
        run.x0 = x;
        run.t1 = now;
        run.sign = run.sign > 0 ? -1 : 1;
      } else {
        // it started from elsewhere: head for the state's value from what is on screen, on the step's curve
        const key = run.key.param ?? `${run.key.element}.${run.key.prop}`;
        const v = run.valueAt(x);
        run.sign = run.sign > 0 ? -1 : 1;
        run.approach = { v, target: state.get(key), from: x, to: run.end };
        run.x0 = x;
        run.t1 = now;
      }
      run.tween = null;
      run.handled = false;
      this.drive(slide, run, now);
    }
    const effects = this.host.effects;
    entry.effects = entry.effects.filter((run) => {
      if (run.done || effects?.runOf(run.slide, run.name) !== run) return false;
      run.turnaround(now);
      return true;
    });
  }

  /**
   * Tween one element prop from its current value to `to` (handled by the element when it wants
   * to), as a step on its own does.
   */
  tweenProp(slide: number, element: string, prop: string, to: unknown, duration: number, easeName: Ease, direction: TweenDirection): void {
    const info = this.keyInfo(slide, `${element}.${prop}`);
    if (!info) return;
    const dir: Direction = direction === "backward" ? "backward" : "forward";
    const [a, b] = dir === "forward" ? [info.value, to] : [to, info.value];
    const run = new KeyRun(`${slide}/${element}.${prop}`, { element, prop }, info.kind, a, b, duration, easeName, info.defaults, dir, this.now(), false);
    this.drive(slide, run, undefined);
  }

  /** True while any element or param tween of a step runs. */
  get busy(): boolean {
    return this.tweens.size > 0;
  }

  /** When everything started (or waiting to start) by steps has ended (ms); -Infinity when nothing plays. */
  endTime(): number {
    let end = -Infinity;
    for (const play of this.plays) if (!play.cancelled) end = Math.max(end, play.endTime);
    for (const tween of this.tweens.values()) end = Math.max(end, tween.endTime);
    for (const name of this.host.animator.tweening()) end = Math.max(end, this.host.animator.tweenOf(name)?.endTime ?? -Infinity);
    if (this.host.effects) end = Math.max(end, this.host.effects.endTime());
    return end;
  }

  /** Nothing plays or waits to play at `now`. */
  idle(now = this.now()): boolean {
    for (const play of this.plays) if (play.playing(now)) return false;
    return !this.busy && this.host.animator.tweening().length === 0 && !this.host.effects?.busy;
  }

  /** Finish what ends at or before `time` (ms): tweens write their end values, effects their end presence. */
  private finishEnded(time: number): void {
    for (const tween of [...this.tweens.values()]) if (tween.endTime <= time) tween.finish();
    this.host.animator.finishEnded(time);
    this.host.effects?.finishEnded(time);
  }

  /** Waiting steps of every play start now (everything then jumps to its end). */
  private finishPlays(): void {
    const now = this.now();
    for (const play of [...this.plays]) {
      if (play.timer !== null) this.timers.clearTimer(play.timer);
      play.timer = null;
      if (!play.cancelled) for (const entry of play.entries) if (entry.status === "pending") this.startEntry(play.slide, entry, now);
      play.cancelled = true;
    }
    this.plays.clear();
    this.current = null;
  }

  /** Jump every running tween (element props and params), effect and waiting step to its end. */
  finishAll(): void {
    this.finishPlays();
    for (const tween of [...this.tweens.values()]) tween.finish();
    this.tweens.clear();
    this.host.animator.finishAll();
    this.host.effects?.finishAll();
    this.owner.clear();
  }

  cancelAll(): void {
    for (const play of this.plays) {
      if (play.timer !== null) this.timers.clearTimer(play.timer);
      play.cancelled = true;
    }
    this.plays.clear();
    this.current = null;
    for (const tween of [...this.tweens.values()]) tween.cancel();
    this.tweens.clear();
    this.host.animator.cancelAll();
    this.host.effects?.cancelAll();
    this.owner.clear();
  }
}
