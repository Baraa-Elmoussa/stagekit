"""Baking (WP2): sweep ``$live`` values over a grid of parameter values at build time.

A static page has no Python behind it, so ``save(..., bake=...)`` replaces every ``$live`` value
by what the function returns over a grid of parameter values, as ``$track`` s the browser samples
and interpolates (docs/contract.md, section 2).

The grid. ``bake={"rise": 31}`` takes 31 evenly spaced values over a slider's range;
``bake={"rise": [0.5, 1.0, 2.0]}`` takes those values. A ``Time`` param bakes every frame, a
``Select`` every option and a ``Toggle`` both values, unless a list says otherwise (an int for a
``Time`` gives that many evenly spaced, possibly fractional, frames). A param baked at a single
value is held there (no track over it). A slider must be listed: its grid is a choice.

What a baked value looks like. Results are compared sample by sample; equal parts are written
once (buffers are deduplicated by content), parts that change become tracks:

- a prop (a ``Text`` text, an ``opacity``, any array): a ``$track`` over the param, ``linear``
  for numbers, number lists, colours and float arrays, ``step`` otherwise;
- the geometry of a ``Viewer`` item or the series of a ``Plot`` item: when every sample has the
  same objects (names, kinds, vertex counts and other non-buffer fields), the objects are written
  once, in place of the ``$live`` item, with tracks in the fields that change: ``positions``,
  ``origins``, ``vectors``, colour and scalar values, plot ``x`` / ``y`` / ``y2`` interpolate
  linearly, rigid ``poses`` by screw, index buffers (``triangles``, ``edges``, ...) step, and
  scalar ``range`` s become their union. Otherwise (topology changes) the item becomes a ``step``
  track over whole object lists;
- rigid poses computed by a function: a ``screw`` track ``[S, N, 4, 4]``.

Two swept params. A ``$track`` has one param; a function of two swept params ``(a, b)`` is
baked as a ``step`` track over ``a`` whose samples are the baked values over ``b`` (nested
tracks, resolved deeply by the runtime): interpolated along ``b``, stepped along ``a``. The outer
param ``a`` is a ``Select`` or ``Toggle`` when there is one (they step anyway), else the first
param of the function. When the objects of a Viewer or Plot item keep their structure over the
whole grid they are still written once, with the nested tracks in their fields. More than two
swept params is an error naming the function and its params.
"""

from __future__ import annotations

import math
import re
from collections.abc import Callable
from collections.abc import Sequence
from typing import Any

import numpy as np

from .._contract import COLOR_PATTERN
from ..params import Computed
from ..params import LiveBinding
from ..params import Param
from ..params import Select
from ..params import Slider
from ..params import Time
from ..params import Toggle
from ..scene.buffers import BufferStore

__all__ = ["bake", "bake_document", "sample_values", "CONTEXTS"]

CONTEXTS = ("value", "objects", "series", "poses")
"""Where a ``$live`` value sits: a prop, a Viewer item, a Plot item, the poses of a bodies object."""

Progress = Callable[[int, int], Any]


# ----------------------------------------------------------------------------------------------
# the grid
# ----------------------------------------------------------------------------------------------


def _even(lo: float, hi: float, count: int) -> list[float]:
    """``count`` evenly spaced values from lo to hi, rounded to 12 significant digits (0.85, not 0.8500000000000001)."""
    return [min(max(float(f"{v:.12g}"), lo), hi) for v in np.linspace(lo, hi, count)]


