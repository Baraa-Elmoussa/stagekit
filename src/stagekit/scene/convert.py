"""Conversion of Python and COMPAS objects to scene objects: the type registry.

THE SEAM. A :class:`~stagekit.Viewer` stores the items it was given. When the document is built,
it calls :func:`to_scene_objects` once with those items and its conversion options; the result is
a list of scene-object dicts (see :mod:`stagekit.scene.objects`) whose buffer fields are numpy
arrays (or Tracks), plus :class:`~stagekit.Computed` / :class:`~stagekit.Track` entries passed
through untouched. The document encoder then stores the arrays in a
:class:`~stagekit.scene.buffers.BufferStore`.

What converts to what (owner: WP2):

=====================================================  ==========================================
input                                                  scene objects
=====================================================  ==========================================
scene-object dict (``mesh_object(...)`` ...)           itself
``(vertices, faces)`` tuple, anything with             ``mesh`` (welded, n-gons triangulated,
``to_vertices_and_faces()`` (COMPAS ``Mesh``,          feature edges classified)
``Polyhedron``, ``Polygon``), COMPAS shapes (``Box``,
``Sphere``, ``Cylinder``, ``Cone``, ``Capsule``,
``Torus``)
``(Track [S, V, 3], faces)``                           a deforming ``mesh`` (positions track)
numpy / nested lists ``[P, 3]``, ``[3]``, COMPAS       ``points``
``Point``, ``Pointcloud``, lists of points
numpy / nested lists ``[P, 2, 3]``, COMPAS ``Line``,   ``lines``
``Polyline``, lists of lines
``(point, Vector)`` pairs, :func:`arrows`              ``arrows``
COMPAS ``Frame``                                       ``arrows`` (x, y, z axes)
objects with ``elements()`` (COMPAS models)            each element's ``modelgeometry`` or
                                                       ``geometry``
lists and tuples                                       flattened
dicts name -> object                                   objects named by the keys
:func:`styled` wrapper                                 the object with its options applied
``Computed``, ``Track``                                passed through (dynamic items)
types added with :func:`register_converter`            whatever the converter returns
=====================================================  ==========================================

COMPAS is optional: its types are registered only when ``compas`` imports; everything else works
with numpy alone.
"""

from __future__ import annotations

import inspect
import numbers
import re
from collections.abc import Callable
from typing import Any

import numpy as np

from .._contract import NAME_PATTERN
from .._contract import color_hex
from ..params import Computed
from ..params import Track
from .edges import mesh_arrays
from .objects import arrows_object
from .objects import bodies_object
from .objects import check_counts
from .objects import is_scene_object
from .objects import label_object
from .objects import lines_object
from .objects import mesh_object
from .objects import points_object
from .poses import magnify
from .poses import poses_array

__all__ = [
    "to_scene_objects",
    "register_converter",
    "converter_for",
    "styled",
    "Styled",
    "arrows",
    "label",
    "STYLE_OPTIONS",
]

# (type or predicate, converter). Later registrations win.
_CONVERTERS: list[tuple[Any, Callable[..., list[dict]]]] = []

STYLE_OPTIONS: dict[str, str] = {
    "name": "Object name (unique in the viewer); for a list or model, the prefix of its objects' names.",
    "color": "Main colour (faces of a mesh, lines, points, arrows).",
    "opacity": "0..1.",
    "visible": "Drawn or not.",
    "edges": "Mesh: draw feature edges (boundary and creases); default True.",
    "mesh_edges": "Mesh: also draw every polygon edge thin.",
    "feature_angle": "Mesh: angle in degrees between face normals above which an edge is a crease.",
    "edge_color": "Mesh: colour of the edges.",
    "scalars": "Mesh: per-vertex or per-face scalars (array, Track [S, K], or dict with values, on, colormap, range).",
    "colormap": "Mesh scalars: 'sequential' or 'diverging'.",
    "range": "Mesh scalars: [lo, hi] mapped to the ends of the colormap (default: min and max of every sample).",
    "colors": "Mesh: per-vertex or per-face colours; points: per-point colours ([K, 3] uint8 or floats in 0..1).",
    "positions": "Mesh: a Track [S, V, 3] of vertex positions that deforms it.",
    "width": "Lines and arrows: width in logical px.",
    "dashed": "Lines: dashed.",
    "size": "Points: diameter in logical px.",
    "scale": "Arrows: factor on the vectors; Frame: length of the axes.",
    "head_size": "Arrows: head length in logical px.",
    "resolution": "COMPAS shapes: tessellation nu or (nu, nv).",
}


# ----------------------------------------------------------------------------------------------
# registry
# ----------------------------------------------------------------------------------------------


