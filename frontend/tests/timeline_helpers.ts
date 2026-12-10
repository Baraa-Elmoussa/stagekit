// Test helpers of the timing engine (WP12): a step engine with fake elements, fake wrappers and a
// manual clock that drives its frames and timers.
import type { Box, ElementType, Node, StagekitDocument } from "@/contract/types";
import { ParamAnimator } from "@/core/animate";
import { ManualClock } from "@/core/capture";
import { hiddenElements, slideNodes, stateAt, splitKey } from "@/core/deck";
import { EffectEngine, type EffectHost } from "@/core/effects";
import type { PropPatch } from "@/core/registry";
import { StepEngine, type PatchTarget } from "@/core/steps";
import type { ParamStore } from "@/core/store";
import { Scheduler } from "@/core/tween";
import { loadFixture, makeStore } from "./helpers";

export class FakeElement implements PatchTarget {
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

/** A wrapper's inline style as plain fields (what effects write). */
export class FakeStyle {
  transform = "";
  transformOrigin = "";
  clipPath = "";
  opacity = "";
  willChange = "";
  removeProperty(name: string): void {
    const camel = name.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase()) as keyof FakeStyle;
    if (camel in this && typeof this[camel] === "string") (this as unknown as Record<string, string>)[camel] = "";
  }
}

export interface Rig {
  doc: StagekitDocument;
  slide: number;
  store: ParamStore;
  clock: ManualClock;
  scheduler: Scheduler;
  engine: StepEngine;
  effects: EffectEngine;
  elements: Map<string, FakeElement>;
  styles: Map<string, FakeStyle>;
  hidden: Set<string>;
  moved: { count: number };
  /** Every key of the slide's state and every effect element's look, now. */
  sample(): Record<string, unknown>;
  /** Move the clock by `ms`: timers fire at their due times, then one frame. */
  advance(ms: number): void;
  /** Names of the slide's elements in document order (element i has the box `boxOf(i)`). */
  names: string[];
}

/** Boxes of the fake wrappers: element i of the slide at [100 + 150 i, 200 + 20 i, 120, 60] on a 1600 x 900 canvas. */
export function boxOf(index: number): Box {
  return [100 + 150 * index, 200 + 20 * index, 120, 60];
}

export function rig(fixture: string | StagekitDocument, slide = 0, start = 1000): Rig {
  const doc = typeof fixture === "string" ? loadFixture(fixture) : fixture;
  const store = makeStore(doc.params);
  const clock = new ManualClock(start);
  const scheduler = new Scheduler({ requestFrame: (cb) => clock.requestFrame(cb), now: () => clock.now() });
  const animator = new ParamAnimator(store, scheduler);
  const elements = new Map<string, FakeElement>();
  for (const [name, node] of slideNodes(doc.slides[slide])) elements.set(name, new FakeElement(node));
  const names = [...elements.keys()];
  const styles = new Map<string, FakeStyle>();
  const hidden = new Set<string>(hiddenElements(doc.slides[slide], 0));
  const moved = { count: 0 };
  const host: EffectHost = {
    size: () => doc.size,
    measure(_slide, name) {
      if (!styles.has(name)) styles.set(name, new FakeStyle());
      const box = boxOf(names.indexOf(name));
      return { wrapper: { style: styles.get(name) } as unknown as HTMLElement, box, wrapperBox: box };
    },
    baseOpacity: (_slide, name) => {
      const o = elements.get(name)?.value("opacity");
      return typeof o === "number" ? o : 1;
    },
    setHidden: (_slide, name, value) => (value ? hidden.add(name) : hidden.delete(name)),
    setFactor: () => undefined,
    moved: () => moved.count++,
  };
  const effects = new EffectEngine(host, scheduler);
  const engine = new StepEngine({
    document: () => doc,
    animator,
    scheduler,
    instances: (s) => (s === slide ? elements : undefined),
    report: (_level, message) => {
      throw new Error(message);
    },
    effects,
    timers: clock,
  });
  const keys = [...stateAt(doc, slide, 0).keys()];
  const effectNames = new Set<string>();
  for (const step of doc.slides[slide].steps) for (const e of step.effects ?? []) effectNames.add(e.element);
  return {
    doc,
    slide,
    store,
    clock,
    scheduler,
    engine,
    effects,
    elements,
    styles,
    hidden,
    moved,
    names,
    sample() {
      const out: Record<string, unknown> = {};
      for (const key of keys) {
        const split = splitKey(key);
        out[key] = split ? elements.get(split[0])?.value(split[1]) : store.get(key);
      }
      for (const name of effectNames) {
        const style = styles.get(name);
        out[`look:${name}`] = hidden.has(name)
          ? "hidden"
          : {
              transform: style?.transform || "none",
              clip: style?.clipPath || "none",
              opacity: style?.opacity === undefined || style.opacity === "" ? 1 : Number(style.opacity),
            };
      }
      return out;
    },
    advance(ms) {
      clock.advance(ms);
    },
  };
}