def sample_values(param: Param, spec: int | Sequence[Any] | None = None) -> tuple[list[Any], list[float]]:
    """The values a param is baked at and their track coordinates.

    Parameters
    ----------
    param : Param
        The swept param.
    spec : int or sequence, optional
        Number of evenly spaced values (Slider, Time) or explicit values; None = every frame of a
        Time, every option of a Select, both values of a Toggle (a Slider needs a spec).

    Returns
    -------
    tuple of list
        ``(values, coordinates)``, sorted by coordinate, without repeats.

    Examples
    --------
    >>> sample_values(Slider("rise", 0.5, 2.0), 4)
    ([0.5, 1.0, 1.5, 2.0], [0.5, 1.0, 1.5, 2.0])
    >>> sample_values(Select("mode", ["a", "b"]))
    (['a', 'b'], [0.0, 1.0])
    """
    kind = type(param).__name__
    if spec is None:
        if isinstance(param, Time):
            values: list[Any] = list(range(param.frames))
        elif isinstance(param, Select):
            values = list(param.options)
        elif isinstance(param, Toggle):
            values = [False, True]
        else:
            raise ValueError(
                f"bake: say how to sample {kind} {param.name!r}: bake={{{param.name!r}: 31}} for 31 evenly spaced "
                f"values over [{getattr(param, 'min', '')}, {getattr(param, 'max', '')}], or a list of values"
            )
    elif isinstance(spec, (int, np.integer)) and not isinstance(spec, bool):
        count = int(spec)
        if count < 1:
            raise ValueError(f"bake[{param.name!r}]: the number of samples must be >= 1; got {count}")
        if isinstance(param, Slider):
            values = [param.value] if count == 1 else _even(param.min, param.max, count)
        elif isinstance(param, Time):
            if count == param.frames:
                values = list(range(param.frames))
            else:
                values = [param.value] if count == 1 else _even(0.0, float(param.end), count)
        else:
            raise ValueError(
                f"bake[{param.name!r}]: a {kind} bakes every value by default; give a list of values to bake fewer"
            )
    elif isinstance(spec, (list, tuple, np.ndarray)):
        values = [v.item() if isinstance(v, np.generic) else v for v in spec]
        if not values:
            raise ValueError(f"bake[{param.name!r}]: the list of values is empty")
    else:
        raise TypeError(f"bake[{param.name!r}]: expected a number of samples or a list of values; got {spec!r}")
    checked = [param.check_value(v) for v in values]
    pairs = sorted({param.coordinate(v): v for v in checked}.items())
    return [v for _, v in pairs], [float(c) for c, _ in pairs]


# ----------------------------------------------------------------------------------------------
# merging samples into one wire value
# ----------------------------------------------------------------------------------------------


class _Mismatch(Exception):
    """Samples differ where the wire format cannot hold a track."""


# interpolation of the buffer fields of scene objects (fields not listed must be equal)
_OBJECT_SLOTS: dict[str, dict[str, str]] = {
    "mesh": {
        "positions": "linear",
        "triangles": "step",
        "triangle_faces": "step",
        "edges": "step",
        "mesh_edges": "step",
    },
    "lines": {"positions": "linear", "segments": "step"},
    "points": {"positions": "linear", "colors": "linear"},
    "arrows": {"origins": "linear", "vectors": "linear"},
    "label": {"position": "linear"},
    "bodies": {"poses": "screw"},
}
_SERIES_SLOTS = {"x": "linear", "y": "linear", "y2": "linear"}


def _is_ref(value: Any) -> bool:
    return isinstance(value, dict) and len(value) == 1 and "$ref" in value


def _interpolable(value: Any) -> bool:
    if isinstance(value, bool) or value is None:
        return False
    if isinstance(value, (int, float)):
        return True
    if isinstance(value, str):
        return bool(re.match(COLOR_PATTERN, value))
    if isinstance(value, list):
        return all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in value)
    return False


