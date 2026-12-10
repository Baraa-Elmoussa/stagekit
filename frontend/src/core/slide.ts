// One mounted slide: its context (instances, wrappers, enter/leave), the node view that wraps every
// element in `<div class="sk-el">`, and the slide layer with its title and connector overlay.

import {
  defineComponent,
  h,
  inject,
  onBeforeUnmount,
  onMounted,
  provide,
  ref,
  shallowReactive,
  type InjectionKey,
  type PropType,
  type Ref,
  type VNode,
} from "vue";
import type { Box, Node, Slide, StagekitDocument } from "@/contract/types";
import { isCanvasNode } from "@/contract/spec";
import type { BufferCache } from "./buffers";
import { freezableStore, type FreezableStore } from "./freeze";
import Placeholder from "./Placeholder.vue";
import { ElementInstance, getElement, type ReportLevel } from "./registry";
import { isDynamic } from "./resolve";
import type { ParamStore } from "./store";

export interface SlideContext {
  readonly index: number;
  readonly slide: Slide;
  readonly doc: StagekitDocument;
  /** The slide's view of the param store (frozen while the slide is the outgoing one of a transition). */
  readonly store: FreezableStore;
  readonly buffers: BufferCache;
  readonly shot: boolean;
  /** Element name -> instance (every mounted element of the slide). */
  readonly instances: Map<string, ElementInstance>;
  /** Element name -> its `.sk-el` wrapper. */
  readonly wrappers: Map<string, HTMLElement>;
  /** The slide layer element (set once mounted). */
  readonly layer: Ref<HTMLElement | null>;
  /** The SVG overlay connectors draw into. */
  readonly overlay: Ref<SVGSVGElement | null>;
  /** Bumped whenever anchors may have moved (connectors re-measure after the next render). */
  readonly layoutTick: Ref<number>;
  /** True between enterAll() and leaveAll(). */
  readonly entered: Ref<boolean>;
  /** Names of the elements hidden by presence (effects; reactive): drawn as `visibility: hidden`. */
  readonly hidden: Set<string>;
  /** Element name -> the opacity factor of the effect playing on it (not reactive; written every frame by the effect). */
  readonly effectOpacity: Map<string, number>;
  report(level: ReportLevel, message: string, element?: string): void;
  /** Overrides an element starts with: its slide's current step state. */
  initial(name: string): Record<string, unknown>;
  /** Hide (or show) an element by presence. */
  setHidden(name: string, hidden: boolean): void;
  touch(): void;
  enterAll(): void;
  leaveAll(): void;
  /** Keep showing the current param values (the outgoing slide of a transition); `thaw` follows the store again. */
  freeze(): void;
  thaw(): void;
  /** The box of a DOM element (or range, or anything with a client rect) in logical canvas px (a layout read: never call it from a frame task). */
  box(element: { getBoundingClientRect(): DOMRect }): Box;
}

export interface SlideContextOptions {
  index: number;
  doc: StagekitDocument;
  store: ParamStore;
  buffers: BufferCache;
  shot: boolean;
  report: (level: ReportLevel, message: string, element?: string) => void;
  initial: (name: string) => Record<string, unknown>;
  /** Elements hidden by presence when the slide is mounted (default: none). */
  hidden?: Iterable<string>;
}

export function createSlideContext(options: SlideContextOptions): SlideContext {
  const instances = new Map<string, ElementInstance>();
  const layoutTick = ref(0);
  const entered = ref(false);
  const layer = ref<HTMLElement | null>(null);
  const hidden = shallowReactive(new Set<string>(options.hidden ?? []));
  const context: SlideContext = {
    index: options.index,
    slide: options.doc.slides[options.index],
    doc: options.doc,
    store: freezableStore(options.store),
    buffers: options.buffers,
    shot: options.shot,
    instances,
    wrappers: new Map(),
    layer,
    overlay: ref<SVGSVGElement | null>(null),
    layoutTick,
    entered,
    hidden,
    effectOpacity: new Map(),
    report: options.report,
    initial: options.initial,
    setHidden(name, value) {
      if (value === hidden.has(name)) return;
      if (value) hidden.add(name);
      else hidden.delete(name);
    },
    touch: () => {
      layoutTick.value++;
    },
    enterAll() {
      if (entered.value) return;
      entered.value = true;
      for (const instance of instances.values()) instance.enter();
      layoutTick.value++;
    },
    leaveAll() {
      if (!entered.value) return;
      entered.value = false;
      for (const instance of instances.values()) instance.leave();
    },
    freeze() {
      context.store.freeze();
    },
    thaw() {
      context.store.thaw();
    },
    box(element) {
      const host = layer.value;
      if (!host) return [0, 0, 0, 0];
      const base = host.getBoundingClientRect();
      const scale = base.width / options.doc.size[0] || 1;
      const rect = element.getBoundingClientRect();
      return [(rect.left - base.left) / scale, (rect.top - base.top) / scale, rect.width / scale, rect.height / scale];
    },
  };
  return context;
}

/**
 * A box `[x, y, w, h]` from a resolved `at`: a list of four finite numbers, or a typed array of four
 * (a sample of a buffer track, `{data, shape, dtype}`); null otherwise.
 */
export function boxOf(value: unknown): Box | null {
  let list: ArrayLike<unknown> | null = null;
  if (Array.isArray(value)) list = value;
  else if (value && typeof value === "object" && ArrayBuffer.isView((value as { data?: unknown }).data)) list = (value as { data: ArrayLike<number> }).data;
  if (!list || list.length !== 4) return null;
  const out = [0, 0, 0, 0] as Box;
  for (let i = 0; i < 4; i++) {
    const v = list[i];
    if (typeof v !== "number" || !Number.isFinite(v)) return null;
    out[i] = v;
  }
  return out;
}

