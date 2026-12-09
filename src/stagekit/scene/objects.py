"""Scene objects: the exact wire shapes a Viewer draws.

Every scene object is a dict with a ``kind`` and a ``name``. The factory functions here build them
with numpy arrays of the contract dtype in the buffer fields; the document encoder stores those
arrays as buffers and writes ``{"$ref": id}``. A buffer field may instead hold a
:class:`~stagekit.Track` (a ``$track`` whose values carry a leading sample axis) or a
:class:`~stagekit.Computed` (a ``$live`` value).

The field specs (``SCENE_FIELDS``) generate the schema, the TypeScript types and the tables of
``docs/contract.md``. Contract owner: WP1. Converters that produce these objects: WP2.
"""

from __future__ import annotations

from typing import Any

import numpy as np

from .._contract import NAME_PATTERN
from .._contract import Field
from .._contract import array
from .._contract import check
from .._contract import color_hex
from .._contract import enum
from .._contract import fields_object
from .._contract import nullable
from .._contract import obj
from .._contract import ref
from .._contract import tagged_union

__all__ = [
    "SCENE_KINDS",
    "SCENE_FIELDS",
    "SCENE_DEFS",
    "scene_defs",
    "mesh_object",
    "lines_object",
    "points_object",
    "arrows_object",
    "label_object",
    "bodies_object",
    "is_scene_object",
]

BUFFER = ref("Dynamic")  # a buffer field: {"$ref"} (or $track / $live of buffers)
_COLOR = nullable(ref("Color"))

COMMON_FIELDS = (
    Field("name", ref("Name"), doc="Unique within the Viewer; anchor and morph pairing key."),
    Field("visible", {"type": "boolean"}, True, doc="Drawn or not."),
    Field("opacity", {"type": "number", "minimum": 0, "maximum": 1}, 1.0, doc="0..1."),
    Field("color", _COLOR, None, doc="Main colour; null = theme (viewer-face for meshes, fg otherwise)."),
)

SCENE_DEFS: dict[str, dict] = {
    "ColorField": obj(
        {
            "on": enum("vertex", "face"),
            "values": {**BUFFER, "description": "uint8 [V or F, 3], sRGB 0..255."},
        },
        description="Per-vertex or per-face colours of a mesh.",
    ),
    "Scalars": obj(
        {
            "on": enum("vertex", "face"),
            "values": {**BUFFER, "description": "float32 [V or F] (a track: [S, V or F])."},
            "colormap": ref("ColormapName"),
            "range": {**ref("Vec2"), "description": "Values mapped to the ends of the colormap."},
        },
        description="A scalar field drawn through a colormap.",
    ),
    "Body": obj(
        {
            "name": ref("Name"),
            "objects": {**array(ref("BodyPart")), "description": "Geometry in rest coordinates (no bodies)."},
        },
        description="One rigid body: its geometry in rest coordinates.",
    ),
}

