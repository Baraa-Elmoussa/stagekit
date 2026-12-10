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
  watch,
  type PropType,
} from "vue";
import type { StagekitDocument, Transition } from "@/contract/types";
import { paramAnimator } from "./animate";
import type { BufferCache } from "./buffers";
import { anyBusy, busyEnd, clock } from "./capture";
import { carriedParams, elementState, formatHash, hiddenElements, lastStops, parseHash, slideStops, stopDuration, stopSchedule, stopStepList, stopSteps, walkNodes, type DeckPosition } from "./deck";
import { EffectEngine, type EffectHost } from "./effects";
import { NotesChannel, notesChannelName, openNotesWindow } from "./notes";
import { Overview } from "./overview";
import { createDeckTools } from "./presenter";
import type { ReportLevel } from "./registry";
import { dependencies } from "./resolve";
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
  /** The slide (0-based) and the position on it (stops completed). */
  position(): DeckPosition;
  next(): Promise<void>;
  previous(): Promise<void>;
  /** Jump to a slide (0-based) and position. */
  go(slide: number, step: number): Promise<void>;
  contexts(): ReadonlyMap<number, SlideContext>;
  /**
   * Press next or previous now (the capture clock's `play`): returns the seconds until what it
   * started, and what still plays from before, has finished (0 when the key does nothing).
   */
  press(delta: 1 | -1): number;
  /**
   * Finish whatever plays and open a position without a transition (the capture clock's `goto`, a
   * presenter picture): the params get the values a talk from the start has there (`carriedParams`),
   * then the slide is arrived at, or with `enter` (position 0) entered forward: stop 0 plays from now.
   */
  arrive(slide: number, step: number, enter?: boolean): Promise<void>;
  /** How many times next went from the last slide to the first through `loop`. */
  wraps(): number;
  /** Resolves once every queued navigation has been done. */
  settled(): Promise<void>;
  /** Finish what plays now: the transition, tweens, effects and the steps of the stop still waiting (a live reload). */
  finish(): void;
  /** Nothing plays or waits to play (tweens, effects, steps, transitions, an `advance` wait, Time playback without loop). */
  idle(): boolean;
  /**
   * Start the Time playback of every `time` param the current slide uses (a `controls` element of
   * the slide lists it, or a prop of one of its elements reads it) that does not play yet, as its
   * play button would; returns their names in document order (the capture clock's `playTime`).
   */
  playTime(): string[];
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
    /** Capture clock (?capture=1): plays as when presenting, but no input navigates and no presenter tool or notes channel runs. */
    capture: { type: Boolean, default: false },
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
    // positions count stops (contract section 5): the last position of each slide
    const counts = lastStops(doc);
    const last = doc.slides.length - 1;
    const loop = deck && doc.loop === true;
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
    const notes = props.shot || props.capture ? null : new NotesChannel(notesChannelName(doc));
    // presenter tools (laser, pen, blank screen): deck mode only, never in shot mode
    const tools = deck && !props.shot && !props.capture ? createDeckTools({ doc, channel: notes, slide: () => position.value.slide }) : null;
    /** The `advance` wait (contract section 5, "Advance and loop"). */
    let advanceTimer: number | null = null;
    /** Navigations queued and not done yet. */
    let queued = 0;
    /** When the running slide transition ends (ms). */
    let transitionEnd = -Infinity;
    /** How many times next wrapped from the last slide to the first (`loop`). */
    let wraps = 0;

    const report = (level: ReportLevel, message: string, element?: string) => props.report(level, message, element);

    // effects write the wrappers of the mounted slides
    const effectHost: EffectHost = {
      size: () => doc.size,
      measure(slide, name) {
        const context = contexts.get(slide);
        const wrapper = context?.wrappers.get(name);
        if (!context || !wrapper) return null;
        const wrapperBox = context.box(wrapper);
        return { wrapper, box: context.instances.get(name)?.box() ?? wrapperBox, wrapperBox };
      },
      baseOpacity(slide, name) {
        const opacity = contexts.get(slide)?.instances.get(name)?.props.value.opacity;
        return typeof opacity === "number" ? opacity : 1;
      },
      setHidden: (slide, name, hidden) => contexts.get(slide)?.setHidden(name, hidden),
      setFactor(slide, name, factor) {
        const map = contexts.get(slide)?.effectOpacity;
        if (!map) return;
        if (factor === 1) map.delete(name);
        else map.set(name, factor);
      },
      moved: (slide) => contexts.get(slide)?.touch(),
      unclip(slide, name, on) {
        const context = contexts.get(slide);
        const layer = context?.layer.value;
        for (let el = context?.wrappers.get(name)?.parentElement ?? null; el && el !== layer; el = el.parentElement) {
          if (!el.classList.contains("sk-el")) continue;
          const count = (unclipped.get(el) ?? 0) + (on ? 1 : -1);
          if (count > 0) unclipped.set(el, count);
          else unclipped.delete(el);
          el.classList.toggle("sk-unclip", count > 0);
        }
      },
    };
    /** Ancestor wrappers that an effect moves out of -> how many effects do. */
    const unclipped = new WeakMap<Element, number>();
    const effects = new EffectEngine(effectHost);

    const engine = new StepEngine({
      document: () => doc,
      animator,
      instances: (index) => contexts.get(index)?.instances,
      report,
      changed: () => contexts.get(position.value.slide)?.touch(),
      effects,
    });

    /** Steps applied at a position of a slide. */
    const stepsAt = (slide: number, p: number) => stopSteps(doc.slides[slide], Math.max(0, Math.min(counts[slide], p)));

    function contextFor(index: number): SlideContext {
      let context = contexts.get(index);
      if (!context) {
        const steps = stepsAt(index, slideSteps.get(index) ?? 0);
        context = createSlideContext({
          index,
          doc,
          store: props.store,
          buffers: props.buffers,
          shot: props.shot,
          report,
          initial: (name) => elementState(doc, index, stepsAt(index, slideSteps.get(index) ?? 0), name),
          hidden: hiddenElements(doc.slides[index], steps),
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

    /** How a slide is changed: entered forward (stop 0 plays after the transition), across the loop seam, or cut. */
    interface Change {
      enter?: boolean;
      wrap?: boolean;
      cut?: boolean;
    }

    function transitionKind(from: number, to: number, how: Change = {}): Transition {
      if (props.shot || how.cut) return "none";
      // the pair across the loop seam uses the first slide's transition, in both directions
      if (how.wrap) return doc.slides[0]?.transition ?? "none";
      return doc.slides[Math.max(from, to)]?.transition ?? "none";
    }

    function transitionSeconds(kind: Transition): number {
      if (kind === "none") return 0;
      return kind === "morph" ? tokens["morph-duration"] : tokens["transition-duration"];
    }

    // -- advance (contract section 5, "Advance and loop") -------------------------------------------

    function disarmAdvance(): void {
      if (advanceTimer !== null) clock.clearTimer(advanceTimer);
      advanceTimer = null;
    }

    /**
     * When everything that plays on the slide ends (ms), by the clock and not by frames: the steps and
     * effects (their scheduled ends), the transition, and what is marked busy (a video's cue
     * playback): what `play()` counts.
     */
    function playingEnd(): number {
      return Math.max(engine.endTime(), transitionEnd, busyEnd());
    }

    /** A blank screen or the overview is shown: the `advance` wait does not run (contract section 5). */
    function paused(): boolean {
      return overview.value || (tools?.blank() ?? null) !== null;
    }

    /**
     * At the last position of a slide with `advance`: go next `advance` seconds after nothing of its
     * last stop plays any more. Decided by time: when the wait is due, what was to play has ended by
     * the clock whether or not a frame has drawn its end yet; something that ends later (a step
     * hurried in, a cue playback still running) moves the wait to `advance` seconds after its end.
     */
    function armAdvance(): void {
      disarmAdvance();
      if (!deck || props.shot) return;
      const { slide, step } = position.value;
      const wait = doc.slides[slide]?.advance;
      if (typeof wait !== "number" || step !== counts[slide] || (slide === last && !loop)) return;
      if (transition) return; // armed again when the transition ends and stop 0 has started
      if (paused()) return; // armed again, from zero, when the blank screen or the overview is left
      const now = clock.now();
      const end = Math.max(now, playingEnd());
      advanceTimer = clock.setTimer(
        () => {
          advanceTimer = null;
          const here = position.value;
          if (here.slide !== slide || here.step !== step || paused()) return;
          if (playingEnd() > clock.now() + 1e-6) armAdvance();
          else void next();
        },
        end + wait * 1000 - now,
      );
    }

    async function changeSlide(target: number, step: number, direction: 1 | -1, how: Change = {}): Promise<void> {
      disarmAdvance();
      finishTransition();
      const from = position.value.slide;
      const enter = how.enter === true && !props.shot;
      engine.finishAll();
      animator.pauseAll();
      slideSteps.set(target, step);
      const fromContext = target === from ? undefined : contexts.get(from);
      const fresh = !contexts.has(target);
      const toContext = contextFor(target);
      if (fresh) await nextTick();
      const kind = fromContext ? transitionKind(from, target, how) : "none";
      const capture = kind === "morph" && fromContext ? captureMorph(fromContext) : null;
      // the store is global: the outgoing slide keeps showing its own state until it is gone
      fromContext?.freeze();
      // entered forward: state(0) at once, then stop 0 plays from the end of the transition
      engine.arrive(target, enter ? 0 : stepsAt(target, step));
      setPosition({ slide: target, step });
      shown.add(target);
      await nextTick();
      fromContext?.leaveAll();
      toContext.enterAll();
      const done = (time: number) => {
        transition = null;
        if (position.value.slide !== from) shown.delete(from);
        fromContext?.thaw();
        settle();
        if (enter && position.value.slide === target) engine.playStop(target, 0, "forward", time);
        armAdvance();
      };
      if (kind === "none" || !fromContext) {
        done(clock.now());
        return;
      }
      transitionEnd = clock.now() + transitionSeconds(kind) * 1000;
      transition = runTransition({
        kind,
        from: fromContext,
        to: toContext,
        direction,
        duration: transitionSeconds(kind),
        capture,
        onDone: done,
      });
    }

    /** Next or previous within the slide (a click; contract section 5 says what it does while a stop plays). */
    function moveWithin(delta: 1 | -1): void {
      disarmAdvance();
      finishTransition();
      const { slide, step } = position.value;
      const to = step + delta;
      // shot mode (and the presenter's pictures) never tweens: the position is arrived at
      if (props.shot) engine.arrive(slide, stepsAt(slide, to));
      else if (delta > 0) engine.click(slide, to, "forward");
      else engine.click(slide, step, "backward");
      setPosition({ slide, step: to });
      armAdvance();
    }

    async function move(delta: 1 | -1): Promise<void> {
      const { slide, step } = position.value;
      if (delta > 0) {
        if (step < counts[slide]) moveWithin(1);
        else if (slide < last) await changeSlide(slide + 1, 0, 1, { enter: true });
        else if (loop) {
          wraps++;
          await changeSlide(0, 0, 1, { enter: true, wrap: true });
        }
      } else if (step > 0) moveWithin(-1);
      else if (slide > 0) await changeSlide(slide - 1, counts[slide - 1], -1);
      else if (loop) await changeSlide(last, counts[last], -1, { wrap: true });
    }

    async function jump(slide: number, step: number, how: Change = {}): Promise<void> {
      slide = Math.max(0, Math.min(last, slide));
      step = Math.max(0, Math.min(counts[slide], step));
      const current = position.value;
      if (slide === current.slide) {
        if (step === current.step && !how.cut) return;
        disarmAdvance();
        finishTransition();
        engine.arrive(slide, stepsAt(slide, step));
        setPosition({ slide, step });
        armAdvance();
        return;
      }
      await changeSlide(slide, step, slide > current.slide ? 1 : -1, how);
    }

    function enqueue(task: () => Promise<void>): Promise<void> {
      queued++;
      chain = chain
        .then(task)
        .catch((error) => report("error", error instanceof Error ? error.message : String(error)))
        .finally(() => queued--);
      return chain;
    }
    const next = () => enqueue(() => move(1));
    const previous = () => enqueue(() => move(-1));
    const go = (slide: number, step: number) => enqueue(() => jump(slide, step));

    /** Seconds from `now` until nothing started so far plays (steps, effects, the transition, a video's cue playback). */
    function remaining(now: number): number {
      return Math.max(0, Math.max(engine.endTime(), transitionEnd, busyEnd()) - now) / 1000;
    }
    /** The duration of stop 0 of a slide. */
    function stopZero(slide: number): number {
      return stopDuration(stopSchedule(stopStepList(doc.slides[slide], 0)));
    }

    function press(delta: 1 | -1): number {
      if (!deck) return 0;
      const now = clock.now();
      const { slide, step } = position.value;
      const within = delta > 0 ? step < counts[slide] : step > 0;
      if (within && queued === 0) {
        moveWithin(delta);
        return remaining(now);
      }
      if (within) {
        void (delta > 0 ? next() : previous());
        const p = delta > 0 ? step + 1 : step;
        return stopDuration(stopSchedule(stopStepList(doc.slides[slide], Math.min(p, slideStops(doc.slides[slide]).length - 1))));
      }
      let target: number | null = null;
      let wrap = false;
      if (delta > 0) target = slide < last ? slide + 1 : loop ? ((wrap = true), 0) : null;
      else target = slide > 0 ? slide - 1 : loop ? ((wrap = true), last) : null;
      if (target === null) return 0;
      void (delta > 0 ? next() : previous());
      const seconds = target === slide ? 0 : transitionSeconds(transitionKind(slide, target, { wrap }));
      return seconds + (delta > 0 ? stopZero(target) : 0);
    }

    /** Set every param to the value a talk presented from the start has on reaching a slide. */
    function carry(slide: number): void {
      for (const [name, value] of Object.entries(carriedParams(doc, slide))) {
        if (!props.store.has(name)) continue;
        try {
          props.store.set(name, value);
        } catch (error) {
          report("error", error instanceof Error ? error.message : String(error));
        }
      }
    }

    /** Open a position (a page that opens there: the capture `goto`, a presenter picture): see StageApi.arrive. */
    function arriveAt(slide: number, step: number, enter = false): Promise<void> {
      return enqueue(async () => {
        disarmAdvance();
        finishTransition();
        engine.finishAll();
        animator.pauseAll();
        slide = Math.max(0, Math.min(last, slide));
        step = Math.max(0, Math.min(counts[slide], step));
        carry(slide);
        enter = enter && step === 0 && !props.shot;
        if (slide !== position.value.slide) {
          await changeSlide(slide, step, slide > position.value.slide ? 1 : -1, { cut: true, enter });
          return;
        }
        engine.arrive(slide, enter ? 0 : stepsAt(slide, step));
        setPosition({ slide, step });
        if (enter) engine.playStop(slide, 0, "forward");
        armAdvance();
      });
    }

    /** The `time` params a slide uses: listed by its `controls` elements or read by a prop of one of its elements. */
    function timeParams(slide: number): string[] {
      const names = new Set<string>();
      walkNodes(doc.slides[slide].root, (node) => {
        if (node.type === "controls") for (const name of (node.props as { params?: string[] }).params ?? []) names.add(name);
        dependencies(node.props, names);
      });
      return [...names].filter((name) => props.store.has(name) && props.store.spec(name).kind === "time");
    }

    function playTime(): string[] {
      const started = timeParams(position.value.slide).filter((name) => !animator.isPlaying(name));
      for (const name of started) animator.play(name);
      return started;
    }

    function idle(): boolean {
      if (queued > 0 || transition || advanceTimer !== null || anyBusy() || !engine.idle()) return false;
      for (const name of Object.keys(animator.playing)) {
        const spec = props.store.spec(name);
        if (spec.kind === "time" && !spec.loop) return false;
      }
      return true;
    }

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
      if (tools?.key(event.key)) {
        event.preventDefault(); // a tool key (l, p, e, c, b, w; Escape while a tool or blank screen is on)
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
      if (!start || start.interactive || !deck || props.capture || overview.value || event.button > 0 || tools?.active()) return;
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
      if (message.type === "hello") {
        notes.send({ type: "position", ...position.value });
        tools?.hello(); // then the blank screen, then the strokes of every slide that has some
      } else if (message.type === "go") {
        if (message.how === "next") void next();
        else if (message.how === "previous") void previous();
        else void go(message.slide, message.step);
      } else tools?.receive(message); // pointer, strokes, blank
    });

    props.api?.({
      position: () => position.value,
      next,
      previous,
      go,
      contexts: () => contexts,
      press,
      arrive: arriveAt,
      wraps: () => wraps,
      settled: () => chain,
      finish: () => {
        finishTransition();
        engine.finishAll();
      },
      idle,
      playTime,
    });

    onMounted(async () => {
      fit();
      window.addEventListener("resize", fit);
      if (!props.shot && !props.capture) {
        window.addEventListener("keydown", onKey);
        window.addEventListener("hashchange", onHashChange);
      }
      const start = position.value;
      slideSteps.set(start.slide, start.step);
      shown.add(start.slide);
      settle();
      await nextTick();
      // a page that opens (not a live reload, which keeps the session's values): the params a talk
      // from the start has here; at the very start of the deck, in normal mode, slide 1 is entered
      // forward, its stop 0 playing without a transition (contract section 5, "Opening at a position")
      const opening = props.keep === null;
      if (opening) carry(start.slide);
      const enter = opening && !props.shot && !props.capture && start.slide === 0 && start.step === 0 && stopStepList(doc.slides[0], 0).length > 0;
      engine.arrive(start.slide, enter ? 0 : stepsAt(start.slide, start.step));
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
      if (enter) engine.playStop(start.slide, 0, "forward");
      armAdvance();
      emit("drawn", position.value);
    });

    // the `advance` wait does not run while a blank screen or the overview is shown; it starts again from zero after
    watch(paused, (on) => {
      if (on) disarmAdvance();
      else armAdvance();
    });

    onBeforeUnmount(() => {
      disarmAdvance();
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
            chrome: deck && !props.shot && !props.capture ? `${index + 1} / ${doc.slides.length}` : "",
          }),
        );
      // the current slide is drawn above the slide it replaces
      const currentLayer = layers.findIndex((layer) => (layer.props as { context: SlideContext }).context.index === current);
      if (currentLayer >= 0) layers.push(layers.splice(currentLayer, 1)[0]);
      const error = props.status?.error ?? banner.value;
      return h(
        "div",
        {
          class: ["sk-stage", `sk-theme-${doc.theme.base}`, { "sk-shot": props.shot, "sk-capture": props.capture, "sk-app": !deck }],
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
              tools ? [...layers, tools.ink()] : layers, // strokes and pointer dots above every slide layer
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
          tools ? tools.cover() : null, // the blank screen, above everything
        ],
      );
    };
  },
});