class _Merger:
    """Merges the wire values of one sweep (one param) into one wire value."""

    def __init__(self, store: BufferStore, param: str, at: list[float], outer: bool) -> None:
        self.store = store
        self.param = param
        self.at = at
        self.outer = outer  # the outer param of a two-param bake: everything steps

    def track(self, values: Any, interp: str) -> dict:
        return {"$track": {"param": self.param, "at": list(self.at), "values": values, "interp": interp}}

    def slot(self, samples: list, interp: str, ragged: bool = False) -> Any:
        """A field that may hold a dynamic value: equal samples stay, others become a track.

        Arrays of one shape become one buffer with a leading sample axis; arrays of different
        shapes become a step track over separate buffers when ``ragged`` (else ``_Mismatch``).
        """
        first = samples[0]
        if all(s == first for s in samples[1:]):
            return first
        if self.outer:
            interp = "step"
        if all(_is_ref(s) for s in samples):
            arrays = [self.store.get(s["$ref"]) for s in samples]
            if len({(a.dtype, a.shape) for a in arrays}) == 1:
                if interp == "auto":
                    interp = "linear" if arrays[0].dtype.kind == "f" else "step"
                return self.track({"$ref": self.store.add(np.stack(arrays))}, interp)
            if not ragged or interp == "screw":
                raise _Mismatch("arrays of different shapes")
            return self.track(list(samples), "step")
        if interp == "screw":
            raise _Mismatch("screw tracks need arrays")
        if interp in ("auto", "linear"):
            interp = "linear" if all(_interpolable(s) for s in samples) else "step"
        return self.track(list(samples), interp)

    def objects(self, samples: list, slots: Callable[[dict], dict[str, str]]) -> list:
        """Lists of scene objects (or series) with the same structure, merged object by object."""
        if not all(isinstance(s, list) for s in samples) or len({len(s) for s in samples}) != 1:
            raise _Mismatch("different object lists")
        return [self.object([s[k] for s in samples], slots) for k in range(len(samples[0]))]

    def object(self, samples: list, slots: Callable[[dict], dict[str, str]]) -> dict:
        first = samples[0]
        if not all(isinstance(s, dict) and s.keys() == first.keys() for s in samples):
            raise _Mismatch("different objects")
        table = slots(first)
        out = {}
        for key in first:
            values = [s[key] for s in samples]
            if all(v == values[0] for v in values[1:]):
                out[key] = values[0]
            elif key in table:
                out[key] = self.slot(values, table[key])
            elif first.get("kind") == "mesh" and key in ("colors", "scalars"):
                out[key] = self.field(values, key)
            elif first.get("kind") == "bodies" and key == "bodies":
                out[key] = self.bodies(values)
            else:
                raise _Mismatch(f"{key} differs")
        return out

    def field(self, samples: list, key: str) -> dict:
        """The colors or scalars of a mesh."""
        if not all(isinstance(s, dict) for s in samples) or len({s["on"] for s in samples}) != 1:
            raise _Mismatch(f"{key} differ")
        out = dict(samples[0])
        out["values"] = self.slot([s["values"] for s in samples], "linear")
        if key == "scalars":
            if len({s["colormap"] for s in samples}) != 1:
                raise _Mismatch("colormaps differ")
            out["range"] = [min(s["range"][0] for s in samples), max(s["range"][1] for s in samples)]
        return out

    def bodies(self, samples: list) -> list:
        if not all(isinstance(s, list) for s in samples) or len({len(s) for s in samples}) != 1:
            raise _Mismatch("different bodies")
        out = []
        for k in range(len(samples[0])):
            bodies = [s[k] for s in samples]
            if len({b["name"] for b in bodies}) != 1:
                raise _Mismatch("body names differ")
            parts = self.objects([b["objects"] for b in bodies], _scene_slots)
            out.append({"name": bodies[0]["name"], "objects": parts})
        return out


def _scene_slots(obj: dict) -> dict[str, str]:
    return _OBJECT_SLOTS.get(obj.get("kind"), {})


def _series_slots(obj: dict) -> dict[str, str]:
    return _SERIES_SLOTS