SCENE_FIELDS: dict[str, tuple[Field, ...]] = {
    "mesh": (
        Field("positions", BUFFER, doc="float32 [V, 3] vertex positions; a track [S, V, 3] deforms."),
        Field("triangles", BUFFER, doc="uint32 [T, 3] triangle vertex indices (n-gons triangulated in Python)."),
        Field(
            "triangle_faces",
            nullable(BUFFER),
            None,
            doc="uint32 [T] polygon index of each triangle (needed for per-face data).",
        ),
        Field("edges", nullable(BUFFER), None, doc="uint32 [E, 2] visible edges (boundary + crease), never diagonals."),
        Field("mesh_edges", nullable(BUFFER), None, doc="uint32 [M, 2] all polygon edges, drawn thin."),
        Field("edge_color", _COLOR, None, doc="null = theme viewer-edge."),
        Field("colors", nullable(ref("ColorField")), None, doc="Per-vertex or per-face colours."),
        Field("scalars", nullable(ref("Scalars")), None, doc="Per-vertex or per-face scalar field with a colormap."),
    ),
    "lines": (
        Field("positions", BUFFER, doc="float32 [P, 3] points."),
        Field("segments", BUFFER, doc="uint32 [E, 2] index pairs into positions (polylines as consecutive pairs)."),
        Field("width", {"type": "number", "exclusiveMinimum": 0}, 1.5, doc="Logical px (scales with the slide)."),
        Field("dashed", {"type": "boolean"}, False, doc="Dashed lines."),
    ),
    "points": (
        Field("positions", BUFFER, doc="float32 [P, 3]."),
        Field("size", {"type": "number", "exclusiveMinimum": 0}, 6.0, doc="Diameter in logical px."),
        Field("colors", nullable(BUFFER), None, doc="uint8 [P, 3] per-point colours."),
    ),
    "arrows": (
        Field("origins", BUFFER, doc="float32 [A, 3] tails."),
        Field("vectors", BUFFER, doc="float32 [A, 3] tail-to-tip vectors (before scale)."),
        Field("scale", {"type": "number"}, 1.0, doc="Vectors are drawn multiplied by this."),
        Field("width", {"type": "number", "exclusiveMinimum": 0}, 2.0, doc="Shaft width in logical px."),
        Field("head_size", {"type": "number", "minimum": 0}, 12.0, doc="Head length in logical px."),
    ),
    "label": (
        Field("position", {"anyOf": [ref("Vec3"), ref("Dynamic")]}, doc="3D anchor (world coordinates)."),
        Field("text", {"type": "string"}, doc="Plain text (rendered as HTML text, not Markdown)."),
        Field(
            "size",
            nullable({"type": "number", "exclusiveMinimum": 0}),
            None,
            doc="Logical px; null = 0.6 x theme font-size.",
        ),
        Field(
            "align",
            enum("center", "left", "right", "above", "below"),
            "center",
            doc="Placement relative to the projected anchor.",
        ),
        Field("offset", ref("Vec2"), (0.0, 0.0), doc="Offset [dx, dy] in logical px, y down."),
    ),
    "bodies": (
        Field("bodies", array(ref("Body")), doc="N rigid bodies, each drawn with its pose."),
        Field(
            "poses",
            nullable(BUFFER),
            None,
            doc="float32 [N, 4, 4] row-major rest-to-world matrices, or a track [S, N, 4, 4]; null = identity.",
        ),
    ),
}

SCENE_KINDS = tuple(SCENE_FIELDS)

# definition name of each scene object kind
SCENE_DEF_NAMES = {kind: kind.capitalize() + "Object" for kind in SCENE_KINDS}


def scene_schema(kind: str) -> dict:
    """JSON Schema of one scene object kind."""
    return fields_object(COMMON_FIELDS + SCENE_FIELDS[kind], extra={"kind": {"const": kind}})


def scene_defs() -> dict[str, dict]:
    """Schema definitions of every scene object kind, ``SceneObject``, ``BodyPart`` and helpers."""
    defs = dict(SCENE_DEFS)
    for kind in SCENE_KINDS:
        defs[SCENE_DEF_NAMES[kind]] = scene_schema(kind)
    defs["SceneObject"] = tagged_union("kind", SCENE_DEF_NAMES, "Anything a Viewer draws.")
    parts = {k: v for k, v in SCENE_DEF_NAMES.items() if k != "bodies"}
    defs["BodyPart"] = tagged_union("kind", parts, "A scene object inside a rigid body (not a container).")
    return defs


def is_scene_object(value: Any) -> bool:
    """True for a dict with a known scene ``kind``."""
    return isinstance(value, dict) and value.get("kind") in SCENE_FIELDS


# ----------------------------------------------------------------------------------------------
# factories
# ----------------------------------------------------------------------------------------------


def _is_dynamic(value: Any) -> bool:
    from ..params import Computed
    from ..params import Track

    return isinstance(value, (Track, Computed))