def register_converter(match: type | Callable[[Any], bool], func: Callable[..., list[dict]]) -> None:
    """Register a converter for a type (or for objects accepted by a predicate).

    Parameters
    ----------
    match : type or callable
        A class (matched with ``isinstance``) or a predicate ``match(item) -> bool``.
    func : callable
        ``func(item, name, **options) -> list[dict]`` returning scene objects. ``name`` is a
        unique name for the object (or the stem of several); ``options`` hold the viewer's
        conversion options (``feature_angle``, ``mesh_edges``) and those given with
        :func:`styled`. ``color``, ``opacity`` and ``visible`` options are applied to the
        returned objects afterwards.

    Examples
    --------
    >>> class Dot: ...
    >>> register_converter(Dot, lambda item, name, **o: [points_object(name, [[0, 0, 0]])])
    >>> to_scene_objects([Dot()])[0]["name"]
    'dot0'
    >>> _ = _CONVERTERS.pop()
    """
    if not (isinstance(match, type) or callable(match)):
        raise TypeError(f"register_converter: match must be a class or a predicate; got {match!r}")
    if not callable(func):
        raise TypeError(f"register_converter: func must be callable; got {func!r}")
    _CONVERTERS.append((match, func))


def converter_for(item: Any) -> Callable[..., list[dict]] | None:
    """The registered converter for ``item``, or None."""
    for match, func in reversed(_CONVERTERS):
        if isinstance(match, type):
            if isinstance(item, match):
                return func
        elif match(item):
            return func
    return None


# ----------------------------------------------------------------------------------------------
# per-object options and helpers
# ----------------------------------------------------------------------------------------------


class Styled:
    """An object with per-object display options; made by :func:`styled`.

    Attributes
    ----------
    item : Any
        The wrapped object.
    options : dict
        Option name -> value (see ``STYLE_OPTIONS``).
    """

    def __init__(self, item: Any, options: dict[str, Any]) -> None:
        self.item = item
        self.options = options

    def params(self) -> list:
        """Params of the tracks and computed values inside (the document collects them)."""
        from ..document import _collect_params

        found: list = []
        _collect_params([self.item, list(self.options.values())], found)
        return found

    def __repr__(self) -> str:
        return f"Styled({type(self.item).__name__}, {self.options})"


def _check_name(name: Any, what: str) -> str:
    if not isinstance(name, str) or not re.match(NAME_PATTERN, name):
        raise ValueError(f"{what} must match {NAME_PATTERN} (letters, digits, _ and -, no dots); got {name!r}")
    return name


def styled(item: Any, **options: Any) -> Styled:
    """Give an object a name and display options for a Viewer.

    Parameters
    ----------
    item : Any
        Anything a Viewer shows.
    **options
        Any of ``STYLE_OPTIONS``: ``name``, ``color``, ``opacity``, ``visible``, ``edges``,
        ``mesh_edges``, ``feature_angle``, ``edge_color``, ``scalars``, ``colormap``, ``range``,
        ``colors``, ``positions``, ``width``, ``dashed``, ``size``, ``scale``, ``head_size``,
        ``resolution``. Options that do not apply to the kind of object are ignored.

    Returns
    -------
    Styled

    Examples
    --------
    >>> square = ([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], [[0, 1, 2, 3]])
    >>> (mesh,) = to_scene_objects([styled(square, name="slab", color="#d55e00", scalars=[0, 1, 2, 3])])
    >>> mesh["name"], mesh["color"], mesh["scalars"]["on"], mesh["scalars"]["range"]
    ('slab', '#d55e00', 'vertex', [0.0, 3.0])
    """
    unknown = sorted(set(options) - set(STYLE_OPTIONS))
    if unknown:
        raise TypeError(f"styled(): unknown options {unknown}; valid options: {', '.join(STYLE_OPTIONS)}")
    if options.get("name") is not None:
        _check_name(options["name"], "styled() name")
    for key in ("color", "edge_color"):
        if key in options:
            options[key] = color_hex(options[key])
    if isinstance(item, Styled):
        return Styled(item.item, {**item.options, **options})
    return Styled(item, options)


class _ArrowSet:
    """Origins and vectors of arrows (made by :func:`arrows`)."""

    def __init__(self, origins: Any, vectors: Any) -> None:
        self.origins = origins
        self.vectors = vectors

    def params(self) -> list:
        from ..document import _collect_params

        found: list = []
        _collect_params([self.origins, self.vectors], found)
        return found


def arrows(origins: Any, vectors: Any, **options: Any) -> Styled:
    """Arrows for a Viewer: forces, displacements, vectors at points.

    Parameters
    ----------
    origins : array_like or Track
        ``[A, 3]`` tails, or one point ``[3]`` shared by every arrow.
    vectors : array_like or Track
        ``[A, 3]`` tail-to-tip vectors (COMPAS Vectors work), or a Track ``[S, A, 3]``.
    **options
        ``name``, ``color``, ``opacity``, ``visible``, ``scale``, ``width``, ``head_size`` (see
        :func:`styled`).

    Returns
    -------
    Styled

    Examples
    --------
    >>> (a,) = to_scene_objects([arrows([0, 0, 1], [[1, 0, 0], [0, 1, 0]], scale=0.5)])
    >>> a["kind"], a["origins"].shape, a["scale"]
    ('arrows', (2, 3), 0.5)
    """
    if not isinstance(vectors, (Track, Computed)):
        vectors = _float_array(vectors, "arrows vectors")
        if vectors.shape == (3,):
            vectors = vectors.reshape(1, 3)
    if not isinstance(origins, (Track, Computed)):
        origins = _float_array(origins, "arrows origins")
        if origins.shape == (3,) and isinstance(vectors, np.ndarray):
            origins = np.broadcast_to(origins, vectors.shape).copy()
    check_counts("arrows", origins=origins, vectors=vectors)
    return styled(_ArrowSet(origins, vectors), **options)