def _merge(samples: list, merger: _Merger, context: str) -> Any:
    """Merge the samples of one sweep. Lists returned for objects / series are spliced in place."""
    if context == "poses":
        try:
            return merger.slot(samples, "screw")
        except _Mismatch:
            raise ValueError(
                f"bake: computed poses must keep one shape [N, 4, 4] over {merger.param!r}; "
                "the number of bodies changed"
            ) from None
    if context in ("objects", "series"):
        try:
            return merger.objects(samples, _scene_slots if context == "objects" else _series_slots)
        except _Mismatch:
            return merger.slot(samples, "step")
    return merger.slot(samples, "auto", ragged=True)


# ----------------------------------------------------------------------------------------------
# baking one binding
# ----------------------------------------------------------------------------------------------


def _describe(binding: LiveBinding) -> str:
    func = binding.computed.func
    name = getattr(func, "__name__", None) or "function"
    return f"{name}() ({binding.id})"


def _grid(binding: LiveBinding, samples: dict) -> tuple[list[tuple[Param, list, list[float]]], dict[str, Any]]:
    """Swept params with their values and coordinates, and the params held at one value."""
    params: dict[str, Param] = {}
    for p in binding.computed.params.values():
        params.setdefault(p.name, p)
    swept, fixed = [], {}
    for name, p in params.items():
        try:
            values, coordinates = sample_values(p, samples.get(name))
        except ValueError as exc:
            raise ValueError(f"{exc} (needed by {_describe(binding)}, which depends on {', '.join(params)})") from None
        if len(values) == 1:
            fixed[name] = values[0]
        else:
            swept.append((p, values, coordinates))
    # the outer (stepped) param of a two-param bake: a select or toggle if there is one, as they step anyway
    swept.sort(key=lambda entry: not isinstance(entry[0], (Select, Toggle)))
    if len(swept) > 2:
        names = ", ".join(p.name for p, _, _ in swept)
        raise ValueError(
            f"bake: {_describe(binding)} depends on {len(swept)} swept params ({names}); baking supports one or two. "
            "Bake the others at one value (bake={'name': [value]}) or serve the deck live"
        )
    return swept, fixed


def _grid_size(binding: LiveBinding, samples: dict) -> int:
    swept, _ = _grid(binding, samples)
    return math.prod(len(v) for _, v, _ in swept)


