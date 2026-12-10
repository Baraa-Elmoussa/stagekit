// Deck positions, the URL hash and slide state (docs/contract.md sections 5 and 10).

import type { Node, Slide, StagekitDocument, Step, Trigger } from "@/contract/types";
import type { ParamValue } from "./store";

export interface DeckPosition {
  /** 0-based slide index. */
  slide: number;
  /** The position on the slide: stops completed, 0..N (= steps applied when every step is a click step). */
  step: number;
}

// ----------------------------------------------------------------------------------------------
// stops (docs/contract.md section 5); Python: stagekit.document.slide_stops, last_stop, stop_steps,
// stop_schedule, hidden_elements
// ----------------------------------------------------------------------------------------------

/** What `slideStops` and friends read of a slide. */
export type StepsOf = { readonly steps: readonly Step[] };

/** The trigger of a step (`click` when missing). */
export function stepTrigger(step: Step): Trigger {
  return step.trigger ?? "click";
}

/**
 * The stops of a slide: for each stop, the 0-based indices of its steps. A stop is a `click` step
 * and the `with` / `after` steps that follow it; the steps before the first click step form stop 0
 * (empty when step 1 is a click step). Stop 0 always exists, so a slide has positions
 * `0 .. stops.length - 1`.
 */
export function slideStops(slide: StepsOf): number[][] {
  const stops: number[][] = [[]];
  slide.steps.forEach((step, index) => {
    if (stepTrigger(step) === "click") stops.push([index]);
    else stops[stops.length - 1].push(index);
  });
  return stops;
}

/** The last position `N` of a slide: its number of click steps. */
export function lastStop(slide: StepsOf): number {
  let n = 0;
  for (const step of slide.steps) if (stepTrigger(step) === "click") n++;
  return n;
}

/** How many steps are applied at position `p` (`last(p)`): the state at `p` is `state(stopSteps(slide, p))`. */
export function stopSteps(slide: StepsOf, p: number): number {
  const stops = slideStops(slide);
  if (!Number.isInteger(p) || p < 0 || p >= stops.length) throw new RangeError(`stop must be 0..${stops.length - 1}; got ${p}`);
  let count = 0;
  for (let i = 0; i <= p; i++) count += stops[i].length;
  return count;
}

/**
 * `[start, end]` (seconds from the start of the stop) of each step of one stop, in order: the
 * first step starts at its delay; a `with` step starts `delay` after the start of the step before
 * it, an `after` step `delay` after its end. The stop's duration is the largest end (`stopDuration`).
 */
export function stopSchedule(steps: readonly Step[]): [number, number][] {
  const out: [number, number][] = [];
  for (const step of steps) {
    const delay = step.delay ?? 0;
    const previous = out[out.length - 1];
    const start = !previous ? delay : stepTrigger(step) === "with" ? previous[0] + delay : previous[1] + delay;
    out.push([start, start + step.duration]);
  }
  return out;
}

/** The duration `T` of a stop: the largest end of its schedule (0 for an empty stop). */
export function stopDuration(schedule: readonly (readonly [number, number])[]): number {
  let t = 0;
  for (const [, end] of schedule) t = Math.max(t, end);
  return t;
}

/** The steps of stop `p` of a slide (in order). */
export function stopStepList(slide: StepsOf, p: number): Step[] {
  return (slideStops(slide)[p] ?? []).map((i) => slide.steps[i]);
}

/** The last position of every slide of a document (what positions are counted with). */
export function lastStops(doc: StagekitDocument): number[] {
  return doc.slides.map(lastStop);
}

/**
 * Names of the elements that effects hide in `state(steps)`: an element whose first effect that
 * is not an emphasis is an enter is hidden before it; an enter shows it, an exit hides it.
 */
export function hiddenElements(slide: StepsOf, steps: number): string[] {
  const hidden = new Map<string, boolean>();
  for (const step of slide.steps) {
    for (const effect of step.effects ?? []) {
      if (!hidden.has(effect.element)) hidden.set(effect.element, false);
    }
  }
  const decided = new Set<string>();
  for (const step of slide.steps) {
    for (const effect of step.effects ?? []) {
      if (effect.kind === "emphasis" || decided.has(effect.element)) continue;
      decided.add(effect.element);
      hidden.set(effect.element, effect.kind === "enter");
    }
  }
  for (const step of slide.steps.slice(0, steps)) {
    for (const effect of step.effects ?? []) if (effect.kind !== "emphasis") hidden.set(effect.element, effect.kind === "exit");
  }
  return [...hidden].filter(([, value]) => value).map(([name]) => name);
}

/**
 * Parse `#/<slide>/<step>` (slide: 1-based index or slide name; step: the position, stops completed).
 * Unknown or missing parts give slide 1, position 0; `stepCounts` holds every slide's last position.
 */
export function parseHash(hash: string, slideNames: readonly string[], stepCounts: readonly number[]): DeckPosition {
  const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  let slide = 0;
  if (parts[0] !== undefined) {
    let name = parts[0];
    try {
      name = decodeURIComponent(parts[0]);
    } catch {
      // keep the raw text
    }
    const byName = slideNames.indexOf(name);
    if (byName >= 0) slide = byName;
    else if (/^\d+$/.test(parts[0])) slide = Math.min(slideNames.length, Math.max(1, Number(parts[0]))) - 1;
  }
  let step = parts[1] !== undefined && /^\d+$/.test(parts[1]) ? Number(parts[1]) : 0;
  step = Math.min(step, stepCounts[slide] ?? 0);
  return { slide, step };
}

