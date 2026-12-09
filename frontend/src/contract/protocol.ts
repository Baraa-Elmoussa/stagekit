// The live protocol (docs/contract.md section 12). Twin of src/stagekit/server/protocol.py.
// Both are tested against tests/fixtures/frames/update.bin.

import type { Dtype } from "./types";

/** WebSocket endpoint of the live server. */
export const WS_PATH = "/ws";
/** The document as JSON in live mode. */
export const DOCUMENT_PATH = "/document";
/** Prefix of the runtime files in live mode. */
export const RUNTIME_PATH = "/runtime/";
/** Prefix of buffer files (<id>.bin) when the live document uses url buffers. */
export const BUFFERS_PATH = "/buffers/";
/** Buffers in an update frame start at multiples of this many bytes (from the frame start). */
export const HEADER_ALIGN = 8;

export type ParamValue = number | boolean | string;

/** Client -> server (text): the full current value of every param a $live value depends on. */
export interface ParamsMessage {
  type: "params";
  seq: number;
  values: Record<string, ParamValue>;
}

/** Server -> client (text): fetch /document again and re-render. */
export interface ReloadMessage {
  type: "reload";
}

/** Server -> client (text): computing the values for seq failed. */
export interface ErrorMessage {
  type: "error";
  seq: number | null;
  message: string;
}

export interface FrameBufferEntry {
  dtype: Dtype;
  shape: number[];
  /** Bytes from the start of the buffer section; a multiple of 8. */
  offset: number;
  /** Byte length. */
  length: number;
}

/** Server -> client (binary): the JSON header of an update frame. */
export interface UpdateHeader {
  type: "update";
  seq: number;
  /** $live id -> value whose arrays are {"$ref": id}. */
  values: Record<string, unknown>;
  buffers: Record<string, FrameBufferEntry>;
}

export type TypedArray = Int8Array | Uint8Array | Int16Array | Uint16Array | Int32Array | Uint32Array | Float32Array;

export interface DecodedFrame {
  header: UpdateHeader;
  /** Buffer id -> typed array viewing the frame (no copy). */
  buffers: Record<string, { dtype: Dtype; shape: number[]; data: TypedArray }>;
}

const CONSTRUCTORS = {
  int8: Int8Array,
  uint8: Uint8Array,
  int16: Int16Array,
  uint16: Uint16Array,
  int32: Int32Array,
  uint32: Uint32Array,
  float32: Float32Array,
} as const;

/** The typed array class of a dtype. */
export function arrayClass(dtype: Dtype) {
  const cls = CONSTRUCTORS[dtype];
  if (!cls) throw new Error(`unknown dtype ${JSON.stringify(dtype)}; valid: ${Object.keys(CONSTRUCTORS).join(", ")}`);
  return cls;
}

/** A typed array of `dtype` viewing `length` bytes of `buffer` at `byteOffset` (must be aligned). */
export function viewArray(dtype: Dtype, buffer: ArrayBufferLike, byteOffset: number, length: number): TypedArray {
  const cls = arrayClass(dtype);
  if (length % cls.BYTES_PER_ELEMENT !== 0) throw new Error(`${length} bytes are not a whole number of ${dtype}`);
  return new cls(buffer as ArrayBuffer, byteOffset, length / cls.BYTES_PER_ELEMENT);
}

/** Decode an update frame (inverse of protocol.py encode_update). */
export function decodeFrame(frame: ArrayBuffer): DecodedFrame {
  if (frame.byteLength < 4) throw new Error("update frame is shorter than its 4-byte header length");
  const n = new DataView(frame).getUint32(0, true);
  if (4 + n > frame.byteLength) throw new Error(`update frame header length ${n} exceeds the frame`);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(frame, 4, n))) as UpdateHeader;
  if (header?.type !== "update") throw new Error("update frame header must have type 'update'");
  const start = 4 + n;
  const buffers: DecodedFrame["buffers"] = {};
  for (const [id, entry] of Object.entries(header.buffers ?? {})) {
    if (start + entry.offset + entry.length > frame.byteLength) throw new Error(`buffer ${id} runs past the frame`);
    buffers[id] = { dtype: entry.dtype, shape: entry.shape, data: viewArray(entry.dtype, frame, start + entry.offset, entry.length) };
  }
  return { header, buffers };
}

/** Encode an update frame (tests and tools; the server writes frames in Python). */
export function encodeFrame(
  seq: number,
  values: Record<string, unknown>,
  arrays: Record<string, { dtype: Dtype; shape: number[]; data: TypedArray }>,
): ArrayBuffer {
  const entries: Record<string, FrameBufferEntry> = {};
  let offset = 0;
  for (const [id, a] of Object.entries(arrays)) {
    entries[id] = { dtype: a.dtype, shape: a.shape, offset, length: a.data.byteLength };
    offset += a.data.byteLength + ((HEADER_ALIGN - (a.data.byteLength % HEADER_ALIGN)) % HEADER_ALIGN);
  }
  let text = JSON.stringify({ type: "update", seq, values, buffers: entries });
  let bytes = new TextEncoder().encode(text);
  const pad = (HEADER_ALIGN - ((4 + bytes.length) % HEADER_ALIGN)) % HEADER_ALIGN;
  if (pad) {
    text += " ".repeat(pad);
    bytes = new TextEncoder().encode(text);
  }
  const out = new ArrayBuffer(4 + bytes.length + offset);
  new DataView(out).setUint32(0, bytes.length, true);
  new Uint8Array(out, 4, bytes.length).set(bytes);
  for (const [id, a] of Object.entries(arrays)) {
    new Uint8Array(out, 4 + bytes.length + entries[id].offset, a.data.byteLength).set(
      new Uint8Array(a.data.buffer, a.data.byteOffset, a.data.byteLength),
    );
  }
  return out;
}

/** Parse a text message from the server. */
export function decodeText(text: string): ReloadMessage | ErrorMessage {
  const data = JSON.parse(text);
  if (data?.type === "reload") return { type: "reload" };
  if (data?.type === "error") return { type: "error", seq: data.seq ?? null, message: String(data.message ?? "") };
  throw new Error(`unknown message type ${JSON.stringify(data?.type)}; valid: reload, error`);
}

/** The params message the client sends. */
export function encodeParams(seq: number, values: Record<string, ParamValue>): string {
  const message: ParamsMessage = { type: "params", seq, values };
  return JSON.stringify(message);
}
