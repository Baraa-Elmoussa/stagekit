// A live page in shot mode writes its report only once the first live answer landed.
import { describe, expect, it } from "vitest";
import { LIVE_ANSWER_TIMEOUT, liveGate } from "@/core/shot";

describe("liveGate", () => {
  it("opens on the first answer, without an error", async () => {
    const reports: string[] = [];
    const timers: (() => void)[] = [];
    const gate = liveGate((_, m) => reports.push(m), 1000, (fn) => timers.push(fn));
    let open = false;
    void gate.ready.then(() => (open = true));
    await Promise.resolve();
    expect(open).toBe(false); // not before the answer
    gate.answered();
    await gate.ready;
    expect(open).toBe(true);
    timers.forEach((fn) => fn()); // the timer firing later reports nothing
    expect(reports).toEqual([]);
  });

  it("opens after the limit with an error in the report", async () => {
    const reports: [string, string][] = [];
    const timers: (() => void)[] = [];
    const gate = liveGate((level, m) => reports.push([level, m]), 2000, (fn) => timers.push(fn));
    timers[0]();
    await gate.ready;
    expect(reports).toHaveLength(1);
    expect(reports[0][0]).toBe("error");
    expect(reports[0][1]).toContain("no answer from the live server after 2 s");
    expect(LIVE_ANSWER_TIMEOUT).toBeGreaterThanOrEqual(10000);
  });
});
