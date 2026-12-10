// Shot mode (?shot=1, docs/contract.md section 10): wait until the slide is drawn, then write the
// report (overflow in logical px, console errors and warnings, frame_ms) and set
// window.__stagekit_ready.

import { DOCUMENT_VERSION } from "@/contract/spec";
import type { DeckPosition } from "./deck";
import type { ReportLevel } from "./registry";
import type { SlideContext } from "./slide";

export const REPORT_ELEMENT_ID = "stagekit-report";

export interface ReportEntry {
  level: ReportLevel;
  message: string;
}

export interface OverflowEntry {
  element: string;
  kind: "overflow-x" | "overflow-y" | "outside-canvas" | "zero-size";
  box: number[];
  content: number[];
}

export interface ShotReport {
  stagekit: number;
  slide: number;
  step: number;
  ready_ms: number;
  frame_ms: number | null;
  overflow: OverflowEntry[];
  errors: ReportEntry[];
}

/** The next animation frame, or 50 ms when no frames come (headless with a virtual time budget). */
export function nextFrame(): Promise<void> {
  return new Promise((done) => {
    const timer = setTimeout(done, 50);
    requestAnimationFrame(() => {
      clearTimeout(timer);
      done();
    });
  });
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

/** Elements whose content is measured from what it draws (text, boxes), not from scroll sizes. */
const CONTENT_TYPES = new Set(["text", "code", "table", "equation"]);

/**
 * The extent (client px) of what an element draws: the boxes of its descendants and the line boxes
 * of their text, clipped content included (a Code line wider than its box). KaTeX is measured by its
 * `.base` boxes, which carry TeX's height and depth: its inner glyph spans reach beyond the formula
 * by the font's ascent and descent (invisible, and positioned, so they inflate scroll sizes).
 */
export function contentRect(root: Element): DOMRect | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const add = (r: DOMRectReadOnly) => {
    if (r.width <= 0 && r.height <= 0) return;
    x0 = Math.min(x0, r.left);
    y0 = Math.min(y0, r.top);
    x1 = Math.max(x1, r.right);
    y1 = Math.max(y1, r.bottom);
  };
  // Inline text and inline elements are measured inside the line boxes of their block: the font's
  // content area reaches above and below a line with a small line-height (a heading at line-height
  // 1.15) without drawing anything there. Their horizontal extent counts as it is (a clipped line).
  const inLines = (r: DOMRectReadOnly, block: DOMRectReadOnly | null): DOMRectReadOnly => {
    if (!block) return r;
    const top = Math.max(r.top, block.top);
    const bottom = Math.min(r.bottom, block.bottom);
    return new DOMRect(r.left, top, r.width, Math.max(0, bottom - top));
  };
  const range = document.createRange();
  const visit = (node: Node, block: DOMRectReadOnly | null): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (!/[^\s\u200b]/.test(node.textContent ?? "")) return;
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) add(inLines(r, block));
      return;
    }
    if (!(node instanceof Element)) return;
    if (node.classList.contains("katex")) {
      const parts = node.querySelectorAll(".katex-html > .base, .katex-html > .tag");
      for (const part of parts.length ? parts : node.querySelectorAll(".katex-html")) for (const r of part.getClientRects()) add(r);
      return;
    }
    const rect = node.getBoundingClientRect();
    const inline = getComputedStyle(node).display === "inline";
    add(inline ? inLines(rect, block) : rect);
    for (const child of node.childNodes) visit(child, inline ? block : rect);
  };
  for (const child of root.childNodes) visit(child, root.getBoundingClientRect());
  return x1 > x0 || y1 > y0 ? new DOMRect(x0, y0, Math.max(0, x1 - x0), Math.max(0, y1 - y0)) : null;
}

/**
 * Overflow of one element. `measured` is the box checked (default: the wrapper's) and `root` the
 * element holding what it draws (default: the wrapper; null: nothing to measure): a callout checks
 * its text against its own box (`at`), since its wrapper covers the whole canvas.
 */
function overflowOf(
  name: string,
  element: HTMLElement,
  context: SlideContext,
  out: OverflowEntry[],
  drawn: boolean,
  measured: number[] | null = null,
  root: Element | null = element,
): void {
  if (getComputedStyle(element).visibility === "hidden") return;
  const [w, h] = context.doc.size;
  const box = (measured ?? context.box(element)).map(round);
  const [x, y, bw, bh] = box;
  let content = root ? [root.scrollWidth, root.scrollHeight] : [0, 0];
  if (bw < 0.5 || bh < 0.5) {
    out.push({ element: name, kind: "zero-size", box, content });
    return;
  }
  if (drawn) {
    const rect = root ? contentRect(root) : null;
    if (rect) {
      const [cx, cy, cw, ch] = context.box({ getBoundingClientRect: () => rect }).map(round);
      content = [cw, ch];
      if (cx < x - 1 || cx + cw > x + bw + 1) out.push({ element: name, kind: "overflow-x", box, content });
      if (cy < y - 1 || cy + ch > y + bh + 1) out.push({ element: name, kind: "overflow-y", box, content });
    }
  } else {
    if (element.scrollWidth > element.clientWidth + 1) out.push({ element: name, kind: "overflow-x", box, content });
    if (element.scrollHeight > element.clientHeight + 1) out.push({ element: name, kind: "overflow-y", box, content });
  }
  if (x < -0.5 || y < -0.5 || x + bw > w + 0.5 || y + bh > h + 0.5) out.push({ element: name, kind: "outside-canvas", box, content });
}

