"""The closed vocabulary of elements.

Content: :class:`Text`, :class:`Svg`, :class:`Image`, :class:`Video`, :class:`Code`,
:class:`Equation`, :class:`Table`, :class:`Viewer`, :class:`Plot` (with :class:`Series`),
:class:`Controls`, :class:`Connector`, :class:`Custom`, :class:`Shape` (with the helpers
:class:`Box`, :class:`Ellipse`, :class:`Brace`, :class:`Line`, :class:`Arrow`, :class:`Polygon`,
:class:`Callout`, :class:`Highlight`). Layouts: :class:`Row`, :class:`Column`, :class:`Grid`,
:class:`Stack`.

Every element validates its props when it is constructed. The ``fields`` of each class are the
contract: they generate the schema, the TypeScript types and the tables of ``docs/contract.md``.
"""

from __future__ import annotations

import base64
import mimetypes
import re
from collections.abc import Callable
from pathlib import Path
from typing import Any
from typing import ClassVar

import numpy as np

from ._contract import ARROW_HEADS
from ._contract import BRACE_DIRECTIONS
from ._contract import CANVAS_SHAPE_KINDS
from ._contract import CODE_LANGUAGES
from ._contract import PROJECTIONS
from ._contract import REQUIRED
from ._contract import SERIES_KINDS
from ._contract import SHAPE_KINDS
from ._contract import TERM_PATTERN
from ._contract import VIEWS
from ._contract import Field
from ._contract import array
from ._contract import check
from ._contract import color_hex
from ._contract import enum
from ._contract import fields_object
from ._contract import nullable
from ._contract import obj
from ._contract import ref
from ._contract import tuple_of
from ._contract import vec3
from .document import Decoder
from .document import Effect
from .document import Element
from .document import Encoder
from .document import Patch
from .document import check_keywords
from .document import check_name
from .document import plain
from .document import register_element
from .params import Computed
from .params import Param
from .params import Track
from .scene.objects import check_counts

__all__ = [
    "Text",
    "Svg",
    "Image",
    "Video",
    "Code",
    "Equation",
    "Table",
    "Viewer",
    "Plot",
    "Series",
    "Row",
    "Column",
    "Grid",
    "Stack",
    "Controls",
    "Connector",
    "Custom",
    "Shape",
    "Box",
    "Ellipse",
    "Brace",
    "Line",
    "Arrow",
    "Polygon",
    "Callout",
    "Highlight",
    "SHAPE_PROPS",
    "shape_problems",
    "equation_terms",
    "camera_from_view",
    "to_series",
    "ELEMENT_DEFS",
]

_COLOR = nullable(ref("Color"))
_SIZE = nullable({"type": "number", "exclusiveMinimum": 0})
_FIT = enum("contain", "cover", "fill")
_STRINGS = array({"type": "string"})


def _str_list(value: Any) -> Any:
    if value is None:
        return []
    if isinstance(value, str):
        return [value]
    if isinstance(value, (list, tuple, set)):
        return list(value)
    return value


def _read_text(value: Any, what: str) -> Any:
    if isinstance(value, Path):
        if not value.is_file():
            raise FileNotFoundError(f"{what}: no file {str(value)!r}")
        return value.read_text(encoding="utf-8")
    return value


_MIME = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".webp": "image/webp",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mov": "video/quicktime",
    ".ogv": "video/ogg",
}


def media_src(src: Any, embed: bool, what: str) -> Any:
    """Normalise an image or video source to the wire ``src`` string.

    URLs (``http://``, ``https://``, ``data:``) pass through. A file path (str or Path) is read and
    embedded as a ``data:`` URI when ``embed`` is true, else kept as a relative URL.
    """
    if isinstance(src, str) and re.match(r"^(https?:|data:)", src):
        return src
    if not isinstance(src, (str, Path)):
        return src
    path = Path(src)
    if not embed:
        return path.as_posix()
    if not path.is_file():
        raise FileNotFoundError(f"{what}: no file {str(path)!r} (give a URL, or embed=False to keep a relative path)")
    mime = _MIME.get(path.suffix.lower()) or mimetypes.guess_type(path.name)[0]
    if mime is None:
        raise ValueError(f"{what}: unknown file type {path.suffix!r}; known: {', '.join(sorted(_MIME))}")
    return f"data:{mime};base64," + base64.b64encode(path.read_bytes()).decode("ascii")


# ----------------------------------------------------------------------------------------------
# text-like elements
# ----------------------------------------------------------------------------------------------


@register_element
class Text(Element):
    """Markdown or plain text.

    Parameters
    ----------
    text : str or Param or Track or Computed
        The text. A param, track or computed value is shown as it changes (numbers with at most
        4 significant digits).
    format : {"markdown", "plain"}, optional
        How ``text`` is read.
    size : float, optional
        Font size in logical px (default: theme ``font-size``).
    align : {"left", "center", "right"}, optional
        Horizontal alignment.
    color : str, optional
        Text colour (default: theme ``fg``).
    name, at, visible, opacity : optional
        Common element props.

    Examples
    --------
    >>> Text("# Title\\nSome *emphasis*.", align="center").props["align"]
    'center'
    """

    type = "text"
    fields = (
        Field("text", {"type": "string"}, doc="The text.", dynamic=True, settable=True, tween="switch"),
        Field("format", enum("markdown", "plain"), "markdown", doc="How text is read."),
        Field(
            "size", _SIZE, None, doc="Font size in logical px; null = theme font-size.", settable=True, tween="number"
        ),
        Field("align", enum("left", "center", "right"), "left", doc="Horizontal alignment.", settable=True),
        Field(
            "color",
            _COLOR,
            None,
            doc="Text colour; null = theme fg.",
            settable=True,
            tween="color",
            normalize=color_hex,
        ),
    )

    def __init__(
        self,
        text: Any,
        format: str = "markdown",
        size: float | None = None,
        align: str = "left",
        color: Any = None,
        *,
        name: str | None = None,
        at: Any = None,
        visible: Any = True,
        opacity: Any = 1.0,
    ) -> None:
        super().__init__(
            name=name,
            text=text,
            format=format,
            size=size,
            align=align,
            color=color,
            at=at,
            visible=visible,
            opacity=opacity,
        )


@register_element
class Svg(Element):
    """An SVG figure. Ids inside it are prefixed on load so two figures never clash.

    Parameters
    ----------
    svg : str or Path or Computed
        SVG markup (a string starting with ``<``), or the path of an ``.svg`` file.
    fit : {"contain", "cover", "fill"}, optional
        How the figure fills its box.
    show, hide, dim : list of str, optional
        Inner ids: made visible (even if the file hides them), hidden, or drawn at theme
        ``dim-opacity``. ``hide`` wins over ``show``. Settable by steps.

    Examples
    --------
    >>> svg = Svg('<svg viewBox="0 0 10 10"><circle id="c" cx="5" cy="5" r="4"/></svg>', hide=["c"])
    >>> svg.set(hide=[]).props
    {'hide': []}
    """

    type = "svg"
    fields = (
        Field("svg", {"type": "string"}, doc="SVG markup.", dynamic=True),
        Field("fit", _FIT, "contain", doc="How the figure fills its box."),
        Field("show", _STRINGS, [], doc="Inner ids made visible.", settable=True, normalize=_str_list),
        Field("hide", _STRINGS, [], doc="Inner ids hidden (wins over show).", settable=True, normalize=_str_list),
        Field("dim", _STRINGS, [], doc="Inner ids drawn at theme dim-opacity.", settable=True, normalize=_str_list),
    )

    def __init__(
        self,
        svg: Any,
        fit: str = "contain",
        show: Any = (),
        hide: Any = (),
        dim: Any = (),
        *,
        name: str | None = None,
        at: Any = None,
        visible: Any = True,
        opacity: Any = 1.0,
    ) -> None:
        if isinstance(svg, str) and not svg.lstrip().startswith("<"):
            svg = Path(svg)
        svg = _read_text(svg, "Svg")
        super().__init__(
            name=name, svg=svg, fit=fit, show=show, hide=hide, dim=dim, at=at, visible=visible, opacity=opacity
        )


@register_element
class Image(Element):
    """A raster or vector image.

    Parameters
    ----------
    src : str or Path
        A file (embedded as a ``data:`` URI unless ``embed=False``) or a URL.
    fit : {"contain", "cover", "fill"}, optional
        How the image fills its box.
    alt : str, optional
        Alternative text.
    embed : bool, optional
        Embed a local file in the document (default) or keep its path as a relative URL.
    """

    type = "image"
    fields = (
        Field("src", {"type": "string"}, doc="URL: data:, http(s): or relative to the page."),
        Field("fit", _FIT, "contain", doc="How the image fills its box."),
        Field("alt", {"type": "string"}, "", doc="Alternative text."),
    )

    def __init__(
        self,
        src: str | Path,
        fit: str = "contain",
        alt: str = "",
        embed: bool = True,
        *,
        name: str | None = None,
        at: Any = None,
        visible: Any = True,
        opacity: Any = 1.0,
    ) -> None:
        super().__init__(
            name=name, src=media_src(src, embed, "Image"), fit=fit, alt=alt, at=at, visible=visible, opacity=opacity
        )


def _cues(value: Any) -> Any:
    value = plain(value)
    if isinstance(value, list) and all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in value):
        if any(b <= a for a, b in zip(value, value[1:])):
            raise ValueError(f"Video cues must be strictly increasing times in seconds; got {value}")
        return [float(v) for v in value]
    return value


@register_element
class Video(Element):
    """A video; steps move between cue times.

    Parameters
    ----------
    src : str or Path
        A file (embedded unless ``embed=False``) or a URL.
    cues : list of float, optional
        Increasing times in seconds. With cues, ``cue`` (an index) says where the video stands:
        a step to a later cue plays until that cue and pauses; a step back seeks at once.
    cue : int, optional
        Initial cue index.
    fit : {"contain", "cover", "fill"}, optional
    autoplay, loop, muted, controls : bool, optional
        HTML video flags (ignored for playback while ``cues`` drive the video).
    embed : bool, optional
        Embed a local file (default) or keep its path as a relative URL.
    """

    type = "video"
    fields = (
        Field("src", {"type": "string"}, doc="URL: data:, http(s): or relative to the page."),
        Field("fit", _FIT, "contain", doc="How the video fills its box."),
        Field(
            "cues", array({"type": "number", "minimum": 0}), [], doc="Increasing cue times in seconds.", normalize=_cues
        ),
        Field("cue", {"type": "integer", "minimum": 0}, 0, doc="Current cue index.", settable=True),
        Field("autoplay", {"type": "boolean"}, False, doc="Play on slide enter (no cues only)."),
        Field("loop", {"type": "boolean"}, False, doc="Loop playback (no cues only)."),
        Field("muted", {"type": "boolean"}, True, doc="Muted."),
        Field("controls", {"type": "boolean"}, False, doc="Show the browser's video controls."),
    )

    def __init__(
        self,
        src: str | Path,
        cues: Any = (),
        cue: int = 0,
        fit: str = "contain",
        autoplay: bool = False,
        loop: bool = False,
        muted: bool = True,
        controls: bool = False,
        embed: bool = True,
        *,
        name: str | None = None,
        at: Any = None,
        visible: Any = True,
        opacity: Any = 1.0,
    ) -> None:
        super().__init__(
            name=name,
            src=media_src(src, embed, "Video"),
            fit=fit,
            cues=cues,
            cue=cue,
            autoplay=autoplay,
            loop=loop,
            muted=muted,
            controls=controls,
            at=at,
            visible=visible,
            opacity=opacity,
        )
        self._check_cue(self.props["cue"])

    def _check_cue(self, cue: int) -> None:
        cues = self.props["cues"]
        if cues and cue >= len(cues):
            raise ValueError(f"{self._label()}: cue must be an index into cues (0..{len(cues) - 1}); got {cue}")

    def check_patch_value(self, f: Field, value: Any) -> Any:
        value = super().check_patch_value(f, value)
        if f.name == "cue":
            self._check_cue(value)
        return value