class _Label:
    """Text at a 3D anchor (made by :func:`label`)."""

    def __init__(self, text: str, position: Any, size: float | None, align: str, offset: Any) -> None:
        self.text = text
        self.position = position
        self.size = size
        self.align = align
        self.offset = offset

    def params(self) -> list:
        from ..document import _collect_params

        found: list = []
        _collect_params([self.position], found)
        return found


def label(
    text: str,
    position: Any,
    *,
    size: float | None = None,
    align: str = "center",
    offset: tuple[float, float] = (0.0, 0.0),
    **options: Any,
) -> Styled:
    """A text label at a 3D point of a Viewer (HTML over the canvas, projected every frame).

    Parameters
    ----------
    text : str
        Plain text.
    position : array_like or Track
        The anchor ``[x, y, z]`` in world coordinates (or a Track ``[S, 3]``).
    size : float, optional
        Font size in logical px (default: 0.6 x theme font-size).
    align : {"center", "left", "right", "above", "below"}, optional
        Placement relative to the projected anchor; other than ``center``, the text keeps a gap of
        0.3 x its size from the anchor.
    offset : tuple of float, optional
        Extra offset ``(dx, dy)`` in logical px, y down.
    **options
        ``name``, ``color``, ``opacity``, ``visible`` (see :func:`styled`).

    Returns
    -------
    Styled

    Examples
    --------
    >>> (a,) = to_scene_objects([label("hinge", [0, 0, 1], align="above")])
    >>> a["kind"], a["name"], a["text"], a["align"]
    ('label', 'label0', 'hinge', 'above')
    """
    if not isinstance(position, (Track, Computed)):
        position = _float_array(position, "label position").reshape(-1)
        if position.shape != (3,):
            raise ValueError(f"label position must be one point [x, y, z]; got shape {list(position.shape)}")
    return styled(_Label(str(text), position, size, align, offset), **options)


# ----------------------------------------------------------------------------------------------
# names
# ----------------------------------------------------------------------------------------------


class _Names:
    """Generated names ``<prefix><stem><n>``, unique in one viewer (shared ``taken`` set)."""

    def __init__(self, taken: set[str], prefix: str = "") -> None:
        self.taken = taken
        self.prefix = prefix
        self.counts: dict[str, int] = {}

    def new(self, stem: str) -> str:
        stem = re.sub(r"[^A-Za-z0-9_-]", "", stem) or "object"
        if not re.match(r"^[A-Za-z_]", self.prefix + stem):
            stem = "o" + stem
        while True:
            n = self.counts.get(stem, 0)
            self.counts[stem] = n + 1
            name = f"{self.prefix}{stem}{n}"
            if name not in self.taken:
                self.taken.add(name)
                return name

    def child(self, prefix: str) -> _Names:
        return _Names(self.taken, prefix)


def _taken_names(items: Any) -> set[str]:
    """Names the user gave anywhere in ``items`` (generated names avoid them)."""
    names: set[str] = set()
    stack = [items]
    while stack:
        item = stack.pop()
        if is_scene_object(item):
            names.add(item["name"])
        elif isinstance(item, Styled):
            if item.options.get("name"):
                names.add(item.options["name"])
            stack.append(item.item)
        elif isinstance(item, dict):
            names.update(k for k in item if isinstance(k, str))
            stack.extend(item.values())
        elif isinstance(item, (list, tuple)) and not _is_vertices_faces(item):
            if len(item) < 10000 or not isinstance(item[0], (numbers.Real, list, tuple, np.ndarray)):
                stack.extend(item)
    return names


# ----------------------------------------------------------------------------------------------
# recognising raw inputs
# ----------------------------------------------------------------------------------------------


def _float_array(value: Any, what: str) -> np.ndarray:
    try:
        return np.asarray(value, dtype=float)
    except (TypeError, ValueError):
        try:
            return np.asarray([list(v) for v in value], dtype=float)
        except (TypeError, ValueError):
            got = type(value).__name__
            raise TypeError(f"{what}: expected numbers [x, y, z] or a list of them; got {got}") from None


def _is_vector(value: Any) -> bool:
    return type(value).__name__ == "Vector" and all(hasattr(value, a) for a in ("x", "y", "z"))


def _is_point_like(value: Any) -> bool:
    if isinstance(value, (list, tuple, np.ndarray)):
        return len(value) == 3 and all(isinstance(c, numbers.Real) and not isinstance(c, bool) for c in value)
    return all(hasattr(value, a) for a in ("x", "y", "z")) and not _is_vector(value)


def _is_vertices_faces(item: Any) -> bool:
    if not isinstance(item, tuple) or len(item) != 2:
        return False
    vertices, faces = item
    if isinstance(vertices, Track):
        shape = np.shape(vertices.values) if isinstance(vertices.values, np.ndarray) else ()
        return len(shape) == 3 and shape[2] == 3 and _faces_like(faces)
    if isinstance(vertices, np.ndarray):
        if vertices.ndim != 2 or vertices.shape[1:] != (3,):
            return False
    elif not isinstance(vertices, (list, tuple)) or not vertices or not _is_point_like(vertices[0]):
        return False
    return _faces_like(faces)


