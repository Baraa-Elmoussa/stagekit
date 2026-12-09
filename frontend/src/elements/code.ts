// code: highlight.js with exactly CODE_LANGUAGES; one row per line so `highlight` ranges dim the
// other lines (cross-faded over the step) and a line can be a connector anchor.

import { computed, defineComponent, h, ref } from "vue";
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import plaintext from "highlight.js/lib/languages/plaintext";
import python from "highlight.js/lib/languages/python";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { CODE_LANGUAGES } from "@/contract/spec";
import { escapeHtml, formatValue } from "@/core/markdown";
import { useSlide } from "@/core/slide";
import { elementProps, fadeCss, fontSize, partPoint, useFadePatches } from "./common";

const LANGUAGES = { python, javascript, typescript, json, bash, cpp, c, yaml, xml, plaintext } as const;
for (const name of CODE_LANGUAGES) hljs.registerLanguage(name, LANGUAGES[name]);

/** Split highlighted HTML into lines, closing and reopening the spans that cross a line break. */
export function splitLines(html: string): string[] {
  const lines: string[] = [];
  const open: string[] = [];
  let current = "";
  for (const m of html.matchAll(/(<span[^>]*>)|(<\/span>)|(\n)|([^<\n]+)/g)) {
    if (m[1]) {
      open.push(m[1]);
      current += m[1];
    } else if (m[2]) {
      open.pop();
      current += m[2];
    } else if (m[3]) {
      lines.push(current + "</span>".repeat(open.length));
      current = open.join("");
    } else current += m[4];
  }
  lines.push(current);
  return lines;
}

const cache = new Map<string, string[]>();

/** Highlighted HTML of every line of a source. */
export function highlightLines(code: string, language: string): string[] {
  const key = `${language}\u0000${code}`;
  let lines = cache.get(key);
  if (!lines) {
    const source = code.endsWith("\n") ? code.slice(0, -1) : code;
    const html =
      language === "plaintext" || !hljs.getLanguage(language) ? escapeHtml(source) : hljs.highlight(source, { language, ignoreIllegals: true }).value;
    lines = splitLines(html);
    if (cache.size > 200) cache.clear();
    cache.set(key, lines);
  }
  return lines;
}

/** Whether 1-based line `n` is in one of the ranges. */
export function inRanges(n: number, ranges: readonly (readonly [number, number])[]): boolean {
  return ranges.some(([a, b]) => n >= a && n <= b);
}

export const CodeElement = defineComponent({
  name: "SkCode",
  props: elementProps<"code">(),
  setup(props) {
    const slide = useSlide();
    const fade = useFadePatches(props.ctx, ["highlight"]);
    const root = ref<HTMLElement | null>(null);
    const lines = computed(() => {
      const code = props.props.code;
      return highlightLines(typeof code === "string" ? code : formatValue(code), props.props.language);
    });
    props.ctx.provideAnchors((part, _point, side) => {
      if (part === null || !root.value) return null;
      return partPoint(slide, root.value.querySelector(`[data-line="${CSS.escape(part)}"] > .sk-line-text`), side);
    });
    return () => {
      const p = props.props;
      const ranges = p.highlight;
      const any = ranges.length > 0;
      const transition = fadeCss(fade.value);
      return h(
        "pre",
        { class: ["sk-code", { "sk-code-numbered": p.line_numbers }], ref: root, style: { fontSize: fontSize(p.size, "code-size") } },
        [
          h(
            "code",
            { class: ["hljs", `language-${p.language}`] },
            lines.value.map((html, i) => {
              const on = any && inRanges(i + 1, ranges);
              return h("span", { key: i, class: ["sk-line", { "sk-on": on, "sk-off": any && !on }], "data-line": i + 1, style: { transition } }, [
                p.line_numbers ? h("span", { class: "sk-line-number", "aria-hidden": "true" }, String(i + 1)) : null,
                h("span", { class: "sk-line-text", innerHTML: html || " " }),
              ]);
            }),
          ),
        ],
      );
    };
  },
});
