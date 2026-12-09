// Plots (WP5): the `plot` element. `series` and `cursor` are received unresolved: the plot resolves
// them itself and subscribes to the params they read, so param ticks never re-render the component.
import { registerElement } from "@/core/registry";
import PlotElement from "./PlotElement";

registerElement({ type: "plot", component: PlotElement, raw: ["series", "cursor"] });

export { PlotElement };
