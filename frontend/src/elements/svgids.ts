// SVG preparation (docs/contract.md section 6, svg): every id and class is prefixed with
// `sk-<element>-` and every reference to an id rewritten (`url(#id)`, `href="#id"`, id lists,
// selectors in <style>). The markup is sanitized: nothing runs and nothing loads from the network.
//
// - removed elements: every element not in the SVG namespace (iframe, object, embed, HTML img or
//   style, editor metadata), and the SVG `script` and `foreignObject`;
// - removed attributes: event handlers (`on*`), `href` / `xlink:href` other than a same-document
//   `#id` (or a `data:image/` URI on `image` and `feImage`);
// - removed animations: `set` / `animate*` whose `attributeName` is an href or an event handler;
// - `url(...)` other than `#id` and `data:image/` (in attributes, style attributes and <style>) and
//   `image-set(...)` become `none`;
// - a <style> is parsed by the browser's own CSS parser and written back scoped: every selector is
//   prefixed with `:where([data-sk-scope="<prefix>"])` (the figure's root carries that attribute),
//   so a figure's rules never match the page or another figure; `@import`, `@font-face` and other
//   global at-rules are dropped (`@media`, `@supports`, `@layer` blocks keep their scoped rules,
//   `@keyframes` stays as it is).

const SVG_NS = "http://www.w3.org/2000/svg";
const ID_LIST_ATTRIBUTES = ["aria-labelledby", "aria-describedby", "aria-controls", "aria-owns", "aria-flowto"];
const REMOVED_SVG_ELEMENTS = new Set(["script", "foreignobject"]);
const ANIMATIONS = new Set(["set", "animate", "animatetransform", "animatemotion", "animatecolor", "discard"]);
const DATA_IMAGE_ELEMENTS = new Set(["image", "feimage"]);

/** `url(#id)` rewritten to the prefixed id; any other url() except `data:image/` (and every image-set()) becomes `none`. */
function rewriteUrls(text: string, ids: Map<string, string>, removed?: string[]): string {
  const out = text.replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi, (whole, quote: string, target: string) => {
    const url = target.trim();
    if (url.startsWith("#")) {
      const next = ids.get(url.slice(1));
      return next ? `url(${quote}#${next}${quote})` : whole;
    }
    if (/^data:image\//i.test(url)) return whole;
    removed?.push(`url(${url.slice(0, 40)})`);
    return "none";
  });
  return out.replace(/(?:-webkit-)?image-set\([^)]*\)/gi, () => {
    removed?.push("image-set()");
    return "none";
  });
}