def _buffer(value: Any, dtype: Any, shape: tuple, what: str, optional: bool = False) -> Any:
    """Check and convert a buffer field. ``shape`` uses -1 for any size."""
    if value is None:
        if optional:
            return None
        raise ValueError(f"{what} is required")
    if _is_dynamic(value):
        return value
    a = np.asarray(value)
    if a.size == 0:
        a = a.reshape([0 if n == -1 else n for n in shape])
    if a.ndim != len(shape) or any(n != -1 and n != m for n, m in zip(shape, a.shape)):
        want = "[" + ", ".join("*" if n == -1 else str(n) for n in shape) + "]"
        raise ValueError(f"{what} must have shape {want}; got {list(a.shape)}")
    if np.dtype(dtype).kind == "u" and a.size and a.min() < 0:
        raise ValueError(f"{what} must not hold negative indices")
    return np.ascontiguousarray(a, dtype=dtype)


def item_count(value: Any) -> int | None:
    """Number of items of an array field (its first axis), or of each sample of a track over arrays.

    None when it is unknown before view time (a computed value, a track of a list, nothing).

    Examples
    --------
    >>> item_count(np.zeros((4, 3))), item_count(None)
    (4, None)
    """
    from ..params import Track

    if isinstance(value, Track):
        values = value.values
        return int(values.shape[1]) if isinstance(values, np.ndarray) and values.ndim >= 2 else None
    if isinstance(value, np.ndarray):
        return int(value.shape[0]) if value.ndim >= 1 else None
    return None


def check_counts(what: str, **fields: Any) -> None:
    """Raise when array fields that pair item by item have different lengths.

    Examples
    --------
    >>> check_counts("arrows", origins=np.zeros((3, 3)), vectors=np.zeros((2, 3)))
    Traceback (most recent call last):
    ...
    ValueError: arrows: origins and vectors must have the same length; got origins 3, vectors 2
    """
    counts = {key: item_count(value) for key, value in fields.items()}
    known = {key: n for key, n in counts.items() if n is not None}
    if len(set(known.values())) > 1:
        got = ", ".join(f"{key} {n}" for key, n in known.items())
        raise ValueError(f"{what}: {' and '.join(fields)} must have the same length; got {got}")


def _common(kind: str, name: str, visible: bool, opacity: float, color: Any) -> dict:
    data = {"kind": kind, "name": name, "visible": bool(visible), "opacity": float(opacity), "color": color_hex(color)}
    for f in COMMON_FIELDS:
        errors = check(f.wire_schema(), data[f.name], f"{kind} {f.name}")
        if errors:
            raise ValueError(errors[0])
    return data


def _check_name(name: Any) -> str:
    import re

    if not isinstance(name, str) or not re.match(NAME_PATTERN, name):
        raise ValueError(f"scene object name must match {NAME_PATTERN}; got {name!r}")
    return name


