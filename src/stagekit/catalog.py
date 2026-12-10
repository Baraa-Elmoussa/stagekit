"""Machine-readable catalog (WP6): the public API and the document schema, generated, never hand-written.

:func:`api` describes every name of ``stagekit.__all__`` from its signature and numpydoc docstring;
types, defaults and allowed choices of element props and param fields come from the specs
(``fields``) in the code, the same specs that generate the contract. :func:`schema` is the JSON
Schema of the document. ``python -m stagekit api`` and ``python -m stagekit schema`` print them.
"""

from __future__ import annotations

import difflib
import inspect
import json
import re
from pathlib import Path
from typing import Any

__all__ = ["api", "api_entry", "api_lines", "api_text", "schema", "MODULE_NAMES"]

MODULE_NAMES: dict[str, tuple[str, ...]] = {
    "stagekit.scene": (
        "mesh_object",
        "lines_object",
        "points_object",
        "arrows_object",
        "label_object",
        "bodies_object",
    ),
    "stagekit.document": ("slide_stops", "last_stop", "stop_steps", "stop_schedule", "hidden_elements"),
}
"""Public names of submodules that the catalog lists after ``stagekit.__all__``, as ``module.name``:
the scene object factories a Viewer takes, and the stop helpers that count positions."""

_CONSTANTS = {
    "__version__": "Version of the stagekit package.",
    "DOCUMENT_VERSION": "Version of the document format this package writes and its runtime reads.",
    "VIEWS": "Named camera views: name -> (azimuth, elevation) in degrees, z up.",
}

_SECTION = re.compile(r"^([A-Z][A-Za-z ]+)\n-{3,}\s*$", re.MULTILINE)


def _sections(doc: str) -> dict[str, str]:
    """Split a numpydoc docstring into ``{"": summary part, "Parameters": ..., "Examples": ...}``."""
    doc = inspect.cleandoc(doc or "")
    out: dict[str, str] = {}
    matches = list(_SECTION.finditer(doc))
    out[""] = doc[: matches[0].start()].strip() if matches else doc.strip()
    for i, match in enumerate(matches):
        end = matches[i + 1].start() if i + 1 < len(matches) else len(doc)
        out[match.group(1).strip()] = doc[match.end() : end].strip("\n")
    return out


def _summary(doc: str | None) -> str:
    text = _sections(doc or "")[""]
    first = text.split("\n\n")[0]
    return " ".join(line.strip() for line in first.splitlines()).strip()


def _numpydoc_params(text: str) -> dict[str, dict]:
    """``name -> {"type", "description"}`` from a numpydoc Parameters section (``a, b : float`` gives both)."""
    out: dict[str, dict] = {}
    current: list[str] = []
    for line in text.splitlines():
        if line and not line.startswith(" "):
            head, _, kind = line.partition(" : ")
            current = [n.strip().lstrip("*") for n in head.split(",") if n.strip()]
            for name in current:
                out[name] = {"type": kind.strip() or None, "description": ""}
        elif line.strip() and current:
            for name in current:
                sep = " " if out[name]["description"] else ""
                out[name]["description"] += sep + line.strip()
    return out


_PLUMBING = {
    "after_from_wire",
    "check_literal",
    "check_patch_value",
    "check_prop",
    "complete_patch_value",
    "converter",
    "from_node",
    "props_from_wire",
    "to_node",
    "to_wire",
    "wire_props",
    "wire_schema",
    "scene_objects",
    "all_fields",
    "settable_fields",
    "own_settable_fields",
}
"""Wire plumbing methods left out of the catalog (they are for element authors, not users)."""


def _annotation(value: Any) -> str:
    if isinstance(value, str):
        return value
    forward = getattr(value, "__forward_arg__", None)  # NamedTuple fields under postponed annotations
    if isinstance(forward, str):
        return forward
    return getattr(value, "__name__", None) or str(value)


