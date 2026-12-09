// The step state machine (contract section 5) on tests/fixtures/steps.json, with fake elements
// and a hand-driven scheduler.
import { describe, expect, it } from "vitest";
import type { ElementType, Node } from "@/contract/types";
import { ParamAnimator } from "@/core/animate";
import { slideNodes, stateAt } from "@/core/deck";
import type { PropPatch } from "@/core/registry";
import { StepEngine, type PatchTarget } from "@/core/steps";
import { ease, easeBackward } from "@/core/tween";
import { loadFixture, makeStore } from "./helpers";
import { manualScheduler } from "./wp3_helpers";

class FakeElement implements PatchTarget {
  readonly type: ElementType;
  readonly overrides: Record<string, unknown> = {};
  readonly patches: PropPatch[] = [];
  handles: string[] = [];
  constructor(readonly node: Node) {
    this.type = node.type;
  }
  applyPatch(patch: PropPatch): boolean {
    this.patches.push(patch);
    if (!this.handles.includes(patch.prop)) return false;
    this.overrides[patch.prop] = patch.to;
    return true;
  }
  setOverride(prop: string, value: unknown): void {
    this.overrides[prop] = value;
  }
  clearOverrides(): void {
    for (const key of Object.keys(this.overrides)) delete this.overrides[key];
  }
  value(prop: string): unknown {
    return prop in this.overrides ? this.overrides[prop] : (this.node.props as Record<string, unknown>)[prop];
  }
}

function setup() {
  const doc = loadFixture("steps");
  const store = makeStore(doc.params);
  const scheduler = manualScheduler();
  const animator = new ParamAnimator(store, scheduler);
  const elements = new Map<string, FakeElement>();
  for (const [name, node] of slideNodes(doc.slides[0])) elements.set(name, new FakeElement(node));
  const reports: string[] = [];
  const engine = new StepEngine({
    document: () => doc,
    animator,
    scheduler,
    instances: (slide) => (slide === 0 ? elements : undefined),
    report: (_level, message) => reports.push(message),
  });
  const label = elements.get("label")!;
  const eq = elements.get("eq")!;
  return { doc, store, scheduler, engine, label, eq, reports };
}

describe("slide state", () => {
  it("state(k) is the initial state plus steps 1..k", () => {
    const doc = loadFixture("steps");
    const s0 = stateAt(doc, 0, 0);
    expect(Object.fromEntries(s0)).toEqual({
      t: 0,
      scale: 10,
      show: false,
      "eq.focus": null,
      "label.text": "before",
      "label.opacity": 1,
      "label.align": "left",
    });
    const s3 = stateAt(doc, 0, 3);
    expect(Object.fromEntries(s3)).toEqual({
      t: 4,
      scale: 50,
      show: true,
      "eq.focus": "b",
      "label.text": "after",
      "label.opacity": 0.5,
      "label.align": "right",
    });
    expect(Object.fromEntries(stateAt(doc, 1, 0))).toEqual({ t: 0 });
    expect(Object.fromEntries(stateAt(doc, 1, 1))).toEqual({ t: 2 });
  });
});

