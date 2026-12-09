// Theme tokens the viewer draws with, read from the CSS custom properties `--sk-<token>` the
// runtime sets on the deck root (contract section 8). Defaults are the light theme.

export interface ViewerTheme {
  fg: string;
  bg: string;
  face: string;
  edge: string;
  hiddenEdge: string;
  /** Visible edge width in logical px. */
  edgeWidth: number;
  /** Label font size in logical px when a label's size is null (0.6 x font-size). */
  labelSize: number;
  font: string;
}

export const DEFAULT_THEME: ViewerTheme = {
  fg: "#111111",
  bg: "#ffffff",
  face: "#ececec",
  edge: "#111111",
  hiddenEdge: "#9a9a9a",
  edgeWidth: 1.5,
  labelSize: 0.6 * 32,
  font: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
};

function normalizeColor(value: string, fallback: string): string {
  const v = value.trim();
  if (/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(v)) return v.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(v)) return ("#" + v[1] + v[1] + v[2] + v[2] + v[3] + v[3]).toLowerCase();
  const m = /^rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)/.exec(v);
  if (m) return "#" + [m[1], m[2], m[3]].map((c) => Number(c).toString(16).padStart(2, "0")).join("");
  return fallback;
}

/** Read the viewer's theme tokens from computed styles of `el` (inherited custom properties). */
export function readTheme(el: Element | null): ViewerTheme {
  if (!el || typeof getComputedStyle === "undefined") return { ...DEFAULT_THEME };
  const style = getComputedStyle(el);
  const get = (token: string) => style.getPropertyValue(`--sk-${token}`);
  const num = (token: string, fallback: number) => {
    const v = parseFloat(get(token));
    return Number.isFinite(v) ? v : fallback;
  };
  const font = get("font-body").trim();
  return {
    fg: normalizeColor(get("fg"), DEFAULT_THEME.fg),
    bg: normalizeColor(get("viewer-bg"), DEFAULT_THEME.bg),
    face: normalizeColor(get("viewer-face"), DEFAULT_THEME.face),
    edge: normalizeColor(get("viewer-edge"), DEFAULT_THEME.edge),
    hiddenEdge: normalizeColor(get("viewer-hidden-edge"), DEFAULT_THEME.hiddenEdge),
    edgeWidth: num("viewer-edge-width", DEFAULT_THEME.edgeWidth),
    labelSize: 0.6 * num("font-size", 32),
    font: font || DEFAULT_THEME.font,
  };
}
