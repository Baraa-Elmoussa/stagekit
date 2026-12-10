// Rehearsal (docs/contract.md section 10, "Rehearsal"): a mode of the presenter view that records
// the time spent at each position of the deck and gives it as JSON and as a Python snippet for
// `Deck.apply_timings`.
//
// Time is the presenter's elapsed time (its pauses do not count). The time between one `position`
// message and the next goes to the position the first one named, summed over visits. Starting
// sends a jump to the first position and counts from there at once: a deck already there sends no
// `position` for the jump, so waiting for one would lose the time spent on the first position.

import type { StagekitDocument } from "@/contract/types";
import { lastStop, type DeckPosition } from "./deck";

export interface SlideTimings {
  name: string;
  /** The sum of its stops (summed before rounding). */
  seconds: number;
  /** Seconds at each position 0..N; 0 when not visited. */
  stops: number[];
}

export interface Timings {
  stagekit: "timings";
  version: 1;
  title: string;
  slides: SlideTimings[];
}

/** One decimal: `Math.round(x * 10) / 10`. */
export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** A rehearsal record: positions and the elapsed time (ms, pauses excluded) at which they began. */
export class Rehearsal {
  /** ms spent at each position, by `slide/step`. */
  private readonly spent = new Map<string, number>();
  private current: DeckPosition | null = null;
  private since = 0;
  private running = false;

  constructor(private doc: StagekitDocument) {}

  /** The document the timings are given for (a live page that reloaded: its new document). */
  setDocument(doc: StagekitDocument): void {
    this.doc = doc;
  }

  get active(): boolean {
    return this.running;
  }

  /** Clear the record and count from `t` (ms) at `at` (the first position: the jump sent on start). */
  start(t: number, at: DeckPosition = { slide: 0, step: 0 }): void {
    this.spent.clear();
    this.running = true;
    this.current = { ...at };
    this.since = t;
  }

  private settle(t: number): void {
    if (!this.current) return;
    const key = `${this.current.slide}/${this.current.step}`;
    this.spent.set(key, (this.spent.get(key) ?? 0) + Math.max(0, t - this.since));
    this.since = t;
  }

  /** A `position` message arrived at `t`: the time since the last one goes to the position it named. */
  position(at: DeckPosition, t: number): void {
    if (!this.running) return;
    this.settle(t);
    this.current = { slide: at.slide, step: at.step };
  }

  /** The record so far (the current position counted up to `t`). */
  timings(t: number): Timings {
    const spent = new Map(this.spent);
    if (this.running && this.current) {
      const key = `${this.current.slide}/${this.current.step}`;
      spent.set(key, (spent.get(key) ?? 0) + Math.max(0, t - this.since));
    }
    return {
      stagekit: "timings",
      version: 1,
      title: this.doc.title,
      slides: this.doc.slides.map((slide, index) => {
        const ms = Array.from({ length: lastStop(slide) + 1 }, (_, step) => spent.get(`${index}/${step}`) ?? 0);
        const total = ms.reduce((a, b) => a + b, 0);
        return { name: slide.name, seconds: round1(total / 1000), stops: ms.map((m) => round1(m / 1000)) };
      }),
    };
  }

  /** Stop at `t` and return the record. */
  stop(t: number): Timings {
    const out = this.timings(t);
    this.running = false;
    this.current = null;
    return out;
  }
}

/** The JSON text of the timings: `JSON.stringify(timings, null, 1)`. */
export function timingsJson(timings: Timings): string {
  return JSON.stringify(timings, null, 1);
}

/** The Python snippet: `deck.apply_timings(<the timings as one line of JSON>)`. */
export function timingsSnippet(timings: Timings): string {
  return `deck.apply_timings(${JSON.stringify(timings)})`;
}