def _highlight(value: Any) -> Any:
    """Line ranges: None, int, "3-5,8", or a list of ints / (start, end) / strings -> [[start, end], ...]."""
    if value is None:
        return []
    value = plain(value)
    if isinstance(value, (int, str)) and not isinstance(value, bool):
        value = [value]
    if not isinstance(value, list):
        return value
    out: list = []
    for item in value:
        if isinstance(item, int) and not isinstance(item, bool):
            out.append([item, item])
        elif isinstance(item, str):
            for part in item.split(","):
                part = part.strip()
                m = re.match(r"^(\d+)(?:\s*-\s*(\d+))?$", part)
                if not m:
                    raise ValueError(f"Code highlight: cannot read {part!r}; write line numbers like '3-5,8'")
                a = int(m.group(1))
                out.append([a, int(m.group(2) or a)])
        elif isinstance(item, list) and len(item) == 2:
            out.append(item)
        else:
            return value
    for a, b in out:
        if isinstance(a, int) and isinstance(b, int) and b < a:
            raise ValueError(f"Code highlight: range [{a}, {b}] ends before it starts")
    return out


@register_element
class Code(Element):
    """Source code, syntax highlighted.

    Parameters
    ----------
    code : str or Path or Computed
        The source (a Path is read).
    language : str, optional
        One of ``python, javascript, typescript, json, bash, cpp, c, yaml, xml, plaintext``.
    highlight : int or str or list, optional
        Lines to highlight (1-based, inclusive ranges: ``"3-5,8"``, ``[3, (5, 7)]``); other lines
        are dimmed. Empty = no dimming. Settable by steps.
    size : float, optional
        Font size in logical px (default: theme ``code-size``).
    line_numbers : bool, optional
        Show line numbers.

    Examples
    --------
    >>> Code("a = 1\\nb = 2\\nc = 3", highlight="1,3").props["highlight"]
    [[1, 1], [3, 3]]
    """

    type = "code"
    fields = (
        Field("code", {"type": "string"}, doc="The source.", dynamic=True),
        Field("language", enum(*CODE_LANGUAGES), "python", doc="Highlighting language."),
        Field(
            "highlight",
            array(tuple_of({"type": "integer", "minimum": 1}, {"type": "integer", "minimum": 1})),
            [],
            doc="Highlighted line ranges [start, end], 1-based inclusive; others dim; [] = none dimmed.",
            settable=True,
            normalize=_highlight,
        ),
        Field(
            "size", _SIZE, None, doc="Font size in logical px; null = theme code-size.", settable=True, tween="number"
        ),
        Field("line_numbers", {"type": "boolean"}, False, doc="Show line numbers."),
    )

    def __init__(
        self,
        code: Any,
        language: str = "python",
        highlight: Any = None,
        size: float | None = None,
        line_numbers: bool = False,
        *,
        name: str | None = None,
        at: Any = None,
        visible: Any = True,
        opacity: Any = 1.0,
    ) -> None:
        code = _read_text(code, "Code")
        super().__init__(
            name=name,
            code=code,
            language=language,
            highlight=highlight,
            size=size,
            line_numbers=line_numbers,
            at=at,
            visible=visible,
            opacity=opacity,
        )


def equation_terms(latex: str) -> list[str]:
    """Names of the terms ``{{name}}`` or ``{{name:latex}}`` in a LaTeX string, in order, without repeats.

    A term starts with ``{{``, then a name (a letter, then letters, digits, ``_``), then either
    ``}}`` (the name itself is the LaTeX) or ``:`` and a brace-balanced LaTeX body closed by
    ``}}``. ``{{`` not followed by a name and ``}}``/``:`` is ordinary LaTeX.

    Examples
    --------
    >>> equation_terms(r"{{H}} = \\frac{ {{w}} L^2 }{ 8 {{f:f_0}} }")
    ['H', 'w', 'f']
    """
    names: list[str] = []
    for match in re.finditer(r"\{\{([A-Za-z][A-Za-z0-9_]*)(\}\}|:)", latex):
        name = match.group(1)
        if match.group(2) == ":":
            depth = 0
            i = match.end()
            closed = False
            while i < len(latex):
                c = latex[i]
                if c == "\\":
                    i += 2
                    continue
                if c == "{":
                    depth += 1
                elif c == "}":
                    if depth == 0:
                        closed = latex.startswith("}}", i)
                        break
                    depth -= 1
                i += 1
            if not closed:
                raise ValueError(f"Equation: term {{{{{name}:...}}}} is not closed by '}}}}'")
        if name not in names:
            names.append(name)
    return names


@register_element
class Equation(Element):
    """LaTeX with named terms ``{{H}}`` (or ``{{H:H_0}}`` to show other LaTeX for the term ``H``).

    Parameters
    ----------
    latex : str
        LaTeX source. Write ``\\frac{ {{w}} }{2}`` (spaces) when a term sits directly inside braces.
    focus : str, optional
        One term drawn normally; the rest of the equation is dimmed. Settable by steps.
    colors : dict, optional
        Term -> colour. Settable by steps (colours tween).
    size : float, optional
        Font size in logical px (default: theme ``font-size``).
    display : bool, optional
        Display style (centred block) or inline style.

    Examples
    --------
    >>> eq = Equation(r"{{H}} = \\frac{ {{w}} L^2 }{ 8 {{f}} }", name="eq")
    >>> eq.terms
    ['H', 'w', 'f']
    """

    type = "equation"
    fields = (
        Field("latex", {"type": "string"}, doc="LaTeX with terms {{name}} or {{name:latex}}."),
        Field(
            "focus",
            nullable({"type": "string", "pattern": TERM_PATTERN}),
            None,
            doc="Focused term; others dim.",
            settable=True,
        ),
        Field(
            "colors",
            {"type": "object", "propertyNames": {"pattern": TERM_PATTERN}, "additionalProperties": ref("Color")},
            {},
            doc="Term -> colour.",
            settable=True,
            tween="colors",
            normalize=lambda v: (
                {k: color_hex(c) for k, c in v.items()} if isinstance(v, dict) else ({} if v is None else v)
            ),
        ),
        Field(
            "size", _SIZE, None, doc="Font size in logical px; null = theme font-size.", settable=True, tween="number"
        ),
        Field("display", {"type": "boolean"}, True, doc="Display (block) style."),
    )

    def __init__(
        self,
        latex: str,
        focus: str | None = None,
        colors: dict | None = None,
        size: float | None = None,
        display: bool = True,
        *,
        name: str | None = None,
        at: Any = None,
        visible: Any = True,
        opacity: Any = 1.0,
    ) -> None:
        if not isinstance(latex, str):
            raise TypeError(f"Equation latex must be a string; got {type(latex).__name__}")
        self.terms = equation_terms(latex)
        super().__init__(
            name=name,
            latex=latex,
            focus=focus,
            colors=colors,
            size=size,
            display=display,
            at=at,
            visible=visible,
            opacity=opacity,
        )

    def after_from_wire(self) -> None:
        self.terms = equation_terms(self.props["latex"])

    def check_literal(self, f: Field, value: Any) -> Any:
        value = super().check_literal(f, value)
        terms = getattr(self, "terms", None)
        if terms is not None:
            names = [value] if f.name == "focus" and value is not None else list(value) if f.name == "colors" else []
            for term in names:
                if term not in terms:
                    raise ValueError(f"{self._label()}: unknown term {term!r}; terms: {', '.join(terms) or 'none'}")
        return value


@register_element
class Table(Element):
    """A table of numbers and text.

    Parameters
    ----------
    rows : list of list or numpy.ndarray
        Cells (strings, numbers, booleans or None).
    columns : list of str, optional
        Header; empty = no header.
    digits : int, optional
        Decimals shown for numbers that are not whole (default: as given). Integers stay integers;
        so does a whole float such as ``2.0`` (JSON does not tell it from ``2``).
    size : float, optional
        Font size in logical px.
    highlight : list of int, optional
        Highlighted row indices (0-based, header excluded). Settable by steps.

    Examples
    --------
    >>> Table([[1, 2.5], [3, 4.25]], columns=["a", "b"], digits=1).props["rows"]
    [[1, 2.5], [3, 4.25]]
    """

    type = "table"
    _CELL = {"type": ["string", "number", "boolean", "null"]}
    fields = (
        Field("columns", _STRINGS, [], doc="Header cells; [] = no header."),
        Field("rows", array(array(_CELL)), doc="Body cells, row by row."),
        Field(
            "digits",
            nullable({"type": "integer", "minimum": 0}),
            None,
            doc="Decimals for numbers that are not whole (whole numbers stay integers); null = as given.",
        ),
        Field(
            "size", _SIZE, None, doc="Font size in logical px; null = theme font-size.", settable=True, tween="number"
        ),
        Field("highlight", array({"type": "integer", "minimum": 0}), [], doc="Highlighted row indices.", settable=True),
    )

    def __init__(
        self,
        rows: Any,
        columns: Any = (),
        digits: int | None = None,
        size: float | None = None,
        highlight: Any = (),
        *,
        name: str | None = None,
        at: Any = None,
        visible: Any = True,
        opacity: Any = 1.0,
    ) -> None:
        super().__init__(
            name=name,
            columns=columns,
            rows=rows,
            digits=digits,
            size=size,
            highlight=highlight,
            at=at,
            visible=visible,
            opacity=opacity,
        )
        widths = {len(r) for r in self.props["rows"]}
        if len(widths) > 1:
            raise ValueError(f"{self._label()}: rows must have the same length; got lengths {sorted(widths)}")
        if self.props["columns"] and widths and widths != {len(self.props["columns"])}:
            raise ValueError(f"{self._label()}: {len(self.props['columns'])} columns but rows of length {widths.pop()}")