describe("step engine", () => {
  it("arriving sets state(k) at once and offers 'set' patches", () => {
    const { store, engine, label, eq, scheduler } = setup();
    engine.arrive(0, 2);
    expect(store.values()).toMatchObject({ t: 4, scale: 50, show: false });
    expect(eq.value("focus")).toBe("a");
    expect(label.value("text")).toBe("after");
    expect(label.value("opacity")).toBe(1);
    expect(label.patches.every((p) => p.direction === "set" && p.duration === 0)).toBe(true);
    expect(scheduler.size).toBe(0);
    engine.arrive(0, 0);
    expect(store.values()).toMatchObject({ t: 0, scale: 10 });
    expect(label.value("text")).toBe("before");
  });

  it("forward tweens params and props with the step's duration and easing", () => {
    const { store, engine, label, eq, scheduler } = setup();
    engine.arrive(0, 0);
    engine.forward(0, 1);
    // switch props apply at the start of a forward step
    expect(eq.value("focus")).toBe("a");
    expect(label.value("text")).toBe("after");
    engine.forward(0, 2);
    scheduler.tick(1000);
    scheduler.tick(2000);
    expect(store.get("t")).toBeCloseTo(2, 12);
    expect(store.get("scale")).toBeCloseTo(30, 12);
    scheduler.tick(3000);
    expect(store.get("t")).toBe(4);
    expect(store.get("scale")).toBe(50);
    engine.forward(0, 3);
    expect(store.get("show")).toBe(true);
    expect(label.value("align")).toBe("right");
    scheduler.tick(5000);
    scheduler.tick(5300);
    expect(label.value("opacity")).toBeCloseTo(1 + (0.5 - 1) * ease("inOut", 0.5), 12);
    scheduler.tick(5600);
    expect(label.value("opacity")).toBe(0.5);
    expect(engine.busy).toBe(false);
  });

  it("backward plays the same tween reversed, switches applying at the end", () => {
    const { store, engine, label, scheduler } = setup();
    engine.arrive(0, 3);
    engine.backward(0, 3);
    expect(store.get("show")).toBe(true);
    expect(label.value("align")).toBe("right");
    scheduler.tick(0);
    scheduler.tick(150);
    // value at t is the forward value at D - t
    const forwardAt450 = 1 + (0.5 - 1) * ease("inOut", 450 / 600);
    expect(label.value("opacity")).toBeCloseTo(forwardAt450, 12);
    expect(label.value("opacity")).toBeCloseTo(0.5 + (1 - 0.5) * easeBackward("inOut", 0.25), 12);
    scheduler.tick(600);
    expect(store.get("show")).toBe(false);
    expect(label.value("align")).toBe("left");
    expect(label.value("opacity")).toBe(1);
    expect(label.patches.at(-1)?.direction).toBe("backward");
  });

  it("an interrupted tween continues from its current value", () => {
    const { engine, label, scheduler } = setup();
    engine.arrive(0, 2);
    engine.forward(0, 3);
    scheduler.tick(0);
    scheduler.tick(300);
    const mid = label.value("opacity") as number;
    expect(mid).toBeCloseTo(0.75, 12);
    engine.backward(0, 3);
    const patch = label.patches.filter((p) => p.prop === "opacity").at(-1)!;
    expect(patch.from).toBeCloseTo(mid, 12);
    expect(patch.to).toBe(1);
    scheduler.tick(300);
    expect(label.value("opacity")).toBeCloseTo(mid, 12);
    scheduler.tick(450);
    expect(label.value("opacity")).toBeGreaterThan(mid);
    scheduler.tick(900);
    expect(label.value("opacity")).toBe(1);
  });

  it("jumping (arrival) finishes running tweens first", () => {
    const { store, engine, scheduler } = setup();
    engine.arrive(0, 1);
    engine.forward(0, 2);
    scheduler.tick(0);
    scheduler.tick(500);
    engine.arrive(0, 0);
    expect(store.get("t")).toBe(0);
    expect(scheduler.size).toBe(0);
  });

  it("elements that animate a patch themselves get it, the engine does not tween it", () => {
    const { engine, eq, scheduler } = setup();
    eq.handles = ["focus"];
    engine.arrive(0, 0);
    engine.forward(0, 1);
    const patch = eq.patches.at(-1)!;
    expect(patch).toEqual({ prop: "focus", from: null, to: "a", duration: 0.4, ease: "in", direction: "forward" });
    expect(eq.value("focus")).toBe("a");
    expect(scheduler.size).toBe(0);
  });

  it("a param set by hand cancels its tween; the next step tweens from the current value", () => {
    const { store, engine, scheduler } = setup();
    engine.arrive(0, 1);
    engine.forward(0, 2);
    scheduler.tick(0);
    scheduler.tick(500);
    store.set("t", 3.5);
    scheduler.tick(1000);
    expect(store.get("t")).toBe(3.5);
    expect(store.get("scale")).toBeCloseTo(30, 12);
  });
});
