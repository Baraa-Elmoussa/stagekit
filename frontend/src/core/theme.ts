// Theme tokens -> CSS custom properties (docs/contract.md section 8).

import type { Theme } from "@/contract/types";
import { THEME_TOKENS } from "@/contract/spec";

/** `--sk-<token>` -> CSS value: lengths in px, durations in s, numbers unitless, colours and fonts as given. */
export function themeVars(theme: Theme): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(theme.tokens)) {
    const kind = THEME_TOKENS[key];
    out[`--sk-${key}`] = kind === "length" ? `${value}px` : kind === "duration" ? `${value}s` : String(value);
  }
  return out;
}
