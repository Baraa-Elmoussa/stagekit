// The presenter view (`?notes=1`) and the notes channel that keeps it in step with the deck window
// (docs/contract.md section 10, "Presenter view", "Notes channel", "Rehearsal").
//
// Messages go through BroadcastChannel and, when one window opened the other, through postMessage
// too (file:// pages may not share a BroadcastChannel), so a message may arrive twice. A window
// message is taken only from the peer window (the one this page opened, or its opener) and only
// from the page's own origin (`sameOrigin`); messages are posted to the page's own origin
// (`postTarget`: "*" only for file:// pages, whose origin cannot be named). Every message
// but `go` carries the whole state it describes (a duplicate or a lost one does no harm); `go`
// carries an id so a duplicate is applied once.
//
// The presenter view shows a picture of the deck's current state and one of the next state (each an
// <iframe> of the page in picture mode: the deck window does no work for them), the notes, slide and
// stop counters, the elapsed time with pause and reset, the clock, the time on this slide against
// its plan and how far ahead or behind the talk is. Pointing and drawing on the current-state
// picture show on the deck, and the deck's on the picture. Rehearsal records the time at each
// position and gives it as JSON and as a Python snippet.

import { computed, defineComponent, h, onBeforeUnmount, onMounted, ref, shallowRef, type PropType, type VNode } from "vue";
import type { StagekitDocument } from "@/contract/types";
import { blankMode, toolKey, type BlankMode, type Tool } from "./blank";
import { lastStops, nextPosition, parseHash, previousPosition, type DeckPosition } from "./deck";
import { renderMarkdown } from "./markdown";
import { cleanStrokes, InkLayer, StrokeStore, type InkHandlers, type Stroke } from "./pen";
import { clientToCanvas, frameThrottle, pointerOf, PointerSender, type CanvasPoint } from "./pointer";
import {
  behindBy,
  formatDuration,
  formatPace,
  goId,
  Ledger,
  Picture,
  postTarget,
  sameOrigin,
  Stopwatch,
  toolSizes,
} from "./presenter";
import { Rehearsal, timingsJson, timingsSnippet, type Timings } from "./rehearse";
import { themeVars } from "./theme";

export { postTarget, sameOrigin };

export type NotesMessage =
  | { type: "position"; slide: number; step: number }
  | { type: "hello" }
  | { type: "go"; id: string; slide: number; step: number; how: "next" | "previous" | "jump" }
  | { type: "pointer"; slide: number; x: number | null; y: number | null }
  | { type: "strokes"; slide: number; strokes: Stroke[] }
  | { type: "blank"; mode: BlankMode };

const TYPES = new Set(["position", "hello", "go", "pointer", "strokes", "blank"]);

interface Envelope {
  stagekit: "notes";
  channel: string;
  message: NotesMessage;
}

/** How many `go` ids a channel remembers (a duplicate arrives within moments of the original). */
const SEEN_LIMIT = 512;

export class NotesChannel {
  private readonly channel: BroadcastChannel | null;
  private readonly seen = new Set<string>();
  private readonly listeners: ((message: NotesMessage) => void)[] = [];
  /** The other window when this one opened it or was opened by it: the only window messages are taken from. */
  peer: Window | null = null;
  private readonly onWindowMessage = (event: MessageEvent) => {
    if (!this.peer || event.source !== this.peer || !sameOrigin(event)) return;
    this.receive(event.data);
  };

  constructor(private readonly name: string) {
    this.channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(name) : null;
    if (this.channel) this.channel.onmessage = (event) => this.receive(event.data);
    if (typeof window !== "undefined") window.addEventListener("message", this.onWindowMessage);
  }

  /** Deliver one envelope to the listeners (both transports land here). */
  private receive(data: unknown): void {
    const envelope = data as Envelope | null;
    if (envelope?.stagekit !== "notes" || envelope.channel !== this.name) return;
    const message = envelope.message;
    if (!message || typeof message !== "object" || !TYPES.has(message.type)) return;
    if (message.type === "go") {
      if (typeof message.id !== "string" || this.seen.has(message.id)) return;
      this.seen.add(message.id);
      if (this.seen.size > SEEN_LIMIT) this.seen.delete(this.seen.values().next().value!);
    }
    for (const listener of this.listeners) listener(message);
  }

