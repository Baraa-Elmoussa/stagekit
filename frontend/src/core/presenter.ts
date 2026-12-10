// Presenter tools in the deck window, the presenter view's clocks and pace, and its pictures
// (docs/contract.md section 10, "Presenter tools" and "Presenter view").
//
// - `createDeckTools` is the deck window's side: the tool keys, the laser dot, pen strokes, the
//   blank screen and their messages on the notes channel. Nothing of it runs while no tool is on
//   and no message arrives (no frame task, no listener but the keys the stage already reads).
// - `Stopwatch`, `Ledger` and `behindBy` are the presenter view's elapsed time, time per slide and
//   how far ahead or behind the talk is.
// - `Picture` draws one state of the deck in the presenter view: an <iframe> of the same page in
//   picture mode (`?picture=1`, `followPicture` below), which arrives at the positions it is told
//   (nothing plays, no transitions, no `advance`, no keyboard, no report). The param store is
//   global to a page, so each picture is its own page; the deck window does no work for them.

import { defineComponent, h, onBeforeUnmount, onMounted, reactive, shallowRef, watch, type PropType, type VNode } from "vue";
import type { StagekitDocument } from "@/contract/types";
import { blankMode, renderBlank, toolKey, type BlankMode, type Tool } from "./blank";
import { formatHash, lastStops, parseHash, type DeckPosition } from "./deck";
import type { NotesChannel, NotesMessage } from "./notes";
import { cleanStrokes, InkLayer, StrokeStore, type InkHandlers } from "./pen";
import { clientToCanvas, frameThrottle, pointerOf, PointerSender, type CanvasPoint } from "./pointer";
import type { StageApi } from "./stage";

/** Theme sizes of the tools (canvas px), with the contract's defaults for documents older than 0.2. */
export function toolSizes(doc: StagekitDocument): { penWidth: number; pointerSize: number } {
  const tokens = doc.theme.tokens as Partial<Record<string, unknown>>;
  const num = (value: unknown, fallback: number) => (typeof value === "number" && value > 0 ? value : fallback);
  return { penWidth: num(tokens["pen-width"], 4), pointerSize: num(tokens["pointer-size"], 16) };
}

