// The live transport (contract section 12) with a fake socket and hand-driven frames and timers.
import { describe, expect, it } from "vitest";
import type { Param } from "@/contract/types";
import { encodeFrame } from "@/contract/protocol";
import { BufferCache } from "@/core/buffers";
import { createTransport, liveParams, type SocketLike } from "@/core/transport";
import { loadFixture, makeStore } from "./helpers";

class FakeSocket implements SocketLike {
  binaryType = "blob";
  readyState = 0;
  sent: { type: string; seq: number; values: Record<string, unknown> }[] = [];
  closed = false;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  constructor(readonly url: string) {}
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closed = true;
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  drop() {
    this.readyState = 3;
    this.onclose?.({});
  }
  receive(data: unknown) {
    this.onmessage?.({ data });
  }
}

const params: Record<string, Param> = {
  rise: { kind: "slider", label: "Rise", value: 1, min: 0.5, max: 2, step: 0.01 },
  other: { kind: "toggle", label: "other", value: false },
};

function setup() {
  const store = makeStore(params);
  const buffers = new BufferCache();
  const sockets: FakeSocket[] = [];
  const frames: (() => void)[] = [];
  const timers: { cb: () => void; ms: number }[] = [];
  const errors: string[] = [];
  const statuses: string[] = [];
  let reloads = 0;
  const transport = createTransport(store, buffers, () => reloads++, {
    params: ["rise"],
    url: "ws://test/ws",
    createSocket: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    },
    requestFrame: (cb) => frames.push(cb),
    setTimer: (cb, ms) => timers.push({ cb, ms }),
    clearTimer: () => undefined,
    onError: (message) => errors.push(message),
    onStatus: (status) => statuses.push(status),
  });
  const frame = () => frames.splice(0).forEach((cb) => cb());
  return { store, buffers, sockets, frame, timers, errors, statuses, transport, reloads: () => reloads };
}

const update = (seq: number, values: Record<string, unknown>, arrays = {}) => encodeFrame(seq, values, arrays);

