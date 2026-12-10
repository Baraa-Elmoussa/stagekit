// One viewer: its scene, camera, tweens, pointer input and its share of the page's renderer.
// The Vue component (component.ts) only forwards props and lifecycle to this class.

import { AmbientLight, Box3, Color, DirectionalLight, Group, Object3D, OrthographicCamera, PerspectiveCamera, Scene, Vector3, type Camera } from "three";
import type { Box, Camera as CameraSpec, Ease, ObjectStyle, SceneObject, Vec3 } from "@/contract/types";
import { clock } from "@/core/capture";
import { canvasScale } from "@/core/geometry";
import type { AnchorPoint, ElementContext, PropPatch } from "@/core/registry";
import type { ParamValue } from "@/core/store";
import { BodiesItem } from "./bodies";
import {
  applyCamera,
  cameraEquals,
  cloneCamera,
  fitHalfHeight,
  lerpCamera,
  orbitCamera,
  panCamera,
  tweenProgress,
  viewHalfExtents,
  zoomCameraAt,
  type Bounds,
  type CameraState,
  type LabelExtent,
  type Projection,
} from "./camera";
import { parseHex } from "./color";
import { expandObjects, liveIds, sameValue } from "./fields";
import { boundsAt, boundsOf, differsFrom } from "./frame";
import { createLeaf, LabelItem, NO_STYLES, type Item, type ItemEnv, type LeafObject, type StyleMap } from "./objects";
import { sharedRenderer, type FrameClient, type SharedRenderer } from "./renderer";
import { readTheme } from "./theme";

/** The viewer props the controller reads (objects stay raw). */
export interface ViewerSettings {
  objects: unknown;
  camera: CameraSpec;
  projection: Projection;
  orbit: boolean;
  hidden_edges: boolean;
  background: string | null;
  styles: Record<string, ObjectStyle>;
}

/** State carried across a morph transition. */
export interface MorphSnapshot {
  camera: CameraState;
  poses: Record<string, Float32Array>;
  /** The old viewer's fit (half-height at zoom 1), so the new one starts with the same scale. */
  fit?: number;
}

interface Tween<T> {
  from: T;
  to: T;
  start: number;
  duration: number;
  ease: Ease;
  direction: "forward" | "backward" | "set";
  /** Camera tweens: the fit at the start; it tweens geometrically to the fit of `to`. */
  fitFrom?: number;
}

interface Drag {
  id: number;
  x: number;
  y: number;
  scale: number;
  mode: "orbit" | "pan";
}

const FALLBACK_BOUNDS: Bounds = { center: [0, 0, 0], radius: 1 };
/** Largest backing store side in device px (beyond it the picture is upscaled by CSS). */
const MAX_SIDE = 4096;
/** Light levels (fractions of the face colour) of the headlight rig. */
const AMBIENT = 0.64;
const KEY = 0.4;

export function cameraFromSpec(spec: CameraSpec): CameraState {
  return {
    target: spec.target ? [spec.target[0], spec.target[1], spec.target[2]] : null,
    zoom: spec.zoom > 0 ? spec.zoom : 1,
    azimuth: spec.azimuth,
    elevation: spec.elevation,
  };
}

export function toStyleMap(styles: unknown): StyleMap {
  if (!styles || typeof styles !== "object") return NO_STYLES;
  return new Map(Object.entries(styles as Record<string, ObjectStyle>));
}

export interface ControllerOptions {
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  labelLayer: HTMLElement;
  ctx: ElementContext;
  settings: ViewerSettings;
  shot?: boolean;
  /**
   * The param values of position 0 of the viewer's slide (its `params` and the params its steps
   * set, at the slide's initial state): the frame is measured on the geometry there (frame.ts).
   */
  initialParams?: Record<string, ParamValue>;
}

