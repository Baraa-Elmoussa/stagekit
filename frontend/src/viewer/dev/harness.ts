// WP4 development harness: mounts the viewer component directly with a minimal ElementContext
// (no deck engine), inside a logical 1600 x 900 canvas scaled to the window with a CSS transform
// like the real runtime. Built as an IIFE into the scratchpad (see vite.harness.config.ts).
//
// Query flags: fixture=element_viewer|rigid_bodies|morph|live, slide=<1-based>, t=<param value>,
// view=<named view>, zoom=<n>, hidden=0|1, perspective=1, orbit=1, step=<k> (apply steps 1..k at
// once), animate=<k> (play step k as a tween), bodies=<N> (scale the rigid bodies up to N),
// scale=<css scale>, split=1 (two viewers sharing the one renderer), live=1 (push the live frame),
// morph=1 (morph slide 1 -> 2), bench=<n> (time n scrub updates), labels=1 (label debug marks).

import { computed, createApp, h, shallowReactive, type ComputedRef } from "vue";
import { createPinia } from "pinia";
import type { Box, Ease, Node, StagekitDocument, Vec3, ViewerNode } from "@/contract/types";
import { VIEWS } from "@/contract/spec";
import { decodeFrame } from "@/contract/protocol";
import { BufferCache } from "@/core/buffers";
import { resolve } from "@/core/resolve";
import { useParamStore, type ParamStore } from "@/core/store";
import type { AnchorProvider, ElementContext, MorphHooks, PatchHandler, PropPatch, ReportLevel } from "@/core/registry";
import { ViewerElement } from "../component";
import "../index";
import { sharedRenderer } from "../renderer";
import elementViewer from "../../../../tests/fixtures/element_viewer.json";
import rigidBodies from "../../../../tests/fixtures/rigid_bodies.json";
import morph from "../../../../tests/fixtures/morph.json";
import live from "../../../../tests/fixtures/live.json";
import { scaleBodies } from "./scale";
import { frameBytes } from "./liveframe";

const FIXTURES: Record<string, unknown> = { element_viewer: elementViewer, rigid_bodies: rigidBodies, morph, live };
const query = new URLSearchParams(location.search);
const num = (key: string) => (query.has(key) ? Number(query.get(key)) : null);
const log: string[] = [];

/** The smallest ElementContext an element needs, plus the engine side the harness drives. */
class HarnessContext implements ElementContext {
  readonly type = "viewer" as const;
  readonly slide: number;
  readonly overrides: Record<string, unknown> = shallowReactive<Record<string, unknown>>({});
  readonly props: ComputedRef<Record<string, unknown>>;
  private readonly patchHandlers: PatchHandler[] = [];
  readonly enterCallbacks: (() => void)[] = [];
  readonly leaveCallbacks: (() => void)[] = [];
  anchors: AnchorProvider | null = null;
  boxProvider: (() => Box | null) | null = null;
  morph: MorphHooks | null = null;
  redrawFn: (() => void) | null = null;
  moved = 0;

  constructor(
    readonly node: Node,
    readonly name: string,
    readonly params: ParamStore,
    readonly buffers: BufferCache,
    slide: number,
  ) {
    this.slide = slide;
    this.props = computed(() => {
      const out: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(node.props)) {
        const v = key in this.overrides ? this.overrides[key] : value;
        out[key] = key === "objects" ? v : this.resolve(v);
      }
      return out;
    });
  }
  resolve(value: unknown): unknown {
    return resolve(value, { params: this.params, buffers: this.buffers, warn: (m) => this.report("warn", m) });
  }
  onPatch(handler: PatchHandler): void {
    this.patchHandlers.push(handler);
  }
  onSlideEnter(cb: () => void): void {
    this.enterCallbacks.push(cb);
  }
  onSlideLeave(cb: () => void): void {
    this.leaveCallbacks.push(cb);
  }
  provideAnchors(provider: AnchorProvider): void {
    this.anchors = provider;
  }
  provideBox(provider: () => Box | null): void {
    this.boxProvider = provider;
  }
  provideMorph(hooks: MorphHooks): void {
    this.morph = hooks;
  }
  report(level: ReportLevel, message: string): void {
    log.push(`${level}: ${this.name}: ${message}`);
  }
  provideRedraw(redraw: () => void): void {
    this.redrawFn = redraw;
  }
  anchorsMoved(): void {
    this.moved++;
  }
  renderChild(): never {
    throw new Error("viewer has no children");
  }
  /** Engine side: offer a patch; set the override at once when nobody animates it. */
  applyPatch(patch: PropPatch): boolean {
    const handled = this.patchHandlers.some((handler) => handler(patch) === true);
    this.overrides[patch.prop] = patch.to;
    return handled;
  }
}

