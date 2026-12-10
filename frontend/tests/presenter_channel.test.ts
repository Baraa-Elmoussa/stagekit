// @vitest-environment jsdom
// Presenter tools through the notes channel (docs/contract.md section 10): the deck window's keys
// (tools never swallow navigation), strokes per slide, the remote pointer, the blank screen, the
// answer to `hello` (position, blank, strokes), duplicate and late messages, and the presenter
// view's side: counters, next state, keys acting on the deck, pictures, rehearsal.
import { afterEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { mount, type VueWrapper } from "@vue/test-utils";
import { createPinia } from "pinia";
import type { StagekitDocument, Step } from "@/contract/types";
import { BufferCache } from "@/core/buffers";
import { NotesChannel, notesChannelName, NotesView, postTarget, sameOrigin, type NotesMessage } from "@/core/notes";
import { Stage, type StageApi } from "@/core/stage";
import { useParamStore } from "@/core/store";
import "@/elements";

const common = { visible: true, opacity: 1, at: null };
const step = (a: number, trigger?: Step["trigger"]): Step => ({ set: { a }, duration: 0, ease: "linear", ...(trigger ? { trigger } : {}) });

function makeDoc(options: { mode?: "deck" | "app"; steps?: Step[][]; times?: (number | undefined)[]; title?: string } = {}): StagekitDocument {
  const steps = options.steps ?? [[step(1), step(2)], [], [step(4)]];
  return {
    stagekit: 1,
    title: options.title ?? `t${Math.random()}`, // one channel per test
    mode: options.mode ?? "deck",
    size: [1600, 900],
    theme: { base: "light", tokens: { "transition-duration": 0.05, "morph-duration": 0.05, "pen-width": 4, "pointer-size": 16 } },
    params: { a: { kind: "slider", label: "a", value: 0, min: 0, max: 10, step: 1 } },
    buffers: {},
    slides: steps.map((list, k) => ({
      name: `s${k}`,
      title: `Slide ${k}`,
      notes: `Notes of **slide ${k}**`,
      transition: "none",
      params: {},
      steps: list,
      ...(options.times?.[k] !== undefined ? { time: options.times[k] } : {}),
      root: {
        type: "column",
        name: "root",
        props: { gap: null, weights: null, align: "stretch", ...common },
        children: [{ type: "text", name: "value", props: { text: { $param: "a" }, format: "plain", size: null, align: "left", color: null, ...common }, children: [] }],
      },
    })),
  } as unknown as StagekitDocument;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 30));

/** A window message as the browser delivers it: its source window and the origin of the page that posted it. */
function fromWindow(source: Window | null, data: unknown, origin = location.origin): void {
  window.dispatchEvent(new MessageEvent("message", { data, source, origin }));
}

/** The presenter window the deck opens with `n` (an iframe's window standing for it): the deck's peer. */
async function openedPeer(): Promise<Window> {
  const win = document.body.appendChild(document.createElement("iframe")).contentWindow!;
  const open = window.open;
  window.open = (() => win) as typeof window.open;
  try {
    press("n");
    await nextTick();
  } finally {
    window.open = open;
  }
  return win;
}
const press = (key: string, init: KeyboardEventInit = {}) => window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));

let wrappers: VueWrapper[] = [];
let channels: NotesChannel[] = [];
afterEach(() => {
  for (const w of wrappers) w.unmount();
  for (const c of channels) c.close();
  wrappers = [];
  channels = [];
  history.replaceState(null, "", "#");
  document.documentElement.className = "";
});

/** A channel on the other side (the presenter view, or the deck), recording what it receives. */
function peer(doc: StagekitDocument) {
  const channel = new NotesChannel(notesChannelName(doc));
  channels.push(channel);
  const got: NotesMessage[] = [];
  channel.on((m) => got.push(m));
  return { channel, got, of: <T extends NotesMessage["type"]>(type: T) => got.filter((m) => m.type === type) as Extract<NotesMessage, { type: T }>[] };
}