# ----------------------------------------------------------------------------------------------
# viewer
# ----------------------------------------------------------------------------------------------


def camera_from_view(view: str | tuple[float, float] = "iso", camera: dict | None = None) -> dict:
    """A complete camera from a named view or ``(azimuth, elevation)`` plus overrides.

    Parameters
    ----------
    view : str or tuple, optional
        One of ``iso, front, back, left, right, top``, or ``(azimuth, elevation)`` in degrees.
    camera : dict, optional
        Any of ``target``, ``zoom``, ``azimuth``, ``elevation``.

    Returns
    -------
    dict
        ``{"target", "zoom", "azimuth", "elevation"}``.

    Examples
    --------
    >>> camera_from_view("front", {"zoom": 2})
    {'target': None, 'zoom': 2.0, 'azimuth': -90.0, 'elevation': 0.0}
    """
    if isinstance(view, str):
        if view not in VIEWS:
            raise ValueError(f"unknown view {view!r}; valid views: {', '.join(VIEWS)} or (azimuth, elevation)")
        azimuth, elevation = VIEWS[view]
    else:
        try:
            azimuth, elevation = (float(v) for v in view)
        except (TypeError, ValueError):
            raise ValueError(f"view must be one of {', '.join(VIEWS)} or (azimuth, elevation); got {view!r}") from None
    result = {"target": None, "zoom": 1.0, "azimuth": float(azimuth), "elevation": float(elevation)}
    result.update(_camera_patch(camera or {}))
    errors = check(ref("Camera"), result, "camera")
    if errors:
        raise ValueError(errors[0])
    return result


def _camera_patch(camera: Any) -> dict:
    if not isinstance(camera, dict):
        raise TypeError(f"camera must be a dict with target, zoom, azimuth, elevation; got {camera!r}")
    keys = ("target", "zoom", "azimuth", "elevation")
    out = {}
    for key, value in camera.items():
        if key not in keys:
            raise ValueError(f"unknown camera key {key!r}; valid keys: {', '.join(keys)}")
        if key == "target":
            out[key] = None if value is None else vec3(value)
        else:
            out[key] = float(value) if isinstance(value, (int, float, np.integer, np.floating)) else value
    return out


_OBJECT_STYLE = obj(
    {
        "color": ref("Color"),
        "opacity": {"type": "number", "minimum": 0, "maximum": 1},
        "visible": {"type": "boolean"},
    },
    required=[],
    description="Overrides for one scene object or body; missing keys keep the object's own value.",
)


def _styles(value: Any) -> Any:
    if value is None:
        return {}
    if not isinstance(value, dict):
        return value
    out = {}
    for key, style in value.items():
        if isinstance(style, dict) and "color" in style:
            style = {**style, "color": color_hex(style["color"])}
        out[key] = style
    return out


@register_element
class Viewer(Element):
    """A 3D scene: geometry, rigid bodies, labels; an orbit camera; z up.

    Parameters
    ----------
    *objects
        What to show: scene-object dicts (``stagekit.scene.mesh_object`` ...), ``(vertices, faces)``
        tuples, COMPAS geometry and other types registered with
        ``stagekit.scene.register_converter``, lists of these, or :class:`~stagekit.Computed` /
        :class:`~stagekit.Track` values that produce them.
    poses : array_like or Track, optional
        Rigid-body poses: ``[N, 4, 4]`` row-major matrices, or a Track with values
        ``[S, N, 4, 4]``. Each object (or each entry of a single list) is one body.
    view : str or tuple, optional
        ``iso, front, back, left, right, top`` or ``(azimuth, elevation)`` in degrees.
    camera : dict, optional
        Overrides of ``target`` (look-at point; default the centre of the scene's box), ``zoom``
        (1 = the scene's bounding box, projected for the view, fits the viewer with a small margin,
        labels included; 2 shows half as much), ``azimuth`` and ``elevation`` (degrees).
    projection : {"orthographic", "perspective"}, optional
    orbit : bool, optional
        Orbit, pan and zoom with the mouse.
    hidden_edges : bool, optional
        Also draw hidden edges, dashed and lighter.
    background : str, optional
        Background colour (default: theme ``viewer-bg``).
    styles : dict, optional
        Scene object or body name -> ``{"color", "opacity", "visible"}`` overrides. Settable.
    feature_angle : float, optional
        Dihedral angle in degrees above which a mesh edge is drawn (conversion option).
    mesh_edges : bool, optional
        Also draw every polygon edge thin (conversion option).
    scale : float, optional
        Magnify rigid displacements from the rest pose (conversion option).

    Examples
    --------
    >>> square = ([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], [[0, 1, 2, 3]])
    >>> v = Viewer(square, view="top", name="plan")
    >>> v.set(camera={"zoom": 2}).props
    {'camera': {'zoom': 2.0}}
    """

    type = "viewer"
    fields = (
        Field(
            "objects",
            array({"anyOf": [ref("SceneObject"), ref("Dynamic")]}),
            [],
            doc="Scene objects; a dynamic item resolves to a list of scene objects.",
        ),
        Field("camera", ref("Camera"), REQUIRED, doc="Camera state.", settable=True, tween="camera"),
        Field("projection", enum(*PROJECTIONS), "orthographic", doc="Projection.", settable=True),
        Field("orbit", {"type": "boolean"}, False, doc="Mouse orbit, pan and zoom.", settable=True),
        Field("hidden_edges", {"type": "boolean"}, False, doc="Draw hidden edges dashed.", settable=True),
        Field(
            "background",
            _COLOR,
            None,
            doc="Background; null = theme viewer-bg.",
            settable=True,
            tween="color",
            normalize=color_hex,
        ),
        Field(
            "styles",
            {"type": "object", "propertyNames": ref("Name"), "additionalProperties": ref("ObjectStyle")},
            {},
            doc="Object or body name -> style overrides.",
            settable=True,
            tween="styles",
            normalize=_styles,
        ),
    )

    def __init__(
        self,
        *objects: Any,
        poses: Any = None,
        view: str | tuple[float, float] = "iso",
        camera: dict | None = None,
        projection: str = "orthographic",
        orbit: bool = False,
        hidden_edges: bool = False,
        background: Any = None,
        styles: dict | None = None,
        feature_angle: float = 30.0,
        mesh_edges: bool = False,
        scale: float = 1.0,
        name: str | None = None,
        at: Any = None,
        visible: Any = True,
        opacity: Any = 1.0,
    ) -> None:
        for item in objects:
            if isinstance(item, Element):
                raise TypeError(f"Viewer shows geometry, not elements; got {item._label()}")
        if not (isinstance(feature_angle, (int, float)) and 0 <= feature_angle <= 180):
            raise ValueError(f"Viewer feature_angle must be in [0, 180] degrees; got {feature_angle!r}")
        if not (isinstance(scale, (int, float)) and scale > 0):
            raise ValueError(f"Viewer scale must be > 0; got {scale!r}")
        if poses is not None and not isinstance(poses, (np.ndarray, Track, Computed, dict)):
            from .scene.poses import poses_array  # WP2: lists, COMPAS Transformations and Frames; dicts need names

            poses = poses_array(poses)
        self.items: list[Any] = list(objects)
        self.poses = poses
        self.options: dict[str, Any] = {
            "feature_angle": float(feature_angle),
            "mesh_edges": bool(mesh_edges),
            "scale": float(scale),
        }
        super().__init__(
            name=name,
            camera=camera_from_view(view, camera),
            projection=projection,
            orbit=orbit,
            hidden_edges=hidden_edges,
            background=background,
            styles=styles,
            at=at,
            visible=visible,
            opacity=opacity,
        )

    def check_patch_value(self, f: Field, value: Any) -> Any:
        if f.name == "camera":
            partial = _camera_patch(value)
            errors = check(
                ref("Camera"), {"target": None, "zoom": 1.0, "azimuth": 0.0, "elevation": 0.0, **partial}, "camera"
            )
            if errors:
                raise ValueError(f"{self._label()}: {errors[0]}")
            return partial
        return super().check_patch_value(f, value)

    def complete_patch_value(self, prop: str, previous: Any, value: Any) -> Any:
        if prop == "camera":
            return {**previous, **value}
        return value

    def params(self) -> list[Param]:
        from .document import _collect_params

        found = super().params()
        _collect_params(self.items, found)
        _collect_params(self.poses, found)
        return found

    def scene_objects(self) -> list:
        """The items converted to scene objects (dynamic items pass through). Calls WP2's conversion."""
        from .scene import to_scene_objects

        return to_scene_objects(self.items, poses=self.poses, **self.options)

    def _convert_result(self, index: int) -> Callable[[Any], Any]:
        from .scene import to_scene_objects

        options = {k: v for k, v in self.options.items() if k != "scale"}
        return lambda result: to_scene_objects([result], prefix=f"d{index}-", **options)

    def wire_props(self, encoder: Encoder) -> dict:
        props = super().wire_props(encoder)
        objects = []
        for index, item in enumerate(self.scene_objects()):
            if isinstance(item, (Computed, Track)):
                objects.append(encoder.value(item, convert=self._convert_result(index)))
            else:
                objects.append(encoder.value(item))
        props["objects"] = objects
        return props

    def after_from_wire(self) -> None:
        self.items = list(self.props["objects"])
        self.props["objects"] = []
        self.poses = None
        self.options = {"feature_angle": 30.0, "mesh_edges": False, "scale": 1.0}


# ----------------------------------------------------------------------------------------------
# plot
# ----------------------------------------------------------------------------------------------


def _data_array(value: Any, what: str) -> Any:
    if value is None or isinstance(value, (Track, Computed)):
        return value
    a = np.asarray(value, dtype=np.float32)
    if a.ndim != 1:
        raise ValueError(f"{what} must be 1D; got shape {list(a.shape)}")
    return a


