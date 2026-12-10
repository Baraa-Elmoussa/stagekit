// The runtime stylesheet carries no rules for markup the runtime no longer writes: the 0.1 notes
// window (`.sk-notes*`) was replaced by the presenter view (`.sk-presenter*`) in 0.2.
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = resolve(__dirname, "../src");
const css = readFileSync(resolve(SRC, "style.css"), "utf8");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.(ts|vue)$/.test(entry.name) ? [readFileSync(path, "utf8")] : [];
  });
}

describe("style.css", () => {
  it("has no .sk-notes rules, and no source writes those classes", () => {
    expect(css).not.toMatch(/\.sk-notes\b/);
    expect(sources(SRC).join("\n")).not.toMatch(/sk-notes\b/);
  });
});