def bake(
    binding: LiveBinding,
    samples: dict[str, int | Sequence[Any]],
    store: BufferStore,
    *,
    context: str = "value",
    progress: Progress | None = None,
    calls: dict | None = None,
) -> Any:
    """Sweep one live binding over a grid of parameter values and return its baked wire value.

    Parameters
    ----------
    binding : LiveBinding
        The computed value and its result conversion (``Document.live[id]``).
    samples : dict
        Param name -> number of evenly spaced samples, or explicit values (see :func:`sample_values`).
    store : BufferStore
        Receives the arrays of the results (deduplicated by content).
    context : {"value", "objects", "series", "poses"}, optional
        Where the ``$live`` sits: a prop, an item of a Viewer's ``objects``, an item of a Plot's
        ``series``, or the ``poses`` of a ``bodies`` object.
    progress : callable, optional
        ``progress(done, total)`` after each evaluation of the function.
    calls : dict, optional
        Results by :meth:`~stagekit.Computed.call_key`, shared between bindings: the same function
        with the same arguments is called once (``bake_document`` passes one for the document).

    Returns
    -------
    Any
        The wire value (JSON with ``$ref`` s into ``store``): a ``$track``, a literal when the
        function does not change over the grid, or, for ``objects`` and ``series``, a list of
        objects to put in place of the ``$live`` item.

    Examples
    --------
    >>> from stagekit import Slider, computed
    >>> rise = Slider("rise", 0.0, 1.0)
    >>> binding = LiveBinding("live-1", computed(lambda rise: 2 * rise, rise=rise))
    >>> bake(binding, {"rise": 3}, BufferStore())
    {'$track': {'param': 'rise', 'at': [0.0, 0.5, 1.0], 'values': [0.0, 1.0, 2.0], 'interp': 'linear'}}
    """
    from ..document import Encoder

    if context not in CONTEXTS:
        raise ValueError(f"bake context must be one of {', '.join(CONTEXTS)}; got {context!r}")
    if binding.computed.func is None:
        raise ValueError(
            f"bake: {binding.id} has no Python function (the document was loaded from JSON); "
            "build it from the script that defines the function"
        )
    swept, fixed = _grid(binding, samples)
    total = math.prod(len(v) for _, v, _ in swept)
    encoder = Encoder(store)
    done = 0

    def evaluate(values: dict[str, Any]) -> Any:
        nonlocal done
        arguments = {**fixed, **values}
        try:
            result = binding.evaluate(arguments, calls)
        except Exception as exc:
            shown = ", ".join(f"{k}={v!r}" for k, v in arguments.items())
            raise RuntimeError(f"bake: {_describe(binding)} failed at {shown}: {type(exc).__name__}: {exc}") from exc
        if _contains_computed(result):
            raise TypeError(f"bake: {_describe(binding)} returned a computed value; return plain data")
        wire = encoder.value(result)
        done += 1
        if progress is not None:
            progress(done, total)
        return wire

    if not swept:
        return evaluate({})
    if len(swept) == 1:
        p, values, coordinates = swept[0]
        merger = _Merger(store, p.name, coordinates, outer=False)
        return _merge([evaluate({p.name: v}) for v in values], merger, context)
    (pa, va, ca), (pb, vb, cb) = swept
    inner = _Merger(store, pb.name, cb, outer=False)
    rows = [_merge([evaluate({pa.name: a, pb.name: b}) for b in vb], inner, context) for a in va]
    outer = _Merger(store, pa.name, ca, outer=True)
    if context in ("objects", "series"):
        try:
            return outer.objects(rows, _scene_slots if context == "objects" else _series_slots)
        except _Mismatch:
            pass
    return outer.track(rows, "step") if any(r != rows[0] for r in rows) else rows[0]


def _contains_computed(value: Any) -> bool:
    if isinstance(value, Computed):
        return True
    if isinstance(value, dict):
        return any(_contains_computed(v) for v in value.values())
    if isinstance(value, (list, tuple)):
        return any(_contains_computed(v) for v in value)
    return False


# ----------------------------------------------------------------------------------------------
# baking a document
# ----------------------------------------------------------------------------------------------


def _is_live(value: Any) -> bool:
    return isinstance(value, dict) and len(value) == 1 and "$live" in value


def _live_sites(data: Any, found: list[tuple[str, str]]) -> None:
    """Every (live id, context) in a document, in document order."""
    if isinstance(data, list):
        for item in data:
            _live_sites(item, found)
        return
    if not isinstance(data, dict):
        return
    if _is_live(data):
        found.append((data["$live"]["id"], "value"))
        return
    node_type = data.get("type")
    for key, value in data.items():
        if key == "props" and node_type in ("viewer", "plot") and isinstance(value, dict):
            list_key, context = ("objects", "objects") if node_type == "viewer" else ("series", "series")
            for k, v in value.items():
                if k == list_key and isinstance(v, list):
                    for item in v:
                        if _is_live(item):
                            found.append((item["$live"]["id"], context))
                        else:
                            _live_sites(item, found)
                else:
                    _live_sites(v, found)
        elif key == "poses" and data.get("kind") == "bodies" and _is_live(value):
            found.append((value["$live"]["id"], "poses"))
        else:
            _live_sites(value, found)