class Series:
    """One data series of a :class:`Plot`.

    Parameters
    ----------
    x, y : array_like or Track
        Data (stored as float32 buffers), or tracks with values ``[S, n]``.
    kind : {"line", "scatter", "area", "band"}, optional
        ``area`` fills between ``y`` and 0; ``band`` fills between ``y`` and ``y2``.
    y2 : array_like or Track, optional
        Second boundary of a band.
    name : str, optional
        Unique in the plot (default ``series-<n>``); the cursor and connectors refer to it.
    label : str, optional
        Legend text.
    color : str, optional
        Default: the theme colours ``series-1..6`` in order.
    width : float, optional
        Stroke width in logical px (default: theme ``line-width``).
    dashed : bool, optional
    size : float, optional
        Marker diameter in logical px for ``scatter`` (default 6).

    Examples
    --------
    >>> s = Series([0, 1, 2], [0, 1, 4], kind="scatter", label="data")
    >>> s.props["x"].dtype
    dtype('float32')
    """

    fields = (
        Field("kind", enum(*SERIES_KINDS), "line", doc="line, scatter, area (to y = 0) or band (y to y2)."),
        Field("name", ref("Name"), REQUIRED, doc="Unique in the plot."),
        Field(
            "x",
            array({"type": "number"}),
            REQUIRED,
            doc="x data: float32 [n] buffer, a list or a track [S, n].",
            dynamic=True,
        ),
        Field("y", array({"type": "number"}), REQUIRED, doc="y data, same length as x.", dynamic=True),
        Field("y2", nullable(array({"type": "number"})), None, doc="Second y of a band; null otherwise.", dynamic=True),
        Field("label", nullable({"type": "string"}), None, doc="Legend text; null = not in the legend."),
        Field("color", _COLOR, None, doc="null = theme series-k (k = index in the plot, cycling 1..6)."),
        Field("width", _SIZE, None, doc="Stroke width in logical px; null = theme line-width."),
        Field("dashed", {"type": "boolean"}, False, doc="Dashed stroke."),
        Field("size", _SIZE, None, doc="Marker diameter in logical px (scatter); null = 6."),
    )

    def __init__(
        self,
        x: Any,
        y: Any,
        kind: str = "line",
        y2: Any = None,
        name: str | None = None,
        label: str | None = None,
        color: Any = None,
        width: float | None = None,
        dashed: bool = False,
        size: float | None = None,
    ) -> None:
        self.name = None if name is None else check_name(name, "Series name")
        props = {
            "kind": kind,
            "x": _data_array(x, "Series x"),
            "y": _data_array(y, "Series y"),
            "y2": _data_array(y2, "Series y2"),
            "label": label,
            "color": color_hex(color),
            "width": width,
            "dashed": dashed,
            "size": size,
        }
        for f in self.fields:
            if f.name in ("name", "x", "y", "y2"):
                continue
            errors = check(f.schema, plain(props[f.name]), f"Series {f.name}")
            if errors:
                raise ValueError(errors[0])
        if kind == "band" and props["y2"] is None:
            raise ValueError("Series kind='band' needs y2")
        if kind != "band" and props["y2"] is not None:
            raise ValueError(f"Series y2 is only for kind='band'; got kind={kind!r}")
        # arrays and tracks over arrays (one row per sample) pair point by point
        check_counts("Series", x=props["x"], y=props["y"], **({"y2": props["y2"]} if kind == "band" else {}))
        self.props = props

    def params(self) -> list[Param]:
        """Params the series refers to (through tracks)."""
        from .document import _collect_params

        found: list[Param] = []
        _collect_params([self.props[k] for k in ("x", "y", "y2")], found)
        return found

    def to_value(self, name: str) -> dict:
        """The series as a Python wire value (arrays not yet stored)."""
        return {
            "kind": self.props["kind"],
            "name": self.name or name,
            "x": self.props["x"],
            "y": self.props["y"],
            "y2": self.props["y2"],
            "label": self.props["label"],
            "color": self.props["color"],
            "width": self.props["width"],
            "dashed": self.props["dashed"],
            "size": self.props["size"],
        }

    @classmethod
    def schema(cls) -> dict:
        """JSON Schema of a series on the wire."""
        return fields_object(cls.fields, description="One data series of a plot.")

    def __repr__(self) -> str:
        return f"Series({self.props['kind']!r}, name={self.name!r})"


check_keywords(Series)


def to_series(item: Any) -> list:
    """Convert plot input to a list of :class:`Series` (dynamic items pass through).

    Accepts a Series, an ``(x, y)`` tuple, a dict of Series arguments, an ``[n, 2]`` array,
    or a list of these.

    Examples
    --------
    >>> [s.props["kind"] for s in to_series([([0, 1], [1, 2]), {"x": [0, 1], "y": [2, 3], "kind": "scatter"}])]
    ['line', 'scatter']
    """
    if isinstance(item, (Series, Computed, Track)):
        return [item]
    if isinstance(item, dict):
        return [Series(**item)]
    if isinstance(item, np.ndarray) and item.ndim == 2 and item.shape[1] == 2:
        return [Series(item[:, 0], item[:, 1])]
    if isinstance(item, tuple) and len(item) == 2 and not isinstance(item[0], (Series, dict, tuple)):
        return [Series(item[0], item[1])]
    if isinstance(item, (list, tuple)):
        out: list = []
        for sub in item:
            out.extend(to_series(sub))
        return out
    raise TypeError(
        f"cannot plot a {type(item).__name__}; give Series, (x, y) tuples, dicts of Series arguments, "
        "[n, 2] arrays, lists of these, Computed or Track"
    )


SERIES_NAMING = (
    "series are named by Series(..., name=...); unnamed ones are 'series-<n>' and, inside the result of "
    "the i-th item of a Plot when it is a computed value or a track, 'd<i>-series-<n>' (i and n count from 0 and 1)"
)


def series_name_error(name: str, names: list[str]) -> str:
    """The message for a ``cursor_series`` that names no series of its plot.

    Examples
    --------
    >>> series_name_error("M", ["series-1"]).split(";")[0]
    "Plot cursor_series 'M' is not a series name"
    """
    return f"Plot cursor_series {name!r} is not a series name; names: {', '.join(names) or 'none'}; {SERIES_NAMING}"


def _series_values(items: list, prefix: str = "") -> list:
    out = []
    names: set[str] = {s.name for s in items if isinstance(s, Series) and s.name}
    n = 0
    for s in items:
        if isinstance(s, Series):
            name = s.name
            if name is None:
                while True:
                    n += 1
                    name = f"{prefix}series-{n}"
                    if name not in names:
                        break
                names.add(name)
            out.append(s.to_value(name))
        else:
            out.append(s)
    return out


@register_element
class Plot(Element):
    """A 2D plot of series, with an optional cursor bound to a parameter.

    Parameters
    ----------
    *series
        :class:`Series`, ``(x, y)`` tuples, dicts, ``[n, 2]`` arrays, or Computed / Track values
        producing them.
    x, y : str, optional
        Axis labels.
    xrange, yrange : tuple of float, optional
        Axis ranges (default: the extent of all data, every track sample included). Settable.
    xscale, yscale : {"linear", "log"}, optional
    cursor : Param, optional
        Draws a vertical marker at the param's value; dragging it sets the param.
    cursor_x : Track, optional
        The marker's x as a track over ``cursor`` (for example displacement per increment);
        dragging picks the nearest sample.
    cursor_series : str, optional
        Name of the series on which the cursor draws a dot. It may name a series of a computed
        value: then it is checked when the plot is baked (live: the runtime warns). Unnamed series
        are ``series-<n>``, and ``d<i>-series-<n>`` inside the result of item ``i`` (from 0) when
        that item is computed; name them with ``Series(..., name=...)``.
    legend : bool, optional
        Show a legend of the labelled series.

    Examples
    --------
    >>> from stagekit import Time
    >>> t = Time("t", frames=3)
    >>> p = Plot(([0, 1, 2], [0, 1, 4]), x="t", y="u", cursor=t)
    >>> p.props["cursor"]["param"] is t
    True
    """

    type = "plot"
    api_types: ClassVar[dict[str, str]] = {"cursor": "Param or null (written to the document as a Cursor)"}
    fields = (
        Field(
            "series",
            array({"anyOf": [ref("Series"), ref("Dynamic")]}),
            [],
            doc="Series; a dynamic item resolves to a list of series.",
        ),
        Field("x", {"type": "string"}, "", doc="x axis label.", settable=True),
        Field("y", {"type": "string"}, "", doc="y axis label.", settable=True),
        Field(
            "xrange",
            nullable(ref("Vec2")),
            None,
            doc="x axis range; null = extent of the data.",
            settable=True,
            tween="numbers",
        ),
        Field(
            "yrange",
            nullable(ref("Vec2")),
            None,
            doc="y axis range; null = extent of the data.",
            settable=True,
            tween="numbers",
        ),
        Field("xscale", enum("linear", "log"), "linear", doc="x axis scale."),
        Field("yscale", enum("linear", "log"), "linear", doc="y axis scale."),
        Field("cursor", nullable(ref("Cursor")), None, doc="Vertical marker bound to a param (two-way)."),
        Field("legend", {"type": "boolean"}, False, doc="Show a legend.", settable=True),
    )

    def __init__(
        self,
        *series: Any,
        x: str = "",
        y: str = "",
        xrange: Any = None,
        yrange: Any = None,
        xscale: str = "linear",
        yscale: str = "linear",
        cursor: Param | None = None,
        cursor_x: Track | None = None,
        cursor_series: str | None = None,
        legend: bool = False,
        name: str | None = None,
        at: Any = None,
        visible: Any = True,
        opacity: Any = 1.0,
    ) -> None:
        self.items = to_series(list(series))
        names = [s.name for s in self.items if isinstance(s, Series) and s.name]
        if len(set(names)) != len(names):
            raise ValueError(f"Plot series names must be unique; got {names}")
        cursor_value = None
        if cursor is not None:
            if not isinstance(cursor, Param):
                raise TypeError(f"Plot cursor must be a Param (Slider, Time, ...); got {cursor!r}")
            if cursor_x is not None and (not isinstance(cursor_x, Track) or cursor_x.param is not cursor):
                raise ValueError("Plot cursor_x must be a Track over the cursor param")
            dynamic = any(isinstance(s, (Computed, Track)) for s in self.items)
            known = [v["name"] for v in _series_values(self.items) if isinstance(v, dict)]
            if cursor_series is not None and cursor_series not in known and not dynamic:
                # with computed series the names are known only at bake time (checked then) or at run time
                raise ValueError(series_name_error(cursor_series, known))
            cursor_value = {"param": cursor, "x": cursor_x, "series": cursor_series}
        elif cursor_x is not None or cursor_series is not None:
            raise ValueError("Plot cursor_x and cursor_series need cursor=")
        super().__init__(
            name=name,
            x=x,
            y=y,
            xrange=xrange,
            yrange=yrange,
            xscale=xscale,
            yscale=yscale,
            cursor=cursor_value,
            legend=legend,
            at=at,
            visible=visible,
            opacity=opacity,
        )

    def check_prop(self, f: Field, value: Any) -> Any:
        if f.name == "cursor":
            return value  # checked in __init__ (holds a Param and a Track)
        return super().check_prop(f, value)

    def params(self) -> list[Param]:
        from .document import _collect_params

        found = super().params()
        _collect_params(self.items, found)
        return found

    @staticmethod
    def _convert(index: int) -> Callable[[Any], list]:
        # unnamed series of dynamic item `index` are "d<index>-series-<n>", as the Viewer names objects
        return lambda result: _series_values(to_series(result), prefix=f"d{index}-")

    def wire_props(self, encoder: Encoder) -> dict:
        props = {}
        for key, value in self.props.items():
            if key == "series":
                items = []
                for index, item in enumerate(_series_values(self.items)):
                    convert = self._convert(index) if isinstance(item, (Computed, Track)) else None
                    items.append(encoder.value(item, convert=convert))
                props[key] = items
            elif key == "cursor" and value is not None:
                props[key] = {
                    "param": encoder.param(value["param"]),
                    "x": None if value["x"] is None else encoder.value(value["x"]),
                    "series": value["series"],
                }
            else:
                props[key] = encoder.value(value)
        return props

    @classmethod
    def props_from_wire(cls, props: dict, decoder: Decoder) -> dict:
        out = super().props_from_wire(props, decoder)
        cursor = props.get("cursor")
        if cursor is not None:
            out["cursor"] = {
                "param": decoder.param(cursor["param"]),
                "x": None if cursor["x"] is None else decoder.value(cursor["x"]),
                "series": cursor["series"],
            }
        return out

    def after_from_wire(self) -> None:
        items = []
        for value in self.props["series"]:
            if isinstance(value, dict):
                series = Series.__new__(Series)
                series.name = value["name"]
                series.props = {k: v for k, v in value.items() if k != "name"}
                items.append(series)
            else:
                items.append(value)
        self.items = items
        self.props["series"] = []


