"""The document schema and the checks a schema cannot express.

:func:`document_schema` assembles the JSON Schema (draft 2020-12) of document version 1 from the
specs next to each class. :func:`validate_document` checks a document against it and then checks
cross references: params, buffers, names on a slide, steps, anchors, buffer dtypes and shapes.
"""

from __future__ import annotations

import base64
import binascii
import functools
from typing import Any

from ._contract import CANVAS_SHAPE_KINDS
from ._contract import DEFS
from ._contract import DOCUMENT_VERSION
from ._contract import DTYPES
from ._contract import EFFECT_SIDES
from ._contract import EMPHASIS_EFFECTS
from ._contract import MODES
from ._contract import STEP_KEY_PATTERN
from ._contract import array
from ._contract import check
from ._contract import enum
from ._contract import fields_object
from ._contract import obj
from ._contract import ref
from ._contract import tagged_union
from ._contract import tuple_of
from .document import ELEMENT_TYPES
from .document import presence_problems
from .document import schedule_conflicts
from .document import slide_stops
from .document import stop_schedule
from .elements import ELEMENT_CLASSES
from .elements import ELEMENT_DEFS
from .elements import SERIES_NAMING
from .elements import SHAPE_PROPS
from .elements import equation_terms
from .elements import shape_problems
from .params import PARAM_KINDS
from .params import param_from_wire
from .scene.objects import scene_defs
from .theme import tokens_schema

__all__ = ["document_schema", "validate_document", "assert_valid", "element_def_name", "param_def_name"]

SCHEMA_ID = "urn:stagekit:document:1"
_ITEMSIZE = {"int8": 1, "uint8": 1, "int16": 2, "uint16": 2, "int32": 4, "uint32": 4, "float32": 4}


def element_def_name(cls: type) -> str:
    """Schema definition stem of an element class (``Text`` -> ``Text``; props are ``TextProps``)."""
    return cls.__name__


def param_def_name(kind: str) -> str:
    """Schema definition name of a param kind (``slider`` -> ``SliderParam``)."""
    return kind.capitalize() + "Param"


