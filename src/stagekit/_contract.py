"""The wire contract in code: constants, shared schema definitions and a small validator.

Everything the document format allows is written down once, in Python:

- shared definitions and constants here;
- element props next to each element class (``stagekit.elements``);
- param fields next to each param class (``stagekit.params``);
- scene object fields in ``stagekit.scene.objects``;
- theme tokens in ``stagekit.theme``.

``stagekit.validate.document_schema()`` assembles them into the JSON Schema, and
``tools/gen_contract.py`` writes ``schema/document.schema.json``, ``frontend/src/contract/types.ts``,
``frontend/src/contract/spec.ts`` and the generated tables of ``docs/contract.md`` from it. To change
the contract: edit the specs, run ``.venv/bin/python tools/gen_contract.py``, run the tests.

The validator in this module implements the subset of JSON Schema (draft 2020-12) used by the
contract. It needs no third-party package, so construction-time checks work with numpy alone.
"""

from __future__ import annotations

import json
import math
import re
from collections.abc import Callable
from dataclasses import dataclass
from dataclasses import field as dc_field
from typing import Any

DOCUMENT_VERSION = 1

NAME_PATTERN = r"^[A-Za-z_][A-Za-z0-9_-]*$"
PARAM_PATTERN = r"^[A-Za-z_][A-Za-z0-9_]*$"
ID_PATTERN = r"^[A-Za-z0-9_-]+$"
COLOR_PATTERN = r"^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$"
STEP_KEY_PATTERN = r"^([A-Za-z_][A-Za-z0-9_]*|[A-Za-z_][A-Za-z0-9_-]*\.[a-z][a-z0-9_]*)$"
TERM_PATTERN = r"^[A-Za-z][A-Za-z0-9_]*$"

DTYPES = ("int8", "uint8", "int16", "uint16", "int32", "uint32", "float32")
EASES = ("linear", "in", "out", "inOut")
TRANSITIONS = ("none", "fade", "slide", "morph")
INTERPS = ("linear", "step", "screw")
TWEENS = ("number", "numbers", "color", "colors", "camera", "styles", "switch")
COLORMAP_NAMES = ("sequential", "diverging")
MODES = ("deck", "app")
CODE_LANGUAGES = ("python", "javascript", "typescript", "json", "bash", "cpp", "c", "yaml", "xml", "plaintext")
SERIES_KINDS = ("line", "scatter", "area", "band")
PROJECTIONS = ("orthographic", "perspective")

# shapes (docs/contract.md section 6, "shape")
BOX_SHAPE_KINDS = ("rect", "ellipse", "brace")
"""Shape kinds that fill their box: a layout slot, or ``at``."""
CANVAS_SHAPE_KINDS = ("line", "arrow", "polygon", "callout", "highlight")
"""Shape kinds that take no layout space: drawn over the whole canvas in canvas coordinates."""
SHAPE_KINDS = BOX_SHAPE_KINDS + CANVAS_SHAPE_KINDS
ARROW_HEADS = ("end", "start", "both", "none")
BRACE_DIRECTIONS = ("down", "up", "left", "right")
SHAPE_TEXT_INSET = 0.3
"""Text of a shape is laid out inset by this times its font size on every side."""

# timing and effects (docs/contract.md section 5)
TRIGGERS = ("click", "with", "after")
EFFECT_KINDS = ("enter", "exit", "emphasis")
ENTER_EFFECTS = ("fade", "fly", "zoom", "wipe")
"""Effects of ``enter`` and ``exit`` (an exit is its enter played backwards)."""
EMPHASIS_EFFECTS = ("pulse", "flash")
EFFECTS = ENTER_EFFECTS + EMPHASIS_EFFECTS
SIDES = ("left", "right", "top", "bottom")
EFFECT_SIDES = {"fly": "bottom", "wipe": "left"}
"""Effects that take a side, and the side Python uses when none is given."""
PULSE_SCALE = 1.1
"""Peak scale of the ``pulse`` emphasis."""

