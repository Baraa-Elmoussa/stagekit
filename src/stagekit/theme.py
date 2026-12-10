"""Theme tokens: the only place where anything visual is decided.

The default theme is deliberately plain: the system font stack, near-black on white, one neutral
accent, and a dark variant. The document carries the complete resolved token set; the runtime
maps every token ``<key>`` to the CSS custom property ``--sk-<key>`` on the deck root (lengths in
``px``, durations in ``s``, numbers unitless, colours and fonts as given).
"""

from __future__ import annotations

from typing import Any

from ._contract import COLOR_PATTERN
from ._contract import check
from ._contract import color_hex

__all__ = ["Theme", "as_theme", "TOKEN_KINDS", "TOKEN_DOCS", "LIGHT", "DARK", "COLORMAPS"]

# token -> kind: "color", "font", "length" (logical px), "number" (unitless), "duration" (seconds)
TOKEN_KINDS: dict[str, str] = {
    "font-body": "font",
    "font-mono": "font",
    "font-size": "length",
    "title-size": "length",
    "code-size": "length",
    "line-height": "number",
    "fg": "color",
    "bg": "color",
    "muted": "color",
    "accent": "color",
    "cursor": "color",
    "surface": "color",
    "border": "color",
    "dim-opacity": "number",
    "padding": "length",
    "gap": "length",
    "radius": "length",
    "line-width": "length",
    "transition-duration": "duration",
    "morph-duration": "duration",
    "viewer-bg": "color",
    "viewer-face": "color",
    "viewer-edge": "color",
    "viewer-hidden-edge": "color",
    "viewer-edge-width": "length",
    "series-1": "color",
    "series-2": "color",
    "series-3": "color",
    "series-4": "color",
    "series-5": "color",
    "series-6": "color",
    "pointer-color": "color",
    "pointer-size": "length",
    "pen-color": "color",
    "pen-width": "length",
}

TOKEN_DOCS: dict[str, str] = {
    "font-body": "Font stack for text, titles, tables, labels, plots.",
    "font-mono": "Font stack for code.",
    "font-size": "Body text size (Text.size = null).",
    "title-size": "Slide title size.",
    "code-size": "Code text size (Code.size = null).",
    "line-height": "Line height of text.",
    "fg": "Text and line colour.",
    "bg": "Slide background.",
    "muted": "Secondary text (captions, axis ticks, slide number).",
    "accent": "The one accent colour (links, focus rings, code highlight bar, highlighted table rows, controls).",
    "cursor": "Plot cursor line and dot; follows fg unless set, so it differs from every series colour.",
    "surface": "Background of code blocks, tables and control panels.",
    "border": "Thin rules and panel borders.",
    "dim-opacity": "Opacity of dimmed things (code lines, equation terms, Svg dim ids).",
    "padding": "Slide padding.",
    "gap": "Default layout gap.",
    "radius": "Corner radius of panels.",
    "line-width": "Default stroke width of plot series and connectors.",
    "transition-duration": "Duration of fade and slide transitions.",
    "morph-duration": "Duration of morph transitions.",
    "viewer-bg": "3D viewer background.",
    "viewer-face": "Default face colour of meshes.",
    "viewer-edge": "Visible edge colour.",
    "viewer-hidden-edge": "Hidden (dashed) edge colour.",
    "viewer-edge-width": "Visible edge width.",
    "series-1": "Plot series colour 1 (series without a colour cycle through series-1..6).",
    "series-2": "Plot series colour 2.",
    "series-3": "Plot series colour 3.",
    "series-4": "Plot series colour 4.",
    "series-5": "Plot series colour 5.",
    "series-6": "Plot series colour 6.",
    "pointer-color": "Laser pointer dot (presenter tool, key l).",
    "pointer-size": "Laser pointer dot diameter.",
    "pen-color": "Pen strokes (presenter tool, key p).",
    "pen-width": "Pen stroke width.",
}

_FONT_BODY = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'
_FONT_MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace'

LIGHT: dict[str, Any] = {
    "font-body": _FONT_BODY,
    "font-mono": _FONT_MONO,
    "font-size": 32,
    "title-size": 52,
    "code-size": 24,
    "line-height": 1.35,
    "fg": "#111111",
    "bg": "#ffffff",
    "muted": "#6b6b6b",
    "accent": "#1f62c4",
    "cursor": "#111111",
    "surface": "#f4f4f4",
    "border": "#d4d4d4",
    "dim-opacity": 0.25,
    "padding": 64,
    "gap": 24,
    "radius": 4,
    "line-width": 2,
    "transition-duration": 0.4,
    "morph-duration": 0.8,
    "viewer-bg": "#ffffff",
    "viewer-face": "#ececec",
    "viewer-edge": "#111111",
    "viewer-hidden-edge": "#9a9a9a",
    "viewer-edge-width": 1.5,
    "series-1": "#0072b2",
    "series-2": "#d55e00",
    "series-3": "#009e73",
    "series-4": "#cc79a7",
    "series-5": "#e69f00",
    "series-6": "#56b4e9",
    "pointer-color": "#e0241b",
    "pointer-size": 16,
    "pen-color": "#e0241b",
    "pen-width": 4,
}

