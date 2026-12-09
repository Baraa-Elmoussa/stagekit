// Pure helpers of the elements: value formatting, code lines, table cells, the custom model.
import { describe, expect, it } from "vitest";
import type { Param } from "@/contract/types";
import { escapeHtml, formatNumber, formatValue, renderMarkdown } from "@/core/markdown";
import { highlightLines, inRanges, splitLines } from "@/elements/code";
import { createModel } from "@/elements/custom";
import { formatCell } from "@/elements/table";
import { makeStore } from "./helpers";

describe("text", () => {
  it("formats non-string values: at most 4 significant digits, no trailing zeros", () => {
    expect(formatNumber(2)).toBe("2");
    expect(formatNumber(1.5)).toBe("1.5");
    expect(formatNumber(1 / 3)).toBe("0.3333");
    expect(formatNumber(2.5e-7)).toBe("2.5e-7");
    expect(formatNumber(1234567)).toBe("1235000");
    expect(formatNumber(-0.000123456)).toBe("-0.0001235");
    expect(formatNumber(10.0)).toBe("10");
    expect(formatValue(true)).toBe("true");
    expect(formatValue(false)).toBe("false");
    expect(formatValue(undefined)).toBe("");
    expect(formatValue("x")).toBe("x");
  });

  it("renders Markdown with raw HTML shown as text", () => {
    const html = renderMarkdown("# T\n\n*e* `c` <b onclick=x>raw</b>\n\n<script>alert(1)</script>");
    expect(html).toContain("<h1>T</h1>");
    expect(html).toContain("<em>e</em>");
    expect(html).toContain("<code>c</code>");
    expect(html).not.toContain("<b ");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(escapeHtml(`<a href="x">'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&lt;/a&gt;");
  });
});

describe("code", () => {
  it("splits highlighted HTML into lines, reopening spans across line breaks", () => {
    expect(splitLines('a\n<span class="s">"x\ny"</span>\nb')).toEqual(["a", '<span class="s">"x</span>', '<span class="s">y"</span>', "b"]);
  });

  it("highlights with the listed languages, one entry per line", () => {
    const lines = highlightLines('s = """a\nb"""\nprint(s)\n', "python");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("hljs-string");
    expect(lines[1]).toContain("hljs-string");
    expect(highlightLines("<b>", "plaintext")).toEqual(["&lt;b&gt;"]);
  });

  it("finds lines in 1-based inclusive ranges", () => {
    expect([1, 2, 3, 4, 5].filter((n) => inRanges(n, [[2, 3], [5, 5]]))).toEqual([2, 3, 5]);
  });
});

describe("table", () => {
  it("shows numbers with digits decimals when given", () => {
    expect(formatCell(1.25, 1)).toBe("1.3");
    expect(formatCell(2.5, 3)).toBe("2.500");
    expect(formatCell(1.999, 2)).toBe("2.00");
    expect(formatCell(2.5, null)).toBe("2.5");
    expect(formatCell(null, 2)).toBe("");
    expect(formatCell(true, null)).toBe("true");
    expect(formatCell("arch", 2)).toBe("arch");
  });
  it("keeps integers as integers when digits is given", () => {
    expect(formatCell(3, 2)).toBe("3");
    expect(formatCell(-12, 3)).toBe("-12");
  });
});

describe("custom model", () => {
  const params: Record<string, Param> = { level: { kind: "slider", label: "level", value: 3, min: 0, max: 10, step: 0.1 } };
  it("gets, sets and listens to params and data keys", () => {
    const store = makeStore(params);
    const { model, dispose } = createModel(store, ["level"], { greeting: "hi" });
    expect(model.get("level")).toBe(3);
    expect(model.get("greeting")).toBe("hi");
    const seen: unknown[] = [];
    model.on("level", (v) => seen.push(v));
    model.on("greeting", (v) => seen.push(v));
    model.set("level", 4);
    expect(store.get("level")).toBe(4);
    model.set("greeting", "hello");
    expect(model.get("greeting")).toBe("hello");
    expect(seen).toEqual([4, "hello"]);
    expect(() => model.get("nope")).toThrow(/valid keys: level, greeting/);
    dispose();
    store.set("level", 5);
    expect(seen).toEqual([4, "hello"]);
  });
});
