// Param tweens and Time playback on top of the param store (docs/contract.md sections 4 and 5).
//
// Every write goes through `store.set`, so only what reads a param re-renders. A param set by
// anyone else (a slider drag, a plot cursor, a step arriving) cancels its tween and pauses its
// playback: the latest hand wins.

import { shallowReactive } from "vue";
import type { Ease, TimeParam } from "@/contract/types";
import { clock } from "./capture";
import { baseStore } from "./freeze";
import type { ParamStore, ParamValue } from "./store";
import { scheduler as pageScheduler, switchValue, Tween, type FrameTask, type Scheduler, type TweenDirection } from "./tween";

interface Playback extends FrameTask {
  name: string;
  /** Time (ms) and value at which playback started or was re-anchored. */
  t0: number;
  v0: number;
}

export class ParamAnimator {
  private readonly tweens = new Map<string, Tween>();
  private readonly playbacks = new Map<string, Playback>();
  /** Param name -> true while playing (reactive, for play/pause buttons). */
  readonly playing = shallowReactive<Record<string, boolean>>({});
  /** The param this animator is writing right now (its own writes do not cancel anything). */
  private writing: string | null = null;
  private readonly unsubscribe: () => void;

  constructor(
    readonly store: ParamStore,
    readonly scheduler: Scheduler = pageScheduler,
  ) {
    this.unsubscribe = store.subscribe("*", (name) => {
      if (name === this.writing) return;
      this.cancel(name);
      this.pause(name);
    });
  }

  private write(name: string, value: ParamValue): void {
    this.writing = name;
    try {
      this.store.set(name, value);
    } finally {
      this.writing = null;
    }
  }

  /**
   * Tween a param from its current value to `value` over `duration` seconds. Numbers (slider, time)
   * interpolate; toggles and selects switch (forward at the start, backward at the end). Resolves
   * when the tween ends, is finished early, or is cancelled.
   */
  tweenTo(
    name: string,
    value: ParamValue,
    duration: number,
    ease: Ease = "inOut",
    direction: TweenDirection = "forward",
    timing: { start?: number; curve?: (t: number) => number; valueAt?: (u: number) => ParamValue } = {},
  ): Promise<void> {
    this.cancel(name);
    this.pause(name);
    const spec = this.store.spec(name);
    const from = this.store.get(name);
    const numeric = (spec.kind === "slider" || spec.kind === "time") && typeof from === "number" && typeof value === "number";
    if (duration <= 0 || direction === "set") {
      this.write(name, value);
      return Promise.resolve();
    }
    const valueAt = timing.valueAt;
    if (valueAt) this.write(name, valueAt(timing.curve ? timing.curve(0) : 0));
    else if (!numeric) this.write(name, switchValue(from, value, 0, direction) as ParamValue);
    return new Promise((done) => {
      const tween = new Tween(
        {
          duration,
          ease,
          direction,
          start: timing.start,
          curve: timing.curve,
          apply: (u, last) => {
            if (valueAt) this.write(name, last ? value : valueAt(u));
            else if (numeric) this.write(name, last ? value : (from as number) + ((value as number) - (from as number)) * u);
            else this.write(name, switchValue(from, value, u, direction) as ParamValue);
          },
          onDone: () => {
            if (this.tweens.get(name) === tween) this.tweens.delete(name);
            done();
          },
        },
        this.scheduler,
      );
      this.tweens.set(name, tween);
    });
  }

  isTweening(name: string): boolean {
    return this.tweens.has(name);
  }

  /** The running tween of a param, if any. */
  tweenOf(name: string): Tween | undefined {
    return this.tweens.get(name);
  }

  /** Names of the params tweening now. */
  tweening(): string[] {
    return [...this.tweens.keys()];
  }

  /** Finish the tweens that end at or before `time` (ms): they write their exact end value. */
  finishEnded(time: number): void {
    for (const tween of [...this.tweens.values()]) if (tween.endTime <= time) tween.finish();
  }

  /** Stop a param's tween where it is. */
  cancel(name: string): void {
    this.tweens.get(name)?.cancel();
    this.tweens.delete(name);
  }

  cancelAll(): void {
    for (const name of [...this.tweens.keys()]) this.cancel(name);
  }

  /** Jump every running tween to its end value. */
  finishAll(): void {
    for (const tween of [...this.tweens.values()]) tween.finish();
    this.tweens.clear();
  }

  // -- Time playback ------------------------------------------------------------------------------

  private timeSpec(name: string): TimeParam {
    const spec = this.store.spec(name);
    if (spec.kind !== "time") throw new Error(`param ${name} is a ${spec.kind}; only time params play`);
    return spec;
  }

  /** Play a time param at its fps; wraps when it loops, stops at the last frame otherwise. */
  play(name: string): void {
    const spec = this.timeSpec(name);
    if (this.playbacks.has(name)) return;
    this.cancel(name);
    let start = this.store.get(name) as number;
    if (!spec.loop && start >= spec.frames - 1) {
      start = 0;
      this.write(name, 0);
    }
    const playback: Playback = {
      name,
      // under the capture clock it starts at the clock time of play() (normally at its first frame)
      t0: clock.manual ? this.scheduler.now() : -1,
      v0: start,
      frame: (now) => {
        if (playback.t0 < 0) playback.t0 = now;
        const s = this.timeSpec(name);
        let value = playback.v0 + ((now - playback.t0) / 1000) * s.fps;
        if (s.loop) {
          // one frame period per frame, the last included: the value runs over [0, frames) and the
          // store clamps [frames - 1, frames) to the last frame
          value = value % s.frames;
        } else if (value >= s.frames - 1) {
          this.write(name, s.frames - 1);
          this.stop(name);
          return false;
        }
        this.write(name, value);
        return true;
      },
    };
    this.playbacks.set(name, playback);
    this.playing[name] = true;
    this.scheduler.add(playback);
  }

  private stop(name: string): void {
    const playback = this.playbacks.get(name);
    if (!playback) return;
    this.scheduler.remove(playback);
    this.playbacks.delete(name);
    delete this.playing[name];
  }

  pause(name: string): void {
    this.stop(name);
  }

  toggle(name: string): void {
    if (this.playbacks.has(name)) this.pause(name);
    else this.play(name);
  }

  isPlaying(name: string): boolean {
    return this.playing[name] === true;
  }

  pauseAll(): void {
    for (const name of [...this.playbacks.keys()]) this.stop(name);
  }

  dispose(): void {
    this.cancelAll();
    this.pauseAll();
    this.unsubscribe();
  }
}

const animators = new WeakMap<ParamStore, ParamAnimator>();

/** The animator of a param store (one per store, created on first use; a slide's view of the store shares it). */
export function paramAnimator(store: ParamStore, on: Scheduler = pageScheduler): ParamAnimator {
  store = baseStore(store);
  let animator = animators.get(store);
  if (!animator) {
    animator = new ParamAnimator(store, on);
    animators.set(store, animator);
  }
  return animator;
}

/** Tween a param of a store (see ParamAnimator.tweenTo). */
export function tweenParam(store: ParamStore, name: string, value: ParamValue, duration: number, ease: Ease = "inOut"): Promise<void> {
  return paramAnimator(store).tweenTo(name, value, duration, ease);
}

/** Cancel a param's tween (its value stays where it is). */
export function cancelParamTween(store: ParamStore, name: string): void {
  paramAnimator(store).cancel(name);
}