def _signature(obj: Any, annotations: bool = False) -> str:
    """``(a, b=1, *, c=None)``: a signature without ``self`` (and without annotations by default)."""
    try:
        signature = inspect.signature(obj)
    except (TypeError, ValueError):
        return "(...)"
    parts: list[str] = []
    star = False
    for p in signature.parameters.values():
        if p.name in ("self", "cls"):
            continue
        if p.kind is inspect.Parameter.KEYWORD_ONLY and not star:
            parts.append("*")
            star = True
        prefix = {inspect.Parameter.VAR_POSITIONAL: "*", inspect.Parameter.VAR_KEYWORD: "**"}.get(p.kind, "")
        star = star or p.kind is inspect.Parameter.VAR_POSITIONAL
        text = prefix + p.name
        if annotations and p.annotation is not inspect.Parameter.empty:
            text += f": {_annotation(p.annotation)}"
        if p.default is not inspect.Parameter.empty:
            text += (" = " if annotations else "=") + repr(p.default)
        parts.append(text)
    out = "(" + ", ".join(parts) + ")"
    returns = signature.return_annotation
    if not inspect.isclass(obj) and returns is not inspect.Signature.empty and _annotation(returns) != "None":
        out += f" -> {_annotation(returns)}"
    return out


def _choices_from_type(kind: str | None) -> list | None:
    if not kind:
        return None
    match = re.search(r"\{([^}]*)\}", kind)
    if not match:
        return None
    items = []
    for item in match.group(1).split(","):
        item = item.strip()
        if not item:
            continue
        try:
            items.append(json.loads(item.replace("'", '"')))
        except json.JSONDecodeError:
            items.append(item)
    return items or None


def _jsonable(value: Any) -> Any:
    if value is inspect.Parameter.empty:
        return None
    try:
        return json.loads(json.dumps(value))  # plain JSON: tuples become lists
    except (TypeError, ValueError):
        return repr(value)


def _fields_of(obj: Any) -> dict:
    from .document import Element
    from .params import Param

    if inspect.isclass(obj) and issubclass(obj, Element):
        return obj.all_fields()
    if inspect.isclass(obj) and issubclass(obj, Param):
        return {f.name: f for f in obj.fields}
    return {}


def _parameters(obj: Any, callable_: Any, docs: dict[str, dict]) -> list[dict]:
    from ._contract import REQUIRED
    from ._contract import describe

    try:
        signature = inspect.signature(callable_)
    except (TypeError, ValueError):
        return []
    fields = _fields_of(obj)
    out = []
    for name, p in signature.parameters.items():
        if name in ("self", "cls"):
            continue
        doc = docs.get(name, {})
        entry: dict[str, Any] = {"name": name}
        if p.kind is inspect.Parameter.VAR_POSITIONAL:
            entry["name"] = "*" + name
        elif p.kind is inspect.Parameter.VAR_KEYWORD:
            entry["name"] = "**" + name
        variadic = p.kind in (inspect.Parameter.VAR_POSITIONAL, inspect.Parameter.VAR_KEYWORD)
        field = None if variadic else fields.get(name)
        annotation = None if p.annotation is inspect.Parameter.empty else _annotation(p.annotation)
        entry["type"] = doc.get("type") or annotation
        if field is not None:
            entry["type"] = describe(field.schema)
            if field.dynamic:
                entry["type"] += " (or a Param, Track or computed value)"
        entry["type"] = getattr(obj, "api_types", {}).get(name, entry["type"])
        required = p.default is inspect.Parameter.empty and p.kind not in (
            inspect.Parameter.VAR_POSITIONAL,
            inspect.Parameter.VAR_KEYWORD,
        )
        entry["required"] = required
        default = p.default
        if field is not None and default is not inspect.Parameter.empty and field.default is not REQUIRED:
            default = field.default if default is None and field.default is not None else default
        if p.default is None and name in getattr(obj, "api_defaults", {}):  # None stands for a kind's own default
            default = obj.api_defaults[name]
        entry["default"] = None if required else _jsonable(default)
        choices = None
        if field is not None and "enum" in field.schema:
            choices = list(field.schema["enum"])
        elif field is not None and "anyOf" in field.schema:
            for option in field.schema["anyOf"]:
                if "enum" in option:
                    choices = list(option["enum"])
        if choices is None:
            choices = _choices_from_type(doc.get("type"))
        entry["choices"] = choices
        entry["description"] = doc.get("description") or (field.doc if field is not None else "")
        if not entry["description"] and name == "name" and inspect.isclass(obj):
            from .document import Element

            if issubclass(obj, Element):  # the common `name` keyword is documented once, on Element
                entry["description"] = _numpydoc_params(_sections(Element.__doc__).get("Parameters", ""))["name"][
                    "description"
                ]
        out.append(entry)
    return out