def _faces_like(faces: Any) -> bool:
    if isinstance(faces, np.ndarray):
        return faces.ndim == 2 and faces.shape[1] >= 3 and faces.dtype.kind in "iu"
    if not isinstance(faces, (list, tuple)) or not faces:
        return False
    first = faces[0]
    return isinstance(first, (list, tuple, np.ndarray)) and all(
        isinstance(i, (numbers.Integral, np.integer)) and not isinstance(i, bool) for i in first
    )


def _is_arrow_pair(item: Any) -> bool:
    return isinstance(item, tuple) and len(item) == 2 and _is_vector(item[1]) and _is_point_like(item[0])


def _points_array(item: Any) -> np.ndarray | None:
    """``[P, 3]`` points, ``[P, 2, 3]`` segments or ``[3]`` one point, or None."""
    if isinstance(item, np.ndarray):
        a = item
    elif isinstance(item, (list, tuple)) and item:
        first = item[0]
        line_like = hasattr(first, "start") and hasattr(first, "end")
        if not (
            (isinstance(first, numbers.Real) and not isinstance(first, bool))
            or (isinstance(first, (list, tuple, np.ndarray)) and len(first) in (2, 3))
            or _is_point_like(first)
            or line_like
        ):
            return None
        if any(_is_vector(x) for x in item):
            return None
        try:
            a = np.asarray(item, dtype=float)
        except (TypeError, ValueError):
            return None
    else:
        return None
    if a.dtype.kind not in "biuf":
        return None
    if a.shape == (3,) or (a.ndim == 2 and a.shape[1] == 3) or (a.ndim == 3 and a.shape[1:] == (2, 3)):
        return np.asarray(a, dtype=float)
    return None


# ----------------------------------------------------------------------------------------------
# building scene objects
# ----------------------------------------------------------------------------------------------


def _common(options: dict) -> dict:
    return {
        "color": options.get("color"),
        "opacity": options.get("opacity", 1.0),
        "visible": options.get("visible", True),
    }


def _rgb255(values: Any, what: str) -> np.ndarray:
    if isinstance(values, np.ndarray) and values.dtype == np.uint8:
        a = values
    else:
        items = list(values) if not isinstance(values, np.ndarray) else None
        if items is not None and items and (isinstance(items[0], str) or hasattr(items[0], "hex")):
            hexes = [color_hex(c) for c in items]
            for h in hexes:
                if not isinstance(h, str) or not re.match(r"^#[0-9a-f]{6}([0-9a-f]{2})?$", h):
                    raise ValueError(f"{what}: cannot read colour {h!r}; use '#rrggbb' or (r, g, b)")
            a = np.array([[int(h[i : i + 2], 16) for i in (1, 3, 5)] for h in hexes], dtype=np.uint8)
        else:
            f = np.asarray(values, dtype=float)
            if f.ndim != 2 or f.shape[1] not in (3, 4):
                raise ValueError(f"{what}: colours must be [K, 3] (or [K, 4]); got shape {list(f.shape)}")
            if f.size and f.max() <= 1.0 and not np.issubdtype(np.asarray(values).dtype, np.integer):
                f = f * 255.0
            a = np.clip(np.rint(f[:, :3]), 0, 255).astype(np.uint8)
    if a.ndim != 2 or a.shape[1] != 3:
        raise ValueError(f"{what}: colours must be [K, 3]; got shape {list(a.shape)}")
    return a


def _on(count: int, vertices: int, faces: int, on: str | None, what: str) -> str:
    if on is not None:
        if on not in ("vertex", "face"):
            raise ValueError(f"{what}: on must be 'vertex' or 'face'; got {on!r}")
        expected = vertices if on == "vertex" else faces
        if count != expected:
            raise ValueError(f"{what}: {count} values but the mesh has {expected} {on}s")
        return on
    if count == vertices and count == faces:
        raise ValueError(
            f"{what}: the mesh has as many vertices as faces ({count}); say which with on='vertex' or on='face'"
        )
    if count == vertices:
        return "vertex"
    if count == faces:
        return "face"
    raise ValueError(f"{what}: {count} values; give one per vertex ({vertices}) or one per face ({faces})")


def _mesh_colors(value: Any, nv: int, nf: int) -> dict | None:
    if value is None:
        return None
    on = None
    if isinstance(value, dict):
        on, value = value.get("on"), value["values"]
    if isinstance(value, Track):
        data = np.asarray(value.values)
        if data.ndim != 3 or data.shape[2] != 3:
            raise ValueError(f"mesh colors: a Track needs values of shape [S, K, 3]; got {list(data.shape)}")
        if data.dtype != np.uint8:
            data = data.astype(float)
            data = np.clip(np.rint(data * 255.0 if data.size and data.max() <= 1.0 else data), 0, 255)
        track = Track(value.param, data.astype(np.uint8), at=value.at, interp=value.interp)
        return {"on": _on(data.shape[1], nv, nf, on, "mesh colors"), "values": track}
    values = _rgb255(value, "mesh colors")
    return {"on": _on(len(values), nv, nf, on, "mesh colors"), "values": values}