@functools.lru_cache(maxsize=1)
def _schema() -> dict:
    defs: dict[str, dict] = dict(DEFS)
    defs.update(scene_defs())
    defs.update(ELEMENT_DEFS)
    for kind, cls in PARAM_KINDS.items():
        defs[param_def_name(kind)] = {**cls.wire_schema(), "description": (cls.__doc__ or "").strip().splitlines()[0]}
    defs["Param"] = tagged_union("kind", {k: param_def_name(k) for k in PARAM_KINDS}, "A named parameter.")
    branches = {}
    for cls in ELEMENT_CLASSES:
        stem = element_def_name(cls)
        doc = (cls.__doc__ or "").strip().splitlines()[0]
        defs[f"{stem}Props"] = fields_object(list(cls.all_fields().values()), description=f"Props of {stem}.")
        children = array(ref("Node")) if cls.container else {"type": "array", "maxItems": 0}
        defs[f"{stem}Node"] = obj(
            {"type": {"const": cls.type}, "name": ref("Name"), "props": ref(f"{stem}Props"), "children": children},
            description=doc,
        )
        branches[cls.type] = f"{stem}Node"
    defs["Node"] = tagged_union("type", branches, "One element of a slide's tree.")
    defs["Buffer"] = {
        "type": "object",
        "properties": {
            "dtype": ref("Dtype"),
            "shape": array({"type": "integer", "minimum": 0}),
            "data": {"type": "string", "description": "Base64 of the raw little-endian C-order bytes."},
            "url": {"type": "string", "description": "URL of a file of the raw bytes, relative to the page."},
        },
        "required": ["dtype", "shape"],
        "additionalProperties": False,
        "oneOf": [{"required": ["data"]}, {"required": ["url"]}],
        "description": "A typed array: exactly one of data and url.",
    }
    defs["Theme"] = obj(
        {"base": enum("light", "dark"), "tokens": tokens_schema()}, description="Resolved theme tokens."
    )
    defs["Step"] = obj(
        {
            "set": {
                "type": "object",
                "propertyNames": {"pattern": STEP_KEY_PATTERN},
                "description": "Param name or 'element.prop' -> literal target value.",
            },
            "duration": {"type": "number", "minimum": 0, "description": "Seconds."},
            "ease": ref("Ease"),
            "trigger": {
                **ref("Trigger"),
                "description": "click (starts a stop; the default when missing), with (starts with the previous "
                "step) or after (starts when the previous step ends).",
            },
            "delay": {
                "type": "number",
                "minimum": 0,
                "description": "Seconds added to the start; 0 when missing.",
            },
            "effects": {**array(ref("Effect")), "description": "Effects on element wrappers; [] when missing."},
        },
        required=["set", "duration", "ease"],
        description="One step: values set together and effects, played over duration. Keys added in 0.2 (trigger, "
        "delay, effects) are written only when they differ from their default.",
    )
    defs["Slide"] = obj(
        {
            "name": ref("Name"),
            "title": {"type": "string", "description": "Title bar text; empty = no title bar."},
            "notes": {"type": "string", "description": "Speaker notes (Markdown)."},
            "transition": ref("Transition"),
            "params": {
                "type": "object",
                "propertyNames": ref("ParamName"),
                "description": "Param values set when the slide is entered, before its steps.",
            },
            "root": ref("Node"),
            "steps": array(ref("Step")),
            "advance": {
                "type": "number",
                "minimum": 0,
                "description": "Seconds after the last stop has finished at which the deck goes on by itself; "
                "missing = wait for a click.",
            },
            "time": {
                "type": "number",
                "exclusiveMinimum": 0,
                "description": "Planned seconds on the slide (presenter view); missing = no plan.",
            },
        },
        required=["name", "title", "notes", "transition", "params", "root", "steps"],
        description="One slide. Keys added in 0.2 (advance, time) are written only when set.",
    )
    top = obj(
        {
            "stagekit": {"const": DOCUMENT_VERSION, "description": "Document format version."},
            "title": {"type": "string"},
            "mode": enum(*MODES),
            "size": {
                **tuple_of({"type": "integer", "minimum": 1}, {"type": "integer", "minimum": 1}),
                "description": "Logical canvas [w, h] in px.",
            },
            "theme": ref("Theme"),
            "params": {"type": "object", "propertyNames": ref("ParamName"), "additionalProperties": ref("Param")},
            "buffers": {
                "type": "object",
                "propertyNames": {"pattern": DEFS["Ref"]["properties"]["$ref"]["pattern"]},
                "additionalProperties": ref("Buffer"),
            },
            "slides": array(ref("Slide"), minItems=1),
            "loop": {
                "type": "boolean",
                "description": "After the last slide, the first (and before the first, the last); false when "
                "missing (written only when true).",
            },
        },
        required=["stagekit", "title", "mode", "size", "theme", "params", "buffers", "slides"],
    )
    return {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$id": SCHEMA_ID,
        "title": "stagekit document",
        "description": f"A stagekit document, version {DOCUMENT_VERSION}. See docs/contract.md.",
        **top,
        "$defs": defs,
    }


def document_schema() -> dict:
    """The JSON Schema (draft 2020-12) of a stagekit document.

    Returns
    -------
    dict
        A fresh copy; ``schema/document.schema.json`` is this dict written by ``tools/gen_contract.py``.

    Examples
    --------
    >>> document_schema()["properties"]["stagekit"]["const"]
    1
    """
    import copy

    return copy.deepcopy(_schema())


# ----------------------------------------------------------------------------------------------
# cross-reference checks
# ----------------------------------------------------------------------------------------------

