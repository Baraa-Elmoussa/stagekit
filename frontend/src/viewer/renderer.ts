// One WebGL context for the whole page (DESIGN section 7).
//
// A single offscreen WebGLRenderer draws every viewer: the viewer's image is rendered into the
// top-left corner of the shared canvas at the viewer's real pixel size, then copied with
// drawImage into the viewer's own 2D canvas in the DOM. The 2D canvases live inside the scaled
// slide, so CSS transforms, opacity, stacking, clipping and slide transitions apply to them like
// to any other element, while the WebGL context count stays at one.
//
// Frames are drawn on demand: a viewer asks for a frame, one requestAnimationFrame serves every
// viewer that asked; nothing runs when nothing changed.

import { SRGBColorSpace, WebGLRenderer, type Camera, type Color, type Scene } from "three";
import { clock } from "@/core/capture";

export interface FrameClient {
  frame(now: number): void;
  /** The context was lost or restored (restored = draw again). */
  contextChanged?(lost: boolean): void;
}

export class SharedRenderer {
  readonly canvas: HTMLCanvasElement;
  readonly renderer: WebGLRenderer;
  private width = 0;
  private height = 0;
  private readonly pending = new Set<FrameClient>();
  private readonly clients = new Set<FrameClient>();
  private raf = 0;
  lost = false;

  constructor() {
    this.canvas = document.createElement("canvas");
    this.canvas.width = 1;
    this.canvas.height = 1;
    this.renderer = new WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      alpha: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(1);
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.autoClear = false;
    this.renderer.sortObjects = true;
    this.canvas.addEventListener("webglcontextlost", (event) => {
      event.preventDefault();
      this.lost = true;
      for (const c of this.clients) c.contextChanged?.(true);
    });
    this.canvas.addEventListener("webglcontextrestored", () => {
      this.lost = false;
      for (const c of this.clients) {
        c.contextChanged?.(false);
        this.request(c);
      }
    });
  }

  attach(client: FrameClient): void {
    this.clients.add(client);
  }

  detach(client: FrameClient): void {
    this.clients.delete(client);
    this.pending.delete(client);
  }

  /** Grow the shared canvas to hold at least w x h device px (never shrinks: resizing reallocates). */
  private ensureSize(w: number, h: number): void {
    if (w <= this.width && h <= this.height) return;
    this.width = Math.max(this.width, w);
    this.height = Math.max(this.height, h);
    this.renderer.setSize(this.width, this.height, false);
  }

  /**
   * Render `scene` with `camera` at w x h device px and copy the picture onto `target`
   * (whose canvas is w x h). Returns false when the context is lost.
   */
  draw(scene: Scene, camera: Camera, w: number, h: number, background: Color, target: CanvasRenderingContext2D): boolean {
    if (this.lost || w <= 0 || h <= 0) return false;
    this.ensureSize(w, h);
    const r = this.renderer;
    // three's viewport y counts from the bottom; put the picture at the top-left of the canvas.
    const y = this.height - h;
    r.setViewport(0, y, w, h);
    r.setScissor(0, y, w, h);
    r.setScissorTest(true);
    r.setClearColor(background, 1);
    r.clear(true, true, true);
    r.render(scene, camera);
    target.drawImage(this.canvas, 0, 0, w, h, 0, 0, w, h);
    return true;
  }

  /** Block until the GPU finished (measurements only). */
  finish(): void {
    const gl = this.renderer.getContext();
    const pixel = new Uint8Array(4);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
  }

  /** Ask for one frame for `client` (several requests in one frame collapse to one call). */
  request(client: FrameClient): void {
    this.pending.add(client);
    if (!this.raf) this.raf = clock.requestFrame(this.tick); // the page clock (the capture clock under ?capture=1)
  }

  cancel(client: FrameClient): void {
    this.pending.delete(client);
  }

  private readonly tick = (now: number): void => {
    this.raf = 0;
    const clients = [...this.pending];
    this.pending.clear();
    for (const client of clients) {
      try {
        client.frame(now);
      } catch (error) {
        console.error(error);
      }
    }
  };
}

let shared: SharedRenderer | null = null;
let failure: Error | null = null;

/** The page's one renderer, created on first use. Throws (every time) when WebGL is unavailable. */
export function sharedRenderer(): SharedRenderer {
  if (shared) return shared;
  if (failure) throw failure;
  try {
    shared = new SharedRenderer();
    return shared;
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error));
    throw failure;
  }
}