/** A unique id for a `go` message. */
let goCounter = 0;
export function goId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${goCounter++}`;
}

// -- the deck window ---------------------------------------------------------------------------

export interface DeckTools {
  /** A key typed in the deck window: true when it was a tool key (handled). */
  key(key: string): boolean;
  /** A tool (laser or pen) is on: clicks and swipes do not navigate. */
  active(): boolean;
  /** The blank screen shown (reactive), or null. */
  blank(): BlankMode;
  /** A message of the notes channel (pointer, strokes, blank; others are ignored). */
  receive(message: NotesMessage): void;
  /** The rest of the answer to `hello`, after the position: the blank screen, then the strokes of every slide that has some. */
  hello(): void;
  /** The ink layer, drawn last inside the canvas (above every slide layer). */
  ink(): VNode;
  /** The blank screen, drawn last in the stage (above everything). */
  cover(): VNode;
}

export interface DeckToolsOptions {
  doc: StagekitDocument;
  channel: NotesChannel | null;
  /** The slide the deck shows (0-based). */
  slide(): number;
}

/** The presenter tools of the deck window. Call it from a component's setup (it watches and cleans up). */
export function createDeckTools(options: DeckToolsOptions): DeckTools {
  const { doc, channel } = options;
  const size = doc.size;
  const sizes = toolSizes(doc);
  const state = reactive({ tool: null as Tool, blank: null as BlankMode });
  const local = shallowRef<CanvasPoint | null>(null);
  const remote = shallowRef<{ slide: number; point: CanvasPoint } | null>(null);
  const strokes = new StrokeStore();
  const send = (message: NotesMessage) => channel?.send(message);
  const pointer = new PointerSender(send);
  const sendStrokes = (slide: number) => send({ type: "strokes", slide, strokes: strokes.snapshot(slide) });
  const strokeThrottle = frameThrottle<number>(sendStrokes);
  let inkElement: Element | null = null;

  function endStroke(): void {
    const slide = strokes.end();
    if (slide === null) return;
    strokeThrottle.cancel();
    sendStrokes(slide);
  }

  // the laser follows the pointer over the canvas; the listener exists only while the laser is on
  const onPointerMove = (event: PointerEvent) => {
    if (!inkElement) return;
    const point = clientToCanvas(event.clientX, event.clientY, inkElement.getBoundingClientRect(), size);
    local.value = point;
    if (point) pointer.move(options.slide(), point);
    else pointer.hide(options.slide());
  };
  const onPointerOut = (event: PointerEvent) => {
    if (event.relatedTarget) return; // still in the window
    local.value = null;
    pointer.hide(options.slide());
  };

  function setTool(tool: Tool): void {
    if (state.tool === tool) return;
    if (state.tool === "laser") {
      window.removeEventListener("pointermove", onPointerMove, true);
      window.removeEventListener("pointerout", onPointerOut, true);
      local.value = null;
      pointer.hide(options.slide());
    }
    if (state.tool === "pen") endStroke();
    state.tool = tool;
    if (tool === "laser") {
      window.addEventListener("pointermove", onPointerMove, { capture: true, passive: true });
      window.addEventListener("pointerout", onPointerOut, { capture: true, passive: true });
    }
    document.documentElement.classList.toggle("sk-tool-laser", tool === "laser");
    document.documentElement.classList.toggle("sk-tool-pen", tool === "pen");
  }

  function setBlank(mode: BlankMode): void {
    if (state.blank === mode) return;
    state.blank = mode;
  }

  const handlers: InkHandlers = {
    down(point) {
      strokes.begin(options.slide(), point[0], point[1]);
      strokeThrottle.push(options.slide());
    },
    move(point) {
      const slide = strokes.drawing;
      if (slide !== null && strokes.extend(point[0], point[1])) strokeThrottle.push(slide);
    },
    up: endStroke,
  };

  // a new slide: strokes being drawn end, a pointer of another slide goes, the laser follows
  watch(options.slide, (slide) => {
    endStroke();
    if (remote.value && remote.value.slide !== slide) remote.value = null;
    if (state.tool === "laser" && local.value) pointer.move(slide, local.value);
  });

  onBeforeUnmount(() => {
    setTool(null);
    strokeThrottle.cancel();
  });

  const Ink = defineComponent({
    name: "SkDeckInk",
    setup() {
      const setRef = (component: unknown) => {
        inkElement = (component as { $el?: Element } | null)?.$el ?? null;
      };
      return () => {
        const slide = options.slide();
        const other = remote.value && remote.value.slide === slide ? remote.value.point : null;
        return h(InkLayer, {
          ref: setRef,
          size,
          strokes: strokes.strokes(slide),
          dots: [state.tool === "laser" ? local.value : null, other],
          penWidth: sizes.penWidth,
          pointerSize: sizes.pointerSize,
          pen: state.tool === "pen",
          handlers,
        });
      };
    },
  });
  const Cover = defineComponent({ name: "SkDeckBlank", setup: () => () => renderBlank(state.blank) });

  return {
    key(key) {
      const result = toolKey(key, { tool: state.tool, blank: state.blank });
      if (!result) return false;
      setTool(result.state.tool);
      if (result.state.blank !== state.blank) {
        setBlank(result.state.blank);
        send({ type: "blank", mode: state.blank });
      }
      const slide = options.slide();
      if (result.op === "undo" && strokes.undo(slide)) sendStrokes(slide);
      if (result.op === "clear" && strokes.clear(slide)) sendStrokes(slide);
      return true;
    },
    active: () => state.tool !== null,
    blank: () => state.blank,
    receive(message) {
      if (message.type === "pointer") {
        const point = pointerOf(message);
        remote.value = point && Number.isInteger(message.slide) ? { slide: message.slide, point } : null;
      } else if (message.type === "strokes") {
        if (Number.isInteger(message.slide) && message.slide >= 0 && message.slide < doc.slides.length) {
          strokes.replace(message.slide, cleanStrokes(message.strokes));
        }
      } else if (message.type === "blank") {
        setBlank(blankMode(message.mode));
        // the deck owns the blank screen: say what it is now (a duplicate is harmless)
        send({ type: "blank", mode: state.blank });
      }
    },
    hello() {
      send({ type: "blank", mode: state.blank });
      for (const slide of strokes.slides()) sendStrokes(slide);
    },
    ink: () => h(Ink, { key: "sk-ink" }),
    cover: () => h(Cover, { key: "sk-blank" }),
  };
}

// -- clocks and pace ---------------------------------------------------------------------------

/** Elapsed time with pause and reset; times in ms from any monotonic clock. */
export class Stopwatch {
  private total = 0;
  private since: number | null;

  constructor(now: number, running = true) {
    this.since = running ? now : null;
  }

  get running(): boolean {
    return this.since !== null;
  }

  elapsed(now: number): number {
    return this.total + (this.since !== null ? Math.max(0, now - this.since) : 0);
  }

  pause(now: number): void {
    if (this.since === null) return;
    this.total += Math.max(0, now - this.since);
    this.since = null;
  }

  resume(now: number): void {
    if (this.since === null) this.since = now;
  }

  toggle(now: number): void {
    if (this.running) this.pause(now);
    else this.resume(now);
  }

  /** Back to 0 (running or paused as before). */
  reset(now: number): void {
    this.total = 0;
    if (this.since !== null) this.since = now;
  }
}

/** Time attributed to keys: the time between two `move`s goes to the key of the first. */
export class Ledger {
  private readonly totals = new Map<string, number>();
  private current: string | null = null;
  private since = 0;

  /** The time since the last move goes to the current key; then `key` is followed from `t`. */
  move(key: string | null, t: number): void {
    if (this.current !== null) this.totals.set(this.current, (this.totals.get(this.current) ?? 0) + Math.max(0, t - this.since));
    this.current = key;
    this.since = t;
  }

  /** Time on `key` up to `t`. */
  total(key: string, t: number): number {
    return (this.totals.get(key) ?? 0) + (key === this.current ? Math.max(0, t - this.since) : 0);
  }

  /** Forget every total; the current key is followed from `t`. */
  reset(t: number): void {
    this.totals.clear();
    this.since = t;
  }
}

/**
 * How far behind the plan the talk is, in seconds (negative: ahead), or null when no slide has a
 * `time`: `elapsed - (sum of planned(i) over the slides before the current one + min(time on the
 * current slide, planned(current)))`, `planned(i)` being slide i's `time` or 0.
 */
export function behindBy(planned: readonly (number | undefined | null)[], current: number, onCurrent: number, elapsed: number): number | null {
  if (!planned.some((t) => typeof t === "number" && t > 0)) return null;
  let due = 0;
  for (let i = 0; i < current; i++) due += planned[i] ?? 0;
  due += Math.min(onCurrent, planned[current] ?? 0);
  return elapsed - due;
}

/** `m:ss`, or `h:mm:ss` from an hour on (whole seconds, rounded down). */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const ss = String(s % 60).padStart(2, "0");
  if (s < 3600) return `${Math.floor(s / 60)}:${ss}`;
  return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${ss}`;
}

