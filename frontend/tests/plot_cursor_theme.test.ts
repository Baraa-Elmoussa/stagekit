// The plot cursor is drawn in theme `cursor` (fg by default), never in the accent or a series colour.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { THEME_TOKENS } from "@/contract/spec";

it("draws the cursor line, halo and dot in var(--sk-cursor)", () => {
  const css = readFileSync(new URL("../src/plot/plot.css", import.meta.url), "utf8");
  for (const part of ["line", "halo", "dot"]) {
    const rule = css.match(new RegExp(`\\.sk-plot-cursor-${part} \\{([^}]*)\\}`))?.[1] ?? "";
    expect(rule).toContain("var(--sk-cursor)");
    expect(rule).not.toContain("--sk-accent");
  }
  expect(THEME_TOKENS.cursor).toBe("color");
});