def mesh_object(
    name: str,
    positions: Any,
    triangles: Any,
    *,
    triangle_faces: Any = None,
    edges: Any = None,
    mesh_edges: Any = None,
    color: Any = None,
    edge_color: Any = None,
    colors: dict | None = None,
    scalars: dict | None = None,
    visible: bool = True,
    opacity: float = 1.0,
) -> dict:
    """A triangle mesh with feature edges.

    Parameters
    ----------
    name : str
        Object name, unique within the viewer.
    positions : array_like
        ``[V, 3]`` vertex positions (stored as float32), or a Track ``[S, V, 3]``.
    triangles : array_like
        ``[T, 3]`` vertex indices (uint32).
    triangle_faces : array_like, optional
        ``[T]`` polygon index of each triangle.
    edges, mesh_edges : array_like, optional
        ``[E, 2]`` vertex index pairs: visible feature edges, and all polygon edges.
    color, edge_color : colour, optional
        Face and edge colour.
    colors : dict, optional
        ``{"on": "vertex" | "face", "values": uint8 [K, 3]}``.
    scalars : dict, optional
        ``{"on", "values": float32 [K], "colormap": "sequential" | "diverging", "range": [lo, hi]}``.
    visible : bool, optional
    opacity : float, optional

    Returns
    -------
    dict

    Examples
    --------
    >>> m = mesh_object("tri", [[0, 0, 0], [1, 0, 0], [0, 1, 0]], [[0, 1, 2]])
    >>> m["positions"].dtype, m["triangles"].dtype
    (dtype('float32'), dtype('uint32'))
    """
    data = _common("mesh", _check_name(name), visible, opacity, color)
    data["positions"] = _buffer(positions, np.float32, (-1, 3), "mesh positions")
    data["triangles"] = _buffer(triangles, np.uint32, (-1, 3), "mesh triangles")
    data["triangle_faces"] = _buffer(triangle_faces, np.uint32, (-1,), "mesh triangle_faces", optional=True)
    data["edges"] = _buffer(edges, np.uint32, (-1, 2), "mesh edges", optional=True)
    data["mesh_edges"] = _buffer(mesh_edges, np.uint32, (-1, 2), "mesh mesh_edges", optional=True)
    data["edge_color"] = color_hex(edge_color)
    if colors is not None:
        colors = {"on": colors["on"], "values": _buffer(colors["values"], np.uint8, (-1, 3), "mesh colors values")}
        if colors["on"] not in ("vertex", "face"):
            raise ValueError(f"colors on must be 'vertex' or 'face'; got {colors['on']!r}")
    data["colors"] = colors
    if scalars is not None:
        values = scalars["values"]
        values = (
            values if _is_dynamic(values) else np.ascontiguousarray(np.asarray(values, dtype=np.float32).reshape(-1))
        )
        rng = scalars.get("range")
        if rng is None:
            finite = np.asarray(values if not _is_dynamic(values) else [0.0, 1.0], dtype=float)
            rng = [float(finite.min()), float(finite.max())] if finite.size else [0.0, 1.0]
        scalars = {
            "on": scalars.get("on", "vertex"),
            "values": values,
            "colormap": scalars.get("colormap", "sequential"),
            "range": [float(rng[0]), float(rng[1])],
        }
        errors = check(SCENE_DEFS["Scalars"]["properties"]["colormap"], scalars["colormap"], "scalars colormap")
        if errors or scalars["on"] not in ("vertex", "face"):
            raise ValueError(errors[0] if errors else f"scalars on must be 'vertex' or 'face'; got {scalars['on']!r}")
    data["scalars"] = scalars
    on_faces = (colors is not None and colors["on"] == "face") or (scalars is not None and scalars["on"] == "face")
    if on_faces and data["triangle_faces"] is None:
        raise ValueError("mesh: per-face colors or scalars need triangle_faces (the polygon index of each triangle)")
    if not _is_dynamic(data["positions"]) and not _is_dynamic(data["triangles"]):
        count = len(data["positions"])
        if data["triangles"].size and int(data["triangles"].max()) >= count:
            raise ValueError(f"mesh triangles index a vertex >= {count}")
    return data


def lines_object(
    name: str,
    positions: Any,
    segments: Any,
    *,
    color: Any = None,
    width: float = 1.5,
    dashed: bool = False,
    visible: bool = True,
    opacity: float = 1.0,
) -> dict:
    """Line segments (polylines are consecutive segments).

    Examples
    --------
    >>> lines_object("axis", [[0, 0, 0], [1, 0, 0]], [[0, 1]])["segments"].shape
    (1, 2)
    """
    data = _common("lines", _check_name(name), visible, opacity, color)
    data["positions"] = _buffer(positions, np.float32, (-1, 3), "lines positions")
    data["segments"] = _buffer(segments, np.uint32, (-1, 2), "lines segments")
    data["width"] = float(width)
    data["dashed"] = bool(dashed)
    return data