def _methods(cls: type) -> list[dict]:
    out = []
    for name, member in inspect.getmembers(cls):
        if name.startswith("_") or name in _PLUMBING:
            continue
        owner = next((base for base in cls.__mro__ if name in vars(base)), None)
        if owner is None or not getattr(owner, "__module__", "").startswith("stagekit"):
            continue
        raw = vars(owner)[name]
        if isinstance(raw, property):
            out.append({"name": name, "kind": "property", "summary": _summary(raw.__doc__)})
        elif callable(member):
            summary = _summary(member.__doc__)
            if not summary:  # an undocumented override: its base documents it
                summary = next(
                    (
                        _summary(vars(b)[name].__doc__)
                        for b in cls.__mro__
                        if name in vars(b) and _summary(vars(b)[name].__doc__)
                    ),
                    "",
                )
            if not summary:
                continue
            kind = "classmethod" if isinstance(raw, classmethod) else "method"
            out.append({"name": name, "kind": kind, "signature": _signature(member), "summary": summary})
    return out


def _entry(name: str, obj: Any) -> dict:
    if name in _CONSTANTS or not (inspect.isclass(obj) or inspect.isroutine(obj)):
        return {
            "name": name,
            "kind": "constant",
            "module": "stagekit",
            "summary": _CONSTANTS.get(name, ""),
            "value": _jsonable(obj),
        }
    doc = obj.__doc__ or ""
    sections = _sections(doc)
    target = obj
    docs = _numpydoc_params(sections.get("Parameters", "") or sections.get("Attributes", ""))
    if inspect.isclass(obj) and not docs and obj.__init__.__doc__:
        docs = _numpydoc_params(_sections(obj.__init__.__doc__).get("Parameters", ""))
    entry: dict[str, Any] = {
        "name": name,
        "kind": "class" if inspect.isclass(obj) else "function",
        "module": obj.__module__,
        "signature": f"{name}{_signature(obj)}",
        "summary": _summary(doc),
        "parameters": _parameters(obj, target, docs),
        "example": sections.get("Examples", "").strip() or None,
    }
    if inspect.isclass(obj):
        element_type = getattr(obj, "type", None)
        if isinstance(element_type, str) and element_type:
            entry["element_type"] = element_type
        param_kind = getattr(obj, "kind", None)
        if isinstance(param_kind, str) and param_kind:
            entry["param_kind"] = param_kind
        entry["methods"] = _methods(obj)
    options = _style_options(obj, entry["parameters"])
    if options:
        entry["options"] = options
    return entry


def _style_options(obj: Any, parameters: list[dict]) -> list[dict]:
    """The ``**options`` of a scene helper (``styled``, ``arrows``, ``label``) with their meanings.

    The options are those the docstring names in double backticks (all of ``STYLE_OPTIONS`` when it
    says ``STYLE_OPTIONS``); meanings and units come from ``stagekit.scene.STYLE_OPTIONS``.
    """
    if not getattr(obj, "__module__", "").startswith("stagekit.scene"):
        return []
    from .scene import STYLE_OPTIONS

    for p in parameters:
        if p["name"] == "**options":
            text = p["description"] or ""
            names = list(STYLE_OPTIONS) if "STYLE_OPTIONS" in text else re.findall(r"``(\w+)``", text)
            return [{"name": n, "description": STYLE_OPTIONS[n]} for n in names if n in STYLE_OPTIONS]
    return []