export class ViewerController implements FrameClient {
  private readonly root: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: ElementContext;
  private readonly renderer: SharedRenderer;
  private readonly context2d: CanvasRenderingContext2D;
  private readonly scene = new Scene();
  private readonly ortho = new OrthographicCamera();
  private readonly persp = new PerspectiveCamera();
  private readonly rig = new Group();
  private readonly items = new Map<string, Item>();
  private readonly env: ItemEnv;
  private readonly shot: boolean;
  private readonly initialParams: Record<string, ParamValue>;
  private settings: ViewerSettings;
  private view: CameraState;
  private bounds: Bounds | null = null;
  /** The fit (contract section 7): half-height at the target, at zoom 1, of the view on screen. */
  private fit = 1;
  /** The user orbited, panned or zoomed: the fit stays as it was (it follows deck camera changes only). */
  private userMoved = false;
  private styles: StyleMap;
  private cameraTween: Tween<CameraState> | null = null;
  private styleTween: Tween<StyleMap> | null = null;
  /** The camera / styles value of a patch this viewer animates itself (the engine stores it as an override next). */
  private pendingCamera: CameraState | null = null;
  private pendingStyles: unknown = null;
  private listParams = new Set<string>();
  private itemParams = new Set<string>();
  private readonly changed = new Set<string>();
  private live: string[] = [];
  private logicalW = 0;
  private logicalH = 0;
  private deviceW = 0;
  private deviceH = 0;
  private origin: [number, number] = [0, 0];
  private measured = false;
  private needsMeasure = true;
  private needsReconcile = true;
  private needsSample = false;
  private active = false;
  private morphUntil = 0;
  private disposed = false;
  private drawnOnce = false;
  private drag: Drag | null = null;
  /** Something that moves anchors changed (poses, objects, size); the camera is compared separately. */
  private anchorsDirty = true;
  private lastView: CameraState | null = null;
  private readonly background = new Color();
  /** Frames drawn (harness and tests). */
  draws = 0;
  private readonly cleanup: (() => void)[] = [];

  constructor(options: ControllerOptions) {
    this.root = options.root;
    this.canvas = options.canvas;
    this.ctx = options.ctx;
    this.shot = options.shot ?? false;
    this.initialParams = options.initialParams ?? {};
    this.renderer = sharedRenderer();
    const context2d = this.canvas.getContext("2d");
    if (!context2d) throw new Error("no 2D canvas context");
    this.context2d = context2d;
    this.settings = options.settings;
    this.view = cameraFromSpec(options.settings.camera);
    this.styles = toStyleMap(options.settings.styles);
    this.live = [...liveIds(options.settings.objects)];
    const ctx = this.ctx;
    this.env = {
      params: ctx.params,
      buffers: ctx.buffers,
      resolve: (value) => ctx.resolve(value),
      report: (level, message) => ctx.report(level, message),
      theme: readTheme(this.root),
      pixelScale: 1,
      hiddenEdges: options.settings.hidden_edges,
      labelLayer: options.labelLayer,
    };
    this.setupLights();
    this.scene.add(this.rig);
    this.renderer.attach(this);
    this.listen();
    this.applyOrbitStyle();
  }

  private setupLights(): void {
    // A headlight from the upper left: the scene is lit the same way from every view.
    this.rig.add(new AmbientLight(0xffffff, AMBIENT * Math.PI));
    const key = new DirectionalLight(0xffffff, KEY * Math.PI);
    key.position.set(-0.4, 0.8, 1);
    const target = new Object3D();
    this.rig.add(key, target);
    key.target = target;
  }

  // -- lifecycle -------------------------------------------------------------------------------

  /** The slide became current: measure and draw at once (shot mode needs one drawn frame). */
  enter(): void {
    if (this.disposed) return;
    this.active = true;
    this.env.theme = readTheme(this.root);
    this.needsMeasure = true;
    this.update(clock.now());
  }

  /** The slide stopped being current: finish tweens at their targets and stop drawing. */
  leave(): void {
    this.active = false;
    this.renderer.cancel(this);
    if (this.cameraTween) {
      this.view = cloneCamera(this.cameraTween.to);
      this.userMoved = false;
    }
    if (this.styleTween) this.styles = this.styleTween.to;
    this.cameraTween = null;
    this.styleTween = null;
    this.pendingCamera = null;
    this.pendingStyles = null;
    this.drag = null;
    for (const item of this.items.values()) if (item instanceof BodiesItem) item.cancelMorph();
    this.applyStylesStatic();
  }

