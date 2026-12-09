// Markdown of Text and notes: links limited to safe schemes, inline math with KaTeX.
import { describe, expect, it } from "vitest";
import { renderMarkdown } from "@/core/markdown";

describe("markdown links and images", () => {
  it("drops javascript: and other unsafe schemes, keeping the link text (reviewer payloads)", () => {
    for (const source of [
      "[click](javascript:alert(1))",
      "[click](JaVaScRiPt:alert(1))",
      "[click](java\tscript:alert(1))",
      "[click](javascript&#58;alert(1))",
      "[click](&#x6A;avascript:alert(1))",
      "[click](vbscript:msgbox(1))",
      "[click](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)",
      "[click][r]\n\n[r]: javascript:alert(1)",
    ]) {
      const html = renderMarkdown(source);
      expect(html, source).not.toMatch(/href|javascript|vbscript|data:/i);
      expect(html, source).toContain("click");
    }
    const auto = renderMarkdown("<javascript:alert(1)>");
    expect(auto).not.toMatch(/href/i);
    const image = renderMarkdown("![a cat](javascript:alert(1)) ![b](data:image/svg+xml,x)");
    expect(image).not.toMatch(/<img|javascript|data:/i);
    expect(image).toContain("a cat");
  });

  it("keeps http(s), mailto, relative and # links", () => {
    const html = renderMarkdown("[a](https://example.org/x) [b](http://example.org) [c](mailto:me@example.org) [d](notes.html) [e](#/3/1) [f](../up)");
    for (const href of ["https://example.org/x", "http://example.org", "mailto:me@example.org", "notes.html", "#/3/1", "../up"]) {
      expect(html).toContain(`href="${href}"`);
    }
    expect(renderMarkdown("![p](img/p.png)")).toContain('src="img/p.png"');
  });
});

describe("inline math in markdown", () => {
  it("renders $...$ inline and $$...$$ in display style with KaTeX", () => {
    const html = renderMarkdown("the deflection $v(x) = \\frac{w x}{24 EI}$ and $$H = \\frac{w L^2}{8 f}$$");
    expect(html).toContain('class="katex"');
    expect(html).toContain("katex-display");
    expect(html).not.toContain("$");
    expect(html.replace(/<annotation[\s\S]*?<\/annotation>/g, "")).not.toContain("\\frac"); // the TeX source stays only in MathML
  });

  it("leaves escaped dollars, prices and code alone", () => {
    expect(renderMarkdown("a \\$5 note")).toBe("<p>a $5 note</p>\n");
    expect(renderMarkdown("it costs $5 and $10")).not.toContain("katex");
    const code = renderMarkdown("`$x$` and\n\n```\n$y$\n```");
    expect(code).not.toContain("katex");
    expect(code).toContain("<code>$x$</code>");
    expect(code).toContain("$y$");
    expect(renderMarkdown("$x$")).toContain("katex");
    expect(renderMarkdown("$x\\,$ and $\\$$").match(/class="katex"/g)).toHaveLength(2); // ends with an escape: still math
  });

  it("shows bad LaTeX as an error in place, not a crash", () => {
    const html = renderMarkdown("bad $\\frac{1$ here");
    expect(html).toContain("here");
    expect(html).toContain("var(--sk-muted)"); // the theme's colour, not a hard-coded red
  });
});
