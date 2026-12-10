// Presenter tools: the keys and the blank screen (docs/contract.md section 10, "Presenter tools").
//
// One small reducer decides what a key does to the tools, so the deck window and the presenter view
// read keys the same way: `l` laser, `p` pen, `e` removes the last stroke, `c` clears the slide's
// strokes, `b` / `w` black / white screen, Escape leaves the blank screen and the tool. Any other
// key (the navigation keys above all) is not a tool key and goes on to navigation.

import { h, type VNode } from "vue";

/** The deck window's blank screen: black, white or none. */
export type BlankMode = "black" | "white" | null;

/** The pointing tool: laser pointer, pen or none (one at a time). */
export type Tool = "laser" | "pen" | null;

export interface ToolState {
  tool: Tool;
  blank: BlankMode;
}

export interface ToolKeyResult {
  /** The tools after the key. */
  state: ToolState;
  /** A stroke operation on the current slide: `e` removes the last stroke, `c` clears them. */
  op: "undo" | "clear" | null;
}

/**
 * What a key does to the presenter tools; null when it is not a tool key (it goes on to navigation,
 * or to the overview for an Escape with no tool and no blank screen).
 */
export function toolKey(key: string, state: ToolState): ToolKeyResult | null {
  const next = (change: Partial<ToolState>, op: ToolKeyResult["op"] = null): ToolKeyResult => ({ state: { ...state, ...change }, op });
  switch (key) {
    case "l":
      return next({ tool: state.tool === "laser" ? null : "laser" });
    case "p":
      return next({ tool: state.tool === "pen" ? null : "pen" });
    case "e":
      return next({}, "undo");
    case "c":
      return next({}, "clear");
    case "b":
      return next({ blank: state.blank === "black" ? null : "black" });
    case "w":
      return next({ blank: state.blank === "white" ? null : "white" });
    case "Escape":
      return state.tool || state.blank ? next({ tool: null, blank: null }) : null;
  }
  return null;
}

/** A valid blank mode from a message (anything else is none). */
export function blankMode(value: unknown): BlankMode {
  return value === "black" || value === "white" ? value : null;
}

/** The blank screen: the whole window in literal black or white, above everything. */
export function renderBlank(mode: BlankMode): VNode | null {
  return mode ? h("div", { class: ["sk-blank", `sk-blank-${mode}`], "data-sk-blank": mode, "aria-hidden": "true" }) : null;
}