/**
 * What a sample looks like: an element whose look draws nothing (opacity 0, scale 0, clipped to
 * nothing, or moved entirely off the canvas) is "hidden", like an element hidden by presence.
 */
export function visibleLooks(sample: Record<string, unknown>, names: string[], canvas: [number, number] = [1600, 900]): Record<string, unknown> {
  const out: Record<string, unknown> = { ...sample };
  for (const [key, look] of Object.entries(sample)) {
    if (!key.startsWith("look:") || look === "hidden") continue;
    const { transform, clip, opacity } = look as { transform: string; clip: string; opacity: number };
    const box = boxOf(names.indexOf(key.slice(5)));
    const [dx = 0, dy = 0, s = 1] = transform === "none" ? [] : (transform.match(/-?\d+(\.\d+)?(e-?\d+)?/g) ?? []).map(Number);
    const x0 = box[0] + dx;
    const y0 = box[1] + dy;
    const w = box[2] * s;
    const h = box[3] * s;
    const insets = clip === "none" ? [0, 0, 0, 0] : (clip.match(/-?\d+(\.\d+)?(e-?\d+)?/g) ?? []).map(Number);
    // a negative inset opens that side (a wipe clips only the side it cuts): it hides nothing of the box
    const [t, r, b, l] = insets.map((x) => Math.max(0, x));
    const clipped = t + b >= box[3] - 1e-6 || r + l >= box[2] - 1e-6;
    const off = x0 + w <= 1e-6 || x0 >= canvas[0] - 1e-6 || y0 + h <= 1e-6 || y0 >= canvas[1] - 1e-6;
    if (opacity <= 1e-9 || s <= 1e-9 || clipped || off) out[key] = "hidden";
  }
  return out;
}

/** Numbers in a value (strings parsed), for comparisons with a tolerance. */
function numbers(value: unknown): unknown {
  if (typeof value === "string" && /\d/.test(value) && /[(]/.test(value)) {
    return { text: value.replace(/-?\d+(\.\d+)?(e-?\d+)?/g, "#"), numbers: (value.match(/-?\d+(\.\d+)?(e-?\d+)?/g) ?? []).map(Number) };
  }
  return value;
}

/** Deep equality with a numeric tolerance; returns the first difference or null. */
export function difference(a: unknown, b: unknown, path = "", tolerance = 1e-6): string | null {
  a = numbers(a);
  b = numbers(b);
  if (typeof a === "number" && typeof b === "number") {
    return Math.abs(a - b) <= tolerance * Math.max(1, Math.abs(a), Math.abs(b)) ? null : `${path}: ${a} != ${b}`;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return `${path}: length ${a.length} != ${b.length}`;
    for (let i = 0; i < a.length; i++) {
      const d = difference(a[i], b[i], `${path}[${i}]`, tolerance);
      if (d) return d;
    }
    return null;
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const key of keys) {
      const d = difference((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], `${path}.${key}`, tolerance);
      if (d) return d;
    }
    return null;
  }
  return a === b ? null : `${path}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`;
}