DARK: dict[str, Any] = {
    **LIGHT,
    "fg": "#ededed",
    "bg": "#121212",
    "muted": "#a0a0a0",
    "accent": "#6ea8ff",
    "cursor": "#ededed",
    "surface": "#1e1e1e",
    "border": "#3a3a3a",
    "viewer-bg": "#121212",
    "viewer-face": "#2a2a2a",
    "viewer-edge": "#ededed",
    "viewer-hidden-edge": "#777777",
    "series-1": "#56b4e9",
    "series-2": "#e69f00",
    "series-3": "#009e73",
    "series-4": "#cc79a7",
    "series-5": "#f0e442",
    "series-6": "#d55e00",
}

BASES = {"light": LIGHT, "dark": DARK}

# Colormaps: 9 stops evenly spaced on [0, 1], interpolated linearly in sRGB between stops.
# "sequential" is viridis (perceptually ordered); "diverging" is Moreland's cool-warm (neutral grey centre).
COLORMAPS: dict[str, list[str]] = {
    "sequential": [
        "#440154",
        "#472d7b",
        "#3b528b",
        "#2c728e",
        "#21918c",
        "#28ae80",
        "#5ec962",
        "#addc30",
        "#fde725",
    ],
    "diverging": [
        "#3b4cc0",
        "#6282ea",
        "#8db0fe",
        "#b8d0f9",
        "#dddddd",
        "#f5c4ad",
        "#f49a7b",
        "#de604d",
        "#b40426",
    ],
}


def token_schema(kind: str) -> dict:
    """JSON Schema of a token value of the given kind."""
    if kind == "color":
        return {"type": "string", "pattern": COLOR_PATTERN}
    if kind in ("length", "duration"):
        return {"type": "number", "minimum": 0}
    if kind == "number":
        return {"type": "number"}
    return {"type": "string", "minLength": 1}


def tokens_schema() -> dict:
    """JSON Schema of the complete token object (every token required)."""
    return {
        "type": "object",
        "properties": {k: {**token_schema(kind), "description": TOKEN_DOCS[k]} for k, kind in TOKEN_KINDS.items()},
        "required": list(TOKEN_KINDS),
        "additionalProperties": False,
    }


class Theme:
    """A complete set of theme tokens: a base (light or dark) plus overrides.

    Parameters
    ----------
    base : {"light", "dark"}, optional
        Token set to start from.
    **tokens
        Overrides. Keyword names use underscores for the hyphens of token names
        (``font_body`` sets ``font-body``).

    Examples
    --------
    >>> theme = Theme("dark", accent="#ff8800", font_size=28)
    >>> theme.tokens["accent"]
    '#ff8800'
    """

    def __init__(self, base: str = "light", **tokens: Any) -> None:
        if base not in BASES:
            raise ValueError(f"Theme base must be one of {sorted(BASES)}; got {base!r}")
        self.base = base
        self.tokens: dict[str, Any] = dict(BASES[base])
        self._own: set[str] = set()  # tokens set explicitly (the others may follow another token)
        self.update({key.replace("_", "-"): value for key, value in tokens.items()})

    def update(self, tokens: dict[str, Any]) -> Theme:
        """Override tokens (keys use hyphens) and return the theme.

        ``cursor`` follows ``fg`` until it is set itself.
        """
        for key, value in tokens.items():
            if key not in TOKEN_KINDS:
                raise ValueError(f"unknown theme token {key!r}; valid tokens: {', '.join(TOKEN_KINDS)}")
            if TOKEN_KINDS[key] == "color":
                value = color_hex(value)
            errors = check(token_schema(TOKEN_KINDS[key]), value, f"theme token {key!r}")
            if errors:
                raise ValueError(errors[0])
            self.tokens[key] = value
            self._own.add(key)
            if key == "fg" and "cursor" not in self._own:
                self.tokens["cursor"] = value
        return self

    def to_wire(self) -> dict:
        """The ``theme`` object of the document."""
        return {"base": self.base, "tokens": dict(self.tokens)}

    @property
    def __data__(self) -> dict:
        return self.to_wire()

    @classmethod
    def __from_data__(cls, data: dict) -> Theme:
        theme = cls(data["base"])
        theme.update(data["tokens"])
        return theme

    def __repr__(self) -> str:
        changed = {k: v for k, v in self.tokens.items() if BASES[self.base].get(k) != v}
        return f"Theme({self.base!r}, {changed})" if changed else f"Theme({self.base!r})"


def as_theme(value: str | Theme | dict | None) -> Theme:
    """Coerce ``"light"``, ``"dark"``, a :class:`Theme` or a dict ``{"base": ..., **tokens}`` to a Theme.

    Examples
    --------
    >>> as_theme({"base": "dark", "accent": "#00aa88"}).tokens["accent"]
    '#00aa88'
    """
    if value is None:
        return Theme()
    if isinstance(value, Theme):
        return value
    if isinstance(value, str):
        return Theme(value)
    if isinstance(value, dict):
        data = dict(value)
        base = data.pop("base", "light")
        theme = Theme(base)
        return theme.update({k.replace("_", "-"): v for k, v in data.items()})
    raise TypeError(f"theme must be 'light', 'dark', a Theme or a dict; got {type(value).__name__}")