# ----------------------------------------------------------------------------------------------
# layouts
# ----------------------------------------------------------------------------------------------

_GAP = Field(
    "gap",
    nullable({"type": "number", "minimum": 0}),
    None,
    doc="Gap in logical px; null = theme gap.",
    settable=True,
    tween="number",
)
_WEIGHTS = Field(
    "weights",
    nullable(array({"type": "number", "exclusiveMinimum": 0})),
    None,
    doc="Relative sizes, one per child (per column for Grid); null = equal.",
    settable=True,
    tween="numbers",
)
_ALIGN = Field("align", enum("start", "center", "end", "stretch"), "stretch", doc="Cross-axis alignment of children.")


class _Layout(Element):
    container = True

    def _check_weights(self, count: int) -> None:
        weights = self.props.get("weights")
        if weights is not None and len(weights) != count:
            raise ValueError(f"{self._label()}: weights has {len(weights)} entries for {count} children")


@register_element
class Row(_Layout):
    """Children side by side, left to right.

    Parameters
    ----------
    *children : Element
        The elements laid out, left to right (any element, layouts included).
    gap : float, optional
        Logical px between children (default: theme ``gap``).
    weights : list of float, optional
        Relative widths, one per child.
    align : {"start", "center", "end", "stretch"}, optional
        Vertical alignment of children: ``stretch`` fills the row's height; the others place each
        child at its content height (at least its content: never smaller). Viewers, plots, custom
        elements and layouts always fill the height.

    Examples
    --------
    >>> Row(Text("a"), Text("b"), weights=[2, 1]).props["weights"]
    [2.0, 1.0]
    """

    type = "row"
    fields = (_GAP, _WEIGHTS, _ALIGN)

    def __init__(
        self,
        *children: Element,
        gap: float | None = None,
        weights: Any = None,
        align: str = "stretch",
        name: str | None = None,
        at: Any = None,
        visible: Any = True,
        opacity: Any = 1.0,
    ) -> None:
        if weights is not None:
            weights = [float(w) for w in plain(list(weights))]
        super().__init__(
            *children, name=name, gap=gap, weights=weights, align=align, at=at, visible=visible, opacity=opacity
        )
        self._check_weights(len(self.children))


@register_element
class Column(_Layout):
    """Children stacked top to bottom (see :class:`Row` for the parameters).

    Parameters
    ----------
    *children : Element
        The elements laid out, top to bottom (any element, layouts included).
    gap : float, optional
        Logical px between children (default: theme ``gap``).
    weights : list of float, optional
        Relative heights, one per child.
    align : {"start", "center", "end", "stretch"}, optional
        Horizontal alignment of children (see :class:`Row`).

    Examples
    --------
    >>> Column(Text("a"), Text("b"), gap=8).props["gap"]
    8
    """

    type = "column"
    fields = (_GAP, _WEIGHTS, _ALIGN)

    def __init__(
        self,
        *children: Element,
        gap: float | None = None,
        weights: Any = None,
        align: str = "stretch",
        name: str | None = None,
        at: Any = None,
        visible: Any = True,
        opacity: Any = 1.0,
    ) -> None:
        if weights is not None:
            weights = [float(w) for w in plain(list(weights))]
        super().__init__(
            *children, name=name, gap=gap, weights=weights, align=align, at=at, visible=visible, opacity=opacity
        )
        self._check_weights(len(self.children))


@register_element
class Grid(_Layout):
    """Children in a grid, row by row.

    Parameters
    ----------
    *children : Element
        The elements placed in the cells, row by row (any element, layouts included).
    columns : int, optional
        Number of columns.
    gap : float, optional
        Logical px between cells (default: theme ``gap``).
    weights : list of float, optional
        Relative column widths, one per column.
    align : {"start", "center", "end", "stretch"}, optional
        Vertical alignment of children in their cells (see :class:`Row`).

    Examples
    --------
    >>> Grid(Text("a"), Text("b"), Text("c"), columns=2).props["columns"]
    2
    """

    type = "grid"
    fields = (Field("columns", {"type": "integer", "minimum": 1}, 2, doc="Number of columns."), _GAP, _WEIGHTS, _ALIGN)

    def __init__(
        self,
        *children: Element,
        columns: int = 2,
        gap: float | None = None,
        weights: Any = None,
        align: str = "stretch",
        name: str | None = None,
        at: Any = None,
        visible: Any = True,
        opacity: Any = 1.0,
    ) -> None:
        if weights is not None:
            weights = [float(w) for w in plain(list(weights))]
        super().__init__(
            *children,
            name=name,
            columns=columns,
            gap=gap,
            weights=weights,
            align=align,
            at=at,
            visible=visible,
            opacity=opacity,
        )
        self._check_weights(self.props["columns"])


@register_element
class Stack(_Layout):
    """Children overlaid in the same box, first child at the back.

    Parameters
    ----------
    *children : Element
        The elements overlaid; each gets the whole box, later ones are drawn on top.

    Examples
    --------
    >>> len(Stack(Text("back"), Text("front")).children)
    2
    """

    type = "stack"
    fields = ()

    def __init__(
        self,
        *children: Element,
        name: str | None = None,
        at: Any = None,
        visible: Any = True,
        opacity: Any = 1.0,
    ) -> None:
        super().__init__(*children, name=name, at=at, visible=visible, opacity=opacity)


# ----------------------------------------------------------------------------------------------
# controls, connector, custom
# ----------------------------------------------------------------------------------------------


def _check_params(value: Any, what: str) -> list[Param]:
    items = list(value) if isinstance(value, (list, tuple)) else [value]
    for p in items:
        if not isinstance(p, Param):
            raise TypeError(f"{what} takes params (Slider, Toggle, Select, Time); got {p!r}")
    return items


@register_element
class Controls(Element):
    """Widgets for parameters: slider, toggle, select, and play/pause with a scrubber for Time.

    Parameters
    ----------
    *params : Param
        The params shown, in order: a slider for :class:`Slider`, a checkbox for :class:`Toggle`, a
        dropdown for :class:`Select`, a play button and a scrubber for :class:`Time`.
    direction : {"column", "row"}, optional
        Widgets stacked or side by side.

    Examples
    --------
    >>> from stagekit import Slider
    >>> Controls(Slider("rise", 0.5, 2.0)).props["direction"]
    'column'
    """

    type = "controls"
    fields = (
        Field("params", array(ref("ParamName"), minItems=1), doc="Params shown, in order."),
        Field("direction", enum("column", "row"), "column", doc="Stacked or side by side."),
    )

    def __init__(
        self,
        *params: Param,
        direction: str = "column",
        name: str | None = None,
        at: Any = None,
        visible: Any = True,
        opacity: Any = 1.0,
    ) -> None:
        if not params:
            raise TypeError("Controls needs at least one param")
        super().__init__(name=name, params=list(params), direction=direction, at=at, visible=visible, opacity=opacity)

    def check_prop(self, f: Field, value: Any) -> Any:
        if f.name == "params":
            return _check_params(value, "Controls")
        return super().check_prop(f, value)

    def wire_props(self, encoder: Encoder) -> dict:
        props = super().wire_props(encoder)
        props["params"] = [encoder.param(p) for p in self.props["params"]]
        return props

    @classmethod
    def props_from_wire(cls, props: dict, decoder: Decoder) -> dict:
        out = super().props_from_wire(props, decoder)
        out["params"] = [decoder.param(n) for n in props["params"]]
        return out


def _anchor(value: Any, what: str, owner: str = "Connector") -> dict:
    """Normalise an anchor: element, name, (element, part) or dict -> anchor dict."""
    if isinstance(value, (Element, str)):
        value = {"element": value}
    elif isinstance(value, tuple) and len(value) == 2:
        value = {"element": value[0], "part": value[1]}
    if not isinstance(value, dict):
        raise TypeError(f"{owner} {what} must be an element, a name, (element, part) or a dict; got {value!r}")
    keys = ("element", "part", "point", "side")
    for key in value:
        if key not in keys:
            raise ValueError(f"{owner} {what}: unknown key {key!r}; valid keys: {', '.join(keys)}")
    element = value.get("element")
    if isinstance(element, str):
        check_name(element, f"{owner} {what} element")
    elif not isinstance(element, Element):
        raise TypeError(f"{owner} {what} element must be an element or a name; got {element!r}")
    part = value.get("part")
    out = {
        "element": element,
        "part": None if part is None else str(part),
        "point": None if value.get("point") is None else vec3(value["point"]),
        "side": value.get("side", "auto"),
    }
    errors = check(ref("Anchor"), {**out, "element": "x"}, f"{owner} {what}")
    if errors:
        raise ValueError(errors[0])
    return out


