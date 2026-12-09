// Text widths for the layout, from a 2D canvas with the plot's own font (no DOM layout needed).

import type { Measure } from "./layout";

type Context2D = { font: string; measureText(text: string): { width: number } };

let context: Context2D | null | undefined;

function canvasContext(): Context2D | null {
  if (context !== undefined) return context;
  context = null;
  try {
    if (typeof OffscreenCanvas !== "undefined") context = new OffscreenCanvas(1, 1).getContext("2d") as Context2D | null;
    else if (typeof document !== "undefined" && !/jsdom/i.test(navigator.userAgent)) {
      context = document.createElement("canvas").getContext("2d");
    }
  } catch {
    context = null;
  }
  return context;
}

/** Rough width when no canvas is available (tests): 0.58 em per character. */
export function estimateWidth(text: string, size: number): number {
  return text.length * size * 0.58;
}

const cache = new Map<string, number>();

/** A measure function for a font family (CSS font-family value). */
export function textMeasure(fontFamily: string): Measure {
  const ctx = canvasContext();
  if (!ctx || !fontFamily) return estimateWidth;
  return (text, size) => {
    const key = `${size}|${fontFamily}|${text}`;
    let width = cache.get(key);
    if (width === undefined) {
      ctx.font = `${size}px ${fontFamily}`;
      width = ctx.measureText(text).width;
      if (cache.size > 4000) cache.clear();
      cache.set(key, width);
    }
    return width;
  };
}