def _mesh_scalars(value: Any, nv: int, nf: int, options: dict) -> dict | None:
    if value is None:
        return None
    spec: dict[str, Any] = {}
    if isinstance(value, dict):
        spec = dict(value)
        value = spec.pop("values")
    if isinstance(value, Track):
        if not isinstance(value.values, np.ndarray) or value.values.ndim != 2:
            raise ValueError("mesh scalars: a Track needs values of shape [S, K]")
        data = np.asarray(value.values, dtype=float)
        count = data.shape[1]
        values: Any = Track(value.param, data.astype(np.float32), at=value.at, interp=value.interp)
    else:
        data = np.asarray(value, dtype=float).reshape(-1)
        count = len(data)
        values = data.astype(np.float32)
    on = _on(count, nv, nf, spec.get("on"), "mesh scalars")
    rng = spec.get("range", options.get("range"))
    if rng is None:
        finite = data[np.isfinite(data)]
        lo, hi = (float(finite.min()), float(finite.max())) if finite.size else (0.0, 1.0)
        if lo == hi:
            lo, hi = lo - 0.5, hi + 0.5
        rng = [lo, hi]
    return {
        "on": on,
        "values": values,
        "colormap": spec.get("colormap", options.get("colormap", "sequential")),
        "range": [float(rng[0]), float(rng[1])],
    }


def _mesh(name: str, vertices: Any, faces: Any, options: dict) -> dict:
    positions: Any = None
    if isinstance(vertices, Track):
        positions, vertices = vertices, np.asarray(vertices.values[0])
    if options.get("positions") is not None:
        positions = options["positions"]
    arrays = mesh_arrays(vertices, faces, options.get("feature_angle", 30.0))
    nv = len(arrays["positions"])
    nf = len(faces)
    if isinstance(positions, Track):
        shape = np.shape(positions.values)
        if len(shape) != 3 or shape[1:] != (nv, 3):
            raise ValueError(f"mesh {name!r}: a positions track needs values [S, {nv}, 3]; got {list(shape)}")
        if positions.values.dtype != np.float32:
            positions = Track(positions.param, positions.values.astype(np.float32), positions.at, positions.interp)
    elif positions is None:
        positions = arrays["positions"]
    return mesh_object(
        name,
        positions,
        arrays["triangles"],
        triangle_faces=arrays["triangle_faces"],
        edges=arrays["edges"] if options.get("edges", True) else None,
        mesh_edges=arrays["mesh_edges"] if options.get("mesh_edges", False) else None,
        edge_color=options.get("edge_color"),
        colors=_mesh_colors(options.get("colors"), nv, nf),
        scalars=_mesh_scalars(options.get("scalars"), nv, nf, options),
        **_common(options),
    )


def _lines(name: str, segments: np.ndarray, options: dict) -> dict:
    """Lines from ``[E, 2, 3]`` segments."""
    positions = segments.reshape(-1, 3)
    index = np.arange(len(positions), dtype=np.uint32).reshape(-1, 2)
    return _lines_indexed(name, positions, index, options)


def _lines_indexed(name: str, positions: Any, segments: Any, options: dict) -> dict:
    return lines_object(
        name,
        positions,
        segments,
        width=options.get("width", 1.5),
        dashed=options.get("dashed", False),
        **_common(options),
    )


def _polyline(name: str, points: Any, options: dict, closed: bool = False) -> dict:
    p = _float_array(points, "polyline points").reshape(-1, 3)
    n = len(p)
    index = np.stack([np.arange(n - 1), np.arange(1, n)], axis=1) if n > 1 else np.zeros((0, 2))
    if closed and n > 2:
        index = np.concatenate([index, [[n - 1, 0]]])
    return _lines_indexed(name, p, index, options)


def _points(name: str, positions: Any, options: dict) -> dict:
    colors = options.get("colors")
    return points_object(
        name,
        np.asarray(positions, dtype=float).reshape(-1, 3),
        size=options.get("size", 6.0),
        colors=None if colors is None else _rgb255(colors, "points colors"),
        **_common(options),
    )


def _arrows(name: str, origins: Any, vectors: Any, options: dict) -> dict:
    return arrows_object(
        name,
        origins,
        vectors,
        scale=options.get("scale", 1.0),
        width=options.get("width", 2.0),
        head_size=options.get("head_size", 12.0),
        **_common(options),
    )


def _restyle(obj: dict, options: dict, name: str | None) -> dict:
    """Apply a name and the common style options given explicitly (styled) to a scene object."""
    changes: dict[str, Any] = {}
    if name is not None and obj.get("name") != name:
        changes["name"] = name
    for key in ("color", "opacity", "visible"):
        if key in options and options[key] is not None:
            value = color_hex(options[key]) if key == "color" else options[key]
            if obj.get(key) != value:
                changes[key] = value
    return {**obj, **changes} if changes else obj


# ----------------------------------------------------------------------------------------------
# COMPAS and duck-typed geometry
# ----------------------------------------------------------------------------------------------


