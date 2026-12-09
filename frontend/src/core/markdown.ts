// Markdown (CommonMark + GFM tables) with raw HTML shown as text (docs/contract.md section 6, text).
// Links and images keep only http(s), mailto and relative / # targets (others show their text);
// `$...$` and `$$...$$` are rendered with KaTeX (`\$` is a dollar; code spans and blocks are left).

import katex from "katex";
import { Marked, type Tokens } from "marked";

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Decode the character references a browser would decode in an attribute (`&#58;`, `&#x3A;`, `&colon;`, ...). */
function decodeReferences(text: string): string {
  const named: Record<string, string> = { colon: ":", tab: "\t", newline: "\n", amp: "&", sol: "/", period: "." };
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);?/gi, (whole, ref: string) => {
    if (ref[0] !== "#") return named[ref.toLowerCase()] ?? whole;
    const code = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
  });
}

/** Whether a link or image target is allowed: http(s), mailto, or relative (a path, `?query`, `#hash`). */
export function safeUrl(href: string): boolean {
  let url = href;
  try {
    url = decodeURIComponent(url);
  } catch {
    // keep it as it is
  }
  // browsers drop ASCII whitespace and control characters inside a scheme
  url = decodeReferences(url).replace(/[\u0000-\u0020\u007f]/g, "").toLowerCase();
  const scheme = /^([a-z][a-z0-9+.-]*):/.exec(url);
  return scheme === null || ["http", "https", "mailto"].includes(scheme[1]);
}

// a LaTeX error shows its source in place, in the theme's muted colour (no hard-coded red)
const MATH_OPTIONS = { throwOnError: false, errorColor: "var(--sk-muted)", output: "htmlAndMathml" } as const;

const marked = new Marked({ gfm: true, breaks: false, async: false });
marked.use({
  extensions: [
    {
      name: "math",
      level: "inline",
      start(src: string) {
        const i = src.indexOf("$");
        return i < 0 ? undefined : i;
      },
      tokenizer(src: string) {
        // $$...$$ (display), else $...$: no space after the opening or before the closing dollar,
        // and no digit after the closing one, so "$5 and $10" stays text
        const display = /^\$\$((?:\\[\s\S]|[^\\$]|\$(?!\$))+?)\$\$/.exec(src);
        if (display) return { type: "math", raw: display[0], text: display[1], display: true };
        const inline = /^\$(?![\s$])((?:\\[\s\S]|[^\\$])*?(?:\\[^\s]|[^\\\s$]))\$(?!\d)/.exec(src);
        if (inline) return { type: "math", raw: inline[0], text: inline[1], display: false };
        return undefined;
      },
      renderer(token) {
        return katex.renderToString(token.text as string, { ...MATH_OPTIONS, displayMode: token.display === true });
      },
    },
  ],
  renderer: {
    // raw HTML blocks and inline tags are not rendered: they show as text
    html({ text }) {
      return escapeHtml(text);
    },
    // a link to anything else than http(s), mailto or a relative target shows only its text
    link(token: Tokens.Link) {
      return safeUrl(token.href) ? false : this.parser.parseInline(token.tokens);
    },
    image(token: Tokens.Image) {
      return safeUrl(token.href) ? false : escapeHtml(token.text);
    },
  },
});

const cache = new Map<string, string>();

/** Markdown to HTML (cached by source; raw HTML escaped). */
export function renderMarkdown(source: string): string {
  let html = cache.get(source);
  if (html === undefined) {
    html = marked.parse(source, { async: false }) as string;
    if (cache.size > 500) cache.clear();
    cache.set(source, html);
  }
  return html;
}

/**
 * A resolved value shown as text: strings as they are, numbers with at most 4 significant digits
 * and no trailing zeros, booleans as true/false, nothing for null and undefined.
 */
export function formatValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return formatNumber(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value === null || value === undefined) return "";
  if (ArrayBuffer.isView(value)) return Array.from(value as unknown as ArrayLike<number>, formatNumber).join(", ");
  if (Array.isArray(value)) return value.map(formatValue).join(", ");
  return JSON.stringify(value);
}

export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  if (value === 0) return "0";
  const rounded = Number(value.toPrecision(4));
  const abs = Math.abs(rounded);
  if (abs >= 1e-4 && abs < 1e15) {
    // plain decimal notation, trailing zeros dropped
    const digits = Math.max(0, 3 - Math.floor(Math.log10(abs)));
    return String(Number(rounded.toFixed(Math.min(20, digits))));
  }
  return rounded.toExponential().replace(/\.?0+e/, "e");
}