async function mountDeck(doc = makeDoc(), shot = false) {
  history.replaceState(null, "", "#");
  const store = useParamStore(createPinia());
  store.init(doc.params);
  let api: StageApi | null = null;
  const wrapper = mount(Stage, {
    props: { doc, store, buffers: new BufferCache(), shot, report: () => undefined, api: (a: StageApi) => (api = a) },
    attachTo: document.body,
  });
  wrappers.push(wrapper);
  for (let i = 0; i < 10 && !wrapper.emitted("drawn"); i++) await nextTick();
  expect(wrapper.emitted("drawn")).toBeTruthy();
  const ink = () => document.querySelector(".sk-canvas > .sk-ink");
  return {
    doc,
    api: api!,
    wrapper,
    ink,
    paths: () => [...(ink()?.querySelectorAll(".sk-ink-strokes path") ?? [])].map((p) => p.getAttribute("d")),
    dots: () => [...(ink()?.querySelectorAll(".sk-ink-dot") ?? [])].map((c) => [Number(c.getAttribute("cx")), Number(c.getAttribute("cy"))]),
    blank: () => document.querySelector<HTMLElement>(".sk-blank")?.dataset.skBlank ?? null,
    overview: () => !!document.querySelector(".sk-overview"),
  };
}

describe("the deck window: keys", () => {
  it("a tool never swallows the navigation keys", async () => {
    const deck = await mountDeck();
    press("l");
    await nextTick();
    expect(document.documentElement.classList.contains("sk-tool-laser")).toBe(true);
    press("ArrowRight");
    await flush();
    expect(deck.api.position()).toEqual({ slide: 0, step: 1 });
    press("p");
    await nextTick();
    expect(document.documentElement.classList.contains("sk-tool-laser")).toBe(false);
    expect(deck.ink()!.classList.contains("sk-ink-pen")).toBe(true);
    press(" ");
    press("PageDown");
    await flush();
    expect(deck.api.position()).toEqual({ slide: 1, step: 0 });
    press("ArrowLeft");
    await flush();
    expect(deck.api.position()).toEqual({ slide: 0, step: 2 });
    press("End");
    await flush();
    expect(deck.api.position()).toEqual({ slide: 2, step: 1 });
    expect(deck.ink()!.classList.contains("sk-ink-pen")).toBe(true); // the pen stays on
  });

  it("Escape leaves the tool before it opens the overview", async () => {
    const deck = await mountDeck();
    press("p");
    await nextTick();
    press("Escape");
    await nextTick();
    expect(deck.ink()!.classList.contains("sk-ink-pen")).toBe(false);
    expect(deck.overview()).toBe(false);
    press("Escape");
    await nextTick();
    expect(deck.overview()).toBe(true);
    press("Escape");
    await nextTick();
    expect(deck.overview()).toBe(false);
  });

  it("b and w blank the window; navigation goes on underneath; b, w or Escape bring the slide back", async () => {
    const deck = await mountDeck();
    const presenter = peer(deck.doc);
    press("b");
    await nextTick();
    expect(deck.blank()).toBe("black");
    press("ArrowRight");
    await flush();
    expect(deck.api.position()).toEqual({ slide: 0, step: 1 });
    expect(deck.blank()).toBe("black"); // still blank
    press("w");
    await nextTick();
    expect(deck.blank()).toBe("white");
    press("w");
    await nextTick();
    expect(deck.blank()).toBe(null);
    press("b");
    await nextTick();
    press("Escape");
    await nextTick();
    expect(deck.blank()).toBe(null);
    expect(deck.overview()).toBe(false);
    await flush();
    expect(presenter.of("blank").map((m) => m.mode)).toEqual(["black", "white", null, "black", null]);
  });

  it("with a tool on, a click in the outer zone does not navigate", async () => {
    const deck = await mountDeck();
    const stage = document.querySelector(".sk-stage")!;
    const click = (x: number) => {
      stage.dispatchEvent(new MouseEvent("pointerdown", { clientX: x, clientY: 300, bubbles: true }));
      stage.dispatchEvent(new MouseEvent("pointerup", { clientX: x, clientY: 300, bubbles: true }));
    };
    click(window.innerWidth * 0.95);
    await flush();
    expect(deck.api.position()).toEqual({ slide: 0, step: 1 });
    press("l");
    click(window.innerWidth * 0.95);
    await flush();
    expect(deck.api.position()).toEqual({ slide: 0, step: 1 });
    press("l");
    press("p");
    click(window.innerWidth * 0.02);
    await flush();
    expect(deck.api.position()).toEqual({ slide: 0, step: 1 });
  });

  it("keys typed with a modifier are left alone (Cmd+C is not clear)", async () => {
    const deck = await mountDeck();
    const presenter = peer(deck.doc);
    presenter.channel.send({ type: "strokes", slide: 0, strokes: [{ points: [1, 2, 3, 4] }] });
    await flush();
    press("c", { metaKey: true });
    press("b", { ctrlKey: true });
    await flush();
    expect(deck.paths()).toHaveLength(1);
    expect(deck.blank()).toBe(null);
  });

  it("app mode and shot mode have no presenter tools", async () => {
    const app = await mountDeck(makeDoc({ mode: "app", steps: [[]] }));
    press("b");
    press("p");
    await nextTick();
    expect(app.blank()).toBe(null);
    expect(app.ink()).toBe(null);
    app.wrapper.unmount();
    wrappers = [];
    const shot = await mountDeck(makeDoc(), true);
    press("w");
    await nextTick();
    expect(shot.blank()).toBe(null);
    expect(shot.ink()).toBe(null);
  });
});

