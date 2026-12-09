// The `plot` element component. Vue renders one empty box; the PlotView draws the SVG into it
// imperatively and listens to the params it reads, so a param tick never re-renders this component.

import { defineComponent, h, onBeforeUnmount, onMounted, shallowRef, watch, type PropType } from "vue";
import type { Cursor, PlotNode } from "@/contract/types";
import type { ElementContext } from "@/core/registry";
import { PlotView, readSettings } from "./view";
import "./plot.css";

export default defineComponent({
  name: "SkPlot",
  props: {
    node: { type: Object as PropType<PlotNode>, required: true },
    props: { type: Object as PropType<Record<string, unknown>>, required: true },
    ctx: { type: Object as PropType<ElementContext>, required: true },
  },
  setup(props, { expose }) {
    const root = shallowRef<HTMLDivElement | null>(null);
    const ctx = props.ctx;
    let view: PlotView | null = null;
    const series = () => (Array.isArray(props.props.series) ? (props.props.series as unknown[]) : []);
    const cursor = () => (props.props.cursor ?? null) as Cursor | null;

    const redraw = () => view?.redraw();
    // a plot starts inactive: a neighbour slide mounted in advance draws nothing until entered
    let entered = false;
    ctx.onSlideEnter(() => {
      entered = true;
      view?.setActive(true);
    });
    ctx.onSlideLeave(() => {
      entered = false;
      view?.setActive(false);
    });
    ctx.provideAnchors((part, point) => view?.anchor(part, point) ?? null);
    ctx.provideBox(() => view?.box() ?? null);
    ctx.provideRedraw?.(redraw);
    expose({ redraw, view: () => view });

    onMounted(() => {
      view = new PlotView(root.value!, ctx, series(), cursor(), readSettings(props.props));
      view.start();
      if (entered) view.setActive(true);
    });
    watch(
      () => readSettings(props.props),
      (settings) => view?.setSettings(settings),
    );
    watch(series, (items) => view?.setItems(items));
    watch(cursor, (value) => view?.setCursor(value));
    onBeforeUnmount(() => {
      view?.destroy();
      view = null;
    });

    return () => h("div", { ref: root, class: "sk-plot" });
  },
});