  on(listener: (message: NotesMessage) => void): void {
    this.listeners.push(listener);
  }

  send(message: NotesMessage): void {
    const envelope: Envelope = { stagekit: "notes", channel: this.name, message };
    this.channel?.postMessage(envelope);
    if (this.peer && !this.peer.closed) this.peer.postMessage(envelope, postTarget());
  }

  close(): void {
    this.channel?.close();
    if (typeof window !== "undefined") window.removeEventListener("message", this.onWindowMessage);
  }
}

/** The channel name of a document (one per page and title). */
export function notesChannelName(doc: StagekitDocument): string {
  return `stagekit:${location.pathname}:${doc.title}`;
}

/** Open the presenter view of the current page. */
export function openNotesWindow(): Window | null {
  const url = new URL(location.href);
  url.searchParams.set("notes", "1");
  return window.open(url.toString(), "stagekit-notes", "width=1280,height=800");
}

/** A position from a message, checked against the document (a step above `N` means `N`); null when invalid. */
export function checkedPosition(message: { slide: unknown; step: unknown }, counts: readonly number[]): DeckPosition | null {
  const { slide, step } = message;
  if (typeof slide !== "number" || !Number.isInteger(slide) || slide < 0 || slide >= counts.length) return null;
  if (typeof step !== "number" || !Number.isInteger(step) || step < 0) return null;
  return { slide, step: Math.min(step, counts[slide]) };
}

function wallClock(date: Date): string {
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

const NAVIGATION: Record<string, "next" | "previous"> = {
  ArrowRight: "next",
  ArrowDown: "next",
  PageDown: "next",
  ArrowLeft: "previous",
  ArrowUp: "previous",
  PageUp: "previous",
};

/** Copy text to the clipboard, or select it in its field when the clipboard is not available. */
function copyText(text: string, field: HTMLTextAreaElement | null): void {
  const fallback = () => {
    field?.focus();
    field?.select();
    try {
      document.execCommand("copy");
    } catch {
      // the text stays selected for the user to copy
    }
  };
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).catch(fallback);
  else fallback();
}

/** The end of a rehearsal: the timings as a table, as JSON and as a Python snippet. */
const RehearsalResult = defineComponent({
  name: "SkRehearsalResult",
  props: {
    timings: { type: Object as PropType<Timings>, required: true },
  },
  emits: ["close"],
  setup(props, { emit }) {
    const json = timingsJson(props.timings);
    const snippet = timingsSnippet(props.timings);
    const download = URL.createObjectURL?.(new Blob([json], { type: "application/json" })) ?? "";
    onBeforeUnmount(() => download && URL.revokeObjectURL(download));
    const jsonField = shallowRef<HTMLTextAreaElement | null>(null);
    const pyField = shallowRef<HTMLTextAreaElement | null>(null);
    const keep = (event: MouseEvent) => event.preventDefault();
    return () =>
      h("div", { class: "sk-rehearsal", role: "dialog", "aria-label": "Rehearsal timings" }, [
        h("h2", { class: "sk-rehearsal-title" }, "Rehearsal"),
        h("table", { class: "sk-rehearsal-table" }, [
          h("thead", [h("tr", [h("th", "Slide"), h("th", "Seconds"), h("th", "At each stop")])]),
          h(
            "tbody",
            props.timings.slides.map((slide, index) =>
              h("tr", { key: slide.name }, [
                h("td", `${index + 1} ${slide.name}`),
                h("td", { class: "sk-num" }, slide.seconds.toFixed(1)),
                h("td", { class: "sk-num" }, slide.stops.map((s) => s.toFixed(1)).join("  ")),
              ]),
            ),
          ),
        ]),
        h("label", { class: "sk-rehearsal-label" }, ["JSON (", h("code", "deck.apply_timings(path)"), ")"]),
        h("textarea", { ref: jsonField, class: "sk-rehearsal-json", readonly: true, rows: 6, spellcheck: false, value: json }),
        h("label", { class: "sk-rehearsal-label" }, "Python"),
        h("textarea", { ref: pyField, class: "sk-rehearsal-python", readonly: true, rows: 3, spellcheck: false, value: snippet }),
        h("div", { class: "sk-rehearsal-actions" }, [
          h("button", { type: "button", onMousedown: keep, onClick: () => copyText(json, jsonField.value) }, "Copy JSON"),
          h("button", { type: "button", onMousedown: keep, onClick: () => copyText(snippet, pyField.value) }, "Copy Python"),
          download ? h("a", { href: download, download: "timings.json", class: "sk-rehearsal-save" }, "Save timings.json") : null,
          h("button", { type: "button", onMousedown: keep, onClick: () => emit("close") }, "Close"),
        ]),
      ]);
  },
});