  /** First paint after mount, so a viewer shown during a transition is not blank. */
  paintOnce(): void {
    if (!this.drawnOnce) this.update(clock.now());
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.renderer.detach(this);
    this.cleanup.forEach((fn) => fn());
    for (const item of this.items.values()) item.dispose();
    this.items.clear();
  }

  request(): void {
    if (!this.disposed && (this.active || this.morphUntil > 0)) this.renderer.request(this);
  }

  frame(now: number): void {
    if (this.disposed || !(this.active || this.morphUntil > 0)) return;
    this.update(now);
  }

  contextChanged(lost: boolean): void {
    if (lost) this.ctx.report("error", "the WebGL context was lost");
  }

  /** Draw now (sample, render, copy); returns the elapsed ms. `sync` waits for the GPU. */
  redraw(sync = false): number {
    const t0 = performance.now();
    this.needsSample = true;
    for (const item of this.items.values()) for (const p of item.params) this.changed.add(p);
    this.update(clock.now()); // animation time from the page clock; t0 only measures
    if (sync) this.renderer.finish();
    return performance.now() - t0;
  }

  private update(now: number): void {
    if (this.needsMeasure) this.measure();
    if (this.needsReconcile) this.reconcile();
    else if (this.needsSample) this.sampleItems();
    this.needsSample = false;
    this.changed.clear();
    let again = this.stepCamera(now);
    again = this.stepStyles(now) || again;
    again = this.stepMorph(now) || again;
    this.draw();
    if (again) this.renderer.request(this);
  }

  // -- props, params, live -----------------------------------------------------------------------

  setSettings(next: ViewerSettings): void {
    const prev = this.settings;
    this.settings = next;
    if (next.objects !== prev.objects) {
      this.needsReconcile = true;
      this.live = [...liveIds(next.objects)];
    }
    if (!sameValue(next.camera, prev.camera)) {
      const camera = cameraFromSpec(next.camera);
      if (this.pendingCamera && cameraEquals(camera, this.pendingCamera)) this.pendingCamera = null;
      else {
        this.cameraTween = null;
        this.view = camera;
        this.userMoved = false;
      }
    }
    if (next.hidden_edges !== prev.hidden_edges) {
      this.env.hiddenEdges = next.hidden_edges;
      for (const item of this.items.values()) item.setHiddenEdges(next.hidden_edges);
    }
    if (!sameValue(next.styles, prev.styles)) {
      if (this.pendingStyles !== null && sameValue(next.styles, this.pendingStyles)) this.pendingStyles = null;
      else {
        this.styleTween = null;
        this.styles = toStyleMap(next.styles);
        this.applyStylesStatic();
      }
    }
    if (next.orbit !== prev.orbit) this.applyOrbitStyle();
    this.request();
  }

  /** Live ids the objects list reads (the component watches them). */
  liveIdList(): string[] {
    return this.live;
  }

  onParam(name: string): void {
    let dirty = false;
    if (this.listParams.has(name)) {
      this.needsReconcile = true;
      dirty = true;
    }
    if (this.itemParams.has(name)) {
      this.needsSample = true;
      this.changed.add(name);
      dirty = true;
    }
    if (dirty) this.request();
  }

  onLive(): void {
    this.needsReconcile = true;
    this.request();
  }

  // -- objects ---------------------------------------------------------------------------------