def _type_fields(definition: dict) -> list[dict]:
    from ._contract import describe

    required = set(definition.get("required", []))
    return [
        {
            "name": key,
            "type": describe({k: v for k, v in value.items() if k != "description"}),
            "required": key in required,
            "description": value.get("description", ""),
        }
        for key, value in definition.get("properties", {}).items()
    ]


def _type_entry(name: str) -> dict | None:
    """An entry for a type of the document schema (``Camera``, ``Cursor``, ``Anchor``, ...), or None."""
    definition = schema()["$defs"].get(name)
    if definition is None:
        return None
    from ._contract import describe

    entry: dict[str, Any] = {
        "name": name,
        "kind": "type",
        "module": "stagekit (document schema)",
        "summary": definition.get("description", ""),
        "type": describe(definition) if "properties" not in definition else "object",
        "fields": _type_fields(definition),
    }
    return entry


def _types_named(text: str | None) -> list[str]:
    """Schema types with fields named in a parameter type (``Camera``, ``Cursor or null``, ...)."""
    import stagekit

    defs = schema()["$defs"]
    found = []
    for word in re.findall(r"\b[A-Z][A-Za-z]+\b", text or ""):
        if word in stagekit.__all__:
            continue  # a Python class (Track, Series, ...): `api <name>` describes it
        if word in defs and defs[word].get("properties") and word not in found:
            found.append(word)
    return found


def _method_entry(owner: str, cls: Any, name: str) -> dict | None:
    member = getattr(cls, name, None)
    if member is None or name.startswith("_") or not callable(member):
        return None
    doc = member.__doc__ or ""
    sections = _sections(doc)
    return {
        "name": f"{owner}.{name}",
        "kind": "method",
        "module": getattr(cls, "__module__", "stagekit"),
        "signature": f"{owner}.{name}{_signature(member)}",
        "summary": _summary(doc),
        "parameters": _parameters(None, member, _numpydoc_params(sections.get("Parameters", ""))),
        "example": sections.get("Examples", "").strip() or None,
    }


def api() -> list[dict]:
    """Structured description of every public name (``stagekit.__all__``), in that order.

    The names of :data:`MODULE_NAMES` follow, named ``module.name`` (``stagekit.scene.mesh_object``).

    Returns
    -------
    list of dict
        Per name: ``name``, ``kind`` (``class``, ``function`` or ``constant``), ``module``,
        ``summary`` and, for classes and functions, ``signature``, ``parameters`` (``name``,
        ``type``, ``required``, ``default``, ``choices``, ``description``), ``example`` (the
        docstring's Examples section) and, for classes, ``methods``; constants carry ``value``.

    Examples
    --------
    >>> entry = next(e for e in api() if e["name"] == "Text")
    >>> entry["kind"], [p["choices"] for p in entry["parameters"] if p["name"] == "align"][0]
    ('class', ['left', 'center', 'right'])
    """
    import importlib

    import stagekit

    entries = [_entry(name, getattr(stagekit, name)) for name in stagekit.__all__]
    for module, names in MODULE_NAMES.items():
        loaded = importlib.import_module(module)
        entries += [_entry(f"{module}.{name}", getattr(loaded, name)) for name in names]
    return entries