# Named views: (azimuth, elevation) in degrees. z is up. The camera sits at
# target + d * (cos(el) cos(az), cos(el) sin(az), sin(el)) and looks at target.
VIEWS: dict[str, tuple[float, float]] = {
    "iso": (-45.0, 35.264),
    "front": (-90.0, 0.0),
    "back": (90.0, 0.0),
    "left": (180.0, 0.0),
    "right": (0.0, 0.0),
    "top": (-90.0, 90.0),
}

DEFAULT_SIZE = (1600, 900)
DEFAULT_STEP_DURATION = 0.6
DEFAULT_EASE = "inOut"


class _Required:
    def __repr__(self) -> str:
        return "REQUIRED"


REQUIRED: Any = _Required()


@dataclass(frozen=True)
class Field:
    """One field of a wire object (an element prop, a param field, a scene object field).

    Parameters
    ----------
    name : str
        Key in the JSON object.
    schema : dict
        JSON Schema of the literal (non-dynamic) form.
    default : Any, optional
        Default value, or ``REQUIRED``.
    doc : str, optional
        One-line meaning, copied into the schema, the TypeScript types and the contract tables.
    dynamic : bool, optional
        Whether the value may also be a dynamic value (``$ref``, ``$param``, ``$track``, ``$live``).
    settable : bool, optional
        Whether a step may set it (element props only).
    tween : str, optional
        How a step tweens it: one of ``TWEENS``. Only meaningful when ``settable``.
    normalize : callable, optional
        Python-side conversion applied to literal values before validation (for example a colour
        tuple to hex).
    """

    name: str
    schema: dict
    default: Any = REQUIRED
    doc: str = ""
    dynamic: bool = False
    settable: bool = False
    tween: str = "switch"
    normalize: Callable[[Any], Any] | None = dc_field(default=None, compare=False, repr=False)

    def __post_init__(self) -> None:
        if self.tween not in TWEENS:
            raise ValueError(f"Field {self.name!r}: tween must be one of {TWEENS}; got {self.tween!r}")

    @property
    def required(self) -> bool:
        """True when the field has no default."""
        return self.default is REQUIRED

    def wire_schema(self) -> dict:
        """JSON Schema of the field as it appears in the document."""
        schema = dict(self.schema)
        if self.dynamic:
            schema = {"anyOf": [schema, ref("Dynamic")]}
        if self.doc:
            schema = {**schema, "description": self.doc}
        return schema

    def check(self, value: Any, path: str) -> list[str]:
        """Validate a literal value (dynamic values are not accepted here)."""
        return check(self.schema, value, path)


# ----------------------------------------------------------------------------------------------
# schema building blocks
# ----------------------------------------------------------------------------------------------


def ref(name: str) -> dict:
    """Reference to a shared definition."""
    return {"$ref": f"#/$defs/{name}"}


def nullable(schema: dict) -> dict:
    """``schema`` or null."""
    return {"anyOf": [schema, {"type": "null"}]}


def array(items: dict, **extra: Any) -> dict:
    """Array of ``items``."""
    return {"type": "array", "items": items, **extra}


def tuple_of(*items: dict) -> dict:
    """Fixed-length array."""
    return {"type": "array", "prefixItems": list(items), "items": False, "minItems": len(items), "maxItems": len(items)}


def enum(*values: Any) -> dict:
    """One of ``values``."""
    return {"enum": list(values)}


def obj(properties: dict, required: list[str] | None = None, description: str | None = None) -> dict:
    """Closed object: every listed property (all required unless ``required`` is given), nothing else."""
    schema: dict[str, Any] = {
        "type": "object",
        "properties": properties,
        "required": list(properties) if required is None else required,
        "additionalProperties": False,
    }
    if description:
        schema["description"] = description
    return schema


def fields_object(fields: tuple[Field, ...] | list[Field], extra: dict | None = None, description: str = "") -> dict:
    """Closed object built from a list of fields. Every field is required on the wire (defaults are filled in)."""
    properties = dict(extra or {})
    for f in fields:
        properties[f.name] = f.wire_schema()
    return obj(properties, description=description or None)


