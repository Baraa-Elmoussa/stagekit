// row, column, grid, stack: children laid out with gap and weights; children with `at` are taken
// out of the layout by the node view (absolute in canvas coordinates).

import { cloneVNode, defineComponent, h } from "vue";
import type { Node } from "@/contract/types";
import { isCanvasNode } from "@/contract/spec";
import type { ElementContext } from "@/core/registry";
import { elementProps } from "./common";

const ALIGN: Record<string, string> = { start: "flex-start", center: "center", end: "flex-end", stretch: "stretch" };
const GRID_ALIGN: Record<string, string> = { start: "start", center: "center", end: "end", stretch: "stretch" };

function gapOf(gap: unknown): string {
  return typeof gap === "number" ? `${gap}px` : "var(--sk-gap)";
}

function weightOf(weights: unknown, i: number): number {
  const w = Array.isArray(weights) ? weights[i] : undefined;
  return typeof w === "number" && w >= 0 ? w : 1;
}

function children(ctx: ElementContext, nodes: readonly Node[], style: (i: number) => Record<string, string> | null) {
  return nodes.map((child, i) => {
    const vnode = ctx.renderChild(child, i);
    const extra = style(i);
    return extra ? cloneVNode(vnode, { style: extra }) : vnode;
  });
}

function flexLayout(direction: "row" | "column") {
  return defineComponent({
    name: direction === "row" ? "SkRow" : "SkColumn",
    props: elementProps<"row">(),
    setup(props) {
      return () => {
        const p = props.props;
        return h(
          "div",
          { class: ["sk-layout", `sk-${direction}`], style: { flexDirection: direction, gap: gapOf(p.gap), alignItems: ALIGN[p.align] ?? "stretch" } },
          children(props.ctx, props.node.children, (i) => ({ flex: `${weightOf(p.weights, i)} 1 0px` })),
        );
      };
    },
  });
}

export const RowElement = flexLayout("row");
export const ColumnElement = flexLayout("column");

export const GridElement = defineComponent({
  name: "SkGrid",
  props: elementProps<"grid">(),
  setup(props) {
    return () => {
      const p = props.props;
      const columns = Math.max(1, p.columns);
      const inFlow = props.node.children.filter((child) => child.type !== "connector" && !isCanvasNode(child) && !(child.props as { at: unknown }).at).length;
      const rows = Math.max(1, Math.ceil(inFlow / columns));
      const template = Array.from({ length: columns }, (_, i) => `minmax(0, ${weightOf(p.weights, i)}fr)`).join(" ");
      const align = GRID_ALIGN[p.align] ?? "stretch";
      return h(
        "div",
        {
          class: ["sk-layout", "sk-grid"],
          style: { gridTemplateColumns: template, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`, gap: gapOf(p.gap), alignItems: align, justifyItems: align },
        },
        children(props.ctx, props.node.children, () => null),
      );
    };
  },
});

export const StackElement = defineComponent({
  name: "SkStack",
  props: elementProps<"stack">(),
  setup(props) {
    return () => h("div", { class: ["sk-layout", "sk-stack"] }, children(props.ctx, props.node.children, () => ({ gridArea: "1 / 1" })));
  },
});
