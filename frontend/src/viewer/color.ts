// Colours and colormaps (contract section 7): 9 stops evenly spaced on [0, 1], linear in sRGB.

import { ClampToEdgeWrapping, DataTexture, LinearFilter, RGBAFormat, SRGBColorSpace, UnsignedByteType } from "three";
import { COLORMAPS } from "@/contract/spec";

/** '#rrggbb[aa]' -> [r, g, b] in 0..255 (alpha ignored); null for anything else. */
export function parseHex(color: string | null | undefined): [number, number, number] | null {
  if (typeof color !== "string" || !/^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(color)) return null;
  return [parseInt(color.slice(1, 3), 16), parseInt(color.slice(3, 5), 16), parseInt(color.slice(5, 7), 16)];
}

/** Alpha of '#rrggbbaa' in 0..1 (1 without alpha). */
export function hexAlpha(color: string | null | undefined): number {
  return typeof color === "string" && color.length === 9 ? parseInt(color.slice(7, 9), 16) / 255 : 1;
}

/** sRGB channel 0..1 -> linear. */
export function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** Lookup table: sRGB byte -> linear float. */
export const SRGB_TO_LINEAR = /* @__PURE__ */ (() => {
  const t = new Float32Array(256);
  for (let i = 0; i < 256; i++) t[i] = srgbToLinear(i / 255);
  return t;
})();

const stopCache = new Map<string, Float32Array>();

function stops(name: string): Float32Array {
  let s = stopCache.get(name);
  if (!s) {
    const list = COLORMAPS[name];
    if (!list) throw new Error(`unknown colormap ${JSON.stringify(name)}; colormaps: ${Object.keys(COLORMAPS).join(", ")}`);
    s = new Float32Array(list.length * 3);
    list.forEach((hex, i) => s!.set(parseHex(hex)!, i * 3));
    stopCache.set(name, s);
  }
  return s;
}

/**
 * Sample a colormap at t (clamped to [0, 1]); writes sRGB 0..255 into out[offset..offset+3].
 * Returns out.
 */
export function sampleColormap<T extends { [i: number]: number }>(name: string, t: number, out: T, offset = 0): T {
  const s = stops(name);
  const n = s.length / 3 - 1;
  const x = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0)) * n;
  const i = Math.min(n - 1, Math.floor(x));
  const f = x - i;
  for (let c = 0; c < 3; c++) out[offset + c] = s[i * 3 + c] * (1 - f) + s[(i + 1) * 3 + c] * f;
  return out;
}

/** Scalar value -> colormap parameter in [0, 1] for a range [lo, hi] (clamped). */
export function normalizeScalar(value: number, lo: number, hi: number): number {
  const span = hi - lo;
  if (!(Math.abs(span) > 0)) return 0.5;
  return Math.min(1, Math.max(0, (value - lo) / span));
}

const textureCache = new Map<string, DataTexture>();
export const COLORMAP_TEXELS = 256;

/** A 256 x 1 sRGB texture of a colormap (shared, never disposed: two exist at most). */
export function colormapTexture(name: string): DataTexture {
  let tex = textureCache.get(name);
  if (!tex) {
    const data = new Uint8Array(COLORMAP_TEXELS * 4);
    const rgb = [0, 0, 0];
    for (let i = 0; i < COLORMAP_TEXELS; i++) {
      sampleColormap(name, i / (COLORMAP_TEXELS - 1), rgb);
      data[i * 4] = Math.round(rgb[0]);
      data[i * 4 + 1] = Math.round(rgb[1]);
      data[i * 4 + 2] = Math.round(rgb[2]);
      data[i * 4 + 3] = 255;
    }
    tex = new DataTexture(data, COLORMAP_TEXELS, 1, RGBAFormat, UnsignedByteType);
    tex.colorSpace = SRGBColorSpace;
    tex.magFilter = LinearFilter;
    tex.minFilter = LinearFilter;
    tex.wrapS = ClampToEdgeWrapping;
    tex.wrapT = ClampToEdgeWrapping;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    textureCache.set(name, tex);
  }
  return tex;
}
