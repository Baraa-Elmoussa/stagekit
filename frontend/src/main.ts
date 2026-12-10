// Entry of the runtime bundle (index.js, an IIFE defining window.stagekit).
// Element packages register their components on import: elements (WP3), viewer (WP4), plot (WP5).

import "./style.css";
import "katex/dist/katex.min.css";
import "./elements";
import "./viewer";
import "./plot";
import { autoBoot } from "./core/boot";

export { boot, readEmbeddedDocument } from "./core/boot";
export { registerElement, getElement, registeredTypes } from "./core/registry";
export { registerInterpolator } from "./core/resolve";
export { DOCUMENT_VERSION } from "./contract/spec";
export const version = "0.2.0";

if (typeof window !== "undefined" && !(window as { __stagekit_manual?: boolean }).__stagekit_manual) autoBoot();
