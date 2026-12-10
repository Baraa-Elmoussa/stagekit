// The element registry and the per-element context (docs/contract.md section 13).
//
// WP3, WP4 and WP5 register one Vue component per element type. The deck engine (WP3) creates an
// ElementInstance for every element of a mounted slide, renders the registered component with
// {node, props, ctx}, drives step patches through `applyPatch`, slide lifecycle through
// `enter`/`leave`, and asks for anchors, boxes and morph state.

import { computed, markRaw, shallowReactive, type Component, type ComputedRef, type VNode } from "vue";
import type { Box, Dynamic, Ease, ElementType, Node, NodeTypeMap, Vec3 } from "@/contract/types";
import { ELEMENT_TYPES } from "@/contract/spec";
import type { BufferCache } from "./buffers";
import { resolve, type ResolveContext } from "./resolve";
import type { ParamStore } from "./store";

// ----------------------------------------------------------------------------------------------
// types
// ----------------------------------------------------------------------------------------------

/** A prop as the component receives it: literal props keep their type, dynamic ones are resolved (unknown). */
export type ResolvedValue<V> = [Extract<V, Dynamic>] extends [never] ? V : unknown;
export type ResolvedProps<T extends ElementType> = {
  [K in keyof NodeTypeMap[T]["props"]]: ResolvedValue<NodeTypeMap[T]["props"][K]>;
};

/** A change of one prop by a step (or by arriving on a slide: direction "set", duration 0). */
export interface PropPatch {
  prop: string;
  from: unknown;
  to: unknown;
  /** Seconds. */
  duration: number;
  ease: Ease;
  direction: "forward" | "backward" | "set";
}

/** Return true when the component animates the change itself (the engine then only stores `to`). */
export type PatchHandler = (patch: PropPatch) => boolean | void;

/** A point in logical canvas px. */
export interface AnchorPoint {
  x: number;
  y: number;
}
export type AnchorSide = "auto" | "left" | "right" | "top" | "bottom";
export type AnchorProvider = (part: string | null, point: Vec3 | null, side: AnchorSide) => AnchorPoint | null;

/** Element state carried across a morph transition (viewer: camera and poses). */
export interface MorphHooks {
  snapshot(): unknown;
  morphFrom(snapshot: unknown, duration: number, ease: Ease): void;
}

export type ReportLevel = "error" | "warn";

/** What a component gets besides its props. */
export interface ElementContext {
  readonly name: string;
  readonly type: ElementType;
  /** 0-based slide index. */
  readonly slide: number;
  readonly params: ParamStore;
  readonly buffers: BufferCache;
  /** Resolve any value now with the current params. */
  resolve(value: unknown): unknown;
  onPatch(handler: PatchHandler): void;
  onSlideEnter(callback: () => void): void;
  onSlideLeave(callback: () => void): void;
  provideAnchors(provider: AnchorProvider): void;
  provideBox(provider: () => Box | null): void;
  provideMorph(hooks: MorphHooks): void;
  /** Add an entry to the shot-mode report (and the console). */
  report(level: ReportLevel, message: string): void;
  /** Render a child node (containers): the engine's node view. */
  renderChild(child: Node, index: number): VNode;

  // -- optional members (docs/contract.md section 13), so fakes of this interface stay valid ------

  /**
   * Draw the element now, synchronously (a WebGL render, an SVG update). Shot mode calls it once
   * before the report and 20 times to measure `frame_ms`; elements without it have nothing to
   * measure.
   */
  provideRedraw?(redraw: () => void): void;
  /** Shot mode waits for this promise (an image decoding, a video seeking, a module loading) before it reports. */
  waitFor?(promise: Promise<unknown>): void;
  /** Tell the engine that anchors moved without a prop or param change (viewer orbit): connectors re-measure. */
  anchorsMoved?(): void;
  /**
   * The box of a part (or a 3D point) in logical canvas px, for a highlight around it, when it is
   * not the box of its anchors on the four sides (a viewer: a label's text box, an object's
   * projected bounding box); null: the highlight uses the anchors.
   */
  providePartBox?(provider: (part: string | null, point: Vec3 | null) => Box | null): void;
}

