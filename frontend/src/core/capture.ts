// The page clock and the capture clock (docs/contract.md section 10, "Capture clock").
//
// Every time reader of the runtime (tweens, effects, transitions, Time playback, the viewer's
// animation, videos, `advance` waits) goes through `clock`: `now()`, `requestFrame()` and
// `setTimer()`. Normally they are performance.now(), requestAnimationFrame and setTimeout. With
// `?capture=1` the page switches to a manual clock before anything moves: time stands still until
// `advance(dt)` moves it; timers fire at their own due times, in order; frame callbacks run once at
// the new time; CSS transitions and animations (code highlight, equation focus, table highlight,
// svg cross-fades) are paused and seeked to the clock through the Web Animations API.

export interface Clock {
  /** True under the capture clock. */
  readonly manual: boolean;
  /** Milliseconds. */
  now(): number;
  /** Run `callback(now)` once, at the next frame. */
  requestFrame(callback: (now: number) => void): number;
  cancelFrame(id: number): void;
  /** Run `callback` once, `ms` milliseconds from now. */
  setTimer(callback: () => void, ms: number): number;
  clearTimer(id: number): void;
}

const realClock: Clock = {
  manual: false,
  now: () => (typeof performance !== "undefined" ? performance.now() : Date.now()),
  requestFrame: (callback) =>
    typeof requestAnimationFrame !== "undefined"
      ? requestAnimationFrame(callback)
      : (setTimeout(() => callback(realClock.now()), 16) as unknown as number),
  cancelFrame: (id) => {
    if (typeof cancelAnimationFrame !== "undefined") cancelAnimationFrame(id);
    else clearTimeout(id);
  },
  setTimer: (callback, ms) => setTimeout(callback, Math.max(0, ms)) as unknown as number,
  clearTimer: (id) => clearTimeout(id),
};

interface Timer {
  id: number;
  due: number;
  order: number;
  callback: () => void;
}

/** A clock that moves only when told to (the capture clock, and tests). Times in ms. */
export class ManualClock implements Clock {
  readonly manual = true;
  private time: number;
  private ids = 0;
  private order = 0;
  private readonly frames = new Map<number, (now: number) => void>();
  private timers: Timer[] = [];

  constructor(start = 0) {
    this.time = start;
  }

  now(): number {
    return this.time;
  }

  requestFrame(callback: (now: number) => void): number {
    const id = ++this.ids;
    this.frames.set(id, callback);
    return id;
  }

  cancelFrame(id: number): void {
    this.frames.delete(id);
  }

  setTimer(callback: () => void, ms: number): number {
    const id = ++this.ids;
    this.timers.push({ id, due: this.time + Math.max(0, ms), order: this.order++, callback });
    this.timers.sort((a, b) => a.due - b.due || a.order - b.order);
    return id;
  }

  clearTimer(id: number): void {
    this.timers = this.timers.filter((t) => t.id !== id);
  }

  /** Frame callbacks waiting for the next frame. */
  get pendingFrames(): number {
    return this.frames.size;
  }

  /** Timers not fired yet. */
  get pendingTimers(): number {
    return this.timers.length;
  }

  /** The due time of the next timer (ms), or null. */
  nextDue(): number | null {
    return this.timers.length ? this.timers[0].due : null;
  }

  /** Run the frame callbacks requested so far, once, at the current time (callbacks they request wait for the next frame). */
  frame(): void {
    const callbacks = [...this.frames.values()];
    this.frames.clear();
    for (const callback of callbacks) {
      try {
        callback(this.time);
      } catch (error) {
        console.error(error);
      }
    }
  }

  /** Fire the next timer due at or before `until` (ms): the clock moves to its due time. False when none is due. */
  fireNext(until: number): boolean {
    const timer = this.timers[0];
    if (!timer || timer.due > until) return false;
    this.timers.shift();
    this.time = Math.max(this.time, timer.due);
    try {
      timer.callback();
    } catch (error) {
      console.error(error);
    }
    return true;
  }