@register_element
class Connector(Element):
    """A line or arrow between two anchors on the same slide; drawn over the slide, takes no layout space.

    Parameters
    ----------
    source, target
        An element, an element name, ``(element, part)`` or ``{"element", "part", "point", "side"}``.
        ``part`` is a Code line number, an Svg inner id, an Equation term, or a Viewer object or
        body name; ``point`` a 3D point of a Viewer.
    label : str, optional
        Text at the middle of the line.
    color : str, optional
        Default: theme ``fg``.
    width : float, optional
        Logical px (default: theme ``line-width``).
    dashed : bool, optional
    arrow : {"none", "start", "end", "both"}, optional
        Arrow heads.

    Examples
    --------
    >>> a, b = Text("a", name="a"), Code("x = 1", name="b")
    >>> Connector(a, (b, 1)).props["target"]["part"]
    '1'
    """

    type = "connector"
    fields = (
        Field("source", ref("Anchor"), doc="Start anchor."),
        Field("target", ref("Anchor"), doc="End anchor."),
        Field("label", nullable({"type": "string"}), None, doc="Text at the middle."),
        Field("color", _COLOR, None, doc="null = theme fg.", settable=True, tween="color", normalize=color_hex),
        Field("width", _SIZE, None, doc="Logical px; null = theme line-width."),
        Field("dashed", {"type": "boolean"}, False, doc="Dashed line."),
        Field("arrow", enum("none", "start", "end", "both"), "end", doc="Arrow heads."),
    )

    def __init__(
        self,
        source: Any,
        target: Any,
        label: str | None = None,
        color: Any = None,
        width: float | None = None,
        dashed: bool = False,
        arrow: str = "end",
        *,
        name: str | None = None,
        visible: Any = True,
        opacity: Any = 1.0,
    ) -> None:
        super().__init__(
            name=name,
            source=source,
            target=target,
            label=label,
            color=color,
            width=width,
            dashed=dashed,
            arrow=arrow,
            visible=visible,
            opacity=opacity,
        )

    def enter(self, effect: str = "fade", side: str | None = None) -> Effect:
        """Not for a Connector: it takes no effects (``TypeError``). Give it ``opacity=0`` and a step
        ``connector.set(opacity=1)``, or draw an :class:`Arrow`, which takes effects."""
        return super().enter(effect, side)

    def exit(self, effect: str = "fade", side: str | None = None) -> Effect:
        """Not for a Connector: it takes no effects (``TypeError``); step its ``opacity`` to 0 instead."""
        return super().exit(effect, side)

    def emphasize(self, effect: str = "pulse") -> Effect:
        """Not for a Connector: it takes no effects (``TypeError``); step its ``color`` or ``opacity`` instead."""
        return super().emphasize(effect)

    def check_prop(self, f: Field, value: Any) -> Any:
        if f.name in ("source", "target"):
            return _anchor(value, f.name)
        return super().check_prop(f, value)

    def wire_props(self, encoder: Encoder) -> dict:
        props = {}
        for key, value in self.props.items():
            if key in ("source", "target"):
                props[key] = {
                    "element": encoder.element_name(value["element"]),
                    "part": value["part"],
                    "point": value["point"],
                    "side": value["side"],
                }
            else:
                props[key] = encoder.value(value)
        return props


@register_element
class Custom(Element):
    """A user-supplied ES module that renders into a box.

    The module exports ``render({model, el})``; ``model`` has ``get(key)``, ``set(key, value)`` and
    ``on(key, callback)`` over the listed params and the ``data`` keys. ``render`` may return a
    cleanup function.

    Parameters
    ----------
    source : str or Path
        Module source code (a Path is read).
    data : dict, optional
        JSON data the module reads with ``model.get``.
    params : list of Param, optional
        Params the module may read and set.
    """

    type = "custom"
    fields = (
        Field("source", {"type": "string"}, doc="ES module source exporting render({model, el})."),
        Field("data", {"type": "object"}, {}, doc="JSON data for the module."),
        Field("params", array(ref("ParamName")), [], doc="Params the module may get and set."),
    )

    def __init__(
        self,
        source: str | Path,
        data: dict | None = None,
        params: Any = (),
        *,
        name: str | None = None,
        at: Any = None,
        visible: Any = True,
        opacity: Any = 1.0,
    ) -> None:
        super().__init__(
            name=name,
            source=_read_text(source, "Custom"),
            data=data or {},
            params=list(params),
            at=at,
            visible=visible,
            opacity=opacity,
        )

    def check_prop(self, f: Field, value: Any) -> Any:
        if f.name == "params":
            return _check_params(value, "Custom params") if value else []
        return super().check_prop(f, value)

    def wire_props(self, encoder: Encoder) -> dict:
        props = super().wire_props(encoder)
        props["params"] = [encoder.param(p) for p in self.props["params"]]
        return props

    @classmethod
    def props_from_wire(cls, props: dict, decoder: Decoder) -> dict:
        out = super().props_from_wire(props, decoder)
        out["params"] = [decoder.param(n) for n in props["params"]]
        return out


# ----------------------------------------------------------------------------------------------
# shapes
# ----------------------------------------------------------------------------------------------


def _points(value: Any) -> Any:
    """Canvas points: ``[(x, y), ...]``, an ``[P, 2]`` array or a flat list -> ``[x0, y0, x1, y1, ...]``."""
    if value is None or isinstance(value, (str, dict, bool)):
        return value
    try:
        a = np.asarray(plain(value), dtype=float)
    except (TypeError, ValueError):
        return value  # the schema check names the problem
    if a.ndim == 2 and a.shape[1] == 2:
        return [float(v) for v in a.reshape(-1)]
    if a.ndim == 1:
        return [float(v) for v in a]
    raise ValueError(
        f"Shape points must be [x, y] pairs in canvas px (or a flat [x0, y0, x1, y1, ...]); "
        f"got an array of shape {list(a.shape)}"
    )


def _float(value: Any) -> Any:
    """Whole numbers given as int become floats (so 1 and 1.0 write the same); other values pass through."""
    if isinstance(value, (int, np.integer)) and not isinstance(value, (bool, np.bool_)):
        return float(value)
    return value


def _a(kind: str) -> str:
    """``kind`` with its article: "a line", "an arrow"."""
    return f"an {kind}" if kind[0] in "aeiou" else f"a {kind}"


def _points_problems(kind: str, points: Any, label: str) -> list[str]:
    need = _MIN_POINTS.get(kind)
    if need is None or not isinstance(points, list) and points is not None:
        return []
    if points is None:
        return [f"{label}: {_a(kind)} needs points: at least {need} [x, y] points in canvas px"]
    if len(points) % 2:
        return [f"{label}: points must be [x, y] pairs; got {len(points)} numbers"]
    if len(points) < 2 * need:
        return [f"{label}: {_a(kind)} needs at least {need} points; got {len(points) // 2}"]
    return []


def _target(value: Any) -> Any:
    """A callout target: ``(x, y)`` in canvas px -> ``[x, y]``; anything else -> an anchor."""
    if value is None:
        return None
    if not isinstance(value, (Element, str, dict)):
        try:
            a = np.asarray(plain(value), dtype=float)
        except (TypeError, ValueError):
            a = None
        if a is not None and a.shape == (2,):
            return [float(a[0]), float(a[1])]
    return _anchor(value, "target", "Callout")


SHAPE_HELPERS = {
    "rect": "Box",
    "ellipse": "Ellipse",
    "brace": "Brace",
    "line": "Line",
    "arrow": "Arrow",
    "polygon": "Polygon",
    "callout": "Callout",
    "highlight": "Highlight",
}
"""Shape kind -> the helper that makes it (used in messages)."""

_OUTLINE = ("stroke", "stroke_width", "dashed", "progress")
_TEXT = ("text", "size", "color")
SHAPE_PROPS: dict[str, tuple[str, ...]] = {
    "rect": ("at", *_TEXT, "fill", *_OUTLINE, "rotation", "radius"),
    "ellipse": ("at", *_TEXT, "fill", *_OUTLINE, "rotation"),
    "brace": ("at", *_TEXT, *_OUTLINE, "rotation", "direction"),
    "line": ("points", *_OUTLINE, "rotation", "head"),
    "arrow": ("points", *_OUTLINE, "rotation", "head"),
    "polygon": ("points", "fill", *_OUTLINE, "rotation"),
    "callout": ("at", "target", *_TEXT, "fill", *_OUTLINE, "radius"),
    "highlight": ("around", "pad", "fill", *_OUTLINE, "radius"),
}
"""Shape kind -> the props that apply to it (besides ``kind``, ``visible`` and ``opacity``, which
apply to every kind). The others must keep their defaults."""

_MIN_POINTS = {"line": 2, "arrow": 2, "polygon": 3}


def _is_default(value: Any, default: Any) -> bool:
    if isinstance(value, (Param, Track, Computed, np.ndarray)):
        return False
    return plain(value) == plain(default)


def shape_problems(props: dict, label: str = "Shape") -> list[str]:
    """What is wrong with the props of a shape for its kind (empty when nothing is).

    Checks the rules a schema cannot express: props that do not apply to the kind must keep their
    defaults (:data:`SHAPE_PROPS`); a line or arrow needs at least 2 points and a polygon 3, as
    ``x, y`` pairs; a callout needs ``at`` and ``target``; a highlight needs ``around``.

    Parameters
    ----------
    props : dict
        Prop name -> value (Python values or wire values).
    label : str, optional
        Name of the shape in the messages.

    Examples
    --------
    >>> shape_problems({"kind": "line", "points": [0, 0, 10, 10], "radius": 4.0}, "Line('l')")[0].split(";")[0]
    "Line('l'): 'radius' does not apply to a line"
    """
    kind = props.get("kind")
    if kind not in SHAPE_PROPS:
        return []
    applicable = SHAPE_PROPS[kind]
    fields = Shape.all_fields()
    problems = []
    own = [name for name in fields if name in applicable]
    for key, value in props.items():
        if key in ("kind", "visible", "opacity") or key in applicable or key not in fields:
            continue
        if not _is_default(value, fields[key].default):
            problems.append(
                f"{label}: {key!r} does not apply to {_a(kind)}; props of {_a(kind)}: {', '.join(own)} "
                "(and visible, opacity)"
            )
    problems += _points_problems(kind, props.get("points"), label)
    if kind == "callout":
        if props.get("at") is None:
            problems.append(
                f"{label}: a callout needs at=[x, y, w, h], the box of its text in canvas px (a callout takes no "
                "layout space)"
            )
        if props.get("target") is None:
            problems.append(
                f"{label}: a callout needs a target: an element, a name, (element, part) or a point (x, y) in canvas px"
            )
    if kind == "highlight" and props.get("around") is None:
        problems.append(f"{label}: a highlight needs around=: an element, a name or (element, part)")
    return problems