/**
 * What the presenter view keeps when it is mounted again with a new document (a live page whose
 * script changed reloads it: boot.ts): the elapsed time, the time per slide, the rehearsal, and the
 * last position the deck named.
 */
export interface PresenterSession {
  stopwatch: Stopwatch;
  perSlide: Ledger;
  rehearsal: Rehearsal | null;
  position: DeckPosition | null;
}

/** A new presenter session: the elapsed time starts now. */
export function presenterSession(now = performance.now()): PresenterSession {
  return { stopwatch: new Stopwatch(now), perSlide: new Ledger(), rehearsal: null, position: null };
}

/** The presenter view (`?notes=1`). */
export const NotesView = defineComponent({
  name: "SkNotes",
  props: {
    doc: { type: Object as PropType<StagekitDocument>, required: true },
    initial: { type: Object as PropType<DeckPosition>, required: true },
    /** Clocks and rehearsal kept across a reload of the document (default: a new session). */
    session: { type: Object as PropType<PresenterSession | null>, default: null },
    /** Called once both pictures are drawn at the positions they show (shot mode sets the ready flag). */
    onPictured: { type: Function as PropType<() => void>, default: null },
  },
  setup(props) {
    const doc = props.doc;
    const counts = lastStops(doc);
    const loop = doc.loop === true;
    const planned = doc.slides.map((s) => s.time);
    const sizes = toolSizes(doc);
    const clock = () => performance.now();
    const session = props.session ?? presenterSession(clock());
    // first mounted (not mounted again after a reload): the time on the slide counts from now
    const first = session.position === null;
    const position = ref<DeckPosition>(checkedPosition(session.position ?? props.initial, counts) ?? { slide: 0, step: 0 });
    session.position = position.value;
    const stopwatch = session.stopwatch;
    const elapsed = () => stopwatch.elapsed(clock());
    const perSlide = session.perSlide;
    if (first) perSlide.move(String(position.value.slide), elapsed());
    const now = ref(Date.now());
    const running = ref(stopwatch.running);
    const tool = ref<Tool>(null);
    const blank = ref<BlankMode>(null);
    const strokes = new StrokeStore();
    const local = shallowRef<CanvasPoint | null>(null);
    const remote = shallowRef<{ slide: number; point: CanvasPoint } | null>(null);
    const rehearsal = session.rehearsal ?? new Rehearsal(doc);
    rehearsal.setDocument(doc);
    session.rehearsal = rehearsal;
    const rehearsing = ref(rehearsal.active);
    const result = shallowRef<Timings | null>(null);
    const channel = new NotesChannel(notesChannelName(doc));
    channel.peer = (window.opener as Window | null) ?? null;
    const send = (message: NotesMessage) => channel.send(message);
    const pointer = new PointerSender(send);
    const sendStrokes = (slide: number) => send({ type: "strokes", slide, strokes: strokes.snapshot(slide) });
    const strokeThrottle = frameThrottle<number>(sendStrokes);
    const href = location.href;

    function endStroke(): void {
      const slide = strokes.end();
      if (slide === null) return;
      strokeThrottle.cancel();
      sendStrokes(slide);
    }

    function arrive(at: DeckPosition): void {
      const t = elapsed();
      const moved = at.slide !== position.value.slide;
      position.value = at;
      session.position = at;
      perSlide.move(String(at.slide), t);
      rehearsal.position(at, t);
      if (!moved) return;
      endStroke();
      if (remote.value && remote.value.slide !== at.slide) remote.value = null;
      if (tool.value === "laser" && local.value) pointer.move(at.slide, local.value);
    }

    channel.on((message) => {
      if (message.type === "position") {
        const at = checkedPosition(message, counts);
        if (at) arrive(at);
      } else if (message.type === "pointer") {
        const point = pointerOf(message);
        remote.value = point && Number.isInteger(message.slide) ? { slide: message.slide, point } : null;
      } else if (message.type === "strokes") {
        if (Number.isInteger(message.slide) && message.slide >= 0 && message.slide < doc.slides.length) {
          strokes.replace(message.slide, cleanStrokes(message.strokes));
        }
      } else if (message.type === "blank") {
        blank.value = blankMode(message.mode);
      }
    });

    // -- navigation, tools, timer ------------------------------------------------------------

    const go = (how: "next" | "previous") => {
      // the deck applies next / previous itself (loop included); the target only describes it
      const target = (how === "next" ? nextPosition(position.value, counts, loop) : previousPosition(position.value, counts, loop)) ?? position.value;
      send({ type: "go", id: goId(), slide: target.slide, step: target.step, how });
    };
    const jump = (slide: number, step: number) => send({ type: "go", id: goId(), slide, step, how: "jump" });

    function setTool(next: Tool): void {
      if (tool.value === next) return;
      if (tool.value === "laser") {
        local.value = null;
        pointer.hide(position.value.slide);
      }
      if (tool.value === "pen") endStroke();
      tool.value = next;
    }

    function toolCommand(key: string): boolean {
      const result = toolKey(key, { tool: tool.value, blank: blank.value });
      if (!result) return false;
      setTool(result.state.tool);
      if (result.state.blank !== blank.value) {
        blank.value = result.state.blank; // the deck answers with its own state
        send({ type: "blank", mode: result.state.blank });
      }
      const slide = position.value.slide;
      if (result.op === "undo" && strokes.undo(slide)) sendStrokes(slide);
      if (result.op === "clear" && strokes.clear(slide)) sendStrokes(slide);
      return true;
    }

    const toggleTimer = () => {
      stopwatch.toggle(clock());
      running.value = stopwatch.running;
      now.value = Date.now();
    };
    const resetTimer = () => {
      if (rehearsing.value) return;
      stopwatch.reset(clock());
      perSlide.reset(0);
      now.value = Date.now();
    };

    function startRehearsal(): void {
      stopwatch.reset(clock());
      stopwatch.resume(clock());
      running.value = true;
      perSlide.reset(0);
      perSlide.move("0", 0);
      rehearsal.start(0, { slide: 0, step: 0 });
      rehearsing.value = true;
      result.value = null;
      jump(0, 0);
    }

    function stopRehearsal(): void {
      result.value = rehearsal.stop(elapsed());
      rehearsing.value = false;
    }

    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as Element | null;
      if (target instanceof Element && target.closest("input, select, textarea, [contenteditable]")) return;
      const key = event.key;
      if (key === "Escape" && result.value) result.value = null; // closes the rehearsal timings first
      else if (NAVIGATION[key]) go(NAVIGATION[key]);
      else if (key === " " && !(target instanceof Element && target.closest("button, a"))) go(event.shiftKey ? "previous" : "next");
      else if (key === "Home") jump(0, 0);
      else if (key === "End") jump(counts.length - 1, counts[counts.length - 1]);
      else if (!toolCommand(key)) return;
      event.preventDefault();
    };

    // -- pointing and drawing on the current-state picture ------------------------------------

    const handlers: InkHandlers = {
      down(point) {
        strokes.begin(position.value.slide, point[0], point[1]);
        strokeThrottle.push(position.value.slide);
      },
      move(point) {
        const slide = strokes.drawing;
        if (slide !== null && strokes.extend(point[0], point[1])) strokeThrottle.push(slide);
      },
      up: endStroke,
    };
    const onPictureMove = (event: PointerEvent) => {
      if (tool.value !== "laser") return;
      const point = clientToCanvas(event.clientX, event.clientY, (event.currentTarget as Element).getBoundingClientRect(), doc.size);
      local.value = point;
      if (point) pointer.move(position.value.slide, point);
      else pointer.hide(position.value.slide);
    };
    const onPictureLeave = () => {
      if (tool.value !== "laser") return;
      local.value = null;
      pointer.hide(position.value.slide);
    };

    // the position in the page's own hash: on load (props.initial) and when the hash changes
    const onHash = () => {
      const at = parseHash(location.hash, doc.slides.map((s) => s.name), counts);
      if (at.slide !== position.value.slide || at.step !== position.value.step) arrive(at);
    };

    // both pictures drawn where they should be: the presenter view is complete
    const pictured = { now: false, next: false, told: false };
    const drawn = (which: "now" | "next") => (value: boolean) => {
      pictured[which] = value;
      if (pictured.now && pictured.next && !pictured.told && props.onPictured) {
        pictured.told = true;
        props.onPictured();
      }
    };

    let timer = 0;
    onMounted(() => {
      document.title = `Presenter: ${doc.title}`;
      window.addEventListener("keydown", onKey);
      window.addEventListener("hashchange", onHash);
      timer = window.setInterval(() => (now.value = Date.now()), 500);
      send({ type: "hello" });
    });
    onBeforeUnmount(() => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("hashchange", onHash);
      window.clearInterval(timer);
      setTool(null);
      channel.close();
    });

    // -- view ---------------------------------------------------------------------------------

    const slide = computed(() => doc.slides[position.value.slide]);
    const notes = computed(() => renderMarkdown(slide.value?.notes ?? ""));
    const upcoming = computed(() => nextPosition(position.value, counts, loop));
    const upcomingText = computed(() => {
      const next = upcoming.value;
      if (!next) return "End of the deck";
      if (next.slide === position.value.slide) return `Stop ${next.step} / ${counts[next.slide]} on this slide`;
      const s = doc.slides[next.slide];
      return `Slide ${next.slide + 1}: ${s.title || s.name}`;
    });
    const keep = (event: MouseEvent) => event.preventDefault(); // buttons never take the keyboard focus

    const button = (label: string, title: string, onClick: () => void, pressed?: boolean, disabled = false): VNode =>
      h(
        "button",
        {
          type: "button",
          class: ["sk-presenter-button", { "sk-on": pressed }],
          title,
          "aria-pressed": pressed === undefined ? undefined : String(pressed),
          disabled,
          onMousedown: keep,
          onClick,
        },
        label,
      );

    // the input layer over the current-state picture: its own component, so pointing and drawing
    // re-render only it
    const Overlay = defineComponent({
      name: "SkPresenterInk",
      setup: () => () => {
        const at = position.value.slide;
        const other = remote.value && remote.value.slide === at ? remote.value.point : null;
        return h(
          "div",
          { class: ["sk-presenter-input", `sk-presenter-tool-${tool.value ?? "none"}`], onPointermove: onPictureMove, onPointerleave: onPictureLeave },
          [
            h(InkLayer, {
              size: doc.size,
              strokes: strokes.strokes(at),
              dots: [tool.value === "laser" ? local.value : null, other],
              penWidth: sizes.penWidth,
              pointerSize: sizes.pointerSize,
              pen: tool.value === "pen",
              handlers,
            }),
            blank.value ? h("div", { class: ["sk-presenter-veil", `sk-blank-${blank.value}`] }) : null,
          ],
        );
      },
    });
    const overlay = { default: () => h(Overlay) };

    return () => {
      void now.value; // re-render with the clock
      const t = elapsed();
      const at = position.value;
      const plan = planned[at.slide];
      const onSlide = perSlide.total(String(at.slide), t);
      const behind = behindBy(planned, at.slide, onSlide / 1000, t / 1000);
      const over = typeof plan === "number" && onSlide / 1000 > plan;
      return h("div", { class: ["sk-presenter", `sk-theme-${doc.theme.base}`], style: themeVars(doc.theme) }, [
        h("header", { class: "sk-presenter-head" }, [
          h("span", { class: "sk-presenter-count", "data-sk-count": "slide" }, `Slide ${at.slide + 1} / ${doc.slides.length}`),
          h("span", { class: "sk-presenter-count", "data-sk-count": "stop" }, `Stop ${at.step} / ${counts[at.slide] ?? 0}`),
          blank.value ? h("span", { class: "sk-presenter-badge" }, `${blank.value === "black" ? "Black" : "White"} screen`) : null,
          rehearsing.value ? h("span", { class: "sk-presenter-badge" }, "Rehearsing") : null,
          h("span", { class: "sk-presenter-spacer" }),
          h("span", { class: ["sk-presenter-elapsed", { "sk-paused": !running.value }], "data-sk-time": "elapsed" }, formatDuration(t / 1000)),
          button(running.value ? "Pause" : "Resume", "Pause or resume the elapsed time", toggleTimer, !running.value),
          button("Reset", "Set the elapsed time to 0", resetTimer, undefined, rehearsing.value),
          h("span", { class: "sk-presenter-clock" }, wallClock(new Date(now.value))),
        ]),
        h("section", { class: "sk-presenter-slot sk-presenter-now" }, [
          h(Picture, { doc, href, position: at, label: "Current state", onDrawn: drawn("now") }, overlay),
        ]),
        h("aside", { class: "sk-presenter-side" }, [
          h("div", { class: "sk-presenter-slot sk-presenter-next" }, [h(Picture, { doc, href, position: upcoming.value, label: "Next state", onDrawn: drawn("next") })]),
          h("div", { class: "sk-presenter-upcoming" }, [h("span", { class: "sk-presenter-label" }, "Next: "), upcomingText.value]),
          h("h1", { class: "sk-presenter-title" }, slide.value?.title || slide.value?.name || ""),
          h("div", { class: "sk-presenter-notes", innerHTML: notes.value || '<p class="sk-presenter-empty">No notes.</p>' }),
        ]),
        h("footer", { class: "sk-presenter-foot" }, [
          h("span", { class: ["sk-presenter-pace", { "sk-over": over }], "data-sk-time": "slide" }, [
            "This slide ",
            h("strong", formatDuration(onSlide / 1000)),
            typeof plan === "number" ? ` / ${formatDuration(plan)}` : "",
          ]),
          behind === null ? null : h("span", { class: ["sk-presenter-pace", { "sk-over": behind >= 1 }], "data-sk-time": "pace" }, formatPace(behind)),
          h("span", { class: "sk-presenter-spacer" }),
          h("span", { class: "sk-presenter-tools" }, [
            button("Laser", "Laser pointer (l)", () => toolCommand("l"), tool.value === "laser"),
            button("Pen", "Pen (p)", () => toolCommand("p"), tool.value === "pen"),
            button("Undo", "Remove the last stroke (e)", () => toolCommand("e")),
            button("Clear", "Clear the slide's strokes (c)", () => toolCommand("c")),
            button("Black", "Black screen (b)", () => toolCommand("b"), blank.value === "black"),
            button("White", "White screen (w)", () => toolCommand("w"), blank.value === "white"),
          ]),
          rehearsing.value
            ? button("Stop rehearsal", "Stop and show the timings", stopRehearsal, true)
            : button("Rehearse", "Record the time at each position, from the first slide", startRehearsal),
        ]),
        result.value ? h(RehearsalResult, { timings: result.value, onClose: () => (result.value = null) }) : null,
      ]);
    };
  },
});
