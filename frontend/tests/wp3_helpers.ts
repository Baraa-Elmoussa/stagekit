// Test helpers of the deck engine (WP3).
import { Scheduler } from "@/core/tween";

/** A scheduler driven by hand: frames run only when the test calls tick(now). */
export function manualScheduler(): Scheduler {
  return new Scheduler({ requestFrame: () => undefined, now: () => 0 });
}
