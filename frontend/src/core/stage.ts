// The deck engine (docs/contract.md sections 5 and 10): a fixed logical canvas scaled to the
// window, the current slide and its neighbours mounted, keyboard / click / swipe / hash navigation,
// steps through the StepEngine, transitions, overview, notes sync and full screen.

import {
  defineComponent,
  h,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowReactive,
  shallowRef,
  type PropType,
} from "vue";
import type { StagekitDocument, Transition } from "@/contract/types";
import { paramAnimator } from "./animate";
import type { BufferCache } from "./buffers";
import { elementState, formatHash, parseHash, type DeckPosition } from "./deck";
import { NotesChannel, notesChannelName, openNotesWindow } from "./notes";
import { Overview } from "./overview";
import type { ReportLevel } from "./registry";
import { createSlideContext, SlideView, type SlideContext } from "./slide";
import { StepEngine } from "./steps";
import type { ParamStore, ParamValue } from "./store";
import { themeVars } from "./theme";
import { captureMorph, runTransition, type TransitionRun } from "./transitions";

export { slideState } from "./deck";

/** Live-mode status shown in the banner (set by the transport). */
export interface StageStatus {
  error: string | null;
  connection: "static" | "connecting" | "open" | "closed";
}

/** Imperative handle of a mounted stage. */
export interface StageApi {
  position(): DeckPosition;
  next(): Promise<void>;
  previous(): Promise<void>;
  go(slide: number, step: number): Promise<void>;
  contexts(): ReadonlyMap<number, SlideContext>;
}

const INTERACTIVE = "input, select, textarea, button, a, [contenteditable], [role=slider], [role=switch], .sk-interactive";
const INTERACTIVE_TYPES = ["viewer", "plot", "controls", "custom", "video"];

function isInteractive(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest(INTERACTIVE)) return true;
  const element = target.closest<HTMLElement>(".sk-el");
  return !!element && INTERACTIVE_TYPES.includes(element.dataset.skType ?? "");
}