  private reconcile(): void {
    this.needsReconcile = false;
    const result = expandObjects(this.settings.objects, this.env);
    this.listParams = result.params;
    const seen = new Set<string>();
    for (const spec of result.objects) {
      if (seen.has(spec.name)) {
        this.ctx.report("warn", `two scene objects are named ${JSON.stringify(spec.name)}; the second is ignored`);
        continue;
      }
      seen.add(spec.name);
      const existing = this.items.get(spec.name);
      if (existing && existing.kind === spec.kind) {
        existing.update(spec as never);
        continue;
      }
      existing?.dispose();
      this.items.delete(spec.name);
      const item = this.create(spec);
      if (item) this.items.set(spec.name, item);
    }
    for (const [name, item] of this.items) {
      if (!seen.has(name)) {
        item.dispose();
        this.items.delete(name);
      }
    }
    this.itemParams = new Set();
    for (const item of this.items.values()) for (const p of item.params) this.itemParams.add(p);
    this.applyStylesStatic();
    if (!this.bounds) this.computeBounds();
    this.anchorsDirty = true;
  }

  private create(spec: SceneObject): Item | null {
    if (spec.kind === "bodies") {
      const item = new BodiesItem(spec, this.env, this.scene);
      item.update(spec);
      return item;
    }
    return createLeaf(spec as LeafObject, this.env, this.scene);
  }

  private sampleItems(): void {
    for (const item of this.items.values()) {
      for (const p of item.params) {
        if (this.changed.has(p)) {
          item.sample();
          this.anchorsDirty = true;
          break;
        }
      }
    }
  }

  /**
   * Scene bounds, computed once (animation does not change them), on the geometry of position 0 of
   * the slide: when the page arrived at other param values, the objects are read at the initial
   * ones (frame.ts); without geometry there, the items as they are.
   */
  private computeBounds(): void {
    const initial = this.initialParams;
    const atStart = differsFrom(this.ctx.params, initial) ? boundsAt(this.settings.objects, this.env, initial) : null;
    const bounds = atStart ?? boundsOf(this.items.values());
    if (bounds) this.bounds = bounds;
  }

  /** The fit of a camera for this viewport: the projected scene box and the labels fit (contract section 7). */
  private fitFor(view: CameraState): number {
    const labels: LabelExtent[] = [];
    for (const item of this.items.values()) item.labelExtents(labels, null);
    const w = this.logicalW || this.deviceW || 1;
    const h = this.logicalH || this.deviceH || 1;
    return fitHalfHeight(this.bounds ?? FALLBACK_BOUNDS, view.azimuth, view.elevation, w, h, this.settings.projection, labels);
  }

  // -- styles ----------------------------------------------------------------------------------

  private applyStylesStatic(): void {
    if (this.styleTween) return;
    for (const item of this.items.values()) {
      item.releaseLook();
      item.applyStyles(this.styles, this.styles, 1, "b");
    }
    this.request();
  }

  private stepStyles(now: number): boolean {
    const t = this.styleTween;
    if (!t) return false;
    const s = (now - t.start) / t.duration;
    if (s >= 1) {
      this.styleTween = null;
      this.styles = t.to;
      this.applyStylesStatic();
      return false;
    }
    const p = tweenProgress(t.ease, s, t.direction);
    for (const item of this.items.values()) item.applyStyles(t.from, t.to, p, t.direction === "backward" ? "a" : "b");
    return true;
  }

  // -- camera ----------------------------------------------------------------------------------

  private get center(): Vec3 {
    return (this.bounds ?? FALLBACK_BOUNDS).center;
  }

  private stepCamera(now: number): boolean {
    const t = this.cameraTween;
    if (!t) {
      if (!this.userMoved) this.fit = this.fitFor(this.view);
      return false;
    }
    const s = (now - t.start) / t.duration;
    if (s >= 1) {
      this.view = cloneCamera(t.to);
      this.cameraTween = null;
      this.userMoved = false;
      this.fit = this.fitFor(this.view);
      return false;
    }
    const u = tweenProgress(t.ease, s, t.direction);
    this.view = lerpCamera(t.from, t.to, u, this.center);
    // the fit tweens like the zoom (geometrically): no jump when the view direction or the box changes
    const from = t.fitFrom ?? this.fitFor(t.from);
    this.fit = from ** (1 - u) * this.fitFor(t.to) ** u;
    return true;
  }