/** The props of every element component. */
export interface ElementComponentProps<T extends ElementType = ElementType> {
  node: NodeTypeMap[T];
  props: ResolvedProps<T>;
  ctx: ElementContext;
}

export interface ElementDefinition<T extends ElementType = ElementType> {
  type: T;
  /** A Vue component taking ElementComponentProps<T>. */
  component: Component;
  /** Props passed unresolved (the component resolves them itself, e.g. viewer "objects"). */
  raw?: readonly string[];
}

// ----------------------------------------------------------------------------------------------
// registry
// ----------------------------------------------------------------------------------------------

const registry = new Map<ElementType, ElementDefinition>();

/** Register the component of an element type. Throws for unknown types and double registration. */
export function registerElement<T extends ElementType>(definition: ElementDefinition<T>, options: { replace?: boolean } = {}): void {
  if (!ELEMENT_TYPES.includes(definition.type)) {
    throw new Error(`unknown element type ${JSON.stringify(definition.type)}; valid types: ${ELEMENT_TYPES.join(", ")}`);
  }
  if (registry.has(definition.type) && !options.replace) {
    throw new Error(`element type ${definition.type} is already registered; pass {replace: true} to override`);
  }
  registry.set(definition.type, { ...definition, component: markRaw(definition.component) } as ElementDefinition);
}

export function getElement<T extends ElementType>(type: T): ElementDefinition<T> | undefined {
  return registry.get(type) as ElementDefinition<T> | undefined;
}

export function registeredTypes(): ElementType[] {
  return [...registry.keys()];
}

/** Tests only. */
export function clearRegistry(): void {
  registry.clear();
}

// ----------------------------------------------------------------------------------------------
// instances
// ----------------------------------------------------------------------------------------------

/** Node props with overrides applied, every prop resolved except the `raw` ones. */
export function resolveProps(
  props: Record<string, unknown>,
  overrides: Record<string, unknown>,
  ctx: ResolveContext,
  raw: readonly string[] = [],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(props)) {
    const value = key in overrides ? overrides[key] : props[key];
    out[key] = raw.includes(key) ? value : resolve(value, ctx);
  }
  return out;
}

export interface ElementInstanceOptions {
  slide: number;
  params: ParamStore;
  buffers: BufferCache;
  report?: (level: ReportLevel, message: string, element: string) => void;
  renderChild?: (child: Node, index: number) => VNode;
  /** Called by `anchorsMoved()` (WP3 addition). */
  anchorsMoved?: () => void;
}

/**
 * One element mounted on one slide: the engine's handle and the component's context.
 * `overrides` hold step state and tween frames; `props` is the reactive resolved view.
 */
export class ElementInstance implements ElementContext {
  readonly name: string;
  readonly type: ElementType;
  readonly slide: number;
  readonly params: ParamStore;
  readonly buffers: BufferCache;
  readonly node: Node;
  /** Prop -> value set by steps and tweens (reactive). */
  readonly overrides: Record<string, unknown> = shallowReactive<Record<string, unknown>>({});
  /** The resolved props the component receives. */
  readonly props: ComputedRef<Record<string, unknown>>;

  private readonly patchHandlers: PatchHandler[] = [];
  private readonly enterCallbacks: (() => void)[] = [];
  private readonly leaveCallbacks: (() => void)[] = [];
  private anchors: AnchorProvider | null = null;
  private boxProvider: (() => Box | null) | null = null;
  private partBoxProvider: ((part: string | null, point: Vec3 | null) => Box | null) | null = null;
  private morphHooks: MorphHooks | null = null;
  private redrawFn: (() => void) | null = null;
  private readonly waits: Promise<unknown>[] = [];
  private readonly options: ElementInstanceOptions;