def _resolution_kwargs(method: Callable, options: dict) -> dict:
    res = options.get("resolution")
    if res is None:
        return {}
    nu, nv = (res, res) if isinstance(res, numbers.Integral) else tuple(res)
    try:
        params = inspect.signature(method).parameters
    except (TypeError, ValueError):  # pragma: no cover
        return {}
    out = {}
    for key, value in (("nu", nu), ("nv", nv), ("u", nu), ("v", nv)):
        if key in params:
            out[key] = int(value)
    return out


def _vertices_and_faces(item: Any, options: dict) -> tuple[Any, Any]:
    if hasattr(item, "to_vertices_and_faces"):
        method = item.to_vertices_and_faces
        return method(**_resolution_kwargs(method, options))
    method = item.to_polygonal_surface
    return method(**_resolution_kwargs(method, options)).to_vertices_and_faces()


def _has_geometry_methods(item: Any) -> bool:
    return callable(getattr(item, "to_vertices_and_faces", None)) or callable(
        getattr(item, "to_polygonal_surface", None)
    )


def _convert_vertices_faces(item: Any, name: str, **options: Any) -> list[dict]:
    vertices, faces = _vertices_and_faces(item, options)
    return [_mesh(name, vertices, faces, options)]


def _convert_point(item: Any, name: str, **options: Any) -> list[dict]:
    return [_points(name, [list(item)], options)]


def _convert_pointcloud(item: Any, name: str, **options: Any) -> list[dict]:
    return [_points(name, [list(p) for p in item.points], options)]


def _convert_line(item: Any, name: str, **options: Any) -> list[dict]:
    return [_polyline(name, [list(item.start), list(item.end)], options)]


def _convert_polyline(item: Any, name: str, **options: Any) -> list[dict]:
    return [_polyline(name, [list(p) for p in item.points], options)]


def _convert_polygon(item: Any, name: str, **options: Any) -> list[dict]:
    points = [list(p) for p in item.points]
    return [_mesh(name, points, [list(range(len(points)))], options)]


def _convert_frame(item: Any, name: str, **options: Any) -> list[dict]:
    origin = np.asarray(list(item.point), dtype=float)
    axes = np.asarray([list(item.xaxis), list(item.yaxis), list(item.zaxis)], dtype=float)
    axes /= np.linalg.norm(axes, axis=1, keepdims=True)
    return [_arrows(name, np.tile(origin, (3, 1)), axes, options)]


def _convert_vector(item: Any, name: str, **options: Any) -> list[dict]:
    raise TypeError(
        "a Vector needs an origin to be drawn: give a (point, vector) tuple or stagekit.scene.arrows(origins, vectors)"
    )


def _register_compas() -> bool:
    """Register the COMPAS types when ``compas`` imports. Returns whether it did."""
    try:
        import compas.geometry as cg
        from compas.datastructures import Mesh
    except ImportError:
        return False
    register_converter(cg.Point, _convert_point)
    register_converter(cg.Vector, _convert_vector)
    if hasattr(cg, "Pointcloud"):
        register_converter(cg.Pointcloud, _convert_pointcloud)
    register_converter(cg.Line, _convert_line)
    register_converter(cg.Polyline, _convert_polyline)
    register_converter(cg.Polygon, _convert_polygon)
    register_converter(cg.Frame, _convert_frame)
    register_converter(cg.Polyhedron, _convert_vertices_faces)
    register_converter(Mesh, _convert_vertices_faces)
    for shape in ("Box", "Sphere", "Cylinder", "Cone", "Capsule", "Torus"):
        if hasattr(cg, shape):
            register_converter(getattr(cg, shape), _convert_vertices_faces)
    return True


COMPAS_REGISTERED = _register_compas()


# ----------------------------------------------------------------------------------------------
# the conversion
# ----------------------------------------------------------------------------------------------


def _element_geometry(element: Any) -> Any:
    if isinstance(element, tuple):
        element = element[-1]
    for attribute in ("modelgeometry", "geometry"):
        geometry = getattr(element, attribute, None)
        if geometry is not None:
            return geometry
    raise TypeError(f"model element {element!r} has neither modelgeometry nor geometry to show")


def _styled_dynamic(item: Computed | Track, options: dict, name: str | None, force: bool = False) -> Computed | Track:
    """A dynamic item whose results carry the styled options (and name) given around it."""
    styled_keys = [k for k in options if k not in ("feature_angle", "mesh_edges")]
    if not (force or styled_keys or name is not None):
        return item
    extra = dict(options)
    if name is not None:
        extra["name"] = name
    if isinstance(item, Computed):
        func = item.func
        if func is None:
            return item

        def styled_result(**arguments: Any) -> Styled:
            return Styled(func(**arguments), dict(extra))

        styled_result.__name__ = getattr(func, "__name__", "computed")
        return Computed(styled_result, item.params, item.constants, id=item.id)
    if isinstance(item.values, list):
        return Track(item.param, [Styled(v, dict(extra)) for v in item.values], at=item.at, interp=item.interp)
    return item


