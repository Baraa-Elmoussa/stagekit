// Equation terms `{{name}}` and `{{name:latex}}` (docs/contract.md section 6, equation).
// `equationTerms` follows Python's reference parser `stagekit.elements.equation_terms` exactly
// (tested on cases it produced: tests/data/equation_terms.json).

const TERM = /\{\{([A-Za-z][A-Za-z0-9_]*)(\}\}|:)/g;

/**
 * Index of the `}}` closing a `{{name:` body that starts at `start`, or -1: the body is
 * brace-balanced, `\x` skips a character, a `}` at depth 0 must be followed by another `}`.
 */
function bodyEnd(latex: string, start: number): number {
  let depth = 0;
  let i = start;
  while (i < latex.length) {
    const c = latex[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") {
      if (depth === 0) return latex.startsWith("}}", i) ? i : -1;
      depth--;
    }
    i++;
  }
  return -1;
}

/** Names of the terms in a LaTeX string, in order, without repeats; throws for an unclosed `{{name:` term. */
export function equationTerms(latex: string): string[] {
  const names: string[] = [];
  for (const match of latex.matchAll(TERM)) {
    const name = match[1];
    if (match[2] === ":" && bodyEnd(latex, match.index + match[0].length) < 0) {
      throw new Error(`Equation: term {{${name}:...}} is not closed by '}}'`);
    }
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

/** The CSS class of a term's spans. */
export function termClass(name: string): string {
  return `sk-term-${name}`;
}

/**
 * LaTeX for KaTeX: each term becomes `{\htmlClass{sk-term-<name>}{<latex>}}` (the braces keep
 * `\frac{{a}}{b}` valid), recursively inside term bodies.
 */
export function termsToKatex(latex: string): string {
  let out = "";
  let i = 0;
  const pattern = new RegExp(TERM.source, "g");
  while (i < latex.length) {
    pattern.lastIndex = i;
    const match = pattern.exec(latex);
    if (!match) break;
    out += latex.slice(i, match.index);
    const name = match[1];
    const after = match.index + match[0].length;
    if (match[2] === "}}") {
      out += `{\\htmlClass{${termClass(name)}}{${name}}}`;
      i = after;
    } else {
      const end = bodyEnd(latex, after);
      if (end < 0) throw new Error(`Equation: term {{${name}:...}} is not closed by '}}'`);
      out += `{\\htmlClass{${termClass(name)}}{${termsToKatex(latex.slice(after, end))}}}`;
      i = end + 2;
    }
  }
  return out + latex.slice(i);
}
