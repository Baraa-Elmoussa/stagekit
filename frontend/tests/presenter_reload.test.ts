// @vitest-environment jsdom
// The presenter view of a live page (`?notes=1` served by `python -m stagekit serve`) reloads itself
// when the script changes, as the deck window and the pictures do (docs/contract.md sections 10 and
// 12): it listens on /ws without asking for anything, fetches /document again on `reload`, shows
// the new notes and slide list, and keeps its clocks and its rehearsal.
import { afterEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import type { StagekitDocument } from "@/contract/types";
import { boot, type StageHandle } from "@/core/boot";
import { NotesChannel, notesChannelName, type NotesMessage } from "@/core/notes";

const common = { visible: true, opacity: 1, at: null };

function makeDoc(notes: string[], title = "Live talk"): StagekitDocument {
  return {
    stagekit: 1,
    title,
    mode: "deck",
    size: [1600, 900],
    theme: { base: "light", tokens: { "pen-width": 4, "pointer-size": 16 } },
    params: {},
    buffers: {},
    slides: notes.map((text, k) => ({
      name: `s${k}`,
      title: `Slide ${k}`,
      notes: text,
      transition: "none",
      params: {},
      steps: [],
      root: { type: "column", name: "root", props: { gap: null, weights: null, align: "stretch", ...common }, children: [] },
    })),
  } as unknown as StagekitDocument;
}

class FakeSocket {
  static all: FakeSocket[] = [];
  binaryType = "blob";
  readyState = 0;
  sent: string[] = [];
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  receive(data: unknown) {
    this.onmessage?.({ data });
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 30));
let handle: StageHandle | null = null;
let channel: NotesChannel | null = null;

afterEach(() => {
  handle?.unmount();
  handle = null;
  channel?.close();
  channel = null;
  FakeSocket.all = [];
  vi.unstubAllGlobals();
  vi.useRealTimers();
  history.replaceState(null, "", "/");
  document.body.replaceChildren();
});

describe("the presenter view of a live page", () => {
  it("reloads itself when the deck reloads: new notes and slides, same clocks; it never asks the server to compute", async () => {
    history.replaceState(null, "", "/?notes=1#/1/0");
    const first = makeDoc(["Old notes of slide 1", "Old notes of slide 2"]);
    const second = makeDoc(["New notes of slide 1", "New notes of slide 2", "A third slide"]);
    vi.stubGlobal("WebSocket", FakeSocket);
    const fetched: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        fetched.push(String(url));
        return { ok: true, status: 200, json: async () => second } as Response;
      }),
    );
    let now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    handle = await boot({ document: first, live: true });
    await flush();
    const text = (selector: string) => document.querySelector(selector)?.textContent ?? "";
    expect(text(".sk-presenter-notes")).toContain("Old notes of slide 1");
    expect(text('[data-sk-count="slide"]')).toBe("Slide 1 / 2");

    // the deck says where it is; time passes on the presenter's clock
    channel = new NotesChannel(notesChannelName(first));
    const got: NotesMessage[] = [];
    channel.on((m) => got.push(m));
    channel.send({ type: "position", slide: 1, step: 0 });
    await flush();
    now += 65_000;
    await new Promise((resolve) => setTimeout(resolve, 550)); // the view re-renders with the clock every 500 ms
    expect(text('[data-sk-time="elapsed"]')).toBe("1:05");
    expect(text('[data-sk-time="slide"]')).toBe("This slide 1:05");

    // a listen-only connection: nothing is sent, so the server computes nothing for it
    expect(FakeSocket.all).toHaveLength(1);
    FakeSocket.all[0].open();
    expect(FakeSocket.all[0].sent).toEqual([]);

    // the script changed: the server says reload
    FakeSocket.all[0].receive(JSON.stringify({ type: "reload" }));
    await flush();
    await nextTick();
    expect(fetched).toEqual(["/document"]);
    expect(text(".sk-presenter-notes")).toContain("New notes of slide 2"); // the position it had
    expect(text('[data-sk-count="slide"]')).toBe("Slide 2 / 3");
    expect(text('[data-sk-time="elapsed"]')).toBe("1:05"); // the clock goes on
    expect(text('[data-sk-time="slide"]')).toBe("This slide 1:05");
    expect(got.filter((m) => m.type === "hello").length).toBeGreaterThanOrEqual(1); // asks the deck again
    expect(FakeSocket.all.every((s) => s.sent.length === 0)).toBe(true);
  });
});

describe("the deck window of a live page", () => {
  it("a reload in the middle of a stop keeps the position's state, not the values of the moment", async () => {
    history.replaceState(null, "", "/#/1/0");
    const doc = makeDoc(["one"]);
    doc.params = { r: { kind: "slider", label: "r", value: 0, min: 0, max: 1, step: 0.1 } } as never;
    // stop 1: a click step, then an `after` step 5 s later that sets r (not played yet at the reload)
    doc.slides[0].steps = [
      { set: { r: 0 }, duration: 0, ease: "linear" },
      { set: { r: 1 }, duration: 0, ease: "linear", trigger: "after", delay: 5 },
    ] as never;
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(doc)) }) as Response));
    handle = await boot({ document: doc, live: true });
    for (let i = 0; i < 10 && !handle.stage; i++) await nextTick();
    await flush();
    await handle.stage!.next();
    expect(handle.stage!.position()).toEqual({ slide: 0, step: 1 });
    expect(handle.store.get("r")).toBe(0); // the after step waits
    FakeSocket.all[0].receive(JSON.stringify({ type: "reload" }));
    await flush();
    await flush();
    expect(handle.stage!.position()).toEqual({ slide: 0, step: 1 });
    expect(handle.store.get("r")).toBe(1); // the state of position 1
  });

  it("a value set by hand still survives a reload", async () => {
    history.replaceState(null, "", "/#/1/0");
    const doc = makeDoc(["one"]);
    doc.params = { r: { kind: "slider", label: "r", value: 0, min: 0, max: 1, step: 0.1 } } as never;
    doc.slides[0].steps = [{ set: { r: 1 }, duration: 0, ease: "linear" }] as never;
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(doc)) }) as Response));
    handle = await boot({ document: doc, live: true });
    for (let i = 0; i < 10 && !handle.stage; i++) await nextTick();
    await flush();
    await handle.stage!.next();
    handle.store.set("r", 0.3); // a slider moved by hand
    FakeSocket.all[0].receive(JSON.stringify({ type: "reload" }));
    await flush();
    await flush();
    expect(handle.stage!.position()).toEqual({ slide: 0, step: 1 });
    expect(handle.store.get("r")).toBe(0.3);
  });
});