/** The kind of a shape node (`instance.node.props.kind`), or null. */
function shapeKind(instance: unknown): string | null {
  const kind = (instance as { node?: { props?: { kind?: unknown } } } | undefined)?.node?.props?.kind;
  return typeof kind === "string" ? kind : null;
}

/**
 * Overflow of every element of a slide (and of its title bar, reported as "__title"): content
 * larger than its box (text, code, tables and equations by what they draw, others by scroll size),
 * a box of zero width or height, a box outside the canvas. A callout is measured by its text
 * against its own box (`at`), as a text element; the other canvas shapes (lines, arrows, polygons,
 * highlights) draw over the whole canvas and are not measured.
 */
export function measureOverflow(context: SlideContext): OverflowEntry[] {
  const out: OverflowEntry[] = [];
  for (const [name, element] of context.wrappers) {
    const instance = context.instances.get(name);
    const type = instance?.type;
    if (type === "connector") continue;
    if (type === "shape") {
      const kind = shapeKind(instance);
      if (kind === "callout") {
        // its text (none: only the box itself is checked)
        const box = instance?.box();
        if (box) overflowOf(name, element, context, out, true, box, element.querySelector(".sk-shape-body"));
        continue;
      }
      if (kind === "line" || kind === "arrow" || kind === "polygon" || kind === "highlight") continue;
    }
    overflowOf(name, element, context, out, CONTENT_TYPES.has(type ?? ""));
  }
  const title = context.layer.value?.querySelector<HTMLElement>(".sk-title");
  if (title) overflowOf("__title", title, context, out, false);
  return out;
}

function describeElement(el: Element): string {
  const owner = el.closest<HTMLElement>("[data-sk-name]")?.dataset.skName;
  const cls = el.classList[0] ? `.${el.classList[0]}` : "";
  const text = (el.textContent ?? "").trim().slice(0, 30);
  return `${el.tagName.toLowerCase()}${cls}${owner ? ` in ${owner}` : ""}${text ? ` ("${text}")` : ""}`;
}

/**
 * Elements that set `visibility: visible` explicitly (inline, an SVG attribute, a stylesheet) and so
 * draw through a hidden slide unless the engine's guard (`.sk-layer-hidden`) stops them. Checked on
 * every slide that is not shown (with the guard lifted for the measurement) and on the current
 * slide as if it were hidden: shot mode mounts the current slide only, and an element that leaks
 * there leaks from a neighbour slide in a browser. One message per slide, outermost elements only.
 */
export function hiddenSlideLeaks(current: number, root: ParentNode = document, limit = 5): string[] {
  const out: string[] = [];
  for (const layer of root.querySelectorAll<HTMLElement>(".sk-layer[data-sk-slide]")) {
    const index = Number(layer.dataset.skSlide);
    const guarded = layer.classList.contains("sk-layer-hidden");
    if (!guarded && index !== current) continue; // a slide shown during a transition
    const visible = new Set<Element>();
    const found: string[] = [];
    let count = 0;
    const inline = layer.style.visibility;
    if (guarded) layer.classList.remove("sk-layer-hidden");
    else layer.style.visibility = "hidden"; // the current slide, as it is when it is not shown
    try {
      for (const el of layer.querySelectorAll("*")) {
        if (getComputedStyle(el).visibility !== "visible") continue;
        visible.add(el);
        if (el.parentElement && visible.has(el.parentElement)) continue;
        count++;
        if (found.length < limit) found.push(describeElement(el));
      }
    } finally {
      if (guarded) layer.classList.add("sk-layer-hidden");
      else layer.style.visibility = inline;
    }
    if (count) {
      const where = guarded ? `slide ${index + 1} is not shown but` : `on slide ${index + 1},`;
      out.push(
        `${where} ${count} element${count === 1 ? "" : "s"} set visibility: visible and draw through a hidden ` +
          `slide (the engine hides them; a component or module must not set it): ${found.join(", ")}` +
          `${count > found.length ? ", ..." : ""}`,
      );
    }
  }
  return out;
}