describe("the deck window: strokes, pointer, blank through the channel", () => {
  it("draws a slide's strokes above it, and again when the deck comes back to the slide", async () => {
    const deck = await mountDeck();
    const presenter = peer(deck.doc);
    presenter.channel.send({ type: "strokes", slide: 0, strokes: [{ points: [10, 20, 30, 40] }, { points: [5, 5] }] });
    presenter.channel.send({ type: "strokes", slide: 2, strokes: [{ points: [100, 100, 200, 200, 300, 100] }] });
    await flush();
    await nextTick();
    expect(deck.paths()).toEqual(["M10 20L30 40", "M5 5L5 5"]);
    // the ink layer is the last child of the canvas: above every slide layer
    expect(document.querySelector(".sk-canvas")!.lastElementChild!.classList.contains("sk-ink")).toBe(true);
    await deck.api.go(2, 0);
    await nextTick();
    expect(deck.paths()).toEqual(["M100 100L200 200L300 100"]);
    await deck.api.go(1, 0);
    await nextTick();
    expect(deck.paths()).toEqual([]);
    await deck.api.go(0, 1);
    await nextTick();
    expect(deck.paths()).toEqual(["M10 20L30 40", "M5 5L5 5"]);
  });

  it("e removes the current slide's last stroke and c clears them, and both are sent", async () => {
    const deck = await mountDeck();
    const presenter = peer(deck.doc);
    presenter.channel.send({ type: "strokes", slide: 0, strokes: [{ points: [1, 1, 2, 2] }, { points: [3, 3, 4, 4] }, { points: [5, 5] }] });
    presenter.channel.send({ type: "strokes", slide: 1, strokes: [{ points: [9, 9] }] });
    await flush();
    press("e");
    await nextTick();
    expect(deck.paths()).toHaveLength(2);
    press("c");
    await nextTick();
    expect(deck.paths()).toHaveLength(0);
    press("e"); // nothing left: nothing sent
    await flush();
    expect(presenter.of("strokes")).toEqual([
      { type: "strokes", slide: 0, strokes: [{ points: [1, 1, 2, 2] }, { points: [3, 3, 4, 4] }] },
      { type: "strokes", slide: 0, strokes: [] },
    ]);
    await deck.api.go(1, 0);
    await nextTick();
    expect(deck.paths()).toEqual(["M9 9L9 9"]); // other slides keep theirs
  });

  it("draws the presenter's pointer only on its slide, and forgets it when the slide changes", async () => {
    const deck = await mountDeck();
    const presenter = peer(deck.doc);
    presenter.channel.send({ type: "pointer", slide: 0, x: 800, y: 450 });
    await flush();
    expect(deck.dots()).toEqual([[800, 450]]);
    expect(Number(deck.ink()!.querySelector(".sk-ink-dot")!.getAttribute("r"))).toBe(8); // pointer-size / 2, canvas px
    presenter.channel.send({ type: "pointer", slide: 1, x: 10, y: 10 });
    await flush();
    expect(deck.dots()).toEqual([]);
    presenter.channel.send({ type: "pointer", slide: 0, x: 100, y: 50 });
    await flush();
    expect(deck.dots()).toEqual([[100, 50]]);
    presenter.channel.send({ type: "pointer", slide: 0, x: null, y: null });
    await flush();
    expect(deck.dots()).toEqual([]);
    presenter.channel.send({ type: "pointer", slide: 0, x: 100, y: 50 });
    await flush();
    await deck.api.go(1, 0);
    await deck.api.go(0, 0);
    await nextTick();
    expect(deck.dots()).toEqual([]);
  });

  it("applies the presenter's blank screen and says what it is", async () => {
    const deck = await mountDeck();
    const presenter = peer(deck.doc);
    presenter.channel.send({ type: "blank", mode: "white" });
    await flush();
    expect(deck.blank()).toBe("white");
    presenter.channel.send({ type: "blank", mode: "white" }); // a duplicate changes nothing
    presenter.channel.send({ type: "blank", mode: null });
    await flush();
    expect(deck.blank()).toBe(null);
    expect(presenter.of("blank").map((m) => m.mode)).toEqual(["white", "white", null]);
  });

  it("answers hello with the position, then the blank screen, then the strokes of every slide that has some", async () => {
    const deck = await mountDeck();
    const first = peer(deck.doc);
    first.channel.send({ type: "strokes", slide: 2, strokes: [{ points: [7, 7] }] });
    first.channel.send({ type: "strokes", slide: 0, strokes: [{ points: [1, 1] }] });
    first.channel.send({ type: "strokes", slide: 1, strokes: [] });
    first.channel.send({ type: "blank", mode: "black" });
    await deck.api.next();
    await flush();
    const late = peer(deck.doc); // a presenter view opened late
    late.channel.send({ type: "hello" });
    await flush();
    expect(late.got).toEqual([
      { type: "position", slide: 0, step: 1 },
      { type: "blank", mode: "black" },
      { type: "strokes", slide: 0, strokes: [{ points: [1, 1] }] },
      { type: "strokes", slide: 2, strokes: [{ points: [7, 7] }] },
    ]);
  });

  it("applies a go once, whichever transport brings it first, and ignores other channels", async () => {
    const deck = await mountDeck();
    const presenter = peer(deck.doc);
    const go: NotesMessage = { type: "go", id: "abc", slide: 0, step: 1, how: "next" };
    presenter.channel.send(go);
    presenter.channel.send(go); // BroadcastChannel and postMessage both deliver it
    await flush();
    expect(deck.api.position()).toEqual({ slide: 0, step: 1 });
    // the same id through a window message from the presenter window the deck opened (its peer)
    const win = await openedPeer();
    const envelope = (message: unknown, channel = notesChannelName(deck.doc), stagekit = "notes") => ({ stagekit, channel, message });
    fromWindow(win, envelope(go));
    fromWindow(win, envelope({ ...go, id: "x" }, "stagekit:/:another"));
    fromWindow(win, envelope({ ...go, id: "y" }, notesChannelName(deck.doc), "other"));
    fromWindow(win, envelope({ type: "teleport" }));
    await flush();
    expect(deck.api.position()).toEqual({ slide: 0, step: 1 });
    presenter.channel.send({ ...go, id: "def", how: "jump", slide: 2, step: 1 });
    await flush();
    expect(deck.api.position()).toEqual({ slide: 2, step: 1 });
    expect(presenter.of("position").at(-1)).toEqual({ type: "position", slide: 2, step: 1 });
  });

  it("takes window messages only from its peer window and its own origin", async () => {
    const deck = await mountDeck();
    const win = await openedPeer();
    const go = (id: string, step: number): unknown => ({ stagekit: "notes", channel: notesChannelName(deck.doc), message: { type: "go", id, slide: 0, step, how: "jump" } });
    // another window of any origin (an attacking page that framed the deck), or the deck window itself
    const stranger = document.body.appendChild(document.createElement("iframe")).contentWindow!;
    fromWindow(stranger, go("a", 2));
    fromWindow(window, go("b", 2));
    fromWindow(null, go("c", 2));
    // the peer window, but a message of another origin (it navigated elsewhere)
    fromWindow(win, go("d", 2), "http://attacker.example");
    fromWindow(win, go("e", 2), "null");
    await flush();
    expect(deck.api.position()).toEqual({ slide: 0, step: 0 });
    fromWindow(win, go("f", 1));
    await flush();
    expect(deck.api.position()).toEqual({ slide: 0, step: 1 });
  });

  it("posts to its peer window with its own origin as the target; '*' only for file:// pages", async () => {
    const deck = await mountDeck();
    const win = await openedPeer();
    const posted = vi.spyOn(win, "postMessage");
    await deck.api.next();
    expect(posted).toHaveBeenLastCalledWith(expect.objectContaining({ stagekit: "notes" }), location.origin);
    expect(location.origin).toMatch(/^https?:/);
    expect(postTarget("http://127.0.0.1:8817")).toBe("http://127.0.0.1:8817");
    expect(postTarget("null")).toBe("*");
    expect(postTarget("file://")).toBe("*");
    // a file:// page: Chrome says "file://" in location.origin and "null" in event.origin
    const file = { origin: "file://", protocol: "file:" };
    const event = (origin: string) => new MessageEvent("message", { origin });
    expect([sameOrigin(event("null"), file), sameOrigin(event("file://"), file), sameOrigin(event("http://a.example"), file)]).toEqual([true, true, false]);
    const web = { origin: "http://127.0.0.1:8819", protocol: "http:" };
    expect([sameOrigin(event("http://127.0.0.1:8819"), web), sameOrigin(event("null"), web), sameOrigin(event("http://127.0.0.1:8818"), web)]).toEqual([true, false, false]);
  });

  it("malformed strokes and pointers do no harm", async () => {
    const deck = await mountDeck();
    const presenter = peer(deck.doc);
    presenter.channel.send({ type: "strokes", slide: 9, strokes: [{ points: [1, 1] }] } as NotesMessage);
    presenter.channel.send({ type: "strokes", slide: 0, strokes: "x" } as unknown as NotesMessage);
    presenter.channel.send({ type: "pointer", slide: 0, x: "a", y: 3 } as unknown as NotesMessage);
    await flush();
    expect(deck.paths()).toEqual([]);
    expect(deck.dots()).toEqual([]);
  });
});