  /** Steps patch `camera` and `styles`; the viewer animates them itself (interruptible). */
  handlePatch(patch: PropPatch): boolean {
    if (this.disposed) return false;
    const instant = patch.direction === "set" || !(patch.duration > 0) || this.shot;
    if (patch.prop === "camera") {
      const to = cameraFromSpec(patch.to as CameraSpec);
      this.pendingCamera = to;
      if (instant) {
        this.cameraTween = null;
        this.view = to;
        this.userMoved = false;
      } else {
        this.cameraTween = { from: cloneCamera(this.view), to, start: clock.now(), duration: patch.duration * 1000, ease: patch.ease, direction: patch.direction, fitFrom: this.fit };
      }
      this.request();
      return true;
    }
    if (patch.prop === "styles") {
      const to = toStyleMap(patch.to);
      this.pendingStyles = patch.to;
      const from = this.styleTween ? this.styleTween.to : this.styles;
      this.styleTween = null;
      if (instant) {
        this.styles = to;
        this.applyStylesStatic();
      } else {
        // Every object tweens from the look on screen, so an interrupted tween continues from
        // where it is (like every other tween) instead of jumping to its old target first.
        for (const item of this.items.values()) item.holdLook();
        this.styles = from;
        this.styleTween = { from, to, start: clock.now(), duration: patch.duration * 1000, ease: patch.ease, direction: patch.direction };
      }
      this.request();
      return true;
    }
    return false;
  }

  // -- morph -----------------------------------------------------------------------------------

  snapshot(): MorphSnapshot {
    const camera = cloneCamera(this.view);
    if (camera.target === null && this.bounds) camera.target = [...this.bounds.center];
    const poses: Record<string, Float32Array> = {};
    for (const item of this.items.values()) if (item instanceof BodiesItem) poses[item.name] = item.snapshotPoses();
    return { camera, poses, fit: this.fit };
  }

  morphFrom(snapshot: unknown, duration: number, ease: Ease): void {
    const snap = snapshot as MorphSnapshot | null;
    if (this.disposed || !snap || !snap.camera || this.shot || !(duration > 0)) return;
    const now = clock.now();
    const ms = duration * 1000;
    if (this.needsReconcile) this.reconcile();
    this.morphUntil = now + ms;
    const fitFrom = typeof snap.fit === "number" && snap.fit > 0 ? snap.fit : undefined;
    this.cameraTween = { from: cloneCamera(snap.camera), to: cloneCamera(this.view), start: now, duration: ms, ease, direction: "forward", fitFrom };
    for (const item of this.items.values()) {
      const from = snap.poses?.[item.name];
      if (from && item instanceof BodiesItem) item.morphFrom(from, ms, ease, now);
    }
    this.needsMeasure = true;
    this.renderer.request(this);
  }

  private stepMorph(now: number): boolean {
    let running = false;
    for (const item of this.items.values()) if (item instanceof BodiesItem && item.stepMorph(now)) running = true;
    if (running) this.anchorsDirty = true;
    if (this.morphUntil > 0 && now >= this.morphUntil) {
      // The wrapper was CSS-scaled during the morph: size the canvas again for the final box.
      this.morphUntil = 0;
      this.needsMeasure = true;
      return this.active;
    }
    return running || this.morphUntil > 0;
  }

  // -- size, drawing ---------------------------------------------------------------------------

