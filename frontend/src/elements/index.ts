// Elements (WP3): text, svg, image, video, code, equation, table, layouts, controls, connector,
// custom. Each registers its component with the registry; the viewer (WP4) and plot (WP5)
// register theirs from their own packages.

import { registerElement } from "@/core/registry";
import { CodeElement } from "./code";
import { ConnectorElement } from "./connector";
import { ControlsElement } from "./controls";
import { CustomElement } from "./custom";
import { EquationElement } from "./equation";
import { ColumnElement, GridElement, RowElement, StackElement } from "./layout";
import { ImageElement, VideoElement } from "./media";
import { ShapeElement } from "./shape";
import { SvgElement } from "./svg";
import { TableElement } from "./table";
import { TextElement } from "./text";

registerElement({ type: "text", component: TextElement });
registerElement({ type: "svg", component: SvgElement });
registerElement({ type: "image", component: ImageElement });
registerElement({ type: "video", component: VideoElement });
registerElement({ type: "code", component: CodeElement });
registerElement({ type: "equation", component: EquationElement });
registerElement({ type: "table", component: TableElement });
registerElement({ type: "row", component: RowElement });
registerElement({ type: "column", component: ColumnElement });
registerElement({ type: "grid", component: GridElement });
registerElement({ type: "stack", component: StackElement });
registerElement({ type: "controls", component: ControlsElement });
registerElement({ type: "connector", component: ConnectorElement });
registerElement({ type: "custom", component: CustomElement });
registerElement({ type: "shape", component: ShapeElement });

export { equationTerms, termsToKatex } from "./terms";
export { prepareSvg } from "./svgids";