def _convert(item: Any, names: _Names, options: dict, name: str | None = None) -> list:
    if isinstance(item, Styled):
        merged = {**options, **{k: v for k, v in item.options.items() if k != "name"}}
        if isinstance(item.item, (Computed, Track)):
            return [_styled_dynamic(item.item, merged, item.options.get("name") or name, force=True)]
        return _convert(item.item, names, merged, item.options.get("name") or name)
    if is_scene_object(item):
        return [_restyle(item, options, name)]
    if isinstance(item, (Computed, Track)):
        return [_styled_dynamic(item, options, name)]
    func = converter_for(item)
    if func is not None:
        stem = type(item).__name__.lower()
        objects = list(func(item, name or names.new(stem), **options))
        for o in objects:
            if not is_scene_object(o):
                raise TypeError(f"the converter for {type(item).__name__} returned {o!r}, not a scene object")
        return [_restyle(o, options, None) for o in objects]
    if isinstance(item, _ArrowSet):
        return [_arrows(name or names.new("arrows"), item.origins, item.vectors, options)]
    if isinstance(item, _Label):
        position = item.position if isinstance(item.position, (Track, Computed)) else item.position.tolist()
        return [
            label_object(
                name or names.new("label"),
                position,
                item.text,
                size=item.size,
                align=item.align,
                offset=item.offset,
                **_common(options),
            )
        ]
    if _is_arrow_pair(item):
        return [_arrows(name or names.new("arrows"), [list(item[0])], [list(item[1])], options)]
    if _is_vertices_faces(item):
        return [_mesh(name or names.new("mesh"), item[0], item[1], options)]
    if isinstance(item, (list, tuple)) and item and all(_is_arrow_pair(x) for x in item):
        origins = [list(x[0]) for x in item]
        vectors = [list(x[1]) for x in item]
        return [_arrows(name or names.new("arrows"), origins, vectors, options)]
    points = _points_array(item)
    if points is not None:
        if points.ndim == 3:
            return [_lines(name or names.new("lines"), points, options)]
        return [_points(name or names.new("points"), points, options)]
    if isinstance(item, np.ndarray):
        raise TypeError(
            f"cannot show a numpy array of shape {list(item.shape)} and dtype {item.dtype}; "
            "accepted: [P, 3] points, [P, 2, 3] segments, [3] one point"
        )
    if isinstance(item, dict):
        sub = names if name is None else names.child(f"{name}-")
        out: list = []
        for key, value in item.items():
            out.extend(_convert(value, sub, options, _check_name(key, "a dict key in a Viewer")))
        return out
    if isinstance(item, (list, tuple)):
        sub = names if name is None else names.child(f"{name}-")
        out = []
        for x in item:
            out.extend(_convert(x, sub, options))
        return out
    elements = getattr(item, "elements", None)
    if callable(elements) and not _has_geometry_methods(item):
        sub = names if name is None else names.child(f"{name}-")
        out = []
        for element in elements():
            for obj in _convert(_element_geometry(element), sub, options, sub.new("element")):
                out.append(obj)
        return out
    if _has_geometry_methods(item):
        return _convert_vertices_faces(item, name or names.new(type(item).__name__.lower()), **options)
    raise TypeError(
        f"cannot show {type(item).__name__} in a Viewer; supported: scene-object dicts, (vertices, faces) tuples, "
        "[P, 3] points, [P, 2, 3] segments, COMPAS geometry (Mesh, shapes, Polyhedron, Polygon, Line, Polyline, "
        "Point, Pointcloud, Frame, (point, Vector) pairs), objects with to_vertices_and_faces() or elements(), "
        "lists and dicts of these, styled(...), arrows(...), Computed, Track, and types added with "
        "stagekit.scene.register_converter()"
    )


def _static_poses(poses: Any, names: list[str], scale: float) -> np.ndarray:
    count = len(names)
    a = poses_array(poses, names=names)
    if a.shape == (4, 4) and count == 1:
        a = a.reshape(1, 4, 4)
    if a.ndim == 4:
        raise ValueError(
            f"poses of shape {list(a.shape)} have a sample axis; wrap them in a Track over a param, for example "
            f"poses=Track(Time('t', frames={a.shape[0]}), poses, interp='screw')"
        )
    if a.shape != (count, 4, 4):
        raise ValueError(f"bodies poses must have shape [{count}, 4, 4] (one pose per body); got {list(a.shape)}")
    if scale != 1.0:
        a = magnify(a, scale).astype(np.float32)
    return a


def _prepare_poses(poses: Any, names: list[str], scale: float) -> Any:
    count = len(names)
    if isinstance(poses, Track):
        values = poses.values
        a = poses_array(values, names=names)
        if a.ndim == 3 and count == 1 and a.shape[1:] == (4, 4):
            a = a.reshape(-1, 1, 4, 4)
        if a.ndim != 4 or a.shape[1:] != (count, 4, 4):
            raise ValueError(
                f"bodies pose track must have values of shape [S, {count}, 4, 4] (one pose per body); "
                f"got {list(a.shape)}"
            )
        if scale != 1.0:
            a = magnify(a, scale).astype(np.float32)
        elif isinstance(values, np.ndarray) and values.dtype == np.float32 and values.shape == a.shape:
            return poses
        return Track(poses.param, a, at=poses.at, interp=poses.interp)
    if isinstance(poses, Computed):
        func = poses.func
        if func is None:
            return poses

        def magnified_poses(**arguments: Any) -> np.ndarray:
            return _static_poses(func(**arguments), names, scale)

        magnified_poses.__name__ = getattr(func, "__name__", "poses")
        return Computed(magnified_poses, poses.params, poses.constants, id=poses.id)
    return _static_poses(poses, names, scale)