  /** Size the canvas from the real pixel box: logical size x CSS scale x device pixel ratio. */
  private measure(): void {
    this.needsMeasure = false;
    const lw = this.root.clientWidth;
    const lh = this.root.clientHeight;
    if (!lw || !lh) {
      this.deviceW = this.deviceH = 0;
      return;
    }
    const rect = this.root.getBoundingClientRect();
    // The scale of the logical canvas, not of this box: during morph and slide transitions the
    // engine puts CSS transforms on the wrappers, and the backing store must fit the final box.
    const scale = canvasScale(this.root);
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    let w = Math.max(1, Math.round(lw * scale * dpr));
    let h = Math.max(1, Math.round(lh * scale * dpr));
    const fit = Math.min(1, MAX_SIDE / Math.max(w, h));
    w = Math.max(1, Math.floor(w * fit));
    h = Math.max(1, Math.floor(h * fit));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.logicalW = lw;
    this.logicalH = lh;
    this.deviceW = w;
    this.deviceH = h;
    const k = w / lw;
    if (Math.abs(k - this.env.pixelScale) > 1e-9) {
      this.env.pixelScale = k;
      for (const item of this.items.values()) item.setPixelScale(k);
    }
    this.origin = logicalOrigin(this.root, rect, scale);
    this.measured = true;
    this.anchorsDirty = true;
  }

  private activeCamera(): OrthographicCamera | PerspectiveCamera {
    return this.settings.projection === "perspective" ? this.persp : this.ortho;
  }

  private draw(): void {
    if (this.deviceW <= 0 || this.deviceH <= 0) return;
    const camera = this.activeCamera();
    applyCamera(camera, this.view, this.bounds ?? FALLBACK_BOUNDS, this.deviceW, this.deviceH, this.fit);
    this.rig.position.copy(camera.position);
    this.rig.quaternion.copy(camera.quaternion);
    const bg = parseHex(this.settings.background) ?? parseHex(this.env.theme.bg) ?? [255, 255, 255];
    this.background.setRGB(bg[0] / 255, bg[1] / 255, bg[2] / 255, "srgb");
    if (this.renderer.draw(this.scene, camera, this.deviceW, this.deviceH, this.background, this.context2d)) this.drawnOnce = true;
    this.draws++;
    for (const item of this.items.values()) item.project(camera, this.logicalW, this.logicalH);
    // Connectors attached to this viewer re-measure when the camera, poses or size changed.
    if (this.anchorsDirty || !cameraEquals(this.view, this.lastView)) {
      this.anchorsDirty = false;
      this.lastView = cloneCamera(this.view);
      this.ctx.anchorsMoved?.();
    }
  }

  // -- anchors and box -------------------------------------------------------------------------

  /** Projected centre of an object or body (`part`) or a world point, in logical canvas px. */
  anchor(part: string | null, point: Vec3 | null): AnchorPoint | null {
    if (!this.measured) this.measure();
    const v = new Vector3();
    if (point) v.set(point[0], point[1], point[2]);
    else if (part === null || !this.centerOf(part, v)) return null;
    const camera = this.activeCamera();
    if (!this.drawnOnce) {
      if (!this.cameraTween && !this.userMoved) this.fit = this.fitFor(this.view);
      applyCamera(camera, this.view, this.bounds ?? FALLBACK_BOUNDS, Math.max(1, this.deviceW), Math.max(1, this.deviceH), this.fit);
    }
    v.project(camera);
    return { x: this.origin[0] + ((v.x + 1) / 2) * this.logicalW, y: this.origin[1] + ((1 - v.y) / 2) * this.logicalH };
  }

  /**
   * The box a highlight around a part frames (contract section 6, "highlight"), in logical canvas px:
   * a label's text box as drawn; an object's or a body's bounding box (posed) projected on the screen
   * and cut to the viewer box. Null for a 3D point, an unknown part, or one not drawn.
   */
  partBox(part: string | null, point: Vec3 | null): Box | null {
    if (point || part === null) return null;
    if (!this.measured) this.measure();
    let label: LabelItem | null = null;
    const item = this.items.get(part);
    if (item instanceof LabelItem) label = item;
    else if (!item) for (const it of this.items.values()) if (it instanceof BodiesItem) label = label ?? it.labelPart(part);
    if (label) {
      const box = label.screenBox();
      return box ? [this.origin[0] + box[0], this.origin[1] + box[1], box[2], box[3]] : null;
    }
    const bounds = new Box3();
    if (item) item.expandBounds(bounds, null);
    else for (const it of this.items.values()) if (it instanceof BodiesItem && it.boundsOfPart(part, bounds)) break;
    if (bounds.isEmpty()) return null;
    const camera = this.activeCamera();
    if (!this.drawnOnce) {
      if (!this.cameraTween && !this.userMoved) this.fit = this.fitFor(this.view);
      applyCamera(camera, this.view, this.bounds ?? FALLBACK_BOUNDS, Math.max(1, this.deviceW), Math.max(1, this.deviceH), this.fit);
    }
    return projectedBox(bounds, camera, this.origin, this.logicalW, this.logicalH);
  }