@register_element
class Shape(Element):
    """A drawn shape: a box kind (rect, ellipse, brace) or a canvas kind (line, arrow, polygon, callout, highlight).

    Box kinds fill their box: a layout slot, or ``at``. Canvas kinds take no layout space: they are
    drawn over the slide's content in canvas coordinates (logical px from the top left corner of
    the canvas, y down). Every visual prop is settable by steps, and ``points``, ``fill``,
    ``stroke``, ``stroke_width``, ``rotation``, ``progress`` (and the common ``at`` and
    ``opacity``) also take params, tracks or computed values. Colours default to the theme:
    outline ``fg`` (a highlight: ``accent``), no fill. The helpers :class:`Box`,
    :class:`Ellipse`, :class:`Brace`, :class:`Line`, :class:`Arrow`, :class:`Polygon`,
    :class:`Callout` and :class:`Highlight` take only the props of their kind.

    Parameters
    ----------
    kind : {"rect", "ellipse", "brace", "line", "arrow", "polygon", "callout", "highlight"}
        What is drawn.
    points : list of (float, float), optional
        Line, arrow, polygon: the points in canvas px.
    text : str or Param or Track or Computed, optional
        Rect, ellipse, brace, callout: Markdown with inline math, centred in the box.
    at : [x, y, w, h], optional
        Box kinds: the box (default: a layout slot); callout: the box of its text (required).
    fill : str, optional
        Fill colour ``#rrggbb`` or ``#rrggbbaa`` (default: none): rect, ellipse, polygon, callout,
        highlight.
    stroke : str, optional
        Outline colour (default: theme ``fg``; a highlight: ``accent``).
    stroke_width : float, optional
        Outline width in logical px (default: theme ``line-width``).
    dashed : bool, optional
        Dashed outline.
    rotation : float, optional
        Degrees, clockwise, about the centre of the box (or of the points' bounding box).
    progress : float, optional
        Fraction of the outline drawn, 0..1: animate it from 0 to 1 to draw the shape on.
    radius : float, optional
        Rect, callout, highlight: corner radius in logical px.
    head : {"end", "start", "both", "none"}, optional
        Line, arrow: arrow heads (default ``"end"`` for an arrow, ``"none"`` for a line).
    direction : {"down", "up", "left", "right"}, optional
        Brace: where its tip points.
    target : optional
        Callout: what its leader points at: an element, a name, ``(element, part)``, an anchor dict
        or a point ``(x, y)`` in canvas px.
    around : optional
        Highlight: the element (``name`` or ``(element, part)``) whose box it frames, following it
        when it moves.
    pad : float, optional
        Highlight: gap in logical px between the box it frames and the frame.
    size : float, optional
        Font size of the text in logical px (default: theme ``font-size``).
    color : str, optional
        Text colour (default: theme ``fg``).
    name, visible, opacity : optional
        Common element props.

    Examples
    --------
    >>> arrow = Shape("arrow", points=[(100, 700), (400, 500)], progress=0, name="push")
    >>> arrow.props["points"], arrow.props["head"]
    ([100.0, 700.0, 400.0, 500.0], 'end')
    >>> arrow.set(progress=1).props
    {'progress': 1.0}
    """

    type = "shape"
    api_defaults: ClassVar[dict[str, Any]] = {"head": None}  # None: the kind's own (end for an arrow, none for a line)
    api_types: ClassVar[dict[str, str]] = {
        "points": "list of (x, y) in canvas px, or an [P, 2] array (or a Track over [S, P, 2], or a computed value)",
        "target": "Element, name, (element, part), Anchor, or (x, y) in canvas px",
        "around": "Element, name, (element, part) or Anchor",
    }
    fields = (
        Field(
            "kind",
            enum(*SHAPE_KINDS),
            doc="What is drawn: rect, ellipse, brace, line, arrow, polygon, callout, highlight.",
        ),
        Field(
            "points",
            nullable(array({"type": "number"}, minItems=4)),
            None,
            doc="Line, arrow, polygon: [x0, y0, x1, y1, ...] in canvas px (2 points or more, a polygon 3); else null.",
            dynamic=True,
            settable=True,
            tween="numbers",
            normalize=_points,
        ),
        Field(
            "text",
            {"type": "string"},
            "",
            doc="Rect, ellipse, brace, callout: Markdown with inline math, centred in the box.",
            dynamic=True,
            settable=True,
            tween="switch",
        ),
        Field(
            "size",
            _SIZE,
            None,
            doc="Font size of the text in logical px; null = theme font-size.",
            settable=True,
            tween="number",
        ),
        Field(
            "color",
            _COLOR,
            None,
            doc="Text colour; null = theme fg.",
            settable=True,
            tween="color",
            normalize=color_hex,
        ),
        Field(
            "fill",
            _COLOR,
            None,
            doc="Fill colour; null = no fill (rect, ellipse, polygon, callout, highlight).",
            dynamic=True,
            settable=True,
            tween="color",
            normalize=color_hex,
        ),
        Field(
            "stroke",
            _COLOR,
            None,
            doc="Outline colour; null = theme fg (a highlight: theme accent).",
            dynamic=True,
            settable=True,
            tween="color",
            normalize=color_hex,
        ),
        Field(
            "stroke_width",
            nullable({"type": "number", "minimum": 0}),
            None,
            doc="Outline width in logical px; null = theme line-width.",
            dynamic=True,
            settable=True,
            tween="number",
        ),
        Field("dashed", {"type": "boolean"}, False, doc="Dashed outline.", settable=True),
        Field(
            "rotation",
            {"type": "number"},
            0.0,
            doc="Degrees, clockwise, about the centre of the box (line, arrow, polygon: of the points' bounding box).",
            dynamic=True,
            settable=True,
            tween="number",
            normalize=_float,
        ),
        Field(
            "progress",
            {"type": "number", "minimum": 0, "maximum": 1},
            1.0,
            doc="Fraction of the outline drawn, 0..1 (a callout: of its leader).",
            dynamic=True,
            settable=True,
            tween="number",
            normalize=_float,
        ),
        Field(
            "radius",
            {"type": "number", "minimum": 0},
            0.0,
            doc="Rect, callout, highlight: corner radius in logical px.",
            settable=True,
            tween="number",
            normalize=_float,
        ),
        Field(
            "head",
            enum(*ARROW_HEADS),
            "none",
            doc="Line, arrow: arrow heads (an arrow defaults to end).",
            settable=True,
        ),
        Field("direction", enum(*BRACE_DIRECTIONS), "down", doc="Brace: where its tip points."),
        Field(
            "target",
            nullable({"anyOf": [ref("Anchor"), ref("Vec2")]}),
            None,
            doc="Callout: what its leader points at: an anchor or [x, y] in canvas px.",
        ),
        Field("around", nullable(ref("Anchor")), None, doc="Highlight: the anchor whose box it frames."),
        Field(
            "pad",
            {"type": "number", "minimum": 0},
            8.0,
            doc="Highlight: gap in logical px between the anchor's box and the frame.",
            settable=True,
            tween="number",
            normalize=_float,
        ),
    )

    def __init__(
        self,
        kind: str,
        points: Any = None,
        text: Any = "",
        *,
        at: Any = None,
        fill: Any = None,
        stroke: Any = None,
        stroke_width: Any = None,
        dashed: bool = False,
        rotation: Any = 0.0,
        progress: Any = 1.0,
        radius: float = 0.0,
        head: str | None = None,
        direction: str = "down",
        target: Any = None,
        around: Any = None,
        pad: float = 8.0,
        size: float | None = None,
        color: Any = None,
        name: str | None = None,
        visible: Any = True,
        opacity: Any = 1.0,
    ) -> None:
        if kind not in SHAPE_KINDS:
            raise ValueError(f"Shape kind must be one of {', '.join(repr(k) for k in SHAPE_KINDS)}; got {kind!r}")
        self._kind = kind
        if head is None:
            head = "end" if kind == "arrow" else "none"
        super().__init__(
            name=name,
            kind=kind,
            points=points,
            text=text,
            size=size,
            color=color,
            fill=fill,
            stroke=stroke,
            stroke_width=stroke_width,
            dashed=dashed,
            rotation=rotation,
            progress=progress,
            radius=radius,
            head=head,
            direction=direction,
            target=target,
            around=around,
            pad=pad,
            at=at,
            visible=visible,
            opacity=opacity,
        )
        problems = shape_problems(self.props, self._label())
        if problems:
            raise ValueError(problems[0])

    @property
    def kind(self) -> str:
        """The kind of shape."""
        return self.props["kind"] if hasattr(self, "props") and "kind" in self.props else self._kind

    @property
    def on_canvas(self) -> bool:
        """True for canvas kinds (line, arrow, polygon, callout, highlight): no layout space, canvas coordinates."""
        return self.kind in CANVAS_SHAPE_KINDS

    def _label(self) -> str:
        kind = getattr(self, "_kind", None) or (self.props.get("kind") if hasattr(self, "props") else None)
        helper = type(self).__name__ if type(self) is not Shape else SHAPE_HELPERS.get(kind, "Shape")
        return f"{helper}({self.name!r})" if self.name else helper

    def after_from_wire(self) -> None:
        self._kind = self.props["kind"]

    def check_prop(self, f: Field, value: Any) -> Any:
        if f.name == "target":
            return _target(value)
        if f.name == "around":
            return None if value is None else _anchor(value, "around", "Highlight")
        if f.name == "points" and isinstance(value, Param):
            raise TypeError(
                f"{self._label()}: points cannot be bound to a single Param (a number); give a Track over "
                "[P, 2] point arrays, or computed()"
            )
        if f.name == "points" and isinstance(value, Track):
            return self._points_track(value)
        if f.name == "points" and isinstance(value, np.ndarray):
            value = _points(value)  # a few canvas points: a literal list, not a buffer
        if f.name == "points" and not isinstance(value, Computed):
            problems = _points_problems(self.kind, _points(value), self._label())
            if problems:
                raise ValueError(problems[0])
        return super().check_prop(f, value)

    def _points_track(self, track: Track) -> Track:
        """A track of point sets with flat samples ``[2P]`` (``[S, P, 2]`` arrays are reshaped to ``[S, 2P]``)."""
        values = track.values
        if isinstance(values, np.ndarray):
            if values.ndim == 3 and values.shape[2] == 2:
                values = values.reshape(values.shape[0], -1)
            elif values.ndim != 2:
                raise ValueError(
                    f"{self._label()}: a points track needs values of shape [S, P, 2] (or [S, 2P]); "
                    f"got {list(values.shape)}"
                )
        else:
            values = [_points(v) for v in values]
        return Track(track.param, values, at=track.at, interp=track.interp)

    def converter(self, prop: str) -> Callable[[Any], Any] | None:
        return _points if prop == "points" else None

    def own_settable_fields(self) -> dict[str, Field]:
        applicable = SHAPE_PROPS[self.kind]
        return {k: f for k, f in self.settable_fields().items() if k in applicable or k in ("visible", "opacity")}

    def set(self, **props: Any) -> Patch:
        if isinstance(props.get("points"), np.ndarray):
            props["points"] = _points(props["points"])
        for key in props:
            if key in self.settable_fields() and key not in self.own_settable_fields():
                own = ", ".join(self.own_settable_fields())
                raise ValueError(
                    f"{self._label()}: {key!r} does not apply to {_a(self.kind)}; settable props of "
                    f"{_a(self.kind)}: {own}"
                )
        return super().set(**props)

    def check_patch_value(self, f: Field, value: Any) -> Any:
        if f.name == "points":
            problems = _points_problems(self.kind, _points(value), self._label())
            if problems:
                raise ValueError(problems[0])
        value = super().check_patch_value(f, value)
        if f.name == "at" and self.kind == "callout" and value is None:
            raise ValueError(f"{self._label()}: a callout keeps a box: at must be [x, y, w, h], not None")
        return value

    def wire_props(self, encoder: Encoder) -> dict:
        props = {}
        for key, value in self.props.items():
            if key in ("target", "around") and isinstance(value, dict):
                props[key] = {**value, "element": encoder.element_name(value["element"])}
            else:
                props[key] = encoder.value(value, convert=self.converter(key))
        return props


