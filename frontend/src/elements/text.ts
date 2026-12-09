// text: Markdown (raw HTML off) or plain text; a resolved non-string value is formatted.

import { defineComponent, h, ref } from "vue";
import type { Box } from "@/contract/types";
import { sidePoint } from "@/core/geometry";
import { escapeHtml, formatValue, renderMarkdown } from "@/core/markdown";
import { useSlide, type SlideContext } from "@/core/slide";
import { elementProps, fontSize } from "./common";

/** The union of the line boxes of the text inside an element (block boxes left out), or null. */
function textBox(slide: SlideContext, element: HTMLElement): Box | null {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent?.trim()) continue;
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) {
      if (rect.width <= 0 || rect.height <= 0) continue;
      x0 = Math.min(x0, rect.left);
      y0 = Math.min(y0, rect.top);
      x1 = Math.max(x1, rect.right);
      y1 = Math.max(y1, rect.bottom);
    }
  }
  if (!(x1 > x0 && y1 > y0)) return null;
  return slide.box({ getBoundingClientRect: () => new DOMRect(x0, y0, x1 - x0, y1 - y0) });
}

export const TextElement = defineComponent({
  name: "SkText",
  props: elementProps<"text">(),
  setup(props) {
    const slide = useSlide();
    const host = ref<HTMLElement | null>(null);
    // a connector to a text attaches to the text itself, not to the whole layout cell
    props.ctx.provideAnchors((part, point, side) => {
      const element = host.value;
      if (part !== null || point !== null || !element || !element.textContent?.trim()) return null;
      const text = textBox(slide, element);
      if (!text) return null;
      const cell: Box = slide.box(element.parentElement ?? element);
      // clip to the element's box (overflowing text is not visible)
      const x = Math.max(text[0], cell[0]);
      const y = Math.max(text[1], cell[1]);
      const box: Box = [x, y, Math.min(text[0] + text[2], cell[0] + cell[2]) - x, Math.min(text[1] + text[3], cell[1] + cell[3]) - y];
      return box[2] > 0 && box[3] > 0 ? sidePoint(box, side) : null;
    });
    return () => {
      const p = props.props;
      const value = p.text;
      const html = p.format === "markdown" && typeof value === "string" ? renderMarkdown(value) : escapeHtml(formatValue(value));
      return h("div", {
        class: ["sk-text", `sk-text-${p.format}`],
        ref: host,
        style: { fontSize: fontSize(p.size), textAlign: p.align, color: p.color ?? undefined },
        innerHTML: html,
      });
    };
  },
});