export const Stage = defineComponent({
  name: "SkStage",
  props: {
    doc: { type: Object as PropType<StagekitDocument>, required: true },
    store: { type: Object as PropType<ParamStore>, required: true },
    buffers: { type: Object as PropType<BufferCache>, required: true },
    shot: { type: Boolean, default: false },
    report: { type: Function as PropType<(level: ReportLevel, message: string, element?: string) => void>, required: true },
    status: { type: Object as PropType<StageStatus>, default: null },
    api: { type: Function as PropType<(api: StageApi) => void>, default: null },
    /** Param values set after the first arrival (a live reload keeps what the user had set). */
    keep: { type: Object as PropType<Record<string, ParamValue> | null>, default: null },
  },
  emits: ["drawn"],
  setup(props, { emit }) {
    const doc = props.doc;
    const deck = doc.mode === "deck";
    const names = doc.slides.map((s) => s.name);
    const counts = doc.slides.map((s) => s.steps.length);
    const last = doc.slides.length - 1;
    const tokens = doc.theme.tokens;
    const animator = paramAnimator(props.store);
    const position = shallowRef<DeckPosition>(parseHash(location.hash, names, counts));
    const contexts = shallowReactive(new Map<number, SlideContext>());
    const shown = shallowReactive(new Set<number>());
    const slideSteps = new Map<number, number>();
    const scale = ref(1);
    const offset = ref<[number, number]>([0, 0]);
    const overview = ref(false);
    const selected = ref(0);
    const banner = ref<string | null>(null);
    let transition: TransitionRun | null = null;
    let chain: Promise<void> = Promise.resolve();
    const notes = props.shot ? null : new NotesChannel(notesChannelName(doc));

    const report = (level: ReportLevel, message: string, element?: string) => props.report(level, message, element);

    const engine = new StepEngine({
      document: () => doc,
      animator,
      instances: (index) => contexts.get(index)?.instances,
      report,
      changed: () => contexts.get(position.value.slide)?.touch(),
    });

    function contextFor(index: number): SlideContext {
      let context = contexts.get(index);
      if (!context) {
        context = createSlideContext({
          index,
          doc,
          store: props.store,
          buffers: props.buffers,
          shot: props.shot,
          report,
          initial: (name) => elementState(doc, index, slideSteps.get(index) ?? 0, name),
        });
        contexts.set(index, context);
      }
      return context;
    }

    function wanted(center: number): number[] {
      if (props.shot || !deck) return [center];
      return [center - 1, center, center + 1].filter((i) => i >= 0 && i <= last);
    }

    /** Mount the neighbours of the current slide, unmount the rest. */
    function settle(): void {
      const center = position.value.slide;
      const keep = wanted(center);
      for (const index of [...contexts.keys()]) {
        if (!keep.includes(index) && !shown.has(index)) {
          contexts.delete(index);
          slideSteps.delete(index);
        }
      }
      for (const index of keep) {
        if (contexts.has(index)) continue;
        // a neighbour starts in the state it is entered with: the end before, the start after
        if (!slideSteps.has(index)) slideSteps.set(index, index < center ? counts[index] : 0);
        contextFor(index);
      }
    }

    function writeHash(): void {
      if (props.shot) return;
      const hash = formatHash(position.value);
      if (location.hash !== hash) history.replaceState(history.state, "", hash);
    }

    function setPosition(next: DeckPosition): void {
      position.value = next;
      slideSteps.set(next.slide, next.step);
      writeHash();
      notes?.send({ type: "position", slide: next.slide, step: next.step });
    }

    function finishTransition(): void {
      transition?.finish();
      transition = null;
    }

    function transitionKind(from: number, to: number): Transition {
      if (props.shot) return "none";
      return doc.slides[Math.max(from, to)]?.transition ?? "none";
    }

    async function changeSlide(target: number, step: number, direction: 1 | -1): Promise<void> {
      finishTransition();
      const from = position.value.slide;
      engine.finishAll();
      animator.pauseAll();
      slideSteps.set(target, step);
      const fromContext = contexts.get(from);
      const fresh = !contexts.has(target);
      const toContext = contextFor(target);
      if (fresh) await nextTick();
      const kind = fromContext ? transitionKind(from, target) : "none";
      const capture = kind === "morph" && fromContext ? captureMorph(fromContext) : null;
      // the store is global: the outgoing slide keeps showing its own state until it is gone
      fromContext?.freeze();
      engine.arrive(target, step);
      setPosition({ slide: target, step });
      shown.add(target);
      await nextTick();
      fromContext?.leaveAll();
      toContext.enterAll();
      const done = () => {
        transition = null;
        if (position.value.slide !== from) shown.delete(from);
        fromContext?.thaw();
        settle();
      };
      if (kind === "none" || !fromContext) {
        done();
        return;
      }
      transition = runTransition({
        kind,
        from: fromContext,
        to: toContext,
        direction,
        duration: kind === "morph" ? tokens["morph-duration"] : tokens["transition-duration"],
        capture,
        onDone: done,
      });
    }

    async function move(delta: 1 | -1): Promise<void> {
      const { slide, step } = position.value;
      if (delta > 0) {
        if (step < counts[slide]) {
          finishTransition();
          engine.forward(slide, step + 1);
          setPosition({ slide, step: step + 1 });
        } else if (slide < last) await changeSlide(slide + 1, 0, 1);
      } else if (step > 0) {
        finishTransition();
        engine.backward(slide, step);
        setPosition({ slide, step: step - 1 });
      } else if (slide > 0) await changeSlide(slide - 1, counts[slide - 1], -1);
    }

    async function jump(slide: number, step: number): Promise<void> {
      slide = Math.max(0, Math.min(last, slide));
      step = Math.max(0, Math.min(counts[slide], step));
      const current = position.value;
      if (slide === current.slide) {
        if (step === current.step) return;
        finishTransition();
        engine.arrive(slide, step);
        setPosition({ slide, step });
        return;
      }
      await changeSlide(slide, step, slide > current.slide ? 1 : -1);
    }

    function enqueue(task: () => Promise<void>): Promise<void> {
      chain = chain.then(task).catch((error) => report("error", error instanceof Error ? error.message : String(error)));
      return chain;
    }
    const next = () => enqueue(() => move(1));
    const previous = () => enqueue(() => move(-1));
    const go = (slide: number, step: number) => enqueue(() => jump(slide, step));

    // -- input ------------------------------------------------------------------------------------

    function toggleFullscreen(): void {
      if (document.fullscreenElement) void document.exitFullscreen();
      else void document.documentElement.requestFullscreen?.().catch(() => undefined);
    }

    function openOverview(): void {
      selected.value = position.value.slide;
      overview.value = true;
    }

    function onOverviewKey(event: KeyboardEvent): boolean {
      const columns = Math.max(1, Math.min(5, Math.ceil(Math.sqrt(doc.slides.length))));
      const move = (d: number) => (selected.value = Math.max(0, Math.min(last, selected.value + d)));
      switch (event.key) {
        case "Escape":
        case "o":
          overview.value = false;
          return true;
        case "Enter":
        case " ":
          overview.value = false;
          void go(selected.value, 0);
          return true;
        case "ArrowRight":
          move(1);
          return true;
        case "ArrowLeft":
          move(-1);
          return true;
        case "ArrowDown":
          move(columns);
          return true;
        case "ArrowUp":
          move(-columns);
          return true;
      }
      return false;
    }

    function onKey(event: KeyboardEvent): void {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as Element | null;
      if (target instanceof Element && target.closest("input, select, textarea, [contenteditable], [role=slider]")) return;
      if (overview.value) {
        if (onOverviewKey(event)) event.preventDefault();
        return;
      }
      const onButton = target instanceof Element && !!target.closest("button");
      const key = event.key;
      if (key === "f") toggleFullscreen();
      else if (!deck) return;
      else if (["ArrowRight", "ArrowDown", "PageDown"].includes(key) || (key === " " && !onButton && !event.shiftKey)) void next();
      else if (["ArrowLeft", "ArrowUp", "PageUp"].includes(key) || (key === " " && !onButton && event.shiftKey)) void previous();
      else if (key === "Home") void go(0, 0);
      else if (key === "End") void go(last, counts[last]);
      else if (key === "Escape" || key === "o") openOverview();
      else if (key === "n" && notes) notes.peer = openNotesWindow();
      else return;
      event.preventDefault();
    }

    let down: { x: number; y: number; touch: boolean; interactive: boolean } | null = null;
    function onPointerDown(event: PointerEvent): void {
      down = { x: event.clientX, y: event.clientY, touch: event.pointerType === "touch", interactive: isInteractive(event.target) };
    }
    function onPointerUp(event: PointerEvent): void {
      const start = down;
      down = null;
      if (!start || start.interactive || !deck || overview.value || event.button > 0) return;
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      if (start.touch && Math.abs(dx) > 40 && Math.abs(dx) > 1.5 * Math.abs(dy)) {
        void (dx < 0 ? next() : previous());
        return;
      }
      if (Math.hypot(dx, dy) > 6) return;
      // tap or click zones: the outer 15 % of the window on each side
      const x = event.clientX / window.innerWidth;
      if (x > 0.85) void next();
      else if (x < 0.15) void previous();
    }

    function onHashChange(): void {
      const target = parseHash(location.hash, names, counts);
      void go(target.slide, target.step);
    }

    function fit(): void {
      const [w, hgt] = doc.size;
      const s = Math.min(window.innerWidth / w, window.innerHeight / hgt);
      scale.value = s;
      offset.value = [Math.round((window.innerWidth - w * s) / 2), Math.round((window.innerHeight - hgt * s) / 2)];
    }

    notes?.on((message) => {
      if (message.type === "hello") notes.send({ type: "position", ...position.value });
      else if (message.type === "go") {
        if (message.how === "next") void next();
        else if (message.how === "previous") void previous();
        else void go(message.slide, message.step);
      }
    });

    props.api?.({ position: () => position.value, next, previous, go, contexts: () => contexts });

    onMounted(async () => {
      fit();
      window.addEventListener("resize", fit);
      if (!props.shot) {
        window.addEventListener("keydown", onKey);
        window.addEventListener("hashchange", onHashChange);
      }
      const start = position.value;
      slideSteps.set(start.slide, start.step);
      shown.add(start.slide);
      settle();
      await nextTick();
      engine.arrive(start.slide, start.step);
      for (const [name, value] of Object.entries(props.keep ?? {})) {
        try {
          props.store.set(name, value);
        } catch {
          // not valid any more (an option was removed): keep the arrival value
        }
      }
      setPosition(start);
      await nextTick();
      contexts.get(start.slide)?.enterAll();
      emit("drawn", position.value);
    });

    onBeforeUnmount(() => {
      finishTransition();
      engine.cancelAll();
      animator.pauseAll();
      window.removeEventListener("resize", fit);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("hashchange", onHashChange);
      notes?.close();
    });

    return () => {
      const [w, hgt] = doc.size;
      const current = position.value.slide;
      const layers = [...contexts.keys()]
        .sort((a, b) => a - b)
        .map((index) =>
          h(SlideView, {
            key: doc.slides[index].name + ":" + index,
            context: contexts.get(index)!,
            visible: shown.has(index),
            chrome: deck && !props.shot ? `${index + 1} / ${doc.slides.length}` : "",
          }),
        );
      // the current slide is drawn above the slide it replaces
      const currentLayer = layers.findIndex((layer) => (layer.props as { context: SlideContext }).context.index === current);
      if (currentLayer >= 0) layers.push(layers.splice(currentLayer, 1)[0]);
      const error = props.status?.error ?? banner.value;
      return h(
        "div",
        {
          class: ["sk-stage", `sk-theme-${doc.theme.base}`, { "sk-shot": props.shot, "sk-app": !deck }],
          style: themeVars(doc.theme),
          onPointerdown: onPointerDown,
          onPointerup: onPointerUp,
        },
        [
          h("div", { class: "sk-viewport" }, [
            h(
              "div",
              {
                class: "sk-canvas",
                style: {
                  width: `${w}px`,
                  height: `${hgt}px`,
                  transform: `translate(${offset.value[0]}px, ${offset.value[1]}px) scale(${scale.value})`,
                },
              },
              layers,
            ),
          ]),
          overview.value
            ? h(Overview, {
                doc,
                current,
                selected: selected.value,
                onJump: (index: number) => {
                  overview.value = false;
                  void go(index, 0);
                },
                onClose: () => (overview.value = false),
              })
            : null,
          error
            ? h("div", { class: "sk-banner", role: "status" }, [
                h("span", { class: "sk-banner-text" }, error),
                h(
                  "button",
                  {
                    class: "sk-banner-close",
                    "aria-label": "Dismiss",
                    onClick: () => {
                      if (props.status) props.status.error = null;
                      banner.value = null;
                    },
                  },
                  "×",
                ),
              ])
            : null,
          props.status && props.status.connection === "closed" ? h("div", { class: "sk-connection" }, "reconnecting…") : null,
        ],
      );
    };
  },
});