def tagged_union(tag: str, branches: dict[str, str], description: str = "") -> dict:
    """An object discriminated by the constant value of ``tag``.

    Written as an ``allOf`` of ``if``/``then`` pairs so that validators report the errors of the
    one matching branch.

    Parameters
    ----------
    tag : str
        Discriminator key (``"type"`` or ``"kind"``).
    branches : dict
        Tag value -> name of the definition of that branch.
    """
    schema: dict[str, Any] = {
        "type": "object",
        "required": [tag],
        "properties": {tag: enum(*branches)},
        "allOf": [
            {"if": {"properties": {tag: {"const": value}}, "required": [tag]}, "then": ref(target)}
            for value, target in branches.items()
        ],
    }
    if description:
        schema["description"] = description
    return schema


NUMBER = {"type": "number"}
INTEGER = {"type": "integer"}
STRING = {"type": "string"}
BOOLEAN = {"type": "boolean"}
NULL = {"type": "null"}
ANY: dict = {}

# Shared definitions. Element, param, scene and document definitions are added by stagekit.validate.
DEFS: dict[str, dict] = {
    "Color": {"type": "string", "pattern": COLOR_PATTERN, "description": "Hex colour: #rrggbb or #rrggbbaa."},
    "Vec2": tuple_of(NUMBER, NUMBER),
    "Vec3": tuple_of(NUMBER, NUMBER, NUMBER),
    "Box": {**tuple_of(NUMBER, NUMBER, NUMBER, NUMBER), "description": "[x, y, w, h] in logical canvas px, y down."},
    "Name": {"type": "string", "pattern": NAME_PATTERN, "description": "Element, slide, scene object or series name."},
    "ParamName": {"type": "string", "pattern": PARAM_PATTERN, "description": "Parameter name (an identifier)."},
    "Ref": obj(
        {"$ref": {"type": "string", "pattern": ID_PATTERN}},
        description="A typed array from the document's buffers (or from a live frame).",
    ),
    "ParamRef": obj({"$param": ref("ParamName")}, description="The current value of a parameter."),
    "TrackBody": obj(
        {
            "param": ref("ParamName"),
            "at": {
                "anyOf": [array(NUMBER, minItems=1), ref("Ref")],
                "description": "S strictly increasing parameter coordinates of the samples.",
            },
            "values": {
                "anyOf": [{"type": "array", "minItems": 1}, ref("Ref")],
                "description": "S samples: a JSON list, or a buffer whose leading axis is the sample axis.",
            },
            "interp": ref("Interp"),
        }
    ),
    "Track": obj({"$track": ref("TrackBody")}, description="Values sampled at a parameter's value."),
    "LiveBody": obj({"id": {"type": "string", "pattern": ID_PATTERN}, "params": array(ref("ParamName"))}),
    "Live": obj({"$live": ref("LiveBody")}, description="A value computed by Python in live mode."),
    "Dynamic": {
        "anyOf": [ref("Ref"), ref("ParamRef"), ref("Track"), ref("Live")],
        "description": "One of the four dynamic value forms.",
    },
    "Camera": obj(
        {
            "target": {**nullable(ref("Vec3")), "description": "Look-at point; null = centre of the scene's bounds."},
            "zoom": {
                "type": "number",
                "exclusiveMinimum": 0,
                "description": (
                    "Multiplier on the fit: 1 = the scene's bounding box, projected for this view, fits the "
                    "viewer with a small margin (labels included); 2 shows half as much."
                ),
            },
            "azimuth": {**NUMBER, "description": "Degrees in the xy-plane from +x towards +y."},
            "elevation": {
                "type": "number",
                "minimum": -90,
                "maximum": 90,
                "description": "Degrees above the xy-plane.",
            },
        },
        description="Orbit camera around a target; z is up.",
    ),
    "Anchor": obj(
        {
            "element": ref("Name"),
            "part": {
                **nullable(STRING),
                "description": "Code line number ('12'), Svg inner id, Equation term, Viewer object or body name.",
            },
            "point": {**nullable(ref("Vec3")), "description": "A 3D point of a Viewer (world coordinates)."},
            "side": enum("auto", "left", "right", "top", "bottom"),
        },
        description="A point on a slide that a Connector attaches to.",
    ),
    "Cursor": obj(
        {
            "param": ref("ParamName"),
            "x": {
                **nullable(ref("Track")),
                "description": "x of the marker as a track over param; null = the param value itself.",
            },
            "series": {**nullable(ref("Name")), "description": "Series whose point at the cursor gets a dot."},
        },
        description="A vertical plot marker bound to a parameter (two-way).",
    ),
    "Effect": obj(
        {
            "element": {**ref("Name"), "description": "The element (on the same slide)."},
            "kind": {**enum(*EFFECT_KINDS), "description": "enter, exit or emphasis."},
            "effect": {
                **enum(*EFFECTS),
                "description": "fade, fly, zoom, wipe (enter and exit); pulse, flash (emphasis).",
            },
            "side": {
                **nullable(enum(*SIDES)),
                "description": "fly: the side it comes from (enter) or goes to (exit); wipe: the side the "
                "visible part grows from (enter) or shrinks to (exit); null for the other effects.",
            },
        },
        description="An effect of one step on one element's wrapper (transform, opacity, clip-path).",
    ),
    "Trigger": enum(*TRIGGERS),
    "Ease": enum(*EASES),
    "Interp": enum(*INTERPS),
    "Transition": enum(*TRANSITIONS),
    "TweenKind": enum(*TWEENS),
    "ColormapName": enum(*COLORMAP_NAMES),
    "Dtype": enum(*DTYPES),
}