def _replace(data: Any, baked: dict[tuple[str, str], Any]) -> Any:
    if isinstance(data, list):
        return [_replace(item, baked) for item in data]
    if not isinstance(data, dict):
        return data
    if _is_live(data):
        return baked[(data["$live"]["id"], "value")]
    node_type = data.get("type")
    out: dict[str, Any] = {}
    for key, value in data.items():
        if key == "props" and node_type in ("viewer", "plot") and isinstance(value, dict):
            list_key, context = ("objects", "objects") if node_type == "viewer" else ("series", "series")
            props = {}
            for k, v in value.items():
                if k == list_key and isinstance(v, list):
                    items: list = []
                    for item in v:
                        if _is_live(item):
                            result = baked[(item["$live"]["id"], context)]
                            items.extend(result if isinstance(result, list) else [result])
                        else:
                            items.append(_replace(item, baked))
                    props[k] = items
                else:
                    props[k] = _replace(v, baked)
            out[key] = props
        elif key == "poses" and data.get("kind") == "bodies" and _is_live(value):
            out[key] = baked[(value["$live"]["id"], "poses")]
        else:
            out[key] = _replace(value, baked)
    return out


def _refs(data: Any, found: list[str]) -> None:
    if isinstance(data, list):
        for item in data:
            _refs(item, found)
    elif isinstance(data, dict):
        if _is_ref(data):
            found.append(data["$ref"])
        else:
            for value in data.values():
                _refs(value, found)


def bake_document(document, samples: dict[str, int | Sequence[Any]] | None = None, *, progress: Progress | None = None):
    """Replace every ``$live`` value of a built document by its baked value.

    Parameters
    ----------
    document : stagekit.Document
        From ``Deck.document()``.
    samples : dict, optional
        Param name -> number of samples or explicit values (see :func:`sample_values`). Every
        slider a ``$live`` value depends on must be listed; time, select and toggle params bake
        every value when not listed.
    progress : callable, optional
        ``progress(done, total)`` after each function evaluation (``total`` over the document).

    Returns
    -------
    stagekit.Document
        A new document with no ``$live`` values, an empty ``live`` table, and only the buffers it
        uses.

    Examples
    --------
    >>> from stagekit import App, Slider, Text, computed
    >>> rise = Slider("rise", 0.5, 2.0, value=1.0)
    >>> app = App(Text(computed(lambda rise: f"rise = {rise:.2f}", rise=rise), name="caption"))
    >>> baked = bake_document(app.document(), {"rise": 4})
    >>> main = baked.data["slides"][0]["root"]["children"][0]
    >>> main["children"][0]["props"]["text"]["$track"]["values"]
    ['rise = 0.50', 'rise = 1.00', 'rise = 1.50', 'rise = 2.00']
    """
    from ..document import Document
    from ..validate import validate_document

    samples = dict(samples or {})
    known = document.data["params"]
    unknown = [name for name in samples if name not in known]
    if unknown:
        raise ValueError(f"bake: unknown params {unknown}; params of the document: {', '.join(known) or 'none'}")
    sites: list[tuple[str, str]] = []
    _live_sites(document.data, sites)
    sites = list(dict.fromkeys(sites))
    for live_id, _ in sites:
        if live_id not in document.live:
            raise ValueError(f"bake: the document has no Python function for $live {live_id!r}")
    total = sum(_grid_size(document.live[live_id], samples) for live_id, _ in sites)
    store = BufferStore()
    store.update(document.buffers)
    done = 0

    def tick(_: int, __: int) -> None:
        nonlocal done
        done += 1
        if progress is not None:
            progress(done, total)

    calls: dict = {}  # one call per distinct function and arguments, whatever binds it
    baked = {
        (live_id, context): bake(document.live[live_id], samples, store, context=context, progress=tick, calls=calls)
        for live_id, context in sites
    }
    data = _replace(document.data, baked)
    used: list[str] = []
    _refs(data, used)
    used = list(dict.fromkeys(used))
    out = BufferStore()
    for key in used:
        out.put(key, store.get(key))
    data["buffers"] = {key: out.descriptor(key) for key in used}
    result = Document(data, out, {})
    problems = validate_document(result.to_dict(buffers="url"), buffers=out)
    if problems:  # pragma: no cover - a bug in baking, not a user error
        raise ValueError("bake produced an invalid document:\n  " + "\n  ".join(problems))
    return result
