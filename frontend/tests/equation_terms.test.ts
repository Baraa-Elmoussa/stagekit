// The TypeScript term parser against cases produced by Python's reference parser
// stagekit.elements.equation_terms (tests/data/equation_terms.json, generated once with .venv/bin/python).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import katex from "katex";
import { equationTerms, termsToKatex } from "@/elements/terms";

interface Case {
  latex: string;
  terms: string[] | null;
  error: string | null;
}

const cases = JSON.parse(readFileSync(new URL("./data/equation_terms.json", import.meta.url), "utf8")) as Case[];

describe("equation terms agree with Python", () => {
  it("has cases", () => expect(cases.length).toBeGreaterThan(20));
  it.each(cases.map((c) => [c.latex, c] as const))("%j", (_latex, c) => {
    if (c.error) {
      expect(() => equationTerms(c.latex)).toThrow(c.error);
      expect(() => termsToKatex(c.latex)).toThrow(/not closed/);
    } else {
      expect(equationTerms(c.latex)).toEqual(c.terms);
      // every term occurrence becomes a span; the rest is left as it was
      const out = termsToKatex(c.latex);
      for (const name of c.terms!) expect(out).toContain(`\\htmlClass{sk-term-${name}}`);
    }
  });
});

describe("terms to KaTeX", () => {
  it("wraps terms in braced \\htmlClass spans, recursively", () => {
    expect(termsToKatex("{{H}} = {{f:f_0}}")).toBe("{\\htmlClass{sk-term-H}{H}} = {\\htmlClass{sk-term-f}{f_0}}");
    expect(termsToKatex("{{a: 1 + {{b}} }}")).toBe("{\\htmlClass{sk-term-a}{ 1 + {\\htmlClass{sk-term-b}{b}} }}");
    expect(termsToKatex("x^2 + {{ y }}")).toBe("x^2 + {{ y }}");
  });

  it("renders with KaTeX: one span per occurrence, also for \\frac{{a}}{b}", () => {
    const render = (latex: string) =>
      katex.renderToString(termsToKatex(latex), { output: "html", throwOnError: true, trust: (c) => c.command === "\\htmlClass", strict: "ignore" });
    const html = render("{{H}} = \\frac{ {{w}} L^2 }{ 8 {{f:f_0}} } + {{w}}");
    expect(html.match(/sk-term-w/g)?.length).toBe(2);
    expect(html).toContain("sk-term-H");
    expect(html).toContain("sk-term-f");
    expect(render("\\frac{{a}}{b}")).toContain("sk-term-a");
  });
});