  /** Move the clock to `to` (ms) without firing anything (callers fire timers first). */
  set(to: number): void {
    this.time = Math.max(this.time, to);
  }

  /** Tests: fire every timer due up to `now + ms` in order, then run one frame at that time. */
  advance(ms: number): void {
    const target = this.time + Math.max(0, ms);
    while (this.fireNext(target)) {
      // each timer fired at its own due time
    }
    this.time = target;
    this.frame();
  }
}

let current: Clock = realClock;

/** The page clock: real time, or the capture clock after `useManualClock()`. */
export const clock: Clock = {
  get manual() {
    return current.manual;
  },
  now: () => current.now(),
  requestFrame: (callback) => current.requestFrame(callback),
  cancelFrame: (id) => current.cancelFrame(id),
  setTimer: (callback, ms) => current.setTimer(callback, ms),
  clearTimer: (id) => current.clearTimer(id),
};

/** Switch the page clock to a manual one (capture mode; call before anything animates). */
export function useManualClock(manual: ManualClock = new ManualClock()): ManualClock {
  current = manual;
  return manual;
}

/** Back to real time (tests). */
export function useRealClock(): void {
  current = realClock;
}

/** The manual clock in use, or null. */
export function manualClock(): ManualClock | null {
  return current instanceof ManualClock ? current : null;
}

// ----------------------------------------------------------------------------------------------
// things the capture waits for and counts as busy
// ----------------------------------------------------------------------------------------------

const waits: Promise<unknown>[] = [];
/** Things playing that keep idle() false -> when they end (ms, Infinity when unknown). */
const busy = new Map<object, number>();

/** Under the capture clock: `advance` and `goto` wait for this promise (a video seeking) before they resolve. */
export function captureWait(promise: Promise<unknown>): void {
  if (current.manual) waits.push(promise);
}

/** Mark something as playing (it keeps `idle()` false) until `end` (ms, when known), or not. */
export function setBusy(token: object, value: boolean, end = Infinity): void {
  if (value) busy.set(token, end);
  else busy.delete(token);
}

/** When the things marked busy end (ms): the latest known end, -Infinity when none. */
export function busyEnd(): number {
  let end = -Infinity;
  for (const value of busy.values()) if (Number.isFinite(value)) end = Math.max(end, value);
  return end;
}

/** True while something marked busy plays (a cue playback of a video). */
export function anyBusy(): boolean {
  return busy.size > 0;
}

/** Wait for every promise given to `captureWait` so far (and those added meanwhile). */
export async function settleCaptureWaits(): Promise<void> {
  while (waits.length) {
    const batch = waits.splice(0);
    await Promise.allSettled(batch);
  }
}

// ----------------------------------------------------------------------------------------------
// CSS transitions and animations under the capture clock
// ----------------------------------------------------------------------------------------------

const animationStarts = new WeakMap<Animation, number>();

function effectEnd(animation: Animation): number {
  const timing = animation.effect?.getComputedTiming();
  const end = timing?.endTime;
  return typeof end === "number" ? end : Number(end ?? 0);
}

/**
 * Seek every CSS transition and animation of the document to the capture clock: one seen for the
 * first time started now (it was created by a style change made at this clock time); it is paused
 * and its current time is set to the clock time since its start; a finished one is finished.
 */
export function syncAnimations(root: Document | undefined = typeof document !== "undefined" ? document : undefined): void {
  if (!current.manual || !root || typeof root.getAnimations !== "function") return;
  const now = current.now();
  for (const animation of root.getAnimations()) {
    let start = animationStarts.get(animation);
    if (start === undefined) {
      start = now;
      animationStarts.set(animation, start);
      animation.pause();
    }
    const elapsed = now - start;
    const end = effectEnd(animation);
    const iterations = animation.effect?.getComputedTiming().iterations;
    if (iterations !== Infinity && elapsed >= end) {
      try {
        animation.finish();
      } catch {
        animation.cancel();
      }
    } else {
      animation.currentTime = elapsed;
    }
  }
}