# Human descriptions used in error messages.
DESCRIBE = {
    "Color": "colour '#rrggbb'",
    "Vec2": "[number, number]",
    "Vec3": "[x, y, z]",
    "Box": "[x, y, w, h]",
    "Name": "name",
    "ParamName": "param name",
    "Dynamic": "dynamic value ($ref, $param, $track, $live)",
    "Ref": "{$ref}",
    "ParamRef": "{$param}",
    "Track": "{$track}",
    "Live": "{$live}",
}


def color_hex(value: Any) -> Any:
    """Normalise a colour to ``'#rrggbb'`` / ``'#rrggbbaa'``; other values pass through unchanged.

    Accepts a hex string (``#rgb`` is expanded), an ``(r, g, b[, a])`` tuple of floats in [0, 1]
    (or ints in [0, 255] when any component is above 1), or any object with a ``hex`` attribute
    (for example ``compas.colors.Color``).

    Examples
    --------
    >>> color_hex((1.0, 0.5, 0.0))
    '#ff8000'
    >>> color_hex("#abc")
    '#aabbcc'
    """
    if value is None:
        return value
    if isinstance(value, str):
        if re.match(r"^#[0-9a-fA-F]{3}$", value):
            return "#" + "".join(c * 2 for c in value[1:]).lower()
        return value.lower() if re.match(COLOR_PATTERN, value) else value
    if hasattr(value, "hex") and isinstance(value.hex, str):
        return color_hex(value.hex)
    if isinstance(value, (tuple, list)) and len(value) in (3, 4) and all(isinstance(c, (int, float)) for c in value):
        scale = 255.0 if any(c > 1 for c in value) else 1.0
        parts = [max(0, min(255, round(float(c) / scale * 255))) for c in value]
        return "#" + "".join(f"{c:02x}" for c in parts)
    return value


def vec3(value: Any) -> Any:
    """Normalise a point-like value (list, tuple, numpy array, COMPAS Point) to ``[x, y, z]`` floats.

    Values that are not point-like pass through unchanged (validation reports them).

    Examples
    --------
    >>> vec3((1, 2, 3))
    [1.0, 2.0, 3.0]
    """
    if value is None or isinstance(value, (str, dict, bool)):
        return value
    try:
        items = list(value)
    except TypeError:
        return value
    if len(items) != 3:
        return value
    try:
        return [float(c) for c in items]
    except (TypeError, ValueError):
        return value


# ----------------------------------------------------------------------------------------------
# validator (subset of JSON Schema 2020-12)
# ----------------------------------------------------------------------------------------------