  private centerOf(name: string, out: Vector3): boolean {
    const item = this.items.get(name);
    if (item) return item.center(out);
    for (const it of this.items.values()) if (it instanceof BodiesItem && it.centerOfPart(name, out)) return true;
    return false;
  }

  box(): Box | null {
    if (!this.measured) return null;
    return [this.origin[0], this.origin[1], this.logicalW, this.logicalH];
  }

  // -- pointer input ---------------------------------------------------------------------------

  private applyOrbitStyle(): void {
    const on = this.settings.orbit;
    this.root.style.touchAction = on ? "none" : "";
    this.root.style.cursor = on ? "grab" : "";
  }

  private listen(): void {
    const root = this.root;
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void, options?: AddEventListenerOptions) => {
      root.addEventListener(type, fn as EventListener, options);
      this.cleanup.push(() => root.removeEventListener(type, fn as EventListener, options));
    };
    on("pointerdown", (e) => this.pointerDown(e));
    on("pointermove", (e) => this.pointerMove(e));
    on("pointerup", (e) => this.pointerUp(e));
    on("pointercancel", (e) => this.pointerUp(e));
    on("wheel", (e) => this.wheel(e), { passive: false });
    on("dblclick", (e) => {
      if (!this.settings.orbit) return;
      e.stopPropagation();
      this.cameraTween = { from: cloneCamera(this.view), to: cameraFromSpec(this.settings.camera), start: clock.now(), duration: 400, ease: "inOut", direction: "forward", fitFrom: this.fit };
      this.request();
    });
    on("contextmenu", (e) => {
      if (this.settings.orbit) e.preventDefault();
    });
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(() => this.remeasure());
      observer.observe(root);
      this.cleanup.push(() => observer.disconnect());
    }
    if (typeof window !== "undefined") {
      const onResize = () => this.remeasure();
      window.addEventListener("resize", onResize);
      this.cleanup.push(() => window.removeEventListener("resize", onResize));
      // A change of device pixel ratio (window moved to another screen, browser zoom).
      let media: MediaQueryList | null = null;
      const watchDpr = () => {
        media?.removeEventListener("change", onDpr);
        media = window.matchMedia?.(`(resolution: ${window.devicePixelRatio}dppx)`) ?? null;
        media?.addEventListener("change", onDpr);
      };
      const onDpr = () => {
        watchDpr();
        this.remeasure();
      };
      watchDpr();
      this.cleanup.push(() => media?.removeEventListener("change", onDpr));
    }
  }

  /** Measure in the next frame (the engine updates the canvas scale after the resize event). */
  private remeasure(): void {
    this.needsMeasure = true;
    this.request();
  }

  private pointerScale(): { rect: DOMRect; scale: number } {
    const rect = this.root.getBoundingClientRect();
    return { rect, scale: rect.width / (this.root.clientWidth || 1) || 1 };
  }

  private pointerDown(e: PointerEvent): void {
    if (!this.settings.orbit || (e.button !== 0 && e.button !== 2)) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      this.root.setPointerCapture?.(e.pointerId);
    } catch {
      // not an active pointer (synthetic events): orbit without capture
    }
    this.root.style.cursor = "grabbing";
    this.cameraTween = null;
    this.userMoved = true;
    this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, scale: this.pointerScale().scale, mode: e.button === 2 || e.shiftKey ? "pan" : "orbit" };
  }

  private pointerMove(e: PointerEvent): void {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    const dx = (e.clientX - d.x) / d.scale;
    const dy = (e.clientY - d.y) / d.scale;
    d.x = e.clientX;
    d.y = e.clientY;
    if (d.mode === "orbit") this.view = orbitCamera(this.view, dx, dy);
    else {
      const [, hh] = viewHalfExtents(this.view, this.fit, this.logicalW || 1, this.logicalH || 1);
      this.view = panCamera(this.view, dx, dy, (2 * hh) / (this.logicalH || 1), this.center);
    }
    this.request();
  }

  private pointerUp(e: PointerEvent): void {
    if (!this.drag || e.pointerId !== this.drag.id) return;
    if (this.root.hasPointerCapture?.(e.pointerId)) this.root.releasePointerCapture(e.pointerId);
    this.drag = null;
    this.applyOrbitStyle();
  }

  private wheel(e: WheelEvent): void {
    if (!this.settings.orbit || !this.logicalW || !this.logicalH) return;
    e.preventDefault();
    e.stopPropagation();
    const { rect, scale } = this.pointerScale();
    const x = (e.clientX - rect.left) / scale;
    const y = (e.clientY - rect.top) / scale;
    const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
    const factor = Math.exp(-delta * 0.0015);
    const [hw, hh] = viewHalfExtents(this.view, this.fit, this.logicalW, this.logicalH);
    this.cameraTween = null;
    this.userMoved = true;
    this.view = zoomCameraAt(this.view, factor, (x / this.logicalW) * 2 - 1, 1 - (y / this.logicalH) * 2, hw, hh, this.center);
    this.request();
  }

  // -- test and harness access -----------------------------------------------------------------

  /** The camera on screen (view state, including user orbiting). */
  get camera(): CameraState {
    return cloneCamera(this.view);
  }

  get sceneBounds(): Bounds | null {
    return this.bounds;
  }

  /** The fit in use (half-height at zoom 1, world units). */
  get fitHeight(): number {
    return this.fit;
  }

  get deviceSize(): [number, number] {
    return [this.deviceW, this.deviceH];
  }

  itemNames(): string[] {
    return [...this.items.keys()];
  }

  /** The appearance of a top-level object (harness and tests). */
  lookOf(name: string): unknown {
    return (this.items.get(name) as unknown as { look: unknown } | undefined)?.look ?? null;
  }
}