class Box(Shape):
    """A rectangle (kind ``rect``) filling its box: a layout slot, or ``at``; optionally with centred text.

    Parameters
    ----------
    text : str, optional
        Markdown with inline math, centred in the box.
    at : [x, y, w, h], optional
        The box in canvas px (default: a layout slot).
    radius : float, optional
        Corner radius in logical px.

    Examples
    --------
    >>> b = Box("**load path**", at=[100, 120, 300, 120], radius=12, fill="#f0f0f0", name="b")
    >>> b.props["kind"], b.props["at"]
    ('rect', [100.0, 120.0, 300.0, 120.0])
    """

    def __init__(
        self,
        text: Any = "",
        *,
        at: Any = None,
        radius: float = 0.0,
        fill: Any = None,
        stroke: Any = None,
        stroke_width: Any = None,
        dashed: bool = False,
        rotation: Any = 0.0,
        progress: Any = 1.0,
        size: float | None = None,
        color: Any = None,
        name: str | None = None,
        visible: Any = True,
        opacity: Any = 1.0,
    ) -> None:
        super().__init__(
            "rect",
            text=text,
            at=at,
            radius=radius,
            fill=fill,
            stroke=stroke,
            stroke_width=stroke_width,
            dashed=dashed,
            rotation=rotation,
            progress=progress,
            size=size,
            color=color,
            name=name,
            visible=visible,
            opacity=opacity,
        )


class Ellipse(Shape):
    """An ellipse (kind ``ellipse``) filling its box: a layout slot, or ``at``; optionally with centred text.

    Parameters
    ----------
    text : str, optional
        Markdown with inline math, centred in the rectangle inscribed in the ellipse.
    at : [x, y, w, h], optional
        The box in canvas px (default: a layout slot).

    Examples
    --------
    >>> Ellipse("$A$", at=[700, 300, 160, 160], name="node").props["kind"]
    'ellipse'
    """

    def __init__(
        self,
        text: Any = "",
        *,
        at: Any = None,
        fill: Any = None,
        stroke: Any = None,
        stroke_width: Any = None,
        dashed: bool = False,
        rotation: Any = 0.0,
        progress: Any = 1.0,
        size: float | None = None,
        color: Any = None,
        name: str | None = None,
        visible: Any = True,
        opacity: Any = 1.0,
    ) -> None:
        super().__init__(
            "ellipse",
            text=text,
            at=at,
            fill=fill,
            stroke=stroke,
            stroke_width=stroke_width,
            dashed=dashed,
            rotation=rotation,
            progress=progress,
            size=size,
            color=color,
            name=name,
            visible=visible,
            opacity=opacity,
        )


class Brace(Shape):
    """A curly brace (kind ``brace``) filling its box, with an optional label beyond its tip.

    The brace's ends lie on the edge of the box opposite to ``direction`` and its tip points
    ``direction``. Without text it fills the box; with text it takes a band as deep as the font
    size along that edge and the text is centred in the rest of the box.

    Parameters
    ----------
    text : str, optional
        Markdown with inline math, centred beyond the tip.
    direction : {"down", "up", "left", "right"}, optional
        Where the tip points: ``"down"`` for a brace under a formula with its label below.
    at : [x, y, w, h], optional
        The box in canvas px (default: a layout slot).

    Examples
    --------
    >>> Brace("$n$ blocks", direction="down", at=[200, 400, 600, 100]).props["direction"]
    'down'
    """

    def __init__(
        self,
        text: Any = "",
        *,
        direction: str = "down",
        at: Any = None,
        stroke: Any = None,
        stroke_width: Any = None,
        dashed: bool = False,
        rotation: Any = 0.0,
        progress: Any = 1.0,
        size: float | None = None,
        color: Any = None,
        name: str | None = None,
        visible: Any = True,
        opacity: Any = 1.0,
    ) -> None:
        super().__init__(
            "brace",
            text=text,
            direction=direction,
            at=at,
            stroke=stroke,
            stroke_width=stroke_width,
            dashed=dashed,
            rotation=rotation,
            progress=progress,
            size=size,
            color=color,
            name=name,
            visible=visible,
            opacity=opacity,
        )


class Line(Shape):
    """A polyline (kind ``line``) through points in canvas px, drawn over the slide; takes no layout space.

    Parameters
    ----------
    points : list of (float, float) or array_like or Track or Computed
        At least 2 points in canvas px (origin top left, y down); a Track over ``[S, P, 2]`` arrays
        moves them.
    head : {"end", "start", "both", "none"}, optional
        Arrow heads.

    Examples
    --------
    >>> Line([(100, 800), (1500, 800)], dashed=True).props["points"]
    [100.0, 800.0, 1500.0, 800.0]
    """

    def __init__(
        self,
        points: Any,
        *,
        head: str = "none",
        stroke: Any = None,
        stroke_width: Any = None,
        dashed: bool = False,
        rotation: Any = 0.0,
        progress: Any = 1.0,
        name: str | None = None,
        visible: Any = True,
        opacity: Any = 1.0,
    ) -> None:
        super().__init__(
            "line",
            points=points,
            head=head,
            stroke=stroke,
            stroke_width=stroke_width,
            dashed=dashed,
            rotation=rotation,
            progress=progress,
            name=name,
            visible=visible,
            opacity=opacity,
        )


class Arrow(Shape):
    """An arrow (kind ``arrow``) through points in canvas px, drawn over the slide; takes no layout space.

    Parameters
    ----------
    points : list of (float, float) or array_like or Track or Computed
        At least 2 points in canvas px (origin top left, y down); the head is at the last one.
    head : {"end", "start", "both", "none"}, optional
        Arrow heads.

    Examples
    --------
    >>> a = Arrow([(200, 600), (520, 420)], progress=0, name="thrust")
    >>> a.set(progress=1).props
    {'progress': 1.0}
    """

    def __init__(
        self,
        points: Any,
        *,
        head: str = "end",
        stroke: Any = None,
        stroke_width: Any = None,
        dashed: bool = False,
        rotation: Any = 0.0,
        progress: Any = 1.0,
        name: str | None = None,
        visible: Any = True,
        opacity: Any = 1.0,
    ) -> None:
        super().__init__(
            "arrow",
            points=points,
            head=head,
            stroke=stroke,
            stroke_width=stroke_width,
            dashed=dashed,
            rotation=rotation,
            progress=progress,
            name=name,
            visible=visible,
            opacity=opacity,
        )


class Polygon(Shape):
    """A closed polygon (kind ``polygon``) through points in canvas px, drawn over the slide; takes no layout space.

    Parameters
    ----------
    points : list of (float, float) or array_like or Track or Computed
        At least 3 corners in canvas px (origin top left, y down).

    Examples
    --------
    >>> Polygon([(0, 0), (100, 0), (50, 80)], fill="#00000020").props["fill"]
    '#00000020'
    """

    def __init__(
        self,
        points: Any,
        *,
        fill: Any = None,
        stroke: Any = None,
        stroke_width: Any = None,
        dashed: bool = False,
        rotation: Any = 0.0,
        progress: Any = 1.0,
        name: str | None = None,
        visible: Any = True,
        opacity: Any = 1.0,
    ) -> None:
        super().__init__(
            "polygon",
            points=points,
            fill=fill,
            stroke=stroke,
            stroke_width=stroke_width,
            dashed=dashed,
            rotation=rotation,
            progress=progress,
            name=name,
            visible=visible,
            opacity=opacity,
        )


class Callout(Shape):
    """A text box at ``at`` with a leader line to a target (kind ``callout``); takes no layout space.

    The leader runs from the side of the box that faces the target to the target point.

    Parameters
    ----------
    text : str or Param or Track or Computed
        Markdown with inline math, centred in the box.
    target
        An element, an element name, ``(element, part)`` (a Code line, an Svg id, an Equation
        term, a Viewer object or label name), an anchor dict ``{"element", "part", "point",
        "side"}``, or a point ``(x, y)`` in canvas px.
    at : [x, y, w, h]
        The box of the text in canvas px (required).
    radius : float, optional
        Corner radius of the box in logical px.

    Examples
    --------
    >>> eq = Equation(r"{{H}} = {{w}} L", name="eq")
    >>> c = Callout("horizontal thrust", target=(eq, "H"), at=[900, 120, 360, 90], name="note")
    >>> c.props["target"]["part"]
    'H'
    """

    def __init__(
        self,
        text: Any,
        target: Any,
        *,
        at: Any = None,
        radius: float = 0.0,
        fill: Any = None,
        stroke: Any = None,
        stroke_width: Any = None,
        dashed: bool = False,
        progress: Any = 1.0,
        size: float | None = None,
        color: Any = None,
        name: str | None = None,
        visible: Any = True,
        opacity: Any = 1.0,
    ) -> None:
        super().__init__(
            "callout",
            text=text,
            target=target,
            at=at,
            radius=radius,
            fill=fill,
            stroke=stroke,
            stroke_width=stroke_width,
            dashed=dashed,
            progress=progress,
            size=size,
            color=color,
            name=name,
            visible=visible,
            opacity=opacity,
        )


class Highlight(Shape):
    """A frame around an anchor's box (kind ``highlight``) that follows it when it moves; takes no layout space.

    Parameters
    ----------
    around
        An element, an element name, ``(element, part)`` (a Code line, an Svg id, an Equation
        term, a Viewer object or label name) or an anchor dict.
    pad : float, optional
        Gap in logical px between the box and the frame.
    radius : float, optional
        Corner radius of the frame in logical px.

    Examples
    --------
    >>> code = Code("a = 1\\nb = a + 1", name="src")
    >>> Highlight((code, 2), pad=4, name="hl").props["around"]["part"]
    '2'
    """

    def __init__(
        self,
        around: Any,
        *,
        pad: float = 8.0,
        radius: float = 0.0,
        fill: Any = None,
        stroke: Any = None,
        stroke_width: Any = None,
        dashed: bool = False,
        progress: Any = 1.0,
        name: str | None = None,
        visible: Any = True,
        opacity: Any = 1.0,
    ) -> None:
        super().__init__(
            "highlight",
            around=around,
            pad=pad,
            radius=radius,
            fill=fill,
            stroke=stroke,
            stroke_width=stroke_width,
            dashed=dashed,
            progress=progress,
            name=name,
            visible=visible,
            opacity=opacity,
        )


ELEMENT_CLASSES: tuple[type[Element], ...] = (
    Text,
    Svg,
    Image,
    Video,
    Code,
    Equation,
    Table,
    Viewer,
    Plot,
    Row,
    Column,
    Grid,
    Stack,
    Controls,
    Connector,
    Custom,
    Shape,
)

# Definitions used by element props (besides the shared ones in stagekit._contract.DEFS).
ELEMENT_DEFS: dict[str, dict] = {
    "ObjectStyle": _OBJECT_STYLE,
    "Series": Series.schema(),
}
