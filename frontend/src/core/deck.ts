// Deck positions, the URL hash and slide state (docs/contract.md sections 5 and 10).

import type { Node, Slide, StagekitDocument } from "@/contract/types";
import type { ParamValue } from "./store";

export interface DeckPosition {
  /** 0-based slide index. */
  slide: number;
  /** Steps applied, 0..K. */
  step: number;
}

/** Parse `#/<slide>/<step>` (slide: 1-based index or slide name). Unknown or missing parts give slide 1, step 0. */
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

/** The position after `next` (one step, or the next slide at step 0); null at the end. */
export function nextPosition(position: DeckPosition, stepCounts: readonly number[]): DeckPosition | null {
  if (position.step < stepCounts[position.slide]) return { slide: position.slide, step: position.step + 1 };
  if (position.slide < stepCounts.length - 1) return { slide: position.slide + 1, step: 0 };
  return null;
}

/** The position after `previous` (one step back, or the previous slide at its last step); null at the start. */
export function previousPosition(position: DeckPosition, stepCounts: readonly number[]): DeckPosition | null {
  if (position.step > 0) return { slide: position.slide, step: position.step - 1 };
  if (position.slide > 0) return { slide: position.slide - 1, step: stepCounts[position.slide - 1] };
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

/** Element prop overrides of one element in a slide's state after `step` steps (props any step sets). */
export function elementState(doc: StagekitDocument, slideIndex: number, step: number, element: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of stateAt(doc, slideIndex, step)) {
    const split = splitKey(key);
    if (split && split[0] === element) out[split[1]] = value;
  }
  return out;
}