  constructor(node: Node, options: ElementInstanceOptions) {
    this.node = markRaw(node);
    this.name = node.name;
    this.type = node.type;
    this.slide = options.slide;
    this.params = options.params;
    this.buffers = options.buffers;
    this.options = options;
    const raw = getElement(node.type)?.raw ?? [];
    const resolveContext = this.resolveContext();
    this.props = computed(() => resolveProps(node.props as Record<string, unknown>, this.overrides, resolveContext, raw));
  }

  private resolveContext(): ResolveContext {
    return { params: this.params, buffers: this.buffers, warn: (message) => this.report("warn", message) };
  }

  // -- ElementContext -----------------------------------------------------------------------------

  resolve(value: unknown): unknown {
    return resolve(value, this.resolveContext());
  }
  onPatch(handler: PatchHandler): void {
    this.patchHandlers.push(handler);
  }
  onSlideEnter(callback: () => void): void {
    this.enterCallbacks.push(callback);
  }
  onSlideLeave(callback: () => void): void {
    this.leaveCallbacks.push(callback);
  }
  provideAnchors(provider: AnchorProvider): void {
    this.anchors = provider;
  }
  provideBox(provider: () => Box | null): void {
    this.boxProvider = provider;
  }
  providePartBox(provider: (part: string | null, point: Vec3 | null) => Box | null): void {
    this.partBoxProvider = provider;
  }
  provideMorph(hooks: MorphHooks): void {
    this.morphHooks = hooks;
  }
  report(level: ReportLevel, message: string): void {
    if (this.options.report) this.options.report(level, message, this.name);
    else console[level === "error" ? "error" : "warn"](`[stagekit] ${this.name}: ${message}`);
  }
  renderChild(child: Node, index: number): VNode {
    if (!this.options.renderChild) throw new Error("this engine does not render children through the context");
    return this.options.renderChild(child, index);
  }
  provideRedraw(redraw: () => void): void {
    this.redrawFn = redraw;
  }
  waitFor(promise: Promise<unknown>): void {
    this.waits.push(promise);
  }
  anchorsMoved(): void {
    this.options.anchorsMoved?.();
  }

  // -- engine side --------------------------------------------------------------------------------

  /**
   * Offer a patch to the component. Returns true when a handler took it (the engine then sets
   * `overrides[prop] = to` at once and does not tween); false when the engine must tween it.
   */
  applyPatch(patch: PropPatch): boolean {
    for (const handler of this.patchHandlers) {
      if (handler(patch) === true) {
        this.overrides[patch.prop] = patch.to;
        return true;
      }
    }
    return false;
  }

  /** Set a prop override directly (tween frames, arrival state). */
  setOverride(prop: string, value: unknown): void {
    this.overrides[prop] = value;
  }

  clearOverrides(): void {
    for (const key of Object.keys(this.overrides)) delete this.overrides[key];
  }

  enter(): void {
    this.enterCallbacks.forEach((cb) => cb());
  }

  leave(): void {
    this.leaveCallbacks.forEach((cb) => cb());
  }

  /** The element's anchor point, or null when it has no provider or the part is unknown (engine falls back to its box). */
  anchor(part: string | null, point: Vec3 | null, side: AnchorSide): AnchorPoint | null {
    return this.anchors ? this.anchors(part, point, side) : null;
  }

  /** The provided box of a part or point (a highlight frames it), or null. */
  partBox(part: string | null, point: Vec3 | null): Box | null {
    return this.partBoxProvider ? this.partBoxProvider(part, point) : null;
  }

  /** The provided box, or null (the engine then measures the element's wrapper). */
  box(): Box | null {
    return this.boxProvider ? this.boxProvider() : null;
  }

  get morph(): MorphHooks | null {
    return this.morphHooks;
  }

  /** The provided redraw, or null (WP3 addition). */
  get redraw(): (() => void) | null {
    return this.redrawFn;
  }

  /** Settles when every promise given to `waitFor` so far has settled (WP3 addition). */
  async settled(): Promise<void> {
    let seen = 0;
    while (seen < this.waits.length) {
      const batch = this.waits.slice(seen);
      seen = this.waits.length;
      await Promise.allSettled(batch);
    }
  }
}
