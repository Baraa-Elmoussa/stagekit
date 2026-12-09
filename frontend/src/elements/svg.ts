// svg: markup with prefixed ids; show / hide / dim by original id, cross-faded over the step.

import { defineComponent, h, onMounted, ref, watch } from "vue";
import type { Box } from "@/contract/types";
import { sidePoint } from "@/core/geometry";
import type { AnchorSide } from "@/core/registry";
import { useSlide } from "@/core/slide";
import { elementProps, fadeCss, NO_FADE, partPoint, useFadePatches, type Fade } from "./common";
import { fitSvg, prepareSvg } from "./svgids";

interface Original {
  display: string;
  opacity: string;
  hiddenByMarkup: boolean;
}

export const SvgElement = defineComponent({
  name: "SkSvg",
  props: elementProps<"svg">(),
  setup(props) {
    const ctx = props.ctx;
    const slide = useSlide();
    const host = ref<HTMLElement | null>(null);
    const fade = useFadePatches(ctx, ["show", "hide", "dim"]);
    let byId = new Map<string, SVGElement>();
    const originals = new Map<SVGElement, Original>();
    let loaded: unknown = null;

    function original(element: SVGElement): Original {
      let saved = originals.get(element);
      if (!saved) {
        const hiddenByMarkup = element.style.display === "none" || element.getAttribute("display") === "none";
        saved = { display: element.style.display, opacity: element.style.opacity, hiddenByMarkup };
        originals.set(element, saved);
      }
      return saved;
    }

    function apply(how: Fade): void {
      const p = props.props;
      const show = new Set(p.show);
      const hide = new Set(p.hide);
      const dim = new Set(p.dim);
      const ids = new Set([...show, ...hide, ...dim, ...[...originals.keys()].map((e) => e.dataset.skId ?? "")]);
      const transition = fadeCss(how);
      for (const id of ids) {
        const element = byId.get(id);
        if (!element) {
          if (id && (show.has(id) || hide.has(id) || dim.has(id))) ctx.report("warn", `no element with id "${id}" in the svg`);
          continue;
        }
        const saved = original(element);
        const hidden = hide.has(id);
        const dimmed = dim.has(id) && !hidden;
        const revealed = show.has(id) && !hidden && saved.hiddenByMarkup;
        const opacity = hidden ? "0" : dimmed ? "var(--sk-dim-opacity)" : saved.opacity || "1";
        const appearing = revealed && getComputedStyle(element).display === "none";
        if (appearing) {
          element.style.opacity = "0";
          element.style.display = "inline";
          // start the fade from 0: the style must be computed before the target is set
          void getComputedStyle(element).opacity;
        } else if (!revealed && saved.hiddenByMarkup) {
          element.style.display = saved.display;
        }
        element.style.transition = transition;
        element.style.opacity = opacity;
      }
    }

    function load(): void {
      const markup = props.props.svg;
      if (!host.value || markup === loaded) return;
      loaded = markup;
      byId = new Map();
      originals.clear();
      if (typeof markup !== "string") {
        host.value.replaceChildren();
        return;
      }
      const prepared = prepareSvg(markup, `sk-${props.node.name}-`);
      if (!prepared.root) {
        ctx.report("error", prepared.error ?? "invalid SVG");
        host.value.replaceChildren();
        return;
      }
      if (prepared.removed.length) {
        const what = [...new Set(prepared.removed)];
        ctx.report("warn", `removed from the svg (it could run code or load from the network): ${what.slice(0, 6).join(", ")}${what.length > 6 ? ", ..." : ""}`);
      }
      const root = document.importNode(prepared.root, true) as SVGSVGElement;
      fitSvg(root, props.props.fit);
      for (const [id, next] of prepared.ids) {
        const element = root.id === next ? root : root.querySelector<SVGElement>(`[id="${CSS.escape(next)}"]`);
        if (element) {
          element.dataset.skId = id;
          byId.set(id, element);
        }
      }
      host.value.replaceChildren(root);
      apply(NO_FADE);
    }

    const drawingPoint = (root: Element | null | undefined, side: AnchorSide) => {
      if (!(root instanceof SVGSVGElement)) return null;
      const matrix = root.getScreenCTM();
      const view = root.viewBox.baseVal;
      if (!matrix || !view || !(view.width > 0) || !(view.height > 0)) return null;
      const a = new DOMPoint(view.x, view.y).matrixTransform(matrix);
      const b = new DOMPoint(view.x + view.width, view.y + view.height).matrixTransform(matrix);
      const box = slide.box({ getBoundingClientRect: () => new DOMRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y)) });
      const cell = slide.box(root);
      // "cover" crops the drawing: keep the visible part
      const x = Math.max(box[0], cell[0]);
      const y = Math.max(box[1], cell[1]);
      const visible: Box = [x, y, Math.min(box[0] + box[2], cell[0] + cell[2]) - x, Math.min(box[1] + box[3], cell[1] + cell[3]) - y];
      return visible[2] > 0 && visible[3] > 0 ? sidePoint(visible, side) : null;
    };

    ctx.provideAnchors((part, point, side) => {
      if (part !== null) return partPoint(slide, byId.get(part), side);
      // the whole figure: the drawing (its viewBox as fitted), not the layout cell
      return point === null ? drawingPoint(host.value?.firstElementChild, side) : null;
    });

    onMounted(load);
    watch(() => props.props.svg, load);
    watch(
      [() => props.props.show, () => props.props.hide, () => props.props.dim],
      () => {
        apply(fade.value);
        fade.value = NO_FADE;
      },
      { flush: "post" },
    );

    return () => h("div", { class: "sk-svg", ref: host });
  },
});