/** Top-left of `el` in logical canvas px: relative to the scaled canvas (`.sk-canvas`) when there is one. */
function logicalOrigin(el: HTMLElement, rect: DOMRect, scale: number): [number, number] {
  const canvas = el.closest<HTMLElement>(".sk-canvas");
  if (canvas) {
    const c = canvas.getBoundingClientRect();
    return [(rect.left - c.left) / scale, (rect.top - c.top) / scale];
  }
  let x = 0;
  let y = 0;
  for (let node: HTMLElement | null = el; node; node = node.offsetParent as HTMLElement | null) {
    x += node.offsetLeft;
    y += node.offsetTop;
  }
  return [x, y];
}

/**
 * The screen box of a world box: its 8 corners projected with `camera`, in px of a viewport of
 * `width` x `height` at `origin` (logical canvas px), cut to the viewport; null when nothing of it is
 * in front of the camera inside the viewport.
 */
export function projectedBox(bounds: Box3, camera: Camera, origin: readonly [number, number], width: number, height: number): Box | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const v = new Vector3();
  for (let i = 0; i < 8; i++) {
    v.set(i & 1 ? bounds.max.x : bounds.min.x, i & 2 ? bounds.max.y : bounds.min.y, i & 4 ? bounds.max.z : bounds.min.z).project(camera);
    const x = ((v.x + 1) / 2) * width;
    const y = ((1 - v.y) / 2) * height;
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  x0 = Math.max(0, x0);
  y0 = Math.max(0, y0);
  x1 = Math.min(width, x1);
  y1 = Math.min(height, y1);
  if (!(x1 >= x0 && y1 >= y0)) return null;
  return [origin[0] + x0, origin[1] + y0, x1 - x0, y1 - y0];
}