describe("the presenter view", () => {
  async function mountPresenter(doc: StagekitDocument, initial = { slide: 0, step: 0 }, onPictured?: () => void) {
    const deckSide = peer(doc);
    const wrapper = mount(NotesView, { props: { doc, initial, onPictured }, attachTo: document.body });
    wrappers.push(wrapper);
    await flush();
    const text = (selector: string) => wrapper.find(selector).text();
    const position = async (slide: number, step: number) => {
      deckSide.channel.send({ type: "position", slide, step });
      await flush();
    };
    return { wrapper, deck: deckSide, text, position };
  }

  it("says hello, follows the deck's positions, and counts stops, not steps", async () => {
    // slide 0: a click step with an after step (one stop) and a click step; slide 1: with/after only
    const doc = makeDoc({ steps: [[step(1), step(2, "after"), step(3)], [step(1, "with"), step(2, "after")], []] });
    const p = await mountPresenter(doc);
    expect(p.deck.of("hello")).toHaveLength(1);
    expect(p.text('[data-sk-count="slide"]')).toBe("Slide 1 / 3");
    expect(p.text('[data-sk-count="stop"]')).toBe("Stop 0 / 2");
    expect(p.text(".sk-presenter-upcoming")).toBe("Next: Stop 1 / 2 on this slide");
    await p.position(0, 2);
    expect(p.text('[data-sk-count="stop"]')).toBe("Stop 2 / 2");
    expect(p.text(".sk-presenter-upcoming")).toBe("Next: Slide 2: Slide 1");
    await p.position(1, 0);
    expect(p.text('[data-sk-count="stop"]')).toBe("Stop 0 / 0");
    expect(p.wrapper.find(".sk-presenter-notes").html()).toContain("<strong>slide 1</strong>");
    await p.position(2, 0);
    expect(p.text(".sk-presenter-upcoming")).toBe("Next: End of the deck");
    expect(p.wrapper.find(".sk-presenter-next .sk-picture").classes()).toContain("sk-picture-end");
    await p.position(7, 0); // not a slide of this deck: ignored
    expect(p.text('[data-sk-count="slide"]')).toBe("Slide 3 / 3");
  });

  it("drives the deck with the arrow keys and the tool keys", async () => {
    const doc = makeDoc();
    const p = await mountPresenter(doc);
    await p.position(0, 2);
    press("ArrowRight");
    press("ArrowLeft");
    press(" ", { shiftKey: true });
    await flush();
    expect(p.deck.of("go").map(({ how, slide, step: s }) => [how, slide, s])).toEqual([
      ["next", 1, 0],
      ["previous", 0, 1],
      ["previous", 0, 1],
    ]);
    const ids = p.deck.of("go").map((m) => m.id);
    expect(new Set(ids).size).toBe(3);
    press("b");
    await flush();
    expect(p.deck.of("blank").at(-1)).toEqual({ type: "blank", mode: "black" });
    expect(p.wrapper.find(".sk-presenter-veil").classes()).toContain("sk-blank-black");
    p.deck.channel.send({ type: "blank", mode: null }); // the deck's word wins
    await flush();
    expect(p.wrapper.find(".sk-presenter-veil").exists()).toBe(false);
    p.deck.channel.send({ type: "strokes", slide: 0, strokes: [{ points: [1, 1] }, { points: [2, 2] }] });
    await flush();
    expect(p.wrapper.findAll(".sk-ink-strokes path")).toHaveLength(2);
    press("e");
    await flush();
    expect(p.deck.of("strokes").at(-1)).toEqual({ type: "strokes", slide: 0, strokes: [{ points: [1, 1] }] });
    press("c");
    await flush();
    expect(p.deck.of("strokes").at(-1)).toEqual({ type: "strokes", slide: 0, strokes: [] });
    press("l");
    await nextTick();
    expect(p.wrapper.find(".sk-presenter-input").classes()).toContain("sk-presenter-tool-laser");
    press("ArrowRight"); // the laser does not swallow navigation
    await flush();
    expect(p.deck.of("go")).toHaveLength(4);
    press("Escape");
    await nextTick();
    expect(p.wrapper.find(".sk-presenter-input").classes()).toContain("sk-presenter-tool-none");
  });

  it("draws the deck's pointer on the current-state picture only while it shows that slide", async () => {
    const p = await mountPresenter(makeDoc());
    p.deck.channel.send({ type: "pointer", slide: 0, x: 400, y: 300 });
    await flush();
    expect(p.wrapper.findAll(".sk-ink-dot").map((c) => [c.attributes("cx"), c.attributes("cy")])).toEqual([["400", "300"]]);
    await p.position(1, 0);
    expect(p.wrapper.findAll(".sk-ink-dot")).toHaveLength(0);
  });

  it("shows the pace only when a slide has a planned time", async () => {
    const without = await mountPresenter(makeDoc());
    expect(without.wrapper.find('[data-sk-time="pace"]').exists()).toBe(false);
    expect(without.text('[data-sk-time="slide"]')).toMatch(/^This slide 0:0\d$/);
    const planned = await mountPresenter(makeDoc({ times: [60, undefined, 30] }));
    expect(planned.text('[data-sk-time="slide"]')).toMatch(/^This slide 0:0\d \/ 1:00$/);
    expect(planned.text('[data-sk-time="pace"]')).toBe("on time");
  });

  it("posts positions to its pictures once they are ready", async () => {
    const doc = makeDoc();
    const p = await mountPresenter(doc);
    const frames = p.wrapper.findAll("iframe");
    expect(frames).toHaveLength(2);
    const [now, next] = frames.map((f) => f.element as HTMLIFrameElement);
    expect(now.getAttribute("src")).toMatch(/[?&]picture=1(&|#)/);
    expect(now.getAttribute("src")).toMatch(/#\/1\/0$/);
    expect(next.getAttribute("src")).toMatch(/#\/1\/1$/);
    const posted = vi.spyOn(now.contentWindow!, "postMessage");
    await p.position(0, 1);
    expect(posted).not.toHaveBeenCalled(); // not ready yet: its URL gives the first position
    // a ready of another origin (the picture navigated elsewhere) is not taken
    fromWindow(now.contentWindow, { stagekit: "picture", ready: true }, "http://attacker.example");
    expect(posted).not.toHaveBeenCalled();
    fromWindow(now.contentWindow, { stagekit: "picture", ready: true });
    expect(posted).toHaveBeenLastCalledWith({ stagekit: "picture", slide: 0, step: 1 }, location.origin);
    await p.position(2, 1);
    expect(posted).toHaveBeenLastCalledWith({ stagekit: "picture", slide: 2, step: 1 }, location.origin);
    expect(now.getAttribute("src")).toMatch(/#\/1\/0$/); // the iframe is never reloaded
  });

  it("shot mode: says it is complete once both pictures report they are drawn where they should be", async () => {
    const doc = makeDoc();
    let pictured = 0;
    const p = await mountPresenter(doc, { slide: 0, step: 1 }, () => pictured++);
    const [now, next] = p.wrapper.findAll("iframe").map((f) => (f.element as HTMLIFrameElement).contentWindow!);
    // the pictures load at the positions of their URLs (0/1 and 0/2) and say so once drawn
    fromWindow(now, { stagekit: "picture", ready: true, slide: 0, step: 1 });
    await nextTick();
    expect(pictured).toBe(0);
    fromWindow(next, { stagekit: "picture", ready: true, slide: 0, step: 1 }); // not yet where it should be
    await nextTick();
    expect(pictured).toBe(0);
    fromWindow(next, { stagekit: "picture", ready: true, slide: 0, step: 2 });
    await nextTick();
    expect(pictured).toBe(1);
    fromWindow(now, { stagekit: "picture", ready: true, slide: 0, step: 1 });
    expect(pictured).toBe(1); // once
  });

  it("goes to the position of its own hash, on load and when the hash changes", async () => {
    const doc = makeDoc();
    history.replaceState(null, "", "#/3/1");
    const p = await mountPresenter(doc, { slide: 2, step: 1 });
    expect(p.text('[data-sk-count="slide"]')).toBe("Slide 3 / 3");
    history.replaceState(null, "", "#/2/0");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await flush();
    expect(p.text('[data-sk-count="slide"]')).toBe("Slide 2 / 3");
    expect(p.text('[data-sk-count="stop"]')).toBe("Stop 0 / 0");
  });

  it("rehearses: jumps to the start, records positions, and shows the JSON and the snippet", async () => {
    const doc = makeDoc({ title: "Talk" });
    const p = await mountPresenter(doc, { slide: 1, step: 0 });
    const rehearse = p.wrapper.findAll("button").find((b) => b.text() === "Rehearse")!;
    await rehearse.trigger("click");
    await flush();
    expect(p.deck.of("go").at(-1)).toMatchObject({ type: "go", how: "jump", slide: 0, step: 0 });
    expect(p.wrapper.text()).toContain("Rehearsing");
    await p.position(0, 0);
    await p.position(0, 1);
    await p.position(1, 0);
    const stop = p.wrapper.findAll("button").find((b) => b.text() === "Stop rehearsal")!;
    await stop.trigger("click");
    const json = (p.wrapper.find(".sk-rehearsal-json").element as HTMLTextAreaElement).value;
    const timings = JSON.parse(json);
    expect(json).toBe(JSON.stringify(timings, null, 1));
    expect(timings.stagekit).toBe("timings");
    expect(timings.title).toBe("Talk");
    expect(timings.slides.map((s: { name: string; stops: number[] }) => [s.name, s.stops.length])).toEqual([
      ["s0", 3],
      ["s1", 1],
      ["s2", 2],
    ]);
    const snippet = (p.wrapper.find(".sk-rehearsal-python").element as HTMLTextAreaElement).value;
    expect(snippet).toBe(`deck.apply_timings(${JSON.stringify(timings)})`);
    expect(p.wrapper.findAll(".sk-rehearsal-table tbody tr")).toHaveLength(3);
    press("ArrowRight"); // keys still drive the deck while the timings are shown
    await flush();
    expect(p.deck.of("go").at(-1)).toMatchObject({ how: "next" });
    press("Escape");
    await nextTick();
    expect(p.wrapper.find(".sk-rehearsal").exists()).toBe(false);
  });
});

describe("picture mode (?picture=1)", () => {
  it("goes where its parent says and where the hash says; ignores other windows and other messages", async () => {
    const { followPicture } = await import("@/core/presenter");
    const doc = makeDoc();
    const calls: [number, number][] = [];
    const stage = { arrive: async (slide: number, step: number) => void calls.push([slide, step]) } as unknown as StageApi; // a position is opened (params carried)
    followPicture(() => doc, () => stage);
    // the picture is a page framed by the presenter view: its parent is another window
    const parent = document.body.appendChild(document.createElement("iframe")).contentWindow!;
    const real = Object.getOwnPropertyDescriptor(window, "parent");
    Object.defineProperty(window, "parent", { configurable: true, get: () => parent });
    try {
      const from = (source: Window | null, data: unknown, origin = location.origin) => fromWindow(source, data, origin);
      from(parent, { stagekit: "picture", slide: 2, step: 1 });
      from(parent, { stagekit: "picture", ready: true });
      from(parent, { stagekit: "picture", slide: "2", step: 1 });
      from(parent, { stagekit: "notes", slide: 1, step: 0 });
      from(null, { stagekit: "picture", slide: 1, step: 0 });
      from(window, { stagekit: "picture", slide: 1, step: 0 });
      from(parent, { stagekit: "picture", slide: 1, step: 0 }, "http://attacker.example");
      expect(calls).toEqual([[2, 1]]);
    } finally {
      if (real) Object.defineProperty(window, "parent", real);
    }
    history.replaceState(null, "", "#/s1/9");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    expect(calls).toEqual([[2, 1], [1, 0]]); // slide s1 has no steps: position 0
  });
});
