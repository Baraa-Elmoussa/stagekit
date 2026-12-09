// Typed arrays of a document: decoded once, cached by id (docs/contract.md section 3).

import type { Buffer as BufferEntry, Dtype } from "@/contract/types";
import { arrayClass, viewArray, type TypedArray } from "@/contract/protocol";

export type { TypedArray };

/** A typed array with its shape (C order, last index fastest). */
export interface NDArray {
  readonly data: TypedArray;
  readonly shape: readonly number[];
  readonly dtype: Dtype;
}

const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/** Number of elements of a shape. */
export function sizeOf(shape: readonly number[]): number {
  return shape.reduce((a, b) => a * b, 1);
}

/** Decode standard base64 (with padding) to bytes. */
export function decodeBase64(text: string): Uint8Array {
  const native = (Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array }).fromBase64;
  if (native) return native(text);
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** Wrap bytes (copied to an aligned buffer if needed) as an NDArray. */
export function ndarrayFromBytes(dtype: Dtype, shape: readonly number[], bytes: Uint8Array): NDArray {
  const cls = arrayClass(dtype);
  const expected = sizeOf(shape) * cls.BYTES_PER_ELEMENT;
  if (bytes.byteLength !== expected) {
    throw new Error(`${bytes.byteLength} bytes do not match dtype ${dtype} and shape [${shape.join(", ")}]`);
  }
  const aligned = bytes.byteOffset % cls.BYTES_PER_ELEMENT === 0 ? bytes : bytes.slice();
  return { dtype, shape: [...shape], data: viewArray(dtype, aligned.buffer, aligned.byteOffset, aligned.byteLength) };
}

export interface BufferCacheOptions {
  /** Base URL that `url` entries are relative to (default: the page). */
  baseUrl?: string;
  /** fetch implementation (tests). */
  fetch?: typeof fetch;
}

/**
 * Every buffer the runtime knows: the document's (`data` decoded on first use, `url` fetched by
 * `load()`) and those pushed by live frames (`put`). One NDArray object per id.
 */
export class BufferCache {
  private readonly entries = new Map<string, BufferEntry>();
  private readonly decoded = new Map<string, NDArray>();

  constructor(
    entries: Record<string, BufferEntry> = {},
    private readonly options: BufferCacheOptions = {},
  ) {
    if (!LITTLE_ENDIAN) throw new Error("stagekit needs a little-endian platform");
    this.addEntries(entries);
  }

  /** Add document buffer entries (decoded lazily). */
  addEntries(entries: Record<string, BufferEntry>): void {
    for (const [id, entry] of Object.entries(entries)) {
      this.entries.set(id, entry);
      this.decoded.delete(id);
    }
  }

  /** Fetch every `url` buffer that is not loaded yet. */
  async load(): Promise<void> {
    const doFetch = this.options.fetch ?? fetch;
    const base = this.options.baseUrl ?? (typeof location !== "undefined" ? location.href : undefined);
    const pending = [...this.entries].filter(([id, e]) => e.url !== undefined && !this.decoded.has(id));
    await Promise.all(
      pending.map(async ([id, entry]) => {
        const url = base ? new URL(entry.url!, base).toString() : entry.url!;
        const response = await doFetch(url);
        if (!response.ok) throw new Error(`buffer ${id}: GET ${url} failed with ${response.status}`);
        const bytes = new Uint8Array(await response.arrayBuffer());
        this.decoded.set(id, ndarrayFromBytes(entry.dtype, entry.shape, bytes));
      }),
    );
  }

  /**
   * Store a pushed buffer (from a live frame). An id always means the same bytes (contract section
   * 3), so for an id already decoded the cached array is kept and returned: identity checks
   * downstream (the viewer re-uploads a buffer only when its array changes) see no change.
   */
  put(id: string, dtype: Dtype, shape: readonly number[], data: TypedArray): NDArray {
    if (data.length !== sizeOf(shape)) throw new Error(`buffer ${id}: ${data.length} values for shape [${shape.join(", ")}]`);
    const known = this.decoded.get(id);
    if (known) return known;
    const array: NDArray = { dtype, shape: [...shape], data };
    this.decoded.set(id, array);
    return array;
  }

  /** Whether the id is one of the document's own buffers (not only pushed by a live frame). */
  inDocument(id: string): boolean {
    return this.entries.has(id);
  }

  has(id: string): boolean {
    return this.decoded.has(id) || this.entries.has(id);
  }

  ids(): string[] {
    return [...new Set([...this.entries.keys(), ...this.decoded.keys()])];
  }

  delete(id: string): void {
    this.entries.delete(id);
    this.decoded.delete(id);
  }

  /** The array of a buffer; throws for an unknown id or a `url` buffer not loaded yet. */
  get(id: string): NDArray {
    const hit = this.decoded.get(id);
    if (hit) return hit;
    const entry = this.entries.get(id);
    if (!entry) throw new Error(`unknown buffer ${JSON.stringify(id)}`);
    if (entry.data === undefined) throw new Error(`buffer ${id} has a url; await BufferCache.load() first`);
    const array = ndarrayFromBytes(entry.dtype, entry.shape, decodeBase64(entry.data));
    this.decoded.set(id, array);
    return array;
  }
}