def _bodies(items: list, poses: Any, names: _Names, options: dict, scale: float, prefix: str) -> dict:
    container: dict[str, Any] = {}
    if len(items) == 1 and isinstance(items[0], Styled):
        container = {k: v for k, v in items[0].options.items() if k in ("name", "color", "opacity", "visible")}
        options = {**options, **{k: v for k, v in items[0].options.items() if k not in container}}
        items = [items[0].item]
    entries: list[tuple[str | None, Any]]
    if len(items) == 1 and isinstance(items[0], dict) and not is_scene_object(items[0]):
        entries = [(_check_name(k, "a body name"), v) for k, v in items[0].items()]
    elif len(items) == 1 and isinstance(items[0], (list, tuple)) and not _is_vertices_faces(items[0]):
        entries = [(None, x) for x in items[0]]  # Viewer(blocks, poses=...): the list holds the bodies
    else:
        entries = [(None, x) for x in items]
    if not entries:
        raise ValueError("poses= needs at least one body")
    bodies = []
    for key, entry in entries:
        body_name = key or names.new("body")
        objects = _convert(entry, names, options)
        for o in objects:
            if not is_scene_object(o):
                raise TypeError(
                    f"body {body_name!r}: body geometry must be static (rest coordinates); move it with poses=, "
                    f"not with a {type(o).__name__}"
                )
        bodies.append({"name": body_name, "objects": objects})
    body_names = [b["name"] for b in bodies]
    return bodies_object(
        container.get("name") or f"{prefix}bodies",
        bodies,
        _prepare_poses(poses, body_names, scale),
        color=container.get("color"),
        opacity=container.get("opacity", 1.0),
        visible=container.get("visible", True),
    )


def _check_unique(objects: list) -> None:
    seen: list[str] = []
    for o in objects:
        if is_scene_object(o):
            seen.append(o["name"])
            if o["kind"] == "bodies":
                seen.extend(b["name"] for b in o["bodies"])
                seen.extend(p["name"] for b in o["bodies"] for p in b["objects"])
    duplicates = sorted({n for n in seen if seen.count(n) > 1})
    if duplicates:
        raise ValueError(f"scene object and body names must be unique in a viewer; duplicated: {duplicates}")


def to_scene_objects(
    items: Any,
    *,
    poses: Any = None,
    feature_angle: float = 30.0,
    mesh_edges: bool = False,
    scale: float = 1.0,
    prefix: str = "",
) -> list:
    """Convert a Viewer's items to scene objects. THE SEAM between elements (WP1) and conversion (WP2).

    Parameters
    ----------
    items : sequence
        What the Viewer was given (see the module docstring for what converts to what).
    poses : array_like, dict, Track or Computed, optional
        Rigid poses (rest to world, row-major): ``[N, 4, 4]`` (numpy, nested lists, COMPAS
        Transformations or Frames), a dict body name -> pose, a Track ``[S, N, 4, 4]`` or a
        Computed returning ``[N, 4, 4]``. When given, each top-level item is one body (or, if
        ``items`` is a single list or dict, each entry of it) and the result is a single
        ``bodies`` container named ``"bodies"`` (or the ``name`` of a :func:`styled` list).
        Bodies are named by dict keys, else ``body0``, ``body1``, ...
    feature_angle : float, optional
        Angle in degrees between face normals above which a mesh edge is a crease.
    mesh_edges : bool, optional
        Also emit all polygon edges as thin ``mesh_edges``.
    scale : float, optional
        Magnification of rigid displacements from the rest pose (needs ``poses``): every pose's
        screw (angle and slide) is multiplied by ``scale``; the document carries magnified poses.
    prefix : str, optional
        Prefix of generated object names (the Viewer passes ``"d<i>-"`` when converting the
        results of its i-th dynamic item, so they never clash with its static objects).

    Returns
    -------
    list
        Scene-object dicts, and Computed / Track entries for dynamic geometry.

    Examples
    --------
    >>> objs = to_scene_objects([([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], [[0, 1, 2, 3]])])
    >>> objs[0]["kind"], objs[0]["triangles"].shape, objs[0]["edges"].shape
    ('mesh', (2, 3), (4, 2))
    >>> [o["name"] for o in to_scene_objects([{"support": [[0, 0, 0], [1, 0, 0]]}, np.zeros((2, 2, 3))])]
    ['support', 'lines0']
    """
    if not (isinstance(scale, (int, float)) and scale > 0):
        raise ValueError(f"scale must be > 0; got {scale!r}")
    if _is_vertices_faces(items) or not isinstance(items, (list, tuple)):
        items = [items]
    items = list(items)
    options = {"feature_angle": float(feature_angle), "mesh_edges": bool(mesh_edges)}
    names = _Names(_taken_names(items), prefix)
    if poses is None:
        if scale != 1.0:
            raise ValueError("scale= magnifies rigid-body displacements; it needs poses=")
        out: list = []
        for item in items:
            out.extend(_convert(item, names, options))
    else:
        out = [_bodies(items, poses, names, options, float(scale), prefix)]
    _check_unique(out)
    return out
