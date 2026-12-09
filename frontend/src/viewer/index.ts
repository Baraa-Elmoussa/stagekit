// The 3D viewer (WP4): registers the `viewer` element (objects passed raw, so buffers keep their
// identity) and the "screw" interpolator of rigid poses.

import { registerElement } from "@/core/registry";
import { registerInterpolator } from "@/core/resolve";
import { ViewerElement } from "./component";
import { screwArrayInterpolator } from "./screw";

registerInterpolator("screw", screwArrayInterpolator);
registerElement({ type: "viewer", component: ViewerElement, raw: ["objects"] }, { replace: true });

export { ViewerElement };
export { screwInterpolate, screwInterpolateMany, screwArrayInterpolator } from "./screw";