// ----------------------------------------------------------------------------------------------
// video under the capture clock
// ----------------------------------------------------------------------------------------------

export interface CapturePlayback {
  stop(): void;
}

/**
 * Play a video on the capture clock: it stays paused and is seeked every frame to
 * `from + seconds since now` (wrapping when it loops), up to `to` (null: its end). `requestFrame`
 * drives it; `advance` waits for every seek. Calls `onEnd` when it reaches `to` (not when it loops).
 * `busy` (default: not looping) keeps `idle()` false while it plays.
 */
export function playOnClock(
  element: HTMLVideoElement,
  options: { from: number; to: number | null; loop: boolean; onEnd?: () => void; busy?: boolean },
): CapturePlayback {
  const start = current.now();
  let frame = 0;
  let stopped = false;
  const token = {};
  // a cue playback keeps idle() false until it ends; an autoplaying video never counts
  if (options.busy ?? !options.loop) setBusy(token, true, options.to !== null ? start + Math.max(0, options.to - options.from) * 1000 : Infinity);
  element.pause();
  const seek = (time: number) => {
    if (Math.abs(element.currentTime - time) < 1e-4) return;
    captureWait(
      new Promise<void>((done) => {
        const finish = () => {
          element.removeEventListener("seeked", finish);
          element.removeEventListener("error", finish);
          done();
        };
        element.addEventListener("seeked", finish);
        element.addEventListener("error", finish);
        element.currentTime = time;
      }),
    );
  };
  const tick = (now: number) => {
    if (stopped) return;
    const duration = Number.isFinite(element.duration) ? element.duration : null;
    let time = options.from + (now - start) / 1000;
    const end = options.to ?? duration;
    if (options.loop && duration) time %= duration;
    else if (end !== null && time >= end) {
      seek(end);
      playback.stop();
      options.onEnd?.();
      return;
    }
    seek(time);
    frame = current.requestFrame(tick);
  };
  const playback: CapturePlayback = {
    stop() {
      if (stopped) return;
      stopped = true;
      current.cancelFrame(frame);
      setBusy(token, false);
    },
  };
  frame = current.requestFrame(tick);
  return playback;
}

// ----------------------------------------------------------------------------------------------
// window.__stagekit_capture (contract section 10)
// ----------------------------------------------------------------------------------------------

/** What the capture API drives (the stage, and how to wait for the page). */
export interface CaptureHooks {
  /** Slide names and last positions of the document. */
  slides(): { name: string; last: number }[];
  /** The stage's position: slide 0-based, step = position. */
  position(): { slide: number; step: number } | null;
  /** Press next (+1) or previous (-1): the seconds until what it started has finished. */
  press(delta: 1 | -1): number;
  /**
   * Finish whatever plays and open a slide (0-based) at a position, with the params a talk from the
   * start has there: arrived at once, or (`enter`, position 0) entered forward without a transition.
   */
  arrive(slide: number, step: number, enter?: boolean): Promise<void>;
  /** Every queued navigation done. */
  settled(): Promise<void>;
  idle(): boolean;
  /** Start the Time playback of every `time` param the current slide uses that does not play yet; their names. */
  playTime(): string[];
  /** How many times next went from the last slide to the first through `loop` (0 when absent). */
  wraps?(): number;
  /** Let the view render (Vue's next tick). */
  flush(): Promise<void>;
  /** Wait until every shown slide is fully drawn (fonts, images, videos, viewers and plots). */
  drawn(): Promise<void>;
  /**
   * A live page: wait until no live request of the page is pending (the answers to the param
   * values of now have landed); resolves true when it waited (the view must render again), rejects
   * after the shot mode's limit (`LIVE_ANSWER_TIMEOUT`). Absent on a static page.
   */
  live?(): Promise<boolean>;
}

/** Options of `goto`: `enter` enters the slide forward (position 0 only): stop 0 plays from now. */
export interface GotoOptions {
  enter?: boolean;
}