/** The pace as words: "behind 1:05", "ahead 0:40", or "on time" within a second. */
export function formatPace(behind: number): string {
  if (Math.abs(behind) < 1) return "on time";
  return `${behind > 0 ? "behind" : "ahead"} ${formatDuration(Math.abs(behind))}`;
}

// -- pictures ----------------------------------------------------------------------------------

/**
 * The target origin for posting to another window of this page: the page's own origin, so that
 * nothing reaches a window that navigated elsewhere. A file:// page has an opaque origin, which
 * `postMessage` cannot name: there (and only there) the target is "*" (contract section 10).
 */
export function postTarget(origin: string = typeof location !== "undefined" ? location.origin : "null"): string {
  return origin === "null" || origin === "" || origin.startsWith("file:") ? "*" : origin;
}

/**
 * A window message comes from this page's own origin. A file:// page has an opaque origin: Chrome
 * gives it as `"file://"` in `location.origin` but `"null"` in `event.origin`, other browsers `"null"`
 * in both; for a file:// page either is taken (the source window is checked as well).
 */
export function sameOrigin(event: MessageEvent, here: { origin: string; protocol: string } | undefined = typeof location !== "undefined" ? location : undefined): boolean {
  if (!here) return false;
  if (event.origin === here.origin) return true;
  return here.protocol === "file:" && (event.origin === "null" || event.origin === "file://");
}


/** The flag of picture mode in the URL. */
export const PICTURE_FLAG = "picture";

interface PictureMessage {
  stagekit: "picture";
  /** picture -> presenter: the picture page is drawn (at `slide`, `step`) and listens. */
  ready?: boolean;
  /** presenter -> picture: the position to show; picture -> presenter (with `ready`): the position drawn. */
  slide?: number;
  step?: number;
}

/** The URL of a picture of the page at `href` showing `position`. */
export function pictureUrl(href: string, position: DeckPosition): string {
  const url = new URL(href);
  url.searchParams.delete("notes");
  url.searchParams.delete("shot");
  url.searchParams.set(PICTURE_FLAG, "1");
  url.hash = formatHash(position);
  return url.toString();
}