def points_object(
    name: str,
    positions: Any,
    *,
    color: Any = None,
    size: float = 6.0,
    colors: Any = None,
    visible: bool = True,
    opacity: float = 1.0,
) -> dict:
    """Points drawn as screen-size dots."""
    data = _common("points", _check_name(name), visible, opacity, color)
    data["positions"] = _buffer(positions, np.float32, (-1, 3), "points positions")
    data["size"] = float(size)
    data["colors"] = _buffer(colors, np.uint8, (-1, 3), "points colors", optional=True)
    return data


def arrows_object(
    name: str,
    origins: Any,
    vectors: Any,
    *,
    color: Any = None,
    scale: float = 1.0,
    width: float = 2.0,
    head_size: float = 12.0,
    visible: bool = True,
    opacity: float = 1.0,
) -> dict:
    """Arrows for forces and displacements."""
    data = _common("arrows", _check_name(name), visible, opacity, color)
    data["origins"] = _buffer(origins, np.float32, (-1, 3), "arrows origins")
    data["vectors"] = _buffer(vectors, np.float32, (-1, 3), "arrows vectors")
    check_counts(f"arrows {name!r}", origins=data["origins"], vectors=data["vectors"])
    data["scale"] = float(scale)
    data["width"] = float(width)
    data["head_size"] = float(head_size)
    return data


def label_object(
    name: str,
    position: Any,
    text: str,
    *,
    color: Any = None,
    size: float | None = None,
    align: str = "center",
    offset: tuple[float, float] = (0.0, 0.0),
    visible: bool = True,
    opacity: float = 1.0,
) -> dict:
    """A text label at a 3D anchor (HTML overlaid on the canvas)."""
    data = _common("label", _check_name(name), visible, opacity, color)
    if not _is_dynamic(position):
        position = [float(c) for c in np.asarray(position, dtype=float).reshape(3)]
    data["position"] = position
    data["text"] = str(text)
    data["size"] = None if size is None else float(size)
    data["align"] = align
    data["offset"] = [float(offset[0]), float(offset[1])]
    for f in SCENE_FIELDS["label"][2:4]:
        errors = check(f.wire_schema(), data[f.name], f"label {f.name}")
        if errors:
            raise ValueError(errors[0])
    return data


def bodies_object(
    name: str,
    bodies: list,
    poses: Any = None,
    *,
    color: Any = None,
    visible: bool = True,
    opacity: float = 1.0,
) -> dict:
    """A rigid-body container: N bodies sent once, then moved by poses.

    Parameters
    ----------
    name : str
        Container name.
    bodies : list
        ``N`` items, each ``{"name": str, "objects": [scene objects]}`` or a list of scene objects
        (named ``"body<i>"``). Body geometry is in rest coordinates.
    poses : array_like or Track, optional
        ``[N, 4, 4]`` row-major matrices mapping rest to world coordinates, or a Track with values
        ``[S, N, 4, 4]``. ``None`` = identity.

    Returns
    -------
    dict
    """
    data = _common("bodies", _check_name(name), visible, opacity, color)
    items = []
    for i, body in enumerate(bodies):
        if isinstance(body, dict) and "objects" in body:
            body_name, objects = _check_name(body["name"]), list(body["objects"])
        else:
            body_name, objects = f"body{i}", list(body)
        for o in objects:
            if not is_scene_object(o) or o["kind"] == "bodies":
                raise ValueError(f"body {body_name!r}: objects must be scene objects other than 'bodies'")
        items.append({"name": body_name, "objects": objects})
    names = [b["name"] for b in items]
    if len(set(names)) != len(names):
        raise ValueError(f"body names must be unique; got {names}")
    data["bodies"] = items
    count = len(items)
    if poses is not None and not _is_dynamic(poses):
        poses = _buffer(poses, np.float32, (count, 4, 4), "bodies poses")
    elif poses is not None:
        from ..params import Track

        if isinstance(poses, Track):
            shape = np.shape(poses.values)
            if shape[1:] != (count, 4, 4):
                raise ValueError(f"bodies pose track must have values of shape [S, {count}, 4, 4]; got {list(shape)}")
    data["poses"] = poses
    return data
