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
import type { BufferCache } from "./buffers";
import { freezableStore, type FreezableStore } from "./freeze";
import Placeholder from "./Placeholder.vue";
import { ElementInstance, getElement, type ReportLevel } from "./registry";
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
  report(level: ReportLevel, message: string, element?: string): void;
  /** Overrides an element starts with: its slide's current step state. */
  initial(name: string): Record<string, unknown>;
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
}

export function createSlideContext(options: SlideContextOptions): SlideContext {
  const instances = new Map<string, ElementInstance>();
  const layoutTick = ref(0);
  const entered = ref(false);
  const layer = ref<HTMLElement | null>(null);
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
    report: options.report,
    initial: options.initial,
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
    return () => {
      const resolved = instance.props.value;
      const at = resolved.at as Box | null;
      const opacity = typeof resolved.opacity === "number" ? resolved.opacity : 1;
      const style: Record<string, string> = { opacity: String(opacity) };
      if (resolved.visible === false) style.visibility = "hidden";
      // connectors draw in the slide overlay and take no layout space
      if (node.type === "connector") style.display = "none";
      if (at) {
        style.position = "absolute";
        style.left = `${at[0]}px`;
        style.top = `${at[1]}px`;
        style.width = `${at[2]}px`;
        style.height = `${at[3]}px`;
      }
      const inner = definition ? h(definition.component, { node, props: resolved, ctx: instance }) : h(Placeholder, { node, props: resolved });
      return h(
        "div",
        { class: ["sk-el", at ? "sk-at" : null], "data-sk-type": node.type, "data-sk-name": node.name, style, ref: setWrapper },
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