def _show(value: Any) -> str:
    text = repr(value)
    return text if len(text) <= 60 else text[:57] + "..."


def _resolve(schema: Any, defs: dict) -> Any:
    while isinstance(schema, dict) and "$ref" in schema:
        schema = defs[schema["$ref"].rsplit("/", 1)[-1]]
    return schema


def _type_ok(t: str, value: Any) -> bool:
    if t == "null":
        return value is None
    if t == "boolean":
        return isinstance(value, bool)
    if t == "integer":
        if isinstance(value, bool):
            return False
        return isinstance(value, int) or (isinstance(value, float) and value.is_integer())
    if t == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
    if t == "string":
        return isinstance(value, str)
    if t == "array":
        return isinstance(value, list)
    if t == "object":
        return isinstance(value, dict)
    raise ValueError(f"unknown schema type {t!r}")


def describe(schema: Any, defs: dict | None = None) -> str:
    """Short human description of a schema (used in error messages and docs)."""
    defs = DEFS if defs is None else defs
    if schema is True or schema == {}:
        return "any JSON value"
    if "$ref" in schema:
        name = schema["$ref"].rsplit("/", 1)[-1]
        return DESCRIBE.get(name, name)
    if "anyOf" in schema or "oneOf" in schema:
        parts: list[str] = []
        for option in schema.get("anyOf", schema.get("oneOf")):
            text = describe(option, defs)
            if text not in parts:
                parts.append(text)
        return " or ".join(parts)
    if "const" in schema:
        return json.dumps(schema["const"])
    if "enum" in schema:
        return "one of " + ", ".join(json.dumps(v) for v in schema["enum"])
    t = schema.get("type")
    if t == "array":
        if "prefixItems" in schema:
            return "[" + ", ".join(describe(s, defs) for s in schema["prefixItems"]) + "]"
        items = schema.get("items")
        if items:
            inner = describe(items, defs)
            return f"({inner})[]" if " or " in inner else f"{inner}[]"
        return "array"
    if t == "object":
        if "properties" in schema:
            return "{" + ", ".join(schema["properties"]) + "}"
        if isinstance(schema.get("additionalProperties"), dict):
            return "{name: " + describe(schema["additionalProperties"], defs) + "}"
        return "object"
    if isinstance(t, list):
        return " or ".join(t)
    if t is None:
        return "value"
    return str(t)


def check(schema: Any, value: Any, path: str = "value", defs: dict | None = None) -> list[str]:
    """Validate a JSON value against a schema.

    Parameters
    ----------
    schema : dict
        JSON Schema using the contract's subset of keywords.
    value : Any
        Plain JSON value (dict, list, str, int, float, bool, None).
    path : str, optional
        Name of the value in error messages.
    defs : dict, optional
        Definitions for ``$ref``; defaults to every definition of the document schema.

    Returns
    -------
    list[str]
        Error messages; empty when the value is valid.

    Examples
    --------
    >>> check({"enum": ["left", "right"]}, "middle", "align")
    ['align: must be one of "left", "right"; got \\'middle\\'']
    """
    defs = all_defs() if defs is None else defs
    return _check(schema, value, path, defs)


def all_defs() -> dict:
    """Every definition of the document schema (shared, scene, element, param, document)."""
    from .validate import _schema

    return _schema()["$defs"]


def _best_branch(options: list, value: Any, results: list[list[str]], defs: dict) -> list[str] | None:
    """Pick the errors of the branch the value was most likely meant for, or None."""
    candidates = []
    for option, result in zip(options, results):
        target = _resolve(option, defs)
        if not isinstance(target, dict):
            continue
        t = target.get("type")
        if t is not None and not any(_type_ok(x, value) for x in (t if isinstance(t, list) else [t])):
            continue
        candidates.append((target, result))
    if len(candidates) == 1:
        return candidates[0][1]
    if isinstance(value, dict) and candidates:
        # a discriminator const that matches, else the only branch whose required keys are present
        for target, result in candidates:
            for key, prop in target.get("properties", {}).items():
                if isinstance(prop, dict) and "const" in prop and value.get(key) == prop["const"]:
                    return result
        keyed = [
            r for target, r in candidates if target.get("required") and all(k in value for k in target["required"])
        ]
        if len(keyed) == 1:
            return keyed[0]
    return None


