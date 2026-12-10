// Live transport (docs/contract.md section 12): WebSocket /ws, params messages (the full values of
// every param a $live depends on, at most one per animation frame, seq from 0 per connection),
// update frames applied only when newer than the last applied (latest seq wins), pushed buffers
// into the BufferCache, reload and error messages, reconnect with backoff.

import { decodeFrame, decodeText, encodeParams, WS_PATH } from "@/contract/protocol";
import type { Live } from "@/contract/types";
import type { BufferCache } from "./buffers";
import { isLive, isRef } from "./resolve";
import type { ParamStore, ParamValue } from "./store";

/** The part of a WebSocket the transport uses (a fake in tests). */
export interface SocketLike {
  binaryType: string;
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export type ConnectionStatus = "connecting" | "open" | "closed";

export interface TransportOptions {
  /** Params whose values the server needs: every param a $live value depends on. */
  params?: readonly string[];
  /** WebSocket URL (default: ws(s)://<host>/ws). */
  url?: string;
  createSocket?: (url: string) => SocketLike;
  /** Run a callback on the next animation frame (default: requestAnimationFrame). */
  requestFrame?: (callback: () => void) => void;
  /** Run a callback after `ms` (reconnect backoff; default: setTimeout). */
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  onError?: (message: string, seq: number | null) => void;
  onUpdate?: (seq: number) => void;
  onStatus?: (status: ConnectionStatus) => void;
  /**
   * Listen only (the presenter view): never send a params message, so the server computes nothing
   * for this connection; `reload` (and `error`) messages still arrive.
   */
  listen?: boolean;
}

export interface LiveTransport {
  /** Open the socket; seq 0 (every needed param) is sent as soon as it opens. */
  connect(): void;
  /** Close for good (no reconnect). */
  close(): void;
  /** Close and connect again with a new seq sequence (after a reload), optionally with other params. */
  restart(params?: readonly string[]): void;
  /** Seq of the last message sent on this connection (-1 before the first). */
  readonly sent: number;
  /** Seq of the last update applied on this connection (-1 before the first). */
  readonly applied: number;
  /** Live id -> latest value received (to keep them across a reload). */
  liveValues(): Record<string, unknown>;
  /**
   * A live request of the page waits for its answer: seq 0 of this connection is not answered yet,
   * a param change waits for its frame, or the newest seq sent has no answer (an update or an
   * `error` for that seq; the server answers only the newest message, so that answer settles the
   * older ones). False once closed, and always false when listening only.
   */
  pending(): boolean;
  /** Send a change waiting for its frame now. */
  flush(): void;
  /**
   * Resolves once nothing is pending (`flush` first); rejects with
   * `no answer from the live server after <limit / 1000> s` after `limit` ms (the capture clock's
   * `ready`, `goto` and `advance` wait for it: docs/contract.md section 10).
   */
  answered(limit: number): Promise<void>;
}

const OPEN = 1;

/** Every param a `$live` value inside `value` depends on. */
export function liveParams(value: unknown, out: Set<string> = new Set()): Set<string> {
  if (value === null || typeof value !== "object" || ArrayBuffer.isView(value)) return out;
  if (Array.isArray(value)) {
    for (const item of value) liveParams(item, out);
    return out;
  }
  if (isLive(value)) (value as Live).$live.params.forEach((p) => out.add(p));
  else for (const item of Object.values(value)) liveParams(item, out);
  return out;
}

/** Every buffer id a value refers to. */
export function refIds(value: unknown, out: Set<string> = new Set()): Set<string> {
  if (value === null || typeof value !== "object" || ArrayBuffer.isView(value)) return out;
  if (isRef(value)) out.add(value.$ref);
  else for (const item of Array.isArray(value) ? value : Object.values(value)) refIds(item, out);
  return out;
}

function defaultUrl(): string {
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${location.host}${WS_PATH}`;
}

/** Create the live transport of a document. `buffers` may be a getter (the cache changes on reload). */
export function createTransport(
  store: ParamStore,
  buffers: BufferCache | (() => BufferCache),
  onReload: () => void,
  options: TransportOptions = {},
): LiveTransport {
  const cache = () => (typeof buffers === "function" ? buffers() : buffers);
  const requestFrame = options.requestFrame ?? ((cb: () => void) => requestAnimationFrame(() => cb()));
  const setTimer = options.setTimer ?? ((cb: () => void, ms: number) => setTimeout(cb, ms));
  const clearTimer = options.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const createSocket = options.createSocket ?? ((url: string) => new WebSocket(url) as unknown as SocketLike);

  let params = [...(options.params ?? [])];
  let socket: SocketLike | null = null;
  let closed = false;
  let attempts = 0;
  let timer: unknown = null;
  let nextSeq = 0;
  let sent = -1;
  let applied = -1;
  let dirty = false;
  let frameRequested = false;
  /** The newest seq answered on this connection (an update, or an error for that seq). */
  let answeredSeq = -1;
  const listen = options.listen === true;
  const waiters = new Set<() => void>();
  let unsubscribe: (() => void) | null = null;
  const live: Record<string, unknown> = {};
  /** Buffer ids pushed by frames (never document buffers): dropped when no live value uses them. */
  const pushed = new Set<string>();

  const status = (value: ConnectionStatus) => options.onStatus?.(value);

  function values(): Record<string, ParamValue> {
    const out: Record<string, ParamValue> = {};
    for (const name of params) if (store.has(name)) out[name] = store.get(name);
    return out;
  }

  function isPending(): boolean {
    if (closed || listen) return false;
    return dirty || answeredSeq < Math.max(sent, 0);
  }

  /** Wake the `answered` waiters when nothing is pending any more. */
  function check(): void {
    if (isPending()) return;
    for (const wake of [...waiters]) wake();
  }

  function answer(seq: number): void {
    if (seq > answeredSeq) answeredSeq = seq;
    check();
  }

  function send(): void {
    if (listen || !socket || socket.readyState !== OPEN) return;
    dirty = false;
    sent = nextSeq++;
    socket.send(encodeParams(sent, values()));
  }

  function flush(): void {
    frameRequested = false;
    if (dirty) send();
  }

  function changed(): void {
    if (listen) return;
    dirty = true;
    if (frameRequested) return;
    frameRequested = true;
    requestFrame(flush);
  }

  function subscribe(): void {
    unsubscribe?.();
    const known = params.filter((name) => store.has(name));
    unsubscribe = known.length ? store.subscribe(known, changed) : null;
  }

  function applyFrame(data: ArrayBuffer): void {
    let frame;
    try {
      frame = decodeFrame(data);
    } catch (error) {
      options.onError?.(`bad update frame: ${error instanceof Error ? error.message : String(error)}`, null);
      return;
    }
    const { header } = frame;
    if (header.seq <= applied) {
      answer(header.seq);
      return;
    }
    applied = header.seq;
    const target = cache();
    for (const [id, array] of Object.entries(frame.buffers)) {
      target.put(id, array.dtype, array.shape, array.data);
      pushed.add(id);
    }
    for (const [id, value] of Object.entries(header.values ?? {})) {
      live[id] = value;
      store.setLive(id, value);
    }
    const used = refIds(live, new Set());
    for (const id of [...pushed]) {
      if (!used.has(id)) {
        // after a reload the new document may hold the id itself: never delete a document buffer
        if (!target.inDocument(id)) target.delete(id);
        pushed.delete(id);
      }
    }
    options.onUpdate?.(header.seq);
    answer(header.seq);
  }

  function onMessage(event: { data: unknown }): void {
    const data = event.data;
    if (typeof data === "string") {
      let message;
      try {
        message = decodeText(data);
      } catch (error) {
        options.onError?.(error instanceof Error ? error.message : String(error), null);
        return;
      }
      if (message.type === "reload") onReload();
      else {
        options.onError?.(message.message, message.seq);
        if (typeof message.seq === "number") answer(message.seq);
      }
      return;
    }
    if (data instanceof ArrayBuffer) applyFrame(data);
    else if (ArrayBuffer.isView(data)) applyFrame(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
    else if (typeof Blob !== "undefined" && data instanceof Blob) void data.arrayBuffer().then(applyFrame);
  }

  function open(): void {
    if (closed) return;
    timer = null;
    status("connecting");
    nextSeq = 0;
    sent = -1;
    applied = -1;
    answeredSeq = -1;
    const current = createSocket(options.url ?? defaultUrl());
    socket = current;
    current.binaryType = "arraybuffer";
    current.onopen = () => {
      if (socket !== current) return;
      attempts = 0;
      status("open");
      send();
    };
    current.onmessage = (event) => {
      if (socket === current) onMessage(event);
    };
    current.onerror = () => undefined;
    current.onclose = () => {
      if (socket !== current) return;
      socket = null;
      status("closed");
      if (closed) return;
      const delay = Math.min(10000, 500 * 2 ** attempts);
      attempts++;
      timer = setTimer(open, delay);
    };
  }

  function shut(): void {
    if (timer !== null) clearTimer(timer);
    timer = null;
    const current = socket;
    socket = null;
    if (current) {
      current.onclose = null;
      current.onmessage = null;
      current.close();
    }
  }

  return {
    connect() {
      closed = false;
      subscribe();
      if (!socket && timer === null) open();
    },
    close() {
      closed = true;
      unsubscribe?.();
      unsubscribe = null;
      shut();
      status("closed");
      check();
    },
    restart(next) {
      if (next) params = [...next];
      shut();
      closed = false;
      attempts = 0;
      subscribe();
      open();
    },
    get sent() {
      return sent;
    },
    get applied() {
      return applied;
    },
    liveValues: () => ({ ...live }),
    pending: isPending,
    flush() {
      if (dirty) send();
    },
    answered(limit) {
      if (dirty) send();
      if (!isPending()) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        let timer: unknown = null;
        const wake = () => {
          waiters.delete(wake);
          if (timer !== null) clearTimer(timer);
          resolve();
        };
        waiters.add(wake);
        timer = setTimer(() => {
          if (!waiters.delete(wake)) return;
          reject(new Error(`no answer from the live server after ${limit / 1000} s`));
        }, limit);
      });
    },
  };
}