function findViewers(node: Node, out: Node[] = []): Node[] {
  if (node.type === "viewer") out.push(node);
  for (const child of node.children as Node[]) findViewers(child, out);
  return out;
}

function themeStyle(doc: StagekitDocument): Record<string, string> {
  const units: Record<string, string> = { length: "px", duration: "s" };
  const kinds: Record<string, string> = { "font-size": "length", "viewer-edge-width": "length", padding: "length", gap: "length" };
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(doc.theme.tokens)) out[`--sk-${key}`] = `${value}${units[kinds[key]] ?? ""}`;
  return out;
}

async function main() {
  const name = query.get("fixture") ?? "element_viewer";
  let doc = structuredClone(FIXTURES[name]) as StagekitDocument;
  if (num("bodies")) doc = scaleBodies(doc, num("bodies")!);
  const buffers = new BufferCache(doc.buffers);
  const pinia = createPinia();
  const store = useParamStore(pinia);
  store.init(doc.params);
  const slideIndex = (num("slide") ?? 1) - 1;
  const t = num("t");
  if (t !== null) for (const [p, spec] of Object.entries(doc.params)) if (spec.kind === "time" || spec.kind === "slider") store.set(p, t);

  if (query.get("live") === "1") {
    // Push the live fixture frame: buffers into the cache, values into the store.
    const frame = decodeFrame(frameBytes());
    for (const [id, array] of Object.entries(frame.buffers)) buffers.put(id, array.dtype, array.shape, array.data);
    for (const [id, value] of Object.entries(frame.header.values)) store.setLive(id, value);
  }

  const slide = doc.slides[slideIndex];
  let viewers = findViewers(slide.root);
  if (query.get("split") === "1") viewers = [viewers[0], { ...viewers[0], name: viewers[0].name + "-b" } as Node];
  const contexts = viewers.map((node) => new HarnessContext(node, node.name, store, buffers, slideIndex));

  // Overrides from the query, like steps arriving at once.
  contexts.forEach((ctx, i) => {
    const camera = { ...(ctx.node.props as { camera: { target: Vec3 | null; zoom: number; azimuth: number; elevation: number } }).camera };
    const view = query.get("view") ?? (i === 1 ? "top" : null);
    if (view) [camera.azimuth, camera.elevation] = VIEWS[view];
    if (num("zoom")) camera.zoom = num("zoom")!;
    if (view || num("zoom")) ctx.overrides.camera = camera;
    if (query.has("hidden")) ctx.overrides.hidden_edges = query.get("hidden") === "1";
    if (query.get("perspective") === "1") ctx.overrides.projection = "perspective";
    if (query.get("orbit") === "1") ctx.overrides.orbit = true;
  });

  const size = doc.size;
  const fit = () => num("scale") ?? Math.min(innerWidth / size[0], innerHeight / size[1]);
  const pad = 64;
  const app = createApp({
    render: () =>
      h("div", { style: { position: "fixed", inset: "0", overflow: "hidden", background: "#888" } }, [
        h(
          "div",
          {
            class: "sk-canvas",
            style: {
              ...themeStyle(doc),
              position: "absolute",
              left: "0",
              top: "0",
              width: `${size[0]}px`,
              height: `${size[1]}px`,
              transformOrigin: "0 0",
              transform: `scale(${fit()})`,
              background: "var(--sk-bg)",
              fontFamily: "var(--sk-font-body)",
            },
          },
          [
            h("div", { style: { position: "absolute", left: `${pad}px`, top: "20px", fontSize: "32px", color: "var(--sk-fg)" } }, `${name} ${location.search}`),
            h(
              "div",
              { style: { position: "absolute", left: `${pad}px`, top: `${pad + 24}px`, right: `${pad}px`, bottom: `${pad}px`, display: "flex", gap: "24px" } },
              contexts.map((ctx, i) =>
                h("div", { class: "sk-el", "data-sk-name": ctx.name, style: { flex: "1 1 0", minWidth: "0", position: "relative", outline: "1px solid #ddd" } }, [
                  h(ViewerElement, { node: ctx.node as ViewerNode, props: ctx.props.value, ctx, ref: `v${i}` }),
                ]),
              ),
            ),
          ],
        ),
        h("pre", { id: "sk-harness-log", style: { position: "absolute", right: "4px", bottom: "0", margin: "0", font: "11px monospace", color: "#000", whiteSpace: "pre-wrap" } }),
      ]),
  });
  app.use(pinia);
  const vm = app.mount(document.getElementById("app")!);
  addEventListener("resize", () => vm.$forceUpdate());
  contexts.forEach((ctx) => ctx.enterCallbacks.forEach((cb) => cb()));

  // Steps 1..k at once ("set"), or step k animated.
  const steps = slide.steps;
  const upto = num("step") ?? 0;
  const animate = num("animate");
  const applyStep = (k: number, direction: PropPatch["direction"]) => {
    const step = steps[k - 1];
    for (const [key, value] of Object.entries(step.set)) {
      if (!key.includes(".")) store.set(key, value as number);
      else {
        const [element, prop] = key.split(".");
        const ctx = contexts.find((c) => c.name === element);
        if (!ctx) continue;
        const from = ctx.props.value[prop];
        ctx.applyPatch({ prop, from, to: value, duration: direction === "set" ? 0 : step.duration, ease: step.ease as Ease, direction });
      }
    }
  };
  for (let k = 1; k <= upto; k++) applyStep(k, "set");
  let started = performance.now();
  if (animate) applyStep(animate, query.get("back") === "1" ? "backward" : "forward");

  if (query.get("morph") === "1" && morph) {
    // Snapshot slide 1's viewer and morph the mounted viewer (slide 2) from it.
    const snapshot = contexts[0].morph?.snapshot();
    const second = findViewers(doc.slides[1].root)[0];
    Object.assign(contexts[0].overrides, { camera: (second.props as { camera: unknown }).camera });
    await new Promise((r) => setTimeout(r, 50));
    started = performance.now();
    contexts[0].morph?.morphFrom(snapshot, Number(query.get("duration") ?? 0.8), "inOut");
  }

  const out = document.getElementById("sk-harness-log")!;
  const gl = sharedRenderer().renderer.getContext();
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const gpu = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "unknown";
  const report: Record<string, unknown> = { gpu, dpr: devicePixelRatio, scale: fit() };

  if (num("bench")) {
    // n scrub updates of the first time/slider param, each: set the param, sample the track into
    // the body matrices, render, copy to the 2D canvas. Synchronous, so it runs before the page's
    // load event (and --dump-dom sees the result).
    const n = num("bench")!;
    const c = (vm.$refs.v0 as { controller(): { redraw(sync?: boolean): number; deviceSize: [number, number] } | null }).controller()!;
    const param = Object.keys(doc.params)[0];
    const frames = (doc.params[param] as { frames: number }).frames;
    const run = (sync: boolean) => {
      const times: number[] = [];
      for (let i = 0; i < n; i++) {
        store.set(param, (i * 0.37) % (frames - 1));
        times.push(c.redraw(sync));
      }
      return times.sort((a, b) => a - b);
    };
    run(true); // warm-up: shader compilation, first uploads
    const synced = run(true);
    const cpu = run(false);
    Object.assign(report, {
      bodies: (doc.slides[0].root.children[0].props as { objects: { bodies: unknown[] }[] }).objects[0].bodies.length,
      updates: n,
      device_px: c.deviceSize,
      median_ms_with_gpu_sync: +synced[n >> 1].toFixed(3),
      p90_ms_with_gpu_sync: +synced[Math.floor(n * 0.9)].toFixed(3),
      median_ms_cpu_submit_only: +cpu[n >> 1].toFixed(3),
    });
  }
  if (query.get("selftest") === "1") {
    // End to end through the CSS scale: wheel zoom keeps the world point under the pointer,
    // a drag orbits by logical px, anchors are in logical canvas px, a left viewer draws nothing.
    const ctx = contexts[0];
    const c = (vm.$refs.v0 as { controller(): { camera: { azimuth: number }; draws: number; frame(now: number): void } | null }).controller()!;
    const root = document.querySelector<HTMLElement>(".sk-viewer")!;
    const canvasEl = document.querySelector<HTMLElement>(".sk-canvas")!;
    const s = fit();
    const toClient = (p: { x: number; y: number }) => ({ x: canvasEl.getBoundingClientRect().left + p.x * s, y: canvasEl.getBoundingClientRect().top + p.y * s });
    const part = query.get("part") ?? "mesh0";
    const before = ctx.anchors!(part, null, "auto")!;
    const client = toClient(before);
    const wheel = new WheelEvent("wheel", { clientX: client.x, clientY: client.y, deltaY: -400, bubbles: true, cancelable: true });
    const zoom0 = (c.camera as unknown as { zoom: number }).zoom;
    root.dispatchEvent(wheel);
    c.frame(performance.now());
    const after = ctx.anchors!(part, null, "auto")!;
    // The event may carry integer client coordinates: the point that must stay is the one under them.
    const canvasRect = canvasEl.getBoundingClientRect();
    const pointer = { x: (wheel.clientX - canvasRect.left) / s, y: (wheel.clientY - canvasRect.top) / s };
    const grow = (c.camera as unknown as { zoom: number }).zoom / zoom0;
    const predicted = { x: pointer.x + (before.x - pointer.x) * grow, y: pointer.y + (before.y - pointer.y) * grow };
    const point = ctx.anchors!(null, [0, 0, 0], "auto");
    const az0 = c.camera.azimuth;
    root.dispatchEvent(new PointerEvent("pointerdown", { clientX: 100, clientY: 100, button: 0, pointerId: 7, bubbles: true }));
    root.dispatchEvent(new PointerEvent("pointermove", { clientX: 150, clientY: 100, pointerId: 7, bubbles: true }));
    root.dispatchEvent(new PointerEvent("pointerup", { clientX: 150, clientY: 100, pointerId: 7, bubbles: true }));
    c.frame(performance.now());
    const az1 = c.camera.azimuth;
    ctx.leaveCallbacks.forEach((cb) => cb());
    const draws = c.draws;
    for (const [p, spec] of Object.entries(doc.params)) if (spec.kind === "time" || spec.kind === "slider") store.set(p, spec.kind === "time" ? 3 : spec.max);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    report.selftest = {
      css_scale: s,
      anchor_before: before,
      anchor_after_wheel_zoom: after,
      event_client: [wheel.clientX, wheel.clientY],
      anchor_shift_px: Math.hypot(after.x - before.x, after.y - before.y),
      error_vs_zoom_about_pointer_px: Math.hypot(after.x - predicted.x, after.y - predicted.y),
      world_origin_anchor: point,
      orbit_degrees_for_50_client_px: az1 - az0,
      expected_orbit_degrees: -0.4 * (50 / s),
      draws_after_leave: c.draws - draws,
      anchors_moved_calls: ctx.moved,
      box: ctx.boxProvider?.(),
      redraw_provided: typeof ctx.redrawFn === "function",
    };
  }
  if (query.has("probe")) {
    // Drive the first viewer with synthetic frame times (ms after the patches above) and sample
    // its camera and the look of one object: a deterministic timeline, independent of rAF.
    const c = (vm.$refs.v0 as { controller(): { camera: unknown; lookOf(n: string): unknown; frame(now: number): void } | null }).controller()!;
    const what = query.get("look") ?? "mesh0";
    report.probes = query
      .get("probe")!
      .split(",")
      .map((ms) => {
        c.frame(started + Number(ms));
        return { ms: Number(ms), camera: c.camera, look: c.lookOf(what) };
      });
  }
  report.log = log;
  out.textContent = JSON.stringify(report, null, 1);
  document.title = "ready";
  (window as unknown as { __harness: unknown }).__harness = { store, contexts, report };
}

main().catch((error) => {
  document.body.textContent = `harness failed: ${error instanceof Error ? error.stack : String(error)}`;
});