export interface CaptureApi {
  ready: Promise<void>;
  goto(slide: number | string, stop: number, options?: GotoOptions): Promise<void>;
  play(what: "next" | "previous"): number;
  advance(dt: number): Promise<void>;
  idle(): boolean;
  playTime(): string[];
  position(): { slide: number; stop: number };
  now(): number;
  /** How many times next went from the last slide to the first through `loop` since the page booted. */
  wraps(): number;
}

declare global {
  interface Window {
    __stagekit_capture?: CaptureApi;
  }
}

/**
 * Define `window.__stagekit_capture` on a manual clock. Returns the API, `open()`, which resolves
 * `ready` (the boot calls it once the first position is fully drawn), and `fail(error)`, which
 * rejects it (a live page whose first answer did not come).
 */
export function installCaptureApi(manual: ManualClock, hooks: CaptureHooks): { api: CaptureApi; open(): void; fail(error: Error): void } {
  let open!: () => void;
  let fail!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    open = resolve;
    fail = reject;
  });
  ready.catch(() => undefined); // a rejection is reported to whoever awaits ready, not as unhandled

  /**
   * The page at the current time: navigation done, DOM rendered, frames run, the live answers to
   * the param values of this time landed and rendered, CSS animations seeked, everything drawn.
   */
  async function draw(): Promise<void> {
    await hooks.settled();
    await hooks.flush();
    manual.frame();
    await hooks.flush();
    manual.frame();
    if (hooks.live && (await hooks.live())) {
      await hooks.flush();
      manual.frame();
      await hooks.flush();
    }
    syncAnimations();
    await hooks.drawn();
    await settleCaptureWaits();
  }

  const api: CaptureApi = {
    ready,
    async goto(slide, stop, options = {}) {
      await ready;
      const slides = hooks.slides();
      let index = -1;
      if (typeof slide === "number" && Number.isInteger(slide) && slide >= 1 && slide <= slides.length) index = slide - 1;
      else if (typeof slide === "string") index = slides.findIndex((s) => s.name === slide);
      if (index < 0) {
        throw new Error(`goto: no slide ${JSON.stringify(slide)}; slides are 1..${slides.length} (or a slide name: ${slides.map((s) => s.name).join(", ")})`);
      }
      const last = slides[index].last;
      if (typeof stop !== "number" || !Number.isInteger(stop) || stop < 0 || stop > last) {
        throw new Error(`goto: slide ${index + 1} has positions 0..${last}; got ${JSON.stringify(stop)}`);
      }
      const enter = options?.enter === true;
      if (enter && stop !== 0) throw new Error(`goto: enter enters a slide at its position 0; got position ${stop}`);
      await hooks.arrive(index, stop, enter);
      await draw();
    },
    play(what) {
      if (what !== "next" && what !== "previous") throw new Error(`play: "next" or "previous"; got ${JSON.stringify(what)}`);
      return hooks.press(what === "next" ? 1 : -1);
    },
    async advance(dt) {
      if (typeof dt !== "number" || !Number.isFinite(dt) || dt < 0) throw new Error(`advance(dt): dt is seconds >= 0; got ${JSON.stringify(dt)}`);
      await ready;
      // what play() started at the current time, rendered and seeked at that time first
      await hooks.settled();
      await hooks.flush();
      syncAnimations();
      const target = manual.now() + dt * 1000;
      // every timer due in between fires at its own due time, in order
      while (manual.fireNext(target)) {
        await hooks.settled();
        await hooks.flush();
        syncAnimations();
      }
      manual.set(target);
      await draw();
    },
    idle: () => hooks.idle(),
    playTime: () => hooks.playTime(),
    position() {
      const p = hooks.position();
      return { slide: (p?.slide ?? 0) + 1, stop: p?.step ?? 0 };
    },
    now: () => manual.now() / 1000,
    wraps: () => hooks.wraps?.() ?? 0,
  };
  if (typeof window !== "undefined") window.__stagekit_capture = api;
  return { api, open, fail };
}
