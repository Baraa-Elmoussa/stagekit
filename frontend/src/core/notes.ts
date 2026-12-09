// Speaker notes: the `?notes=1` window (current notes, next slide, a clock) and the channel that
// keeps it in step with the main window. Messages go through BroadcastChannel and, when one window
// opened the other, through postMessage too (file:// pages may not share a BroadcastChannel).
// Position messages are idempotent; commands carry an id so a duplicate is applied once.

import { computed, defineComponent, h, onBeforeUnmount, onMounted, ref, type PropType } from "vue";
import type { StagekitDocument } from "@/contract/types";
import { nextPosition, previousPosition, type DeckPosition } from "./deck";
import { renderMarkdown } from "./markdown";
import { themeVars } from "./theme";

export type NotesMessage =
  | { type: "position"; slide: number; step: number }
  | { type: "hello" }
  | { type: "go"; id: string; slide: number; step: number; how: "next" | "previous" | "jump" };

interface Envelope {
  stagekit: "notes";
  channel: string;
  message: NotesMessage;
}

export class NotesChannel {
  private readonly channel: BroadcastChannel | null;
  private readonly seen = new Set<string>();
  private readonly listeners: ((message: NotesMessage) => void)[] = [];
  /** The other window when this one opened it or was opened by it. */
  peer: Window | null = null;
  private readonly onWindowMessage = (event: MessageEvent) => this.receive(event.data);

  constructor(private readonly name: string) {
    this.channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(name) : null;
    if (this.channel) this.channel.onmessage = (event) => this.receive(event.data);
    if (typeof window !== "undefined") window.addEventListener("message", this.onWindowMessage);
  }

  private receive(data: unknown): void {
    const envelope = data as Envelope;
    if (envelope?.stagekit !== "notes" || envelope.channel !== this.name) return;
    const message = envelope.message;
    if (message.type === "go") {
      if (this.seen.has(message.id)) return;
      this.seen.add(message.id);
    }
    for (const listener of this.listeners) listener(message);
  }

  on(listener: (message: NotesMessage) => void): void {
    this.listeners.push(listener);
  }

  send(message: NotesMessage): void {
    const envelope: Envelope = { stagekit: "notes", channel: this.name, message };
    this.channel?.postMessage(envelope);
    if (this.peer && !this.peer.closed) this.peer.postMessage(envelope, "*");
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

/** Open the notes window of the current page. */
export function openNotesWindow(): Window | null {
  const url = new URL(location.href);
  url.searchParams.set("notes", "1");
  return window.open(url.toString(), "stagekit-notes", "width=960,height=720");
}

function clock(date: Date): string {
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function elapsed(ms: number): string {
  const s = Math.floor(ms / 1000);
  const mm = String(Math.floor(s / 60) % 60).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** The notes window (`?notes=1`). */
export const NotesView = defineComponent({
  name: "SkNotes",
  props: {
    doc: { type: Object as PropType<StagekitDocument>, required: true },
    initial: { type: Object as PropType<DeckPosition>, required: true },
  },
  setup(props) {
    const doc = props.doc;
    const counts = doc.slides.map((s) => s.steps.length);
    const position = ref<DeckPosition>({ ...props.initial });
    const now = ref(Date.now());
    const started = ref(Date.now());
    const channel = new NotesChannel(notesChannelName(doc));
    channel.peer = window.opener as Window | null;
    channel.on((message) => {
      if (message.type === "position") position.value = { slide: message.slide, step: message.step };
    });
    let timer = 0;
    let counter = 0;
    const go = (how: "next" | "previous") => {
      const target = how === "next" ? nextPosition(position.value, counts) : previousPosition(position.value, counts);
      if (!target) return;
      channel.send({ type: "go", id: `${Date.now()}-${counter++}`, slide: target.slide, step: target.step, how });
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (["ArrowRight", "ArrowDown", "PageDown", " "].includes(event.key)) go(event.shiftKey && event.key === " " ? "previous" : "next");
      else if (["ArrowLeft", "ArrowUp", "PageUp"].includes(event.key)) go("previous");
      else return;
      event.preventDefault();
    };
    onMounted(() => {
      document.title = `Notes: ${doc.title}`;
      window.addEventListener("keydown", onKey);
      timer = window.setInterval(() => (now.value = Date.now()), 1000);
      channel.send({ type: "hello" });
    });
    onBeforeUnmount(() => {
      window.removeEventListener("keydown", onKey);
      window.clearInterval(timer);
      channel.close();
    });
    const slide = computed(() => doc.slides[position.value.slide]);
    const notes = computed(() => renderMarkdown(slide.value?.notes ?? ""));
    const upcoming = computed(() => {
      const { slide: s, step } = position.value;
      if (step < counts[s]) return `Step ${step + 1} of ${counts[s]} on this slide`;
      const next = doc.slides[s + 1];
      return next ? next.title || next.name : "End of the deck";
    });
    return () =>
      h("div", { class: ["sk-notes", `sk-theme-${doc.theme.base}`], style: themeVars(doc.theme) }, [
        h("header", { class: "sk-notes-head" }, [
          h("div", { class: "sk-notes-position" }, `Slide ${position.value.slide + 1} / ${doc.slides.length} · step ${position.value.step} / ${counts[position.value.slide] ?? 0}`),
          h("div", { class: "sk-notes-clock" }, [
            h("button", { class: "sk-notes-timer", title: "Reset the timer", onClick: () => (started.value = Date.now()) }, elapsed(now.value - started.value)),
            h("span", clock(new Date(now.value))),
          ]),
        ]),
        h("h1", { class: "sk-notes-title" }, slide.value?.title || slide.value?.name || ""),
        h("div", { class: "sk-notes-body", innerHTML: notes.value || "<p class=\"sk-notes-empty\">No notes.</p>" }),
        h("footer", { class: "sk-notes-next" }, [h("span", { class: "sk-notes-label" }, "Next: "), upcoming.value]),
      ]);
  },
});