export const SLIDE_KEY: InjectionKey<SlideContext> = Symbol("stagekit-slide");

/** The context of the slide a component is mounted on. */
export function useSlide(): SlideContext {
  const slide = inject(SLIDE_KEY);
  if (!slide) throw new Error("useSlide() outside a stagekit slide");
  return slide;
}

/** The engine's node view: one ElementInstance and one `.sk-el` wrapper per node. */
export const NodeView = defineComponent({
  name: "SkNode",
  props: {
    node: { type: Object as PropType<Node>, required: true },
    index: { type: Number, default: 0 },
  },
  setup(props) {
    const slide = useSlide();
    const node = props.node;
    const instance = new ElementInstance(node, {
      slide: slide.index,
      params: slide.store,
      buffers: slide.buffers,
      report: slide.report,
      renderChild: (child: Node, index: number): VNode => h(NodeView, { node: child, index, key: child.name }),
      anchorsMoved: slide.touch,
    });
    for (const [prop, value] of Object.entries(slide.initial(node.name))) instance.setOverride(prop, value);
    slide.instances.set(node.name, instance);
    const definition = getElement(node.type);
    const setWrapper = (element: unknown) => {
      if (element instanceof HTMLElement) slide.wrappers.set(node.name, element);
    };
    onMounted(() => {
      // nodes mounted after their slide was entered enter on their own
      if (slide.entered.value) instance.enter();
    });
    onBeforeUnmount(() => {
      if (slide.entered.value) instance.leave();
      if (slide.instances.get(node.name) === instance) slide.instances.delete(node.name);
      slide.wrappers.delete(node.name);
    });
    const canvas = isCanvasNode(node);
    const [cw, ch] = slide.doc.size;
    // an `at` bound to a dynamic value places the element (the layout counts it as placed), whatever it resolves to
    const dynamicAt = !canvas && isDynamic((node.props as { at?: unknown }).at);
    return () => {
      const resolved = instance.props.value;
      // canvas shapes take no layout space: their wrapper covers the canvas, whatever their `at`;
      // a dynamic `at` resolves to a number list or a typed array (a sample of a buffer track)
      const at = canvas ? null : boxOf(resolved.at);
      const opacity = typeof resolved.opacity === "number" ? resolved.opacity : 1;
      // the effect playing on the element multiplies its opacity (the effect writes it every frame)
      const style: Record<string, string> = { opacity: String(opacity * (slide.effectOpacity.get(node.name) ?? 1)) };
      if (resolved.visible === false || slide.hidden.has(node.name)) style.visibility = "hidden";
      // a dynamic `at` without a value yet (a live value before its answer): placed, nothing drawn
      if (dynamicAt && !at) style.visibility = "hidden";
      // connectors draw in the slide overlay and take no layout space
      if (node.type === "connector") style.display = "none";
      if (canvas) {
        style.position = "absolute";
        style.left = "0px";
        style.top = "0px";
        style.width = `${cw}px`;
        style.height = `${ch}px`;
        style.pointerEvents = "none";
      } else if (at || dynamicAt) {
        const [x, y, w, hh] = at ?? [0, 0, 0, 0];
        style.position = "absolute";
        style.left = `${x}px`;
        style.top = `${y}px`;
        style.width = `${w}px`;
        style.height = `${hh}px`;
      }
      const inner = definition ? h(definition.component, { node, props: resolved, ctx: instance }) : h(Placeholder, { node, props: resolved });
      return h(
        "div",
        { class: ["sk-el", at || dynamicAt ? "sk-at" : null], "data-sk-type": node.type, "data-sk-name": node.name, style, ref: setWrapper },
        [inner],
      );
    };
  },
});

/** The slide layer: title bar, root, connector overlay. Positioned over the whole canvas. */
export const SlideView = defineComponent({
  name: "SkSlide",
  props: {
    context: { type: Object as PropType<SlideContext>, required: true },
    visible: { type: Boolean, default: true },
    chrome: { type: String, default: "" },
  },
  setup(props) {
    const context = props.context;
    provide(SLIDE_KEY, context);
    const setLayer = (element: unknown) => {
      context.layer.value = element instanceof HTMLElement ? element : null;
    };
    const setOverlay = (element: unknown) => {
      context.overlay.value = element instanceof SVGSVGElement ? element : null;
    };
    onBeforeUnmount(() => context.leaveAll());
    const [w, hgt] = context.doc.size;
    return () => {
      const slide = context.slide;
      return h(
        "div",
        {
          // a slide that is not shown keeps its layout (morph measures neighbours) but draws nothing
          // and takes no input, whatever its content asks for (see .sk-layer-hidden in style.css)
          class: ["sk-layer", { "sk-layer-hidden": !props.visible }],
          "data-sk-slide": context.index,
          ref: setLayer,
          inert: props.visible ? undefined : "",
          style: { visibility: props.visible ? "" : "hidden", width: `${w}px`, height: `${hgt}px` },
        },
        [
          h("div", { class: "sk-slide" }, [
            slide.title ? h("div", { class: "sk-title", "data-sk-name": "__title" }, slide.title) : null,
            h("div", { class: "sk-root" }, [h(NodeView, { node: slide.root })]),
          ]),
          h("svg", { class: "sk-overlay", ref: setOverlay, viewBox: `0 0 ${w} ${hgt}`, width: w, height: hgt, "aria-hidden": "true" }),
          props.chrome ? h("div", { class: "sk-chrome" }, props.chrome) : null,
        ],
      );
    };
  },
});