def api_entry(name: str) -> dict:
    """The :func:`api` entry of one public name; ``KeyError`` lists close matches.

    Examples
    --------
    >>> api_entry("Slider")["summary"]
    'A number between ``min`` and ``max``.'
    """
    import importlib

    import stagekit
    import stagekit.scene

    if name in stagekit.__all__:
        return _entry(name, getattr(stagekit, name))
    for module, names in MODULE_NAMES.items():  # stagekit.scene.mesh_object, or mesh_object
        short = name[len(module) + 1 :] if name.startswith(module + ".") else name
        if short in names:
            return _entry(f"{module}.{short}", getattr(importlib.import_module(module), short))
    owner, dot, member = name.partition(".")
    if dot:
        cls = getattr(stagekit, owner, None) if owner in stagekit.__all__ else None
        if cls is None and owner in stagekit.scene.__all__:
            cls = getattr(stagekit.scene, owner)
        entry = _method_entry(owner, cls, member) if inspect.isclass(cls) else None
        if entry is not None:
            return entry
    elif name in stagekit.scene.__all__:
        return _entry(name, getattr(stagekit.scene, name))
    else:
        entry = _type_entry(name)
        if entry is not None:
            return entry
    extra = [n for names in MODULE_NAMES.values() for n in names]
    known = list(dict.fromkeys([*stagekit.__all__, *extra, *stagekit.scene.__all__, *schema()["$defs"]]))
    close = difflib.get_close_matches(name, known, n=5, cutoff=0.4)
    hint = f"; did you mean {', '.join(close)}?" if close else ""
    raise KeyError(
        f"{name!r} is not a public stagekit name, method (Class.method) or document type{hint} "
        "(python -m stagekit api lists the names)"
    )


def api_lines() -> list[str]:
    """One line per public name: ``name(signature) -- summary``.

    Examples
    --------
    >>> any(line.startswith("Deck(") for line in api_lines())
    True
    """
    lines = []
    for entry in api():
        head = entry.get("signature") or f"{entry['name']} = {json.dumps(entry.get('value'))}"
        lines.append(f"{head} -- {entry['summary']}")
    return lines


def api_text(name: str) -> str:
    """Human-readable detail of one public name (``python -m stagekit api <Name>``)."""
    entry = api_entry(name)
    if entry["kind"] == "constant":
        return f"{name} = {json.dumps(entry['value'])}\n\n{entry['summary']}\n"
    if entry["kind"] == "type":
        lines = [f"{name} ({entry['module']}): {entry['type']}", "", entry["summary"], ""]
        if entry["fields"]:
            lines.append("Fields:")
            lines += _field_lines(entry["fields"], "  ")
            lines.append("")
        return "\n".join(lines)
    lines = [entry["signature"], "", entry["summary"], ""]
    if entry["parameters"]:
        lines.append("Parameters:")
        for p in entry["parameters"]:
            text = f"  {p['name']} : {p['type'] or 'any'}"
            if not p["required"] and not p["name"].startswith("*"):
                text += f" = {json.dumps(p['default'])}"
            lines.append(text)
            if p["choices"]:
                lines.append(f"      choices: {', '.join(json.dumps(c) for c in p['choices'])}")
            if p["description"]:
                lines.append(f"      {p['description']}")
            for type_name in _types_named(p["type"]):
                lines.append(f"      {type_name} fields:")
                lines += _field_lines(_type_entry(type_name)["fields"], "        ")
        lines.append("")
    if entry.get("options"):
        lines.append("Options (**options):")
        for option in entry["options"]:
            lines.append(f"  {option['name']} : {option['description']}")
        lines.append("")
    if entry.get("methods"):
        lines.append("Methods:")
        for m in entry["methods"]:
            lines.append(f"  .{m['name']}{m.get('signature', '')} -- {m['summary']}")
        lines.append("")
    if entry["example"]:
        lines += ["Example:", *("  " + line for line in entry["example"].splitlines()), ""]
    return "\n".join(lines)


def _field_lines(fields: list[dict], indent: str) -> list[str]:
    lines = []
    for f in fields:
        text = f"{indent}{f['name']} : {f['type']}{'' if f['required'] else ' (optional)'}"
        lines.append(text + (f" -- {f['description']}" if f["description"] else ""))
    return lines


def schema() -> dict:
    """The JSON Schema (draft 2020-12) of the document: ``stagekit/schema/document.schema.json``.

    Falls back to :func:`stagekit.validate.document_schema` (the same dict, built from the specs)
    when the file is missing.

    Examples
    --------
    >>> schema()["$schema"]
    'https://json-schema.org/draft/2020-12/schema'
    """
    path = Path(__file__).resolve().parent / "schema" / "document.schema.json"
    if path.is_file():
        return json.loads(path.read_text(encoding="utf-8"))
    from .validate import document_schema

    return document_schema()