describe("live transport", () => {
  it("finds every param a $live value depends on", () => {
    expect([...liveParams(loadFixture("live").slides)]).toEqual(["rise"]);
    expect([...liveParams(loadFixture("steps").slides)]).toEqual([]);
  });

  it("sends seq 0 with every needed param when the socket opens", () => {
    const { sockets, transport, statuses } = setup();
    transport.connect();
    expect(sockets).toHaveLength(1);
    expect(sockets[0].url).toBe("ws://test/ws");
    expect(sockets[0].binaryType).toBe("arraybuffer");
    sockets[0].open();
    expect(sockets[0].sent).toEqual([{ type: "params", seq: 0, values: { rise: 1 } }]);
    expect(statuses).toEqual(["connecting", "open"]);
  });

  it("sends at most one message per animation frame, with strictly increasing seq and full values", () => {
    const { store, sockets, frame, transport } = setup();
    transport.connect();
    sockets[0].open();
    store.set("rise", 1.1);
    store.set("rise", 1.2);
    store.set("rise", 1.3);
    store.set("other", true);
    expect(sockets[0].sent).toHaveLength(1);
    frame();
    expect(sockets[0].sent).toHaveLength(2);
    expect(sockets[0].sent[1]).toEqual({ type: "params", seq: 1, values: { rise: 1.3 } });
    frame();
    expect(sockets[0].sent).toHaveLength(2);
    store.set("rise", 1.4);
    frame();
    expect(sockets[0].sent.map((m) => m.seq)).toEqual([0, 1, 2]);
    expect(transport.sent).toBe(2);
  });

  it("applies an update only when its seq is newer than the last applied (latest wins)", () => {
    const { store, sockets, transport } = setup();
    transport.connect();
    sockets[0].open();
    sockets[0].receive(update(2, { "live-1": "two" }));
    expect(store.getLive("live-1")).toBe("two");
    sockets[0].receive(update(1, { "live-1": "one" }));
    expect(store.getLive("live-1")).toBe("two");
    sockets[0].receive(update(2, { "live-1": "again" }));
    expect(store.getLive("live-1")).toBe("two");
    sockets[0].receive(update(3, { "live-1": "three" }));
    expect(store.getLive("live-1")).toBe("three");
    expect(transport.applied).toBe(3);
  });

  it("puts pushed buffers in the cache before the values that use them, and drops unused ones", () => {
    const { store, buffers, sockets, transport } = setup();
    transport.connect();
    sockets[0].open();
    const data = new Float32Array([1, 2, 3, 4, 5, 6]);
    sockets[0].receive(update(0, { "live-1": { $ref: "bA" } }, { bA: { dtype: "float32", shape: [2, 3], data } }));
    expect(store.getLive("live-1")).toEqual({ $ref: "bA" });
    expect(buffers.get("bA").shape).toEqual([2, 3]);
    expect(Array.from(buffers.get("bA").data)).toEqual([1, 2, 3, 4, 5, 6]);
    sockets[0].receive(update(1, { "live-1": { $ref: "bB" } }, { bB: { dtype: "uint8", shape: [2], data: new Uint8Array([7, 8]) } }));
    expect(buffers.has("bA")).toBe(false);
    expect(Array.from(buffers.get("bB").data)).toEqual([7, 8]);
  });

  it("reports server errors and keeps the previous values; reload calls back", () => {
    const { store, sockets, transport, errors, reloads } = setup();
    transport.connect();
    sockets[0].open();
    sockets[0].receive(update(0, { "live-1": 5 }));
    sockets[0].receive(JSON.stringify({ type: "error", seq: 1, message: "ValueError: rise" }));
    expect(errors).toEqual(["ValueError: rise"]);
    expect(store.getLive("live-1")).toBe(5);
    sockets[0].receive(JSON.stringify({ type: "reload" }));
    expect(reloads()).toBe(1);
    sockets[0].receive(new ArrayBuffer(2));
    expect(errors).toHaveLength(2);
  });

  it("pending: until seq 0 is answered, while a change waits for its frame, and until the newest seq sent is answered", () => {
    const { store, sockets, frame, transport } = setup();
    transport.connect();
    expect(transport.pending()).toBe(true); // not open yet: seq 0 is not even sent
    sockets[0].open();
    expect(transport.pending()).toBe(true);
    sockets[0].receive(update(0, {}));
    expect(transport.pending()).toBe(false);
    store.set("rise", 1.5);
    expect(transport.pending()).toBe(true); // a change waiting for its frame
    transport.flush(); // sent now, without waiting for the frame
    expect(sockets[0].sent.map((m) => m.seq)).toEqual([0, 1]);
    frame();
    expect(sockets[0].sent).toHaveLength(2); // nothing left to send
    expect(transport.pending()).toBe(true);
    // every function raised: the answer is an error for that seq
    sockets[0].receive(JSON.stringify({ type: "error", seq: 1, message: "ValueError: rise" }));
    expect(transport.pending()).toBe(false);
    store.set("other", true); // no live value depends on it: nothing to ask
    expect(transport.pending()).toBe(false);
    // the server answers only the newest message: an answer to it settles the older ones too
    store.set("rise", 1.6);
    transport.flush();
    store.set("rise", 1.7);
    transport.flush();
    sockets[0].receive(update(3, {}));
    expect(transport.pending()).toBe(false);
    transport.close();
    expect(transport.pending()).toBe(false);
  });

  it("answered(limit) waits until nothing is pending; after the limit it rejects with shot mode's message", async () => {
    const { store, sockets, timers, transport } = setup();
    transport.connect();
    sockets[0].open();
    let done = false;
    const first = transport.answered(15000).then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);
    sockets[0].receive(update(0, {}));
    await first;
    expect(done).toBe(true);
    await transport.answered(15000); // nothing pending: at once
    store.set("rise", 2);
    const late = transport.answered(15000);
    expect(sockets[0].sent.map((m) => m.seq)).toEqual([0, 1]); // waiting sends what is dirty at once
    timers.filter((t) => t.ms === 15000).at(-1)!.cb(); // the timer of this wait (the first one was cleared)
    await expect(late).rejects.toThrow("no answer from the live server after 15 s");
  });

  it("listen-only (the presenter view): sends nothing, never pending, still hears reload", () => {
    const store = makeStore(params);
    const sockets: FakeSocket[] = [];
    let reloads = 0;
    const transport = createTransport(store, new BufferCache(), () => reloads++, {
      params: ["rise"],
      listen: true,
      url: "ws://test/ws",
      createSocket: (url) => {
        const socket = new FakeSocket(url);
        sockets.push(socket);
        return socket;
      },
      requestFrame: (cb) => cb(),
      setTimer: () => undefined,
    });
    transport.connect();
    sockets[0].open();
    store.set("rise", 1.5);
    expect(sockets[0].sent).toEqual([]);
    expect(transport.pending()).toBe(false);
    sockets[0].receive(JSON.stringify({ type: "reload" }));
    expect(reloads).toBe(1);
  });

  it("reconnects with backoff and starts seq again from 0", () => {
    const { store, sockets, frame, timers, transport } = setup();
    transport.connect();
    sockets[0].open();
    store.set("rise", 1.5);
    frame();
    sockets[0].receive(update(1, { "live-1": 1 }));
    sockets[0].drop();
    expect(timers.map((t) => t.ms)).toEqual([500]);
    timers[0].cb();
    expect(sockets).toHaveLength(2);
    sockets[1].drop();
    expect(timers.map((t) => t.ms)).toEqual([500, 1000]);
    timers[1].cb();
    sockets[2].open();
    expect(sockets[2].sent).toEqual([{ type: "params", seq: 0, values: { rise: 1.5 } }]);
    sockets[2].receive(update(0, { "live-1": 2 }));
    expect(store.getLive("live-1")).toBe(2);
    sockets[2].drop();
    expect(timers.at(-1)!.ms).toBe(500);
  });

  it("a reload that makes a pushed buffer a document buffer does not delete it", () => {
    const store = makeStore(params);
    let cache = new BufferCache();
    const sockets: FakeSocket[] = [];
    const transport = createTransport(store, () => cache, () => undefined, {
      params: ["rise"],
      url: "ws://test/ws",
      createSocket: (url) => {
        const socket = new FakeSocket(url);
        sockets.push(socket);
        return socket;
      },
      requestFrame: (cb) => cb(),
    });
    transport.connect();
    sockets[0].open();
    sockets[0].receive(update(0, { "live-1": { $ref: "bX" } }, { bX: { dtype: "float32", shape: [3], data: new Float32Array([1, 2, 3]) } }));
    expect(cache.has("bX")).toBe(true);
    // the reloaded document holds bX itself (the array became static); the live value no longer uses it
    cache = new BufferCache({ bX: { dtype: "float32", shape: [3], data: "AACAPwAAAEAAAEBA" } });
    transport.restart(["rise"]);
    sockets[1].open();
    sockets[1].receive(update(0, { "live-1": "text now" }));
    expect(cache.has("bX")).toBe(true);
    expect(Array.from(cache.get("bX").data)).toEqual([1, 2, 3]);
  });

  it("restart (after a reload) opens a new connection with the new params; close stops for good", () => {
    const { store, sockets, timers, transport } = setup();
    transport.connect();
    sockets[0].open();
    transport.restart(["rise", "other"]);
    expect(sockets[0].closed).toBe(true);
    sockets[1].open();
    expect(sockets[1].sent).toEqual([{ type: "params", seq: 0, values: { rise: 1, other: false } }]);
    store.set("other", true);
    transport.close();
    expect(sockets[1].closed).toBe(true);
    expect(timers).toHaveLength(0);
  });
});