def _check(schema: Any, value: Any, path: str, defs: dict) -> list[str]:
    if schema is True or schema == {}:
        return []
    if schema is False:
        return [f"{path}: no value allowed here; got {_show(value)}"]
    if "$ref" in schema:
        target = defs[schema["$ref"].rsplit("/", 1)[-1]]
        return _check(target, value, path, defs)
    errors: list[str] = []
    for key in ("anyOf", "oneOf"):
        if key in schema:
            results = [_check(option, value, path, defs) for option in schema[key]]
            if key == "oneOf" and sum(1 for r in results if not r) > 1:
                return [f"{path}: matches more than one of {describe(schema, defs)}"]
            if all(results):
                best = _best_branch(schema[key], value, results, defs)
                if best is not None:
                    return best
                return [f"{path}: expected {describe(schema, defs)}; got {_show(value)}"]
    t = schema.get("type")
    if t is not None:
        types = t if isinstance(t, list) else [t]
        if not any(_type_ok(x, value) for x in types):
            return [f"{path}: expected {describe(schema, defs)}; got {_show(value)}"]
    if "const" in schema and value != schema["const"]:
        return [f"{path}: must be {json.dumps(schema['const'])}; got {_show(value)}"]
    if "enum" in schema and value not in schema["enum"]:
        choices = ", ".join(json.dumps(v) for v in schema["enum"])
        return [f"{path}: must be one of {choices}; got {_show(value)}"]
    if isinstance(value, str):
        if "pattern" in schema and not re.search(schema["pattern"], value):
            return [f"{path}: {value!r} does not match {schema['pattern']}"]
        if "minLength" in schema and len(value) < schema["minLength"]:
            return [f"{path}: must have at least {schema['minLength']} characters"]
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if "minimum" in schema and value < schema["minimum"]:
            errors.append(f"{path}: must be >= {schema['minimum']}; got {value}")
        if "maximum" in schema and value > schema["maximum"]:
            errors.append(f"{path}: must be <= {schema['maximum']}; got {value}")
        if "exclusiveMinimum" in schema and value <= schema["exclusiveMinimum"]:
            errors.append(f"{path}: must be > {schema['exclusiveMinimum']}; got {value}")
    if isinstance(value, list):
        if "minItems" in schema and len(value) < schema["minItems"]:
            errors.append(f"{path}: needs at least {schema['minItems']} items; got {len(value)}")
        if "maxItems" in schema and len(value) > schema["maxItems"]:
            errors.append(f"{path}: allows at most {schema['maxItems']} items; got {len(value)}")
        prefix = schema.get("prefixItems", [])
        for i, item in enumerate(value):
            if i < len(prefix):
                errors += _check(prefix[i], item, f"{path}[{i}]", defs)
            elif "items" in schema:
                errors += _check(schema["items"], item, f"{path}[{i}]", defs)
    if isinstance(value, dict):
        props = schema.get("properties", {})
        for key in schema.get("required", []):
            if key not in value:
                errors.append(f"{path}: missing key {key!r}")
        names = schema.get("propertyNames")
        for key, item in value.items():
            if names is not None:
                errors += _check(names, key, f"{path} key {key!r}", defs)
            if key in props:
                errors += _check(props[key], item, f"{path}.{key}", defs)
            elif "additionalProperties" in schema:
                extra = schema["additionalProperties"]
                if extra is False:
                    valid = ", ".join(repr(k) for k in props)
                    errors.append(f"{path}: unknown key {key!r}; valid keys: {valid}")
                else:
                    errors += _check(extra, item, f"{path}.{key}", defs)
    for sub in schema.get("allOf", []):
        if isinstance(sub, dict) and "if" in sub:
            if not _check(sub["if"], value, path, defs):
                errors += _check(sub.get("then", {}), value, path, defs)
        else:
            errors += _check(sub, value, path, defs)
    return errors