/** Median time of 20 forced redraws of the slide's viewers and plots; null when none can redraw. */
export function measureFrames(context: SlideContext, rounds = 20): number | null {
  const redraws: (() => void)[] = [];
  for (const instance of context.instances.values()) {
    if ((instance.type === "viewer" || instance.type === "plot") && instance.redraw) redraws.push(instance.redraw);
  }
  if (!redraws.length) return null;
  const times: number[] = [];
  for (let i = 0; i < rounds; i++) {
    const t0 = performance.now();
    for (const redraw of redraws) redraw();
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const mid = times.length >> 1;
  return round((times.length % 2 ? times[mid] : (times[mid - 1] + times[mid]) / 2) * 1000) / 1000;
}

function timeout(ms: number): Promise<"timeout"> {
  return new Promise((done) => setTimeout(() => done("timeout"), ms));
}

/** Wait until everything on the slide is drawn: fonts, waitFor promises, one redraw of each element, two frames. */
export async function waitUntilDrawn(context: SlideContext, limit = 10000): Promise<void> {
  const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
  const settled = Promise.all([fonts?.ready, ...[...context.instances.values()].map((instance) => instance.settled())]);
  if ((await Promise.race([settled.then(() => "ok" as const), timeout(limit)])) === "timeout") {
    context.report("warn", `the slide was not ready after ${limit / 1000} s (an image, video or module still loading)`);
  }
  for (const instance of context.instances.values()) {
    try {
      instance.redraw?.();
    } catch (error) {
      context.report("error", `redraw failed: ${error instanceof Error ? error.message : String(error)}`, instance.name);
    }
  }
  await nextFrame();
  await nextFrame();
}

/**
 * Wait until every slide that is shown is drawn (the capture clock: during a transition two are):
 * fonts, `waitFor` promises, one redraw of each viewer and plot at the current time, two frames.
 */
export async function waitUntilShownDrawn(contexts: Iterable<SlideContext>, limit = 10000): Promise<void> {
  const shown = [...contexts].filter((c) => !c.layer.value?.classList.contains("sk-layer-hidden"));
  const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
  const instances = shown.flatMap((c) => [...c.instances.values()]);
  const settled = Promise.all([fonts?.ready, ...instances.map((instance) => instance.settled())]);
  if ((await Promise.race([settled.then(() => "ok" as const), timeout(limit)])) === "timeout") {
    shown[0]?.report("warn", `the slide was not ready after ${limit / 1000} s (an image, video or module still loading)`);
  }
  for (const instance of instances) {
    try {
      instance.redraw?.();
    } catch (error) {
      shown[0]?.report("error", `redraw failed: ${error instanceof Error ? error.message : String(error)}`, instance.name);
    }
  }
  await nextFrame();
  await nextFrame();
}

/** How long a live page in shot mode waits for the answer to its first params message (ms). */
export const LIVE_ANSWER_TIMEOUT = 15000;

export interface LiveGate {
  /** Resolves once the first answer landed (or the wait timed out). */
  readonly ready: Promise<void>;
  /** The answer to seq 0 landed: an update, or an error message for seq 0. */
  answered(): void;
}

/**
 * Shot mode on a live page: the report must not be written before the live values are there. The
 * gate opens on the first answer of the server, or after `limit` ms with an error in the report.
 */
export function liveGate(
  report: (level: "error" | "warn", message: string) => void,
  limit = LIVE_ANSWER_TIMEOUT,
  setTimer: (fn: () => void, ms: number) => unknown = (fn, ms) => setTimeout(fn, ms),
): LiveGate {
  let open!: () => void;
  let done = false;
  const ready = new Promise<void>((resolve) => (open = resolve));
  const answered = () => {
    if (done) return;
    done = true;
    open();
  };
  setTimer(() => {
    if (done) return;
    report("error", `no answer from the live server after ${limit / 1000} s: live values are missing from this shot`);
    answered();
  }, limit);
  return { ready, answered };
}

export function writeReport(report: ShotReport): void {
  let element = document.getElementById(REPORT_ELEMENT_ID);
  if (!element) {
    element = document.createElement("script");
    element.setAttribute("type", "application/json");
    element.id = REPORT_ELEMENT_ID;
    document.body.appendChild(element);
  }
  element.textContent = JSON.stringify(report);
}

/** Wait for the slide, measure it, write the report and set window.__stagekit_ready. */
export async function finishShot(context: SlideContext, position: DeckPosition, started: number, errors: ReportEntry[]): Promise<ShotReport> {
  await waitUntilDrawn(context);
  for (const message of hiddenSlideLeaks(position.slide)) errors.push({ level: "error", message });
  const frame_ms = measureFrames(context);
  const report: ShotReport = {
    stagekit: DOCUMENT_VERSION,
    slide: position.slide + 1,
    step: position.step,
    ready_ms: round(performance.now() - started),
    frame_ms,
    overflow: measureOverflow(context),
    errors: [...errors],
  };
  writeReport(report);
  window.__stagekit_ready = true;
  return report;
}