/** `#/<slide index 1-based>/<step>`. */
export function formatHash(position: DeckPosition): string {
  return `#/${position.slide + 1}/${position.step}`;
}

/**
 * The position after `next` (one stop, or the next slide at position 0); null at the end, or with
 * `loop` the first slide. `stepCounts` holds the last position `N` of every slide (`lastStops`).
 */
export function nextPosition(position: DeckPosition, stepCounts: readonly number[], loop = false): DeckPosition | null {
  if (position.step < stepCounts[position.slide]) return { slide: position.slide, step: position.step + 1 };
  if (position.slide < stepCounts.length - 1) return { slide: position.slide + 1, step: 0 };
  if (loop && stepCounts.length) return { slide: 0, step: 0 };
  return null;
}

/**
 * The position after `previous` (one stop back, or the previous slide at its last position);
 * null at the start, or with `loop` the last slide at its last position.
 */
export function previousPosition(position: DeckPosition, stepCounts: readonly number[], loop = false): DeckPosition | null {
  if (position.step > 0) return { slide: position.slide, step: position.step - 1 };
  if (position.slide > 0) return { slide: position.slide - 1, step: stepCounts[position.slide - 1] };
  if (loop && stepCounts.length) return { slide: stepCounts.length - 1, step: stepCounts[stepCounts.length - 1] };
  return null;
}

/** Every node of a tree, depth first, parents before children. */
export function walkNodes(root: Node, visit: (node: Node, parent: Node | null) => void, parent: Node | null = null): void {
  visit(root, parent);
  for (const child of root.children) walkNodes(child, visit, root);
}

/** Element name -> node of one slide. */
export function slideNodes(slide: Slide): Map<string, Node> {
  const out = new Map<string, Node>();
  walkNodes(slide.root, (node) => out.set(node.name, node));
  return out;
}

/** A step key: a param name, or `[element, prop]`. */
export function splitKey(key: string): [string, string] | null {
  const dot = key.indexOf(".");
  return dot < 0 ? null : [key.slice(0, dot), key.slice(dot + 1)];
}

/**
 * The full state of a slide after `step` steps: every key the slide uses (params of
 * `slide.params` or any step, element props of any step) mapped to its value. `state(0)` takes
 * the slide's `params`, else the param's document value, and the node's prop value.
 */
export function stateAt(doc: StagekitDocument, slideIndex: number, step: number): Map<string, unknown> {
  const slide = doc.slides[slideIndex];
  const nodes = slideNodes(slide);
  const state = new Map<string, unknown>();
  for (const s of slide.steps) {
    for (const key of Object.keys(s.set)) {
      if (state.has(key)) continue;
      const split = splitKey(key);
      if (!split) state.set(key, doc.params[key]?.value);
      else state.set(key, (nodes.get(split[0])?.props as Record<string, unknown> | undefined)?.[split[1]]);
    }
  }
  for (const [name, value] of Object.entries(slide.params)) state.set(name, value);
  for (const s of slide.steps.slice(0, step)) for (const [key, value] of Object.entries(s.set)) state.set(key, value);
  return state;
}

/** The state at position `p` of a slide: `state(last(p))` (`stateAt` takes a number of steps). */
export function positionState(doc: StagekitDocument, slideIndex: number, p: number): Map<string, unknown> {
  return stateAt(doc, slideIndex, stopSteps(doc.slides[slideIndex], p));
}

/** The value of every key of a slide's state after `step` steps, split into params and element props (only props set by steps 1..step). */
export function slideState(doc: StagekitDocument, slideIndex: number, step: number): { params: Record<string, ParamValue>; props: Record<string, unknown> } {
  const slide = doc.slides[slideIndex];
  const params: Record<string, ParamValue> = {};
  const props: Record<string, unknown> = {};
  for (const s of slide.steps) {
    for (const key of Object.keys(s.set)) if (!key.includes(".")) params[key] = doc.params[key].value;
  }
  Object.assign(params, slide.params as Record<string, ParamValue>);
  for (const s of slide.steps.slice(0, step)) {
    for (const [key, value] of Object.entries(s.set)) {
      if (key.includes(".")) props[key] = value;
      else params[key] = value as ParamValue;
    }
  }
  return { params, props };
}

/**
 * The param values a talk presented from the start has when it reaches a slide (contract section
 * 5, "Opening at a position"): every param's document value, then, for each earlier slide in order,
 * that slide's `params` and the values its steps set (the last one of each param wins). A page that
 * opens at a position of `slideIndex` sets these before the slide's own state.
 */
export function carriedParams(doc: StagekitDocument, slideIndex: number): Record<string, ParamValue> {
  const values: Record<string, ParamValue> = {};
  for (const [name, spec] of Object.entries(doc.params)) values[name] = spec.value as ParamValue;
  for (const slide of doc.slides.slice(0, Math.max(0, slideIndex))) {
    Object.assign(values, slide.params as Record<string, ParamValue>);
    for (const step of slide.steps) {
      for (const [key, value] of Object.entries(step.set)) if (!splitKey(key)) values[key] = value as ParamValue;
    }
  }
  return values;
}

/** Element prop overrides of one element in a slide's state after `step` steps (props any step sets). */
export function elementState(doc: StagekitDocument, slideIndex: number, step: number, element: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of stateAt(doc, slideIndex, step)) {
    const split = splitKey(key);
    if (split && split[0] === element) out[split[1]] = value;
  }
  return out;
}