/**
 * Picture mode, in the picture page: follow the positions the presenter view posts (and hash
 * changes). The stage itself runs as in shot mode (no transitions, tweens, keys or `advance`). Each
 * position is opened as a page opens it (`StageApi.arrive`): with the params a talk presented from
 * the start has there, so a picture agrees with the deck window, a shot and print.
 */
export function followPicture(doc: () => StagekitDocument, stage: () => StageApi | null, drawn: () => Promise<void> = () => Promise.resolve()): void {
  /** Open a position, and once it is fully drawn say so to the presenter view. */
  const show = async (slide: number, step: number) => {
    const api = stage();
    if (!api) return;
    await api.arrive(slide, step);
    await drawn();
    announcePicture(api.position());
  };
  window.addEventListener("message", (event: MessageEvent) => {
    if (window.parent === window || event.source !== window.parent || !sameOrigin(event)) return;
    const data = event.data as PictureMessage | null;
    if (data?.stagekit !== "picture" || !Number.isInteger(data.slide) || !Number.isInteger(data.step)) return;
    void show(data.slide!, data.step!);
  });
  window.addEventListener("hashchange", () => {
    const target = parseHash(location.hash, doc().slides.map((s) => s.name), lastStops(doc()));
    void show(target.slide, target.step);
  });
}

/** Picture mode: tell the presenter view that the picture is fully drawn at `position` and listens. */
export function announcePicture(position?: DeckPosition): void {
  if (window.parent === window) return;
  const message: PictureMessage = { stagekit: "picture", ready: true, ...(position ? { slide: position.slide, step: position.step } : {}) };
  window.parent.postMessage(message, postTarget());
}

/**
 * One state of the deck: an <iframe> of the page in picture mode, scaled to fit its box (the box
 * keeps the canvas's aspect ratio), plus whatever the default slot draws over it. `position` null
 * shows "End of the deck". The iframe is created once; positions are posted to it.
 */
export const Picture = defineComponent({
  name: "SkPicture",
  props: {
    doc: { type: Object as PropType<StagekitDocument>, required: true },
    /** The page the presenter view runs on (its URL is the deck's, plus `?notes=1`). */
    href: { type: String, required: true },
    position: { type: Object as PropType<DeckPosition | null>, default: null },
    label: { type: String, default: "" },
    /** Called with true once the picture is drawn at the position it should show (null: drawn at all), false when it moves on. */
    onDrawn: { type: Function as PropType<(drawn: boolean) => void>, default: null },
  },
  setup(props, { slots }) {
    const frame = shallowRef<HTMLIFrameElement | null>(null);
    const first = props.position ?? { slide: 0, step: 0 };
    const src = pictureUrl(props.href, first);
    const keyOf = (position: DeckPosition) => `${position.slide}/${position.step}`;
    let ready = false;
    /** The position posted last (or the one the picture's URL names). */
    let shown = "";
    /** The position the picture last said it has drawn. */
    let drawn = "";
    const report = () => props.onDrawn?.(ready && (!props.position || drawn === keyOf(props.position)));
    const post = () => {
      const target = frame.value?.contentWindow;
      const position = props.position;
      report();
      if (!ready || !target || !position) return;
      const key = keyOf(position);
      if (key === shown) return;
      shown = key;
      target.postMessage({ stagekit: "picture", slide: position.slide, step: position.step } satisfies PictureMessage, postTarget());
    };
    const onMessage = (event: MessageEvent) => {
      if (!frame.value || event.source !== frame.value.contentWindow || !sameOrigin(event)) return;
      const data = event.data as PictureMessage | null;
      if (data?.stagekit !== "picture" || !data.ready) return;
      // the position it has drawn (a picture that loaded or reloaded starts from its URL)
      const at = Number.isInteger(data.slide) && Number.isInteger(data.step) ? { slide: data.slide!, step: data.step! } : first;
      ready = true;
      drawn = keyOf(at);
      shown = drawn; // what it shows now: the position wanted is posted again when it differs
      post();
    };
    watch(() => props.position, post);
    onMounted(() => window.addEventListener("message", onMessage));
    onBeforeUnmount(() => window.removeEventListener("message", onMessage));
    const [w, hgt] = props.doc.size;
    return () =>
      h("div", { class: ["sk-picture", { "sk-picture-end": !props.position }], style: { "--sk-aspect": String(w / hgt) } }, [
        h("iframe", {
          ref: frame,
          class: "sk-picture-frame",
          src,
          title: props.label,
          tabindex: -1,
          "aria-hidden": props.position ? undefined : "true",
        }),
        props.position ? null : h("div", { class: "sk-picture-message" }, "End of the deck"),
        slots.default?.(),
      ]);
  },
});
