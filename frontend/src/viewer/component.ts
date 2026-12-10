// The `viewer` element component (contract sections 6, 7 and 13). It renders a box with a 2D canvas
// (the picture, copied from the page's one WebGL renderer) and a layer of HTML labels, and forwards
// props, params, live values and lifecycle to a ViewerController.

import { defineComponent, h, inject, onBeforeUnmount, onMounted, ref, toRaw, watch, type PropType } from "vue";
import type { ViewerNode } from "@/contract/types";
import { slideState } from "@/core/deck";
import type { ElementContext } from "@/core/registry";
import { SLIDE_KEY } from "@/core/slide";
import { ViewerController, type ViewerSettings } from "./controller";

function settingsOf(props: Record<string, unknown>): ViewerSettings {
  return {
    objects: toRaw(props.objects) ?? [],
    camera: props.camera as ViewerSettings["camera"],
    projection: props.projection === "perspective" ? "perspective" : "orthographic",
    orbit: props.orbit === true,
    hidden_edges: props.hidden_edges === true,
    background: (props.background as string | null) ?? null,
    styles: (props.styles as ViewerSettings["styles"]) ?? {},
  };
}

function isShot(): boolean {
  return typeof location !== "undefined" && new URLSearchParams(location.search).get("shot") === "1";
}

export const ViewerElement = defineComponent({
  name: "SkViewer",
  props: {
    node: { type: Object as PropType<ViewerNode>, required: true },
    props: { type: Object as PropType<Record<string, unknown>>, required: true },
    ctx: { type: Object as PropType<ElementContext>, required: true },
  },
  setup(props, { expose }) {
    const root = ref<HTMLDivElement | null>(null);
    const canvas = ref<HTMLCanvasElement | null>(null);
    const labels = ref<HTMLDivElement | null>(null);
    const failed = ref<string | null>(null);
    const ctx = props.ctx;
    // the frame is measured on the geometry of position 0 of the slide (contract section 7)
    const slide = inject(SLIDE_KEY, null);
    const initialParams = slide ? slideState(slide.doc, slide.index, 0).params : {};
    let controller: ViewerController | null = null;
    let entered = false;
    let unsubscribe: (() => void) | null = null;
    let stopLive: (() => void) | null = null;

    // Hooks are registered during setup: the engine may call them as soon as the element mounts.
    ctx.onPatch((patch) => controller?.handlePatch(patch) ?? false);
    ctx.onSlideEnter(() => {
      entered = true;
      controller?.enter();
    });
    ctx.onSlideLeave(() => {
      entered = false;
      controller?.leave();
    });
    ctx.provideAnchors((part, point) => controller?.anchor(part, point) ?? null);
    // what a highlight frames around a label (its text box) or an object or body (its projected bounding box)
    ctx.providePartBox?.((part, point) => controller?.partBox(part, point) ?? null);
    ctx.provideBox(() => controller?.box() ?? null);
    ctx.provideMorph({
      snapshot: () => controller?.snapshot() ?? null,
      morphFrom: (snapshot, duration, ease) => controller?.morphFrom(snapshot, duration, ease),
    });
    // Shot mode draws once through this before the report and times 20 calls for frame_ms; the
    // GPU sync makes the time include the GPU work, not only its submission.
    ctx.provideRedraw?.(() => {
      controller?.redraw(true);
    });

    onMounted(() => {
      try {
        controller = new ViewerController({
          root: root.value!,
          canvas: canvas.value!,
          labelLayer: labels.value!,
          ctx,
          settings: settingsOf(props.props),
          shot: isShot(),
          initialParams,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failed.value = message;
        ctx.report("error", `3D viewer unavailable (WebGL): ${message}`);
        return;
      }
      unsubscribe = ctx.params.subscribe("*", (name) => controller?.onParam(name));
      // $live values the objects list reads (reactive in the param store); props re-read the ids.
      let last: unknown[] = [];
      stopLive = watch(
        () => {
          void props.props;
          return controller ? controller.liveIdList().map((id) => toRaw(ctx.params.getLive(id))) : [];
        },
        (values) => {
          if (values.length === last.length && values.every((v, k) => v === last[k])) return;
          last = values;
          controller?.onLive();
        },
      );
      if (entered) controller.enter();
      else controller.paintOnce();
    });

    watch(
      () => props.props,
      (next) => controller?.setSettings(settingsOf(next)),
    );

    onBeforeUnmount(() => {
      unsubscribe?.();
      stopLive?.();
      controller?.dispose();
      controller = null;
    });

    /** Draw now; returns ms (with a GPU sync). For frame-time measurements. */
    const redraw = (): number => controller?.redraw(true) ?? 0;
    expose({ redraw, controller: () => controller });

    return () =>
      h(
        "div",
        {
          ref: root,
          class: "sk-viewer",
          style: { position: "relative", width: "100%", height: "100%", overflow: "hidden", userSelect: "none" },
        },
        [
          h("canvas", { ref: canvas, class: "sk-viewer-canvas", style: { position: "absolute", left: "0", top: "0", width: "100%", height: "100%", display: "block" } }),
          h("div", { ref: labels, class: "sk-viewer-labels", style: { position: "absolute", inset: "0", pointerEvents: "none", overflow: "hidden" } }),
          failed.value
            ? h(
                "div",
                { class: "sk-viewer-error", style: { position: "absolute", inset: "0", display: "grid", placeItems: "center", color: "var(--sk-muted, #6b6b6b)", fontSize: "20px" } },
                "3D viewer unavailable: WebGL could not start",
              )
            : null,
        ],
      );
  },
});