/** Prefix the `.class` and `#id` tokens of a selector (strings and attribute selectors left alone). */
function prefixSelector(selector: string, prefix: string, ids: Map<string, string>): string {
  let out = "";
  let i = 0;
  while (i < selector.length) {
    const c = selector[i];
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < selector.length && selector[j] !== c) j += selector[j] === "\\" ? 2 : 1;
      out += selector.slice(i, j + 1);
      i = j + 1;
    } else if (c === "[") {
      // attribute selector: copy up to the matching ] (strings inside skipped)
      let j = i + 1;
      while (j < selector.length && selector[j] !== "]") {
        if (selector[j] === '"' || selector[j] === "'") {
          const q = selector[j];
          j++;
          while (j < selector.length && selector[j] !== q) j += selector[j] === "\\" ? 2 : 1;
        }
        j++;
      }
      out += selector.slice(i, j + 1);
      i = j + 1;
    } else if ((c === "." || c === "#") && /[-_a-zA-Z\\\u0080-\uffff]/.test(selector[i + 1] ?? "")) {
      let j = i + 1;
      while (j < selector.length && /[-\w\\\u0080-\uffff]/.test(selector[j])) j += selector[j] === "\\" ? 2 : 1;
      const name = selector.slice(i + 1, j);
      out += c === "." ? `.${prefix}${name}` : `#${ids.get(name) ?? prefix + name}`;
      i = j;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** Split a selector list at its top-level commas. */
function splitSelectors(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === "," && depth === 0) {
      parts.push(list.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(list.slice(start));
  return parts.map((s) => s.trim()).filter(Boolean);
}

interface CssRuleLike {
  readonly cssText: string;
  readonly selectorText?: string;
  readonly style?: { cssText: string };
  readonly cssRules?: ArrayLike<CssRuleLike>;
  readonly media?: { mediaText: string };
  readonly conditionText?: string;
  readonly name?: string;
  readonly constructor: { name: string };
}

function scopeRules(rules: ArrayLike<CssRuleLike>, scope: string, prefix: string, ids: Map<string, string>, removed: string[]): string {
  const out: string[] = [];
  for (const rule of Array.from(rules)) {
    const kind = rule.constructor.name;
    if (kind === "CSSStyleRule" && rule.selectorText !== undefined && rule.style) {
      const selectors = splitSelectors(rule.selectorText).map((s) => `${scope} ${prefixSelector(s, prefix, ids)}`);
      out.push(`${selectors.join(", ")} { ${rewriteUrls(rule.style.cssText, ids, removed)} }`);
    } else if (kind === "CSSMediaRule" && rule.media && rule.cssRules) {
      out.push(`@media ${rule.media.mediaText} { ${scopeRules(rule.cssRules, scope, prefix, ids, removed)} }`);
    } else if (kind === "CSSSupportsRule" && rule.cssRules) {
      out.push(`@supports ${rule.conditionText} { ${scopeRules(rule.cssRules, scope, prefix, ids, removed)} }`);
    } else if (kind === "CSSLayerBlockRule" && rule.cssRules) {
      out.push(`@layer ${rule.name ?? ""} { ${scopeRules(rule.cssRules, scope, prefix, ids, removed)} }`);
    } else if (kind === "CSSKeyframesRule") {
      out.push(rewriteUrls(rule.cssText, ids, removed));
    } else {
      removed.push(rule.cssText.split("{")[0].trim().slice(0, 40)); // @font-face, @import, @property, ...
    }
  }
  return out.join("\n");
}

/** A <style> sheet written back with every rule scoped to the figure (null when it cannot be parsed here). */
function scopeStyleSheet(text: string, scope: string, prefix: string, ids: Map<string, string>, removed: string[]): string | null {
  if (typeof CSSStyleSheet === "undefined") return null;
  const sheet = new CSSStyleSheet();
  try {
    if (/@import/i.test(text)) removed.push("@import");
    sheet.replaceSync(text); // drops @import rules by itself
  } catch {
    return null;
  }
  return scopeRules(sheet.cssRules as unknown as ArrayLike<CssRuleLike>, scope, prefix, ids, removed);
}

/** The local name of an attribute or element, lower case, without a namespace prefix. */
function bare(name: string): string {
  return name.slice(name.indexOf(":") + 1).toLowerCase();
}

export interface PreparedSvg {
  /** The prepared root, or null when the markup is not an SVG. */
  root: SVGSVGElement | null;
  /** Original id -> prefixed id. */
  ids: Map<string, string>;
  error: string | null;
  /** What the sanitizer removed because it could run code or load from the network (for a warning). */
  removed: string[];
}

/** Parse, sanitize and prefix an SVG string. */
export function prepareSvg(markup: string, prefix: string, parser: DOMParser = new DOMParser()): PreparedSvg {
  const ids = new Map<string, string>();
  const removed: string[] = [];
  const doc = parser.parseFromString(markup, "image/svg+xml");
  let root: Element | null = doc.documentElement;
  const failed = doc.getElementsByTagName("parsererror")[0];
  if (failed || !root || root.localName !== "svg" || root.namespaceURI !== SVG_NS) {
    // markup without xmlns (or not well-formed XML): read it the way an HTML page would
    root = parser.parseFromString(markup, "text/html").querySelector("svg");
    if (!root) {
      return { root: null, ids, removed, error: failed ? `invalid SVG: ${(failed.textContent ?? "").trim().slice(0, 200)}` : "the markup is not an <svg>" };
    }
  }
  for (const element of [...root.querySelectorAll("*")]) {
    if (!root.contains(element)) continue; // inside an element removed already
    const name = element.localName.toLowerCase();
    if (element.namespaceURI !== SVG_NS) {
      if (element.namespaceURI === "http://www.w3.org/1999/xhtml") removed.push(`<${element.localName}>`);
      element.remove();
    } else if (REMOVED_SVG_ELEMENTS.has(name)) {
      removed.push(`<${element.localName}>`);
      element.remove();
    } else if (ANIMATIONS.has(name)) {
      const target = bare((element.getAttribute("attributeName") ?? "").trim());
      if (target === "href" || target.startsWith("on")) {
        removed.push(`<${element.localName} attributeName="${target}">`);
        element.remove();
      }
    }
  }
  const all = [root, ...root.querySelectorAll("*")];
  for (const element of all) {
    const id = element.getAttribute("id");
    if (id) ids.set(id, `${prefix}${id}`);
  }
  for (const element of all) {
    for (const attribute of [...element.attributes]) {
      const name = attribute.name;
      const value = attribute.value;
      const local = bare(name);
      if (local.startsWith("on") || name === "data-sk-scope") {
        if (local.startsWith("on")) removed.push(name);
        element.removeAttributeNode(attribute);
        continue;
      }
      if (name === "id") {
        element.setAttribute("id", ids.get(value) ?? value);
      } else if (name === "class") {
        element.setAttribute("class", value.split(/\s+/).filter(Boolean).map((token) => prefix + token).join(" "));
      } else if (local === "href") {
        const url = value.trim();
        if (url.startsWith("#")) {
          const next = ids.get(url.slice(1));
          if (next) element.setAttributeNS(attribute.namespaceURI, name, `#${next}`);
        } else if (!(/^data:image\//i.test(url) && DATA_IMAGE_ELEMENTS.has(element.localName.toLowerCase()))) {
          removed.push(`${name}="${url.slice(0, 40)}"`);
          element.removeAttributeNode(attribute);
        }
      } else if (ID_LIST_ATTRIBUTES.includes(name)) {
        element.setAttribute(name, value.split(/\s+/).map((token) => ids.get(token) ?? token).join(" "));
      } else if (/url\(|image-set\(/i.test(value)) {
        element.setAttributeNS(attribute.namespaceURI, name, rewriteUrls(value, ids, removed));
      }
    }
  }
  const scope = `:where([data-sk-scope="${prefix.replace(/["\\]/g, "\\$&")}"])`;
  root.setAttribute("data-sk-scope", prefix);
  for (const style of [...root.querySelectorAll("style")]) {
    const text = style.textContent ?? "";
    const scoped = text.trim() ? scopeStyleSheet(text, scope, prefix, ids, removed) : "";
    if (scoped === null) {
      removed.push("<style> (could not be scoped)");
      style.remove();
    } else style.textContent = scoped;
  }
  return { root: root as unknown as SVGSVGElement, ids, removed, error: null };
}

/** Make the root fill its box with the given fit (contain, cover, fill). */
export function fitSvg(root: SVGSVGElement, fit: string): void {
  if (!root.getAttribute("viewBox")) {
    const w = parseFloat(root.getAttribute("width") ?? "");
    const h = parseFloat(root.getAttribute("height") ?? "");
    if (w > 0 && h > 0) root.setAttribute("viewBox", `0 0 ${w} ${h}`);
  }
  root.setAttribute("width", "100%");
  root.setAttribute("height", "100%");
  root.setAttribute("preserveAspectRatio", fit === "fill" ? "none" : fit === "cover" ? "xMidYMid slice" : "xMidYMid meet");
}
