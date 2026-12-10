// Presenter tools: the laser pointer (docs/contract.md section 10, "Presenter tools").
//
// The pointer is a point in canvas px, so the dot lands on the same canvas point in the deck window
// and on the presenter's current-state picture, whatever their sizes. While it moves, the pointer
// is sent at most once per animation frame (the latest position wins); hiding it is sent at once.
// Nothing here runs while the laser is off.

/** A point in canvas px. */
export type CanvasPoint = [number, number];

/** A box on screen (client px), as `getBoundingClientRect` gives it. */
export interface ClientBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * The canvas point under a client point, for a canvas of `size` drawn in `box` scaled uniformly and
 * centred (`preserveAspectRatio="xMidYMid meet"`; a box of the canvas's own aspect ratio is filled).
 * Null when the point is outside the canvas, unless `clamp` (then it is moved onto its edge).
 */
export function clientToCanvas(clientX: number, clientY: number, box: ClientBox, size: readonly [number, number], clamp = false): CanvasPoint | null {
  const [w, h] = size;
  const scale = Math.min(box.width / w, box.height / h);
  if (!(scale > 0)) return null;
  const left = box.left + (box.width - w * scale) / 2;
  const top = box.top + (box.height - h * scale) / 2;
  let x = (clientX - left) / scale;
  let y = (clientY - top) / scale;
  if (x < 0 || y < 0 || x > w || y > h) {
    if (!clamp) return null;
    x = Math.max(0, Math.min(w, x));
    y = Math.max(0, Math.min(h, y));
  }
  return [round1(x), round1(y)];
}

export interface FrameThrottle<T> {
  /** Send `value` at the next animation frame (a later push before it replaces it). */
  push(value: T): void;
  /** Send what is pending now. */
  flush(): void;
  /** Drop what is pending. */
  cancel(): void;
}

/** At most one `send` per animation frame, of the latest value pushed. */
export function frameThrottle<T>(
  send: (value: T) => void,
  schedule: (callback: () => void) => unknown = (callback) => requestAnimationFrame(callback),
): FrameThrottle<T> {
  let pending: { value: T } | null = null;
  let scheduled = false;
  const fire = () => {
    scheduled = false;
    const item = pending;
    pending = null;
    if (item) send(item.value);
  };
  return {
    push(value) {
      pending = { value };
      if (!scheduled) {
        scheduled = true;
        schedule(fire);
      }
    },
    flush() {
      const item = pending;
      pending = null;
      if (item) send(item.value);
    },
    cancel() {
      pending = null;
    },
  };
}

/** The laser pointer message of the notes channel. */
export interface PointerMessage {
  type: "pointer";
  slide: number;
  x: number | null;
  y: number | null;
}

/**
 * The sending side of a laser pointer: `move` while it is over the canvas (throttled to one message
 * per frame), `hide` when it leaves the canvas or the laser goes off (sent at once, once).
 */
export class PointerSender {
  private shown = false;
  private readonly throttle: FrameThrottle<PointerMessage>;

  constructor(
    private readonly send: (message: PointerMessage) => void,
    schedule?: (callback: () => void) => unknown,
  ) {
    this.throttle = frameThrottle(send, schedule);
  }

  move(slide: number, point: CanvasPoint): void {
    this.shown = true;
    this.throttle.push({ type: "pointer", slide, x: point[0], y: point[1] });
  }

  hide(slide: number): void {
    this.throttle.cancel();
    if (!this.shown) return;
    this.shown = false;
    this.send({ type: "pointer", slide, x: null, y: null });
  }
}

/** A pointer from a message: the point, or null (hidden or malformed). */
export function pointerOf(message: { x: unknown; y: unknown }): CanvasPoint | null {
  const { x, y } = message;
  return typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null;
}