# scene object buffer fields: dtype and trailing shape (-1 = any); a $track adds a leading S axis
_SCENE_BUFFERS = {
    ("mesh", "positions"): ("float32", (-1, 3)),
    ("mesh", "triangles"): ("uint32", (-1, 3)),
    ("mesh", "triangle_faces"): ("uint32", (-1,)),
    ("mesh", "edges"): ("uint32", (-1, 2)),
    ("mesh", "mesh_edges"): ("uint32", (-1, 2)),
    ("lines", "positions"): ("float32", (-1, 3)),
    ("lines", "segments"): ("uint32", (-1, 2)),
    ("points", "positions"): ("float32", (-1, 3)),
    ("points", "colors"): ("uint8", (-1, 3)),
    ("arrows", "origins"): ("float32", (-1, 3)),
    ("arrows", "vectors"): ("float32", (-1, 3)),
    ("colors", "values"): ("uint8", (-1, 3)),
    ("scalars", "values"): ("float32", (-1,)),
}


class _Checker:
    def __init__(self, data: dict, store: Any) -> None:
        self.data = data
        self.store = store
        self.problems: list[str] = []
        self.params: dict[str, Any] = {}
        self.buffers: dict[str, dict] = data["buffers"]
        self.viewer_objects: dict[int, list[str] | None] = {}  # id(viewer props) -> object names

    def problem(self, text: str) -> None:
        self.problems.append(text)

    # -- buffers ----------------------------------------------------------------------------------

    def buffer_shape(self, key: str) -> tuple[str, tuple[int, ...]] | None:
        entry = self.buffers.get(key)
        if entry is None:
            return None
        return entry["dtype"], tuple(entry["shape"])

    def check_buffers(self) -> None:
        for key, entry in self.buffers.items():
            if entry["dtype"] not in DTYPES:
                continue  # reported by the schema
            count = 1
            for n in entry["shape"]:
                count *= n
            expected = count * _ITEMSIZE[entry["dtype"]]
            if self.store is not None:
                if key not in self.store:
                    self.problem(f"buffers.{key}: not in the buffer store")
                continue
            if "data" in entry:
                try:
                    size = len(base64.b64decode(entry["data"], validate=True))
                except (binascii.Error, ValueError):
                    self.problem(f"buffers.{key}: data is not valid base64")
                    continue
                if size != expected:
                    self.problem(
                        f"buffers.{key}: {size} bytes do not match dtype {entry['dtype']} and shape {entry['shape']}"
                    )

    # -- values -----------------------------------------------------------------------------------

    def param_known(self, name: str, path: str) -> bool:
        if name not in self.params:
            self.problem(f"{path}: unknown param {name!r}; params: {', '.join(self.params) or 'none'}")
            return False
        return True

    def samples(self, values: Any) -> int | None:
        if isinstance(values, list):
            return len(values)
        shape = self.buffer_shape(values["$ref"])
        return None if shape is None or not shape[1] else shape[1][0]

    def walk(self, value: Any, path: str) -> None:
        """Check every dynamic value inside ``value``."""
        if isinstance(value, list):
            for i, item in enumerate(value):
                self.walk(item, f"{path}[{i}]")
            return
        if not isinstance(value, dict):
            return
        if len(value) == 1 and "$ref" in value:
            if value["$ref"] not in self.buffers:
                self.problem(f"{path}: unknown buffer {value['$ref']!r}")
            return
        if len(value) == 1 and "$param" in value:
            self.param_known(value["$param"], path)
            return
        if len(value) == 1 and "$live" in value:
            for name in value["$live"]["params"]:
                self.param_known(name, f"{path}.$live")
            return
        if len(value) == 1 and "$track" in value:
            body = value["$track"]
            self.param_known(body["param"], f"{path}.$track")
            self.walk(body["values"], f"{path}.$track.values")
            self.walk(body["at"], f"{path}.$track.at")
            count = self.samples(body["values"])
            at = body["at"]
            at_count = len(at) if isinstance(at, list) else self.samples(at)
            if count is not None and at_count is not None and count != at_count:
                self.problem(f"{path}.$track: {at_count} 'at' values for {count} samples")
            if isinstance(at, list) and any(b <= a for a, b in zip(at, at[1:])):
                self.problem(f"{path}.$track: 'at' must be strictly increasing")
            if body["interp"] == "screw":
                shape = self.buffer_shape(body["values"]["$ref"]) if isinstance(body["values"], dict) else None
                if shape is None or shape[0] != "float32" or shape[1][-2:] != (4, 4) or len(shape[1]) not in (3, 4):
                    self.problem(f"{path}.$track: interp 'screw' needs a float32 buffer [S, 4, 4] or [S, N, 4, 4]")
            return
        for key, item in value.items():
            self.walk(item, f"{path}.{key}")

    def check_buffer_field(
        self, value: Any, dtype: str, trailing: tuple[int, ...], path: str
    ) -> tuple[int, ...] | None:
        """Check dtype and shape of a scene buffer field; return the static shape when known."""
        if value is None or not isinstance(value, dict):
            return None
        if "$ref" in value:
            shape = self.buffer_shape(value["$ref"])
            lead = 0
        elif "$track" in value and isinstance(value["$track"]["values"], dict):
            shape = self.buffer_shape(value["$track"]["values"]["$ref"])
            lead = 1
        else:
            return None
        if shape is None:
            return None
        got_dtype, got_shape = shape
        body = got_shape[lead:]
        ok = got_dtype == dtype and len(body) == len(trailing) and all(t in (-1, n) for t, n in zip(trailing, body))
        if not ok:
            want = "[" + ", ".join("*" if t == -1 else str(t) for t in trailing) + "]"
            self.problem(
                f"{path}: needs {dtype} {want}{' with a leading sample axis' if lead else ''}; "
                f"got {got_dtype} {list(got_shape)}"
            )
            return None
        return body

    # -- scene ------------------------------------------------------------------------------------

    def scene_object(self, item: dict, path: str, names: list[str]) -> None:
        kind = item["kind"]
        names.append(item["name"])
        for (k, field), (dtype, trailing) in _SCENE_BUFFERS.items():
            if k == kind:
                self.check_buffer_field(item.get(field), dtype, trailing, f"{path}.{field}")
        if kind == "mesh":
            for sub in ("colors", "scalars"):
                if item[sub] is not None:
                    dtype, trailing = _SCENE_BUFFERS[(sub, "values")]
                    self.check_buffer_field(item[sub]["values"], dtype, trailing, f"{path}.{sub}.values")
                    if item[sub]["on"] == "face" and item["triangle_faces"] is None:
                        self.problem(f"{path}: per-face {sub} need triangle_faces")
        if kind == "bodies":
            count = len(item["bodies"])
            for i, body in enumerate(item["bodies"]):
                names.append(body["name"])
                for j, part in enumerate(body["objects"]):
                    self.scene_object(part, f"{path}.bodies[{i}].objects[{j}]", names)
            if item["poses"] is not None:
                self.check_buffer_field(item["poses"], "float32", (count, 4, 4), f"{path}.poses")

    def viewer(self, props: dict, path: str) -> None:
        names: list[str] = []
        dynamic = False
        for i, item in enumerate(props["objects"]):
            if "kind" in item:
                self.scene_object(item, f"{path}.objects[{i}]", names)
            else:
                dynamic = True
        duplicates = sorted({n for n in names if names.count(n) > 1})
        if duplicates:
            self.problem(f"{path}.objects: duplicate scene object names {duplicates}")
        self.viewer_objects[id(props)] = None if dynamic else names
        self.check_styles(props["styles"], props, f"{path}.styles")

    def check_styles(self, styles: dict, props: dict, path: str) -> None:
        """Style keys must name objects or bodies of the viewer (unknowable when it has dynamic items)."""
        names = self.viewer_objects.get(id(props))
        if names is None:
            return
        for key in styles:
            if key not in names:
                self.problem(f"{path}: unknown object {key!r}; objects: {', '.join(names) or 'none'}")

    # -- slides -----------------------------------------------------------------------------------

    def element(self, node: dict, path: str, slide_names: dict[str, dict]) -> None:
        props = node["props"]
        kind = node["type"]
        self.walk(props, f"{path}.props")
        if (
            kind in ("row", "column")
            and props["weights"] is not None
            and len(props["weights"]) != len(node["children"])
        ):
            self.problem(f"{path}: weights has {len(props['weights'])} entries for {len(node['children'])} children")
        if kind == "grid" and props["weights"] is not None and len(props["weights"]) != props["columns"]:
            self.problem(f"{path}: weights has {len(props['weights'])} entries for {props['columns']} columns")
        if kind in ("controls", "custom"):
            for name in props["params"]:
                self.param_known(name, f"{path}.props.params")
        if kind == "plot":
            static = [s["name"] for s in props["series"] if "kind" in s]
            if len(set(static)) != len(static):
                self.problem(f"{path}.props.series: duplicate series names {static}")
            cursor = props["cursor"]
            if cursor is not None:
                self.param_known(cursor["param"], f"{path}.props.cursor")
                if cursor["x"] is not None and cursor["x"]["$track"]["param"] != cursor["param"]:
                    self.problem(f"{path}.props.cursor.x: the track must be over the cursor param {cursor['param']!r}")
                dynamic = any("kind" not in s for s in props["series"])
                if cursor["series"] is not None and not dynamic and cursor["series"] not in static:
                    self.problem(
                        f"{path}.props.cursor.series: unknown series {cursor['series']!r}; series: "
                        f"{', '.join(static) or 'none'}; {SERIES_NAMING}"
                    )
        if kind == "equation":
            terms = equation_terms(props["latex"])
            focus = props["focus"]
            if focus is not None and focus not in terms:
                self.problem(f"{path}.props.focus: unknown term {focus!r}; terms: {', '.join(terms) or 'none'}")
            for term in props["colors"]:
                if term not in terms:
                    self.problem(f"{path}.props.colors: unknown term {term!r}; terms: {', '.join(terms) or 'none'}")
        if kind == "video" and props["cues"] and props["cue"] >= len(props["cues"]):
            self.problem(f"{path}.props.cue: {props['cue']} is not an index into {len(props['cues'])} cues")
        if kind == "viewer":
            self.viewer(props, f"{path}.props")
        if kind == "connector":
            for end in ("source", "target"):
                element = props[end]["element"]
                if element not in slide_names:
                    self.problem(f"{path}.props.{end}: no element {element!r} on this slide")
        if kind == "shape":
            for text in shape_problems(props, f"{path} (shape {node['name']!r})"):
                self.problem(text)
            for end in ("target", "around"):
                anchor = props.get(end)
                if isinstance(anchor, dict) and "element" in anchor:
                    if anchor["element"] not in slide_names:
                        self.problem(f"{path}.props.{end}: no element {anchor['element']!r} on this slide")
                    elif anchor["element"] == node["name"]:
                        self.problem(f"{path}.props.{end}: a shape cannot point at itself")
        for i, child in enumerate(node["children"]):
            self.element(child, f"{path}.children[{i}]", slide_names)

    def check_param_value(self, name: str, value: Any, path: str) -> None:
        if not self.param_known(name, path):
            return
        try:
            self.params[name].check_value(value)
        except (TypeError, ValueError) as error:
            self.problem(f"{path}: {error}")

    def slide(self, index: int, slide: dict) -> None:
        path = f"slides[{index}]"
        nodes: dict[str, dict] = {}
        stack = [slide["root"]]
        while stack:
            node = stack.pop()
            if node["name"] in nodes:
                self.problem(f"{path}: duplicate element name {node['name']!r} on slide {slide['name']!r}")
            nodes[node["name"]] = node
            stack.extend(node["children"])
        self.element(slide["root"], f"{path}.root", nodes)
        self.check_placed_containers(slide, nodes, path)
        for name, value in slide["params"].items():
            self.check_param_value(name, value, f"{path}.params.{name}")
        defs = _schema()["$defs"]
        for k, step in enumerate(slide["steps"], start=1):
            if not step["set"] and not step.get("effects"):
                self.problem(f"{path}.steps[{k - 1}]: the step sets nothing and has no effect")
            for key, value in step["set"].items():
                where = f"{path}.steps[{k - 1}].set[{key!r}]"
                if "." not in key:
                    self.check_param_value(key, value, where)
                    continue
                element, prop = key.split(".", 1)
                node = nodes.get(element)
                if node is None:
                    self.problem(
                        f"{where}: no element {element!r} on slide {slide['name']!r}; elements: {', '.join(nodes)}"
                    )
                    continue
                cls = ELEMENT_TYPES[node["type"]]
                settable = cls.settable_fields()
                if node["type"] == "shape" and node["props"].get("kind") in SHAPE_PROPS:
                    shape_kind = node["props"]["kind"]
                    settable = {
                        k: f for k, f in settable.items() if k in SHAPE_PROPS[shape_kind] or k in ("visible", "opacity")
                    }
                if prop not in settable:
                    self.problem(
                        f"{where}: {node['type']} prop {prop!r} is not settable; settable props: {', '.join(settable)}"
                    )
                    continue
                current = node["props"][prop]
                if (
                    isinstance(current, dict)
                    and len(current) == 1
                    and next(iter(current)) in ("$ref", "$param", "$track", "$live")
                ):
                    self.problem(f"{where}: {element}.{prop} is bound to a dynamic value; steps set literal props only")
                    continue
                for error in check(settable[prop].schema, value, where, defs):
                    self.problem(error)
                if node["type"] == "viewer" and prop == "styles" and isinstance(value, dict):
                    self.check_styles(value, node["props"], where)
                if node["type"] == "equation" and prop == "focus" and value is not None:
                    terms = equation_terms(node["props"]["latex"])
                    if value not in terms:
                        self.problem(f"{where}: unknown term {value!r}; terms: {', '.join(terms)}")
                if node["type"] == "shape":
                    if prop == "at" and value is None and node["props"].get("kind") == "callout":
                        self.problem(f"{where}: a callout keeps a box: at must be [x, y, w, h], not null")
                    if prop == "points":
                        for text in shape_problems({"kind": node["props"].get("kind"), "points": value}, where):
                            self.problem(text)
            seen: set[str] = set()
            for i, effect in enumerate(step.get("effects", [])):
                self.check_effect(effect, nodes, f"{path}.steps[{k - 1}].effects[{i}]", slide["name"])
                if effect["element"] in seen:
                    self.problem(
                        f"{path}.steps[{k - 1}].effects[{i}]: a second effect of {effect['element']!r} in one step"
                    )
                seen.add(effect["element"])
        self.check_timing(slide, nodes, path)

    def check_placed_containers(self, slide: dict, nodes: dict[str, dict], path: str) -> None:
        """A canvas shape inside a container placed with ``at`` (in the node, or by a step) would be offset."""
        placed = {name for name, node in nodes.items() if node["props"].get("at") is not None}
        for step in slide["steps"]:
            for key, value in step["set"].items():
                if key.endswith(".at") and value is not None:
                    placed.add(key[:-3])
        for name in sorted(placed):
            node = nodes.get(name)
            stack = list(node["children"]) if node else []
            while stack:
                inner = stack.pop()
                if inner["type"] == "shape" and inner["props"].get("kind") in CANVAS_SHAPE_KINDS:
                    self.problem(
                        f"{path}: canvas shape {inner['name']!r} is inside {name!r}, which is placed with at: canvas "
                        "shapes are drawn in canvas coordinates wherever they are added and would be offset and "
                        "clipped by the container's box; add it to the slide itself"
                    )
                    break
                stack.extend(inner["children"])

    def check_effect(self, effect: dict, nodes: dict[str, dict], where: str, slide: str) -> None:
        node = nodes.get(effect["element"])
        if node is None:
            self.problem(f"{where}: no element {effect['element']!r} on slide {slide!r}; elements: {', '.join(nodes)}")
            return
        if node["type"] == "connector":
            self.problem(f"{where}: a connector takes no effects")
        emphasis = effect["kind"] == "emphasis"
        if emphasis != (effect["effect"] in EMPHASIS_EFFECTS):
            valid = "pulse, flash" if emphasis else "fade, fly, zoom, wipe"
            self.problem(f"{where}: {effect['kind']} effect {effect['effect']!r}; valid effects: {valid}")
        if (effect["side"] is None) == (effect["effect"] in EFFECT_SIDES):
            need = "needs a side" if effect["side"] is None else "takes no side"
            self.problem(f"{where}: effect {effect['effect']!r} {need} (only {', '.join(EFFECT_SIDES)} take one)")
        if effect["effect"] in ("fly", "zoom", "pulse") and node["children"]:
            stack = list(node["children"])
            while stack:
                inner = stack.pop()
                props = inner["props"]
                if props.get("at") is not None or (
                    inner["type"] == "shape" and props.get("kind") in CANVAS_SHAPE_KINDS
                ):
                    self.problem(
                        f"{where}: a {effect['effect']} of {effect['element']!r} would move {inner['name']!r}, which "
                        "is placed in canvas coordinates; give the effect to the children, or use fade or wipe"
                    )
                    break
                stack.extend(inner["children"])

    def check_timing(self, slide: dict, nodes: dict[str, dict], path: str) -> None:
        """Effects on each element in a consistent order; no two steps of a stop on one key at once."""
        steps = slide["steps"]
        sequences: dict[str, list[tuple[int, str]]] = {}
        for k, step in enumerate(steps, start=1):
            for effect in step.get("effects", []):
                sequences.setdefault(effect["element"], []).append((k, effect["kind"]))
        for name, sequence in sequences.items():
            for text in presence_problems(sequence, f"element {name!r}"):
                self.problem(f"{path}: {text}")
        for stop in slide_stops(slide):
            schedule = stop_schedule([steps[i] for i in stop])
            keys = [[*steps[i]["set"], *(f"{e['element']}.$effect" for e in steps[i].get("effects", []))] for i in stop]
            for a, b, key in schedule_conflicts(schedule, keys):
                what = f"the effects of {key.split('.')[0]!r}" if key.endswith(".$effect") else repr(key)
                self.problem(
                    f"{path}.steps[{stop[b]}]: steps {stop[a] + 1} and {stop[b] + 1} play {what} at overlapping "
                    f"times ({schedule[a][0]:g}-{schedule[a][1]:g} s and {schedule[b][0]:g}-{schedule[b][1]:g} s)"
                )

    def run(self) -> list[str]:
        for name, entry in self.data["params"].items():
            try:
                self.params[name] = param_from_wire(name, entry)
            except (TypeError, ValueError) as error:
                self.problem(str(error))
        self.check_buffers()
        names = [s["name"] for s in self.data["slides"]]
        duplicates = sorted({n for n in names if names.count(n) > 1})
        if duplicates:
            self.problem(f"slides: duplicate slide names {duplicates}")
        for index, slide in enumerate(self.data["slides"]):
            self.slide(index, slide)
        return self.problems


def validate_document(data: Any, buffers: Any = None) -> list[str]:
    """Check a document: the schema first, then cross references.

    Parameters
    ----------
    data : dict
        A document (as parsed from JSON).
    buffers : BufferStore, optional
        When given, buffer bytes are taken from it instead of decoding ``data`` entries.

    Returns
    -------
    list[str]
        Problems, each with the path of the offending value; empty when the document is valid.

    Examples
    --------
    >>> validate_document({"stagekit": 1})[0]
    "document: missing key 'title'"
    """
    schema = _schema()
    problems = check(schema, data, "document", schema["$defs"])
    if problems:
        return problems
    return _Checker(data, buffers).run()


def assert_valid(data: Any) -> None:
    """Raise ``ValueError`` listing every problem of a document."""
    problems = validate_document(data)
    if problems:
        raise ValueError("invalid document:\n  " + "\n  ".join(problems))
