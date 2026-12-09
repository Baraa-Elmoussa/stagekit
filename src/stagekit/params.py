"""Parameters, tracks and computed values: everything that moves is a named parameter.

A :class:`Param` is a named value in the browser's parameter store (a slider, a toggle, a select,
a time line). An element prop bound to a param, to a :class:`Track` sampled at a param, or to a
:class:`Computed` function of params changes when the param changes.
"""

from __future__ import annotations

import inspect
import math
import re
from collections.abc import Callable
from collections.abc import Sequence
from typing import TYPE_CHECKING
from typing import Any
from typing import ClassVar

import numpy as np

from ._contract import COLOR_PATTERN
from ._contract import ID_PATTERN
from ._contract import INTERPS
from ._contract import PARAM_PATTERN
from ._contract import Field
from ._contract import array
from ._contract import check
from ._contract import fields_object

if TYPE_CHECKING:  # pragma: no cover
    from .document import Patch
    from .scene.buffers import BufferStore

__all__ = [
    "Param",
    "Slider",
    "Toggle",
    "Select",
    "Time",
    "Track",
    "Computed",
    "LiveBinding",
    "computed",
    "param_from_wire",
    "PARAM_KINDS",
]

_NUMBER = {"type": "number"}


def check_param_name(name: Any) -> str:
    """Return ``name`` if it is a valid parameter name, else raise ``ValueError``.

    Examples
    --------
    >>> check_param_name("rise")
    'rise'
    """
    if not isinstance(name, str) or not re.match(PARAM_PATTERN, name):
        raise ValueError(f"parameter name must be an identifier matching {PARAM_PATTERN}; got {name!r}")
    return name


def _number(value: Any, what: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float, np.integer, np.floating)):
        raise TypeError(f"{what} must be a number; got {value!r}")
    value = float(value)
    if not math.isfinite(value):
        raise ValueError(f"{what} must be finite; got {value}")
    return value


class Param:
    """Base class of named parameters. Use :class:`Slider`, :class:`Toggle`, :class:`Select` or :class:`Time`.

    Parameters
    ----------
    name : str
        Unique parameter name in the document (a Python identifier).
    value : Any
        Initial value.
    label : str, optional
        Text shown by :class:`~stagekit.Controls`; defaults to ``name``.
    """

    kind: ClassVar[str] = ""
    fields: ClassVar[tuple[Field, ...]] = ()

    def __init__(self, name: str, value: Any, label: str | None = None) -> None:
        self.name = check_param_name(name)
        if label is not None and not isinstance(label, str):
            raise TypeError(f"label must be a string; got {label!r}")
        self.label = name if label is None else label
        self.value = self.check_value(value)

    # -- values -----------------------------------------------------------------------------------

    def check_value(self, value: Any) -> Any:
        """Return ``value`` normalised, or raise ``ValueError`` saying what is valid."""
        raise NotImplementedError

    def coordinate(self, value: Any) -> float:
        """Position of ``value`` on the axis that tracks of this param are sampled along.

        Numbers map to themselves, a toggle to 0 or 1, a select option to its index.
        """
        return float(self.check_value(value))

    def set(self, value: Any) -> Patch:
        """A patch for :meth:`Slide.step <stagekit.Slide.step>` that moves this param to ``value``.

        Examples
        --------
        >>> t = Time("t", frames=10)
        >>> patch = t.set(t.end)
        >>> patch.props
        {'value': 9}
        """
        from .document import Patch

        return Patch(self, {"value": self.check_value(value)})

    # -- wire ------------------------------------------------------------------------------------

    def to_wire(self) -> dict:
        """The entry of this param in the document's ``params`` object (without the name)."""
        raise NotImplementedError

    @classmethod
    def wire_schema(cls) -> dict:
        """JSON Schema of this param kind."""
        return fields_object(cls.fields, extra={"kind": {"const": cls.kind}})

    @property
    def __data__(self) -> dict:
        return {"name": self.name, **self.to_wire()}

    @classmethod
    def __from_data__(cls, data: dict) -> Param:
        data = dict(data)
        return param_from_wire(data.pop("name"), data)

    def __repr__(self) -> str:
        return f"{type(self).__name__}({self.name!r}, value={self.value!r})"


class Slider(Param):
    """A number between ``min`` and ``max``.

    Parameters
    ----------
    name : str
        Parameter name.
    min, max : float
        Range.
    value : float, optional
        Initial value (default ``min``).
    step : float, optional
        Increment of the widget (default ``(max - min) / 100``).
    label : str, optional
        Widget label.

    Examples
    --------
    >>> rise = Slider("rise", 0.5, 2.0, value=1.0, label="Rise [m]")
    >>> rise.to_wire()["step"]
    0.015
    """

    kind = "slider"
    fields = (
        Field("label", {"type": "string"}, doc="Widget label."),
        Field("value", _NUMBER, doc="Initial value."),
        Field("min", _NUMBER, doc="Lower bound."),
        Field("max", _NUMBER, doc="Upper bound."),
        Field("step", {"type": "number", "exclusiveMinimum": 0}, doc="Widget increment."),
    )

    def __init__(
        self,
        name: str,
        min: float,
        max: float,
        value: float | None = None,
        step: float | None = None,
        label: str | None = None,
    ) -> None:
        self.min = _number(min, "Slider min")
        self.max = _number(max, "Slider max")
        if not self.min < self.max:
            raise ValueError(f"Slider {name!r}: min must be < max; got {self.min} and {self.max}")
        self.step = (self.max - self.min) / 100 if step is None else _number(step, "Slider step")
        if self.step <= 0:
            raise ValueError(f"Slider {name!r}: step must be > 0; got {self.step}")
        super().__init__(name, self.min if value is None else value, label)

    def check_value(self, value: Any) -> float:
        v = _number(value, f"Slider {self.name!r} value")
        if not self.min <= v <= self.max:
            raise ValueError(f"Slider {self.name!r}: value must be in [{self.min}, {self.max}]; got {v}")
        return v

    def to_wire(self) -> dict:
        return {
            "kind": self.kind,
            "label": self.label,
            "value": self.value,
            "min": self.min,
            "max": self.max,
            "step": self.step,
        }


class Toggle(Param):
    """A boolean.

    Examples
    --------
    >>> Toggle("hidden", value=True).to_wire()
    {'kind': 'toggle', 'label': 'hidden', 'value': True}
    """

    kind = "toggle"
    fields = (
        Field("label", {"type": "string"}, doc="Widget label."),
        Field("value", {"type": "boolean"}, doc="Initial value."),
    )

    def __init__(self, name: str, value: bool = False, label: str | None = None) -> None:
        super().__init__(name, value, label)

    def check_value(self, value: Any) -> bool:
        if not isinstance(value, (bool, np.bool_)):
            raise TypeError(f"Toggle {self.name!r}: value must be True or False; got {value!r}")
        return bool(value)

    def coordinate(self, value: Any) -> float:
        return 1.0 if self.check_value(value) else 0.0

    def to_wire(self) -> dict:
        return {"kind": self.kind, "label": self.label, "value": self.value}


class Select(Param):
    """One of a list of options (strings or numbers).

    Examples
    --------
    >>> mode = Select("mode", ["stress", "strain"])
    >>> mode.value
    'stress'
    """

    kind = "select"
    fields = (
        Field("label", {"type": "string"}, doc="Widget label."),
        Field("value", {"type": ["string", "number"]}, doc="Initial value, one of options."),
        Field("options", array({"type": ["string", "number"]}, minItems=1), doc="Choices."),
    )

    def __init__(
        self,
        name: str,
        options: Sequence[str | float],
        value: str | float | None = None,
        label: str | None = None,
    ) -> None:
        options = list(options)
        if not options:
            raise ValueError(f"Select {name!r}: options must not be empty")
        for o in options:
            if isinstance(o, bool) or not isinstance(o, (str, int, float)):
                raise TypeError(f"Select {name!r}: options must be strings or numbers; got {o!r}")
        if len(set(options)) != len(options):
            raise ValueError(f"Select {name!r}: options must be unique; got {options}")
        self.options = options
        super().__init__(name, options[0] if value is None else value, label)

    def check_value(self, value: Any) -> str | float:
        if isinstance(value, bool) or value not in self.options:
            raise ValueError(f"Select {self.name!r}: value must be one of {self.options}; got {value!r}")
        return value

    def coordinate(self, value: Any) -> float:
        return float(self.options.index(self.check_value(value)))

    def to_wire(self) -> dict:
        return {"kind": self.kind, "label": self.label, "value": self.value, "options": list(self.options)}


class Time(Param):
    """A time line in frames: ``value`` runs from 0 to ``frames - 1``; Controls show play/pause and a scrubber.

    Parameters
    ----------
    name : str
        Parameter name.
    frames : int
        Number of frames (samples of the tracks bound to it).
    fps : float, optional
        Playback rate in frames per second.
    value : float, optional
        Initial frame (fractional frames are allowed: tracks interpolate between samples).
    loop : bool, optional
        Whether playback wraps around.
    label : str, optional
        Widget label.

    Examples
    --------
    >>> t = Time("increment", frames=121, fps=24)
    >>> t.end, t.duration
    (120, 5.0)
    """

    kind = "time"
    fields = (
        Field("label", {"type": "string"}, doc="Widget label."),
        Field("value", {"type": "number", "minimum": 0}, doc="Initial frame."),
        Field("frames", {"type": "integer", "minimum": 1}, doc="Number of frames; value runs 0..frames-1."),
        Field("fps", {"type": "number", "exclusiveMinimum": 0}, doc="Playback rate in frames per second."),
        Field("loop", {"type": "boolean"}, doc="Wrap around at the end when playing."),
    )

    def __init__(
        self,
        name: str,
        frames: int,
        fps: float = 24.0,
        value: float = 0.0,
        loop: bool = False,
        label: str | None = None,
    ) -> None:
        if isinstance(frames, bool) or not isinstance(frames, (int, np.integer)) or frames < 1:
            raise ValueError(f"Time {name!r}: frames must be an integer >= 1; got {frames!r}")
        self.frames = int(frames)
        self.fps = _number(fps, "Time fps")
        if self.fps <= 0:
            raise ValueError(f"Time {name!r}: fps must be > 0; got {self.fps}")
        self.loop = bool(loop)
        super().__init__(name, value, label)

    @property
    def end(self) -> int:
        """The last frame, ``frames - 1``."""
        return self.frames - 1

    @property
    def duration(self) -> float:
        """Seconds to play from frame 0 to the last frame."""
        return self.end / self.fps

    def check_value(self, value: Any) -> float:
        v = _number(value, f"Time {self.name!r} value")
        if not 0 <= v <= self.end:
            raise ValueError(f"Time {self.name!r}: value must be in [0, {self.end}]; got {v}")
        return int(v) if float(v).is_integer() else v

    def to_wire(self) -> dict:
        return {
            "kind": self.kind,
            "label": self.label,
            "value": self.value,
            "frames": self.frames,
            "fps": self.fps,
            "loop": self.loop,
        }


PARAM_KINDS: dict[str, type[Param]] = {cls.kind: cls for cls in (Slider, Toggle, Select, Time)}


def param_from_wire(name: str, data: dict) -> Param:
    """Rebuild a param from its entry in a document's ``params`` object.

    Parameters
    ----------
    name : str
        Parameter name (the key in ``params``).
    data : dict
        The entry, with ``kind`` and the fields of that kind.

    Returns
    -------
    Param
    """
    kind = data.get("kind")
    if kind not in PARAM_KINDS:
        raise ValueError(f"params.{name}: unknown param kind {kind!r}; valid kinds: {', '.join(PARAM_KINDS)}")
    errors = check(PARAM_KINDS[kind].wire_schema(), data, f"params.{name}")
    if errors:
        raise ValueError(errors[0])
    if kind == "slider":
        return Slider(name, data["min"], data["max"], value=data["value"], step=data["step"], label=data["label"])
    if kind == "toggle":
        return Toggle(name, value=data["value"], label=data["label"])
    if kind == "select":
        return Select(name, data["options"], value=data["value"], label=data["label"])
    return Time(name, data["frames"], fps=data["fps"], value=data["value"], loop=data["loop"], label=data["label"])


# ----------------------------------------------------------------------------------------------
# tracks
# ----------------------------------------------------------------------------------------------


def _interpolable(value: Any) -> bool:
    """True for values the browser can interpolate linearly: numbers, number lists, colours."""
    if isinstance(value, bool):
        return False
    if isinstance(value, (int, float)):
        return True
    if isinstance(value, str):
        return bool(re.match(COLOR_PATTERN, value))
    if isinstance(value, (list, tuple)):
        return all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in value)
    return False


class Track:
    """Values indexed by a parameter, interpolated in the browser.

    Parameters
    ----------
    param : Param
        The parameter the track is sampled at.
    values : array_like or list
        Samples with a leading sample axis: a numpy array of shape ``[S, ...]`` (stored as a buffer)
        or a list of ``S`` JSON values (stored literally). A list of equally shaped numpy arrays is
        stacked into one array.
    at : array_like, optional
        ``S`` strictly increasing parameter coordinates of the samples. Defaults: ``Time`` ->
        ``0..frames-1`` (needs ``S == frames``); ``Slider`` -> ``S`` evenly spaced values from
        ``min`` to ``max``; ``Toggle`` -> ``[0, 1]``; ``Select`` -> option indices.
    interp : {"linear", "step", "screw"}, optional
        ``"linear"`` needs numeric values (arrays, numbers, number lists or colours);
        ``"screw"`` is for rigid poses (arrays of shape ``[S, 4, 4]`` or ``[S, N, 4, 4]``).

    Examples
    --------
    >>> t = Time("t", frames=3)
    >>> track = Track(t, np.array([0.0, 1.0, 4.0]))
    >>> float(track.sample(1.5))
    2.5
    """

    def __init__(self, param: Param, values: Any, at: Any = None, interp: str = "linear") -> None:
        if not isinstance(param, Param):
            raise TypeError(f"Track param must be a Param (Slider, Toggle, Select, Time); got {param!r}")
        if interp not in INTERPS:
            raise ValueError(f"Track interp must be one of {', '.join(repr(i) for i in INTERPS)}; got {interp!r}")
        self.param = param
        self.interp = interp
        if interp == "screw" and isinstance(values, (list, tuple)) and values:
            from .scene.poses import poses_array

            # poses per sample: 4x4 arrays, nested lists, COMPAS Transformations or Frames -> [S, (N,) 4, 4]
            values = poses_array(values)
        if isinstance(values, (list, tuple)) and values and all(isinstance(v, np.ndarray) for v in values):
            shapes = {v.shape for v in values}
            if len(shapes) == 1:
                values = np.stack(values)
            elif interp != "step":
                raise ValueError(
                    f"Track values: arrays of different shapes {sorted(shapes)} cannot be interpolated; "
                    "give arrays of one shape, or interp='step' (each sample is then its own buffer)"
                )
        if isinstance(values, np.ndarray):
            if values.ndim == 0:
                raise ValueError("Track values need a leading sample axis; got a scalar array")
            if values.dtype.kind not in "biuf":
                raise TypeError(f"Track values array must be numeric; got dtype {values.dtype}")
            self.values: Any = values
        elif isinstance(values, (list, tuple)):
            self.values = list(values)
            if interp == "linear" and not all(_interpolable(v) for v in self.values):
                raise ValueError(
                    "Track interp='linear' needs numbers, number lists or colours as values; "
                    "use interp='step' for other values (text, objects)"
                )
        else:
            raise TypeError(f"Track values must be a numpy array or a list; got {type(values).__name__}")
        count = len(self.values)
        if count < 1:
            raise ValueError("Track values must have at least one sample")
        if interp == "screw":
            shape = np.shape(self.values)
            if not isinstance(self.values, np.ndarray) or shape[-2:] != (4, 4) or len(shape) not in (3, 4):
                raise ValueError(f"Track interp='screw' needs values of shape [S, 4, 4] or [S, N, 4, 4]; got {shape}")
        self.at: list[float] = self._default_at(count) if at is None else self._check_at(at, count)

    @property
    def samples(self) -> int:
        """Number of samples ``S``."""
        return len(self.values)

    def _default_at(self, count: int) -> list[float]:
        p = self.param
        if isinstance(p, Time):
            if count != p.frames:
                raise ValueError(
                    f"Track has {count} samples but Time {p.name!r} has {p.frames} frames; "
                    f"use Time(frames={count}) or give at="
                )
            return [float(i) for i in range(count)]
        if isinstance(p, Slider):
            if count == 1:
                return [p.min]
            return [float(v) for v in np.linspace(p.min, p.max, count)]
        if isinstance(p, Toggle):
            if count != 2:
                raise ValueError(f"Track on Toggle {p.name!r} needs 2 samples (False, True); got {count}")
            return [0.0, 1.0]
        if isinstance(p, Select):
            if count != len(p.options):
                raise ValueError(
                    f"Track on Select {p.name!r} needs {len(p.options)} samples (one per option); got {count}"
                )
            return [float(i) for i in range(count)]
        raise TypeError(f"no default 'at' for {type(p).__name__}; give at=")  # pragma: no cover

    def _check_at(self, at: Any, count: int) -> list[float]:
        values = np.asarray(at, dtype=float)
        if values.ndim != 1 or len(values) != count:
            raise ValueError(f"Track at must hold {count} numbers (one per sample); got shape {list(values.shape)}")
        if not np.all(np.isfinite(values)):
            raise ValueError("Track at must hold finite numbers")
        if count > 1 and not np.all(np.diff(values) > 0):
            raise ValueError("Track at must be strictly increasing")
        return [float(v) for v in values]

    def sample(self, value: Any) -> Any:
        """Reference implementation of the browser's sampling for ``step`` and ``linear``.

        Parameters
        ----------
        value : Any
            A value of the track's param.

        Returns
        -------
        Any
            The sample: for array tracks a numpy array in the wire dtype (float32 for floats, a 0-d
            array for values ``[S]``), as the browser holds it.
        """
        x = self.param.coordinate(value)
        at = self.at
        values = self.values
        if isinstance(values, np.ndarray):
            from .scene.buffers import wire_array

            # a buffer on the wire: a sample is an array (0-d for [S] values) in the wire dtype
            shape = values.shape
            values = wire_array(values).reshape(shape)
            values = [values[k : k + 1].reshape(shape[1:]) for k in range(shape[0])]
        if len(at) == 1 or x <= at[0]:
            return values[0]
        if x >= at[-1]:
            return values[-1]
        i = int(np.searchsorted(np.asarray(at), x, side="right") - 1)
        u = (x - at[i]) / (at[i + 1] - at[i])
        if self.interp == "step" or u == 0:
            return values[i]
        if self.interp == "screw":
            from .scene.poses import screw_interpolate

            return screw_interpolate(np.asarray(values[i]), np.asarray(values[i + 1]), u)
        return lerp_value(values[i], values[i + 1], u)

    def __repr__(self) -> str:
        return f"Track({self.param.name!r}, samples={self.samples}, interp={self.interp!r})"


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float, np.integer, np.floating)) and not isinstance(value, (bool, np.bool_))


def _round_half_up(values: np.ndarray) -> np.ndarray:
    return np.floor(values + 0.5)  # JavaScript's Math.round


def lerp_color(a: str, b: str, u: float) -> str:
    """Blend two colours ``#rrggbb[aa]`` per channel in sRGB, as the browser does.

    Examples
    --------
    >>> lerp_color("#000000", "#ffffff", 0.5)
    '#808080'
    """

    def channels(color: str) -> list[int]:
        return [int(color[k : k + 2], 16) for k in range(1, len(color), 2)]

    pa, pb = channels(a), channels(b)
    if len(pa) != len(pb):
        pa += [255] * (4 - len(pa))
        pb += [255] * (4 - len(pb))
    mixed = _round_half_up(np.array(pa, float) * (1 - u) + np.array(pb, float) * u)
    return "#" + "".join(f"{int(min(255, max(0, c))):02x}" for c in mixed)


def lerp_value(a: Any, b: Any, u: float) -> Any:
    """The ``linear`` interpolation of two track samples, exactly as the browser computes it.

    Arrays element-wise in double precision, stored in the wire dtype of the samples (float32 for
    floats; integers rounded half up); numbers; colours per channel in sRGB; number lists of equal length element-wise;
    anything else (booleans, strings, lists of different lengths) is sample ``a`` (``step``).

    Examples
    --------
    >>> lerp_value([0, 10], [10, 20], 0.25), lerp_value([0, 1], [1, 2, 3], 0.5), lerp_value(True, False, 0.9)
    ([2.5, 12.5], [0, 1], True)
    """
    if isinstance(a, np.ndarray) and isinstance(b, np.ndarray) and a.shape == b.shape:
        from .scene.buffers import wire_array

        shape = a.shape  # the dtypes the browser holds (float64 -> float32, ...); 0-d arrays stay 0-d
        a, b = wire_array(a).reshape(shape), wire_array(b).reshape(shape)
        out = np.asarray(a.astype(np.float64) * (1 - u) + b.astype(np.float64) * u)
        if a.dtype.kind != "f":
            out = _round_half_up(out)
        return np.asarray(out).astype(a.dtype)
    if _is_number(a) and _is_number(b):
        return float(a) * (1 - u) + float(b) * u
    if isinstance(a, str) and isinstance(b, str) and re.match(COLOR_PATTERN, a) and re.match(COLOR_PATTERN, b):
        return lerp_color(a, b, u)
    if (
        isinstance(a, (list, tuple))
        and isinstance(b, (list, tuple))
        and len(a) == len(b)
        and all(_is_number(x) for x in [*a, *b])
    ):
        return [float(p) * (1 - u) + float(q) * u for p, q in zip(a, b)]
    return a


# ----------------------------------------------------------------------------------------------
# computed values
# ----------------------------------------------------------------------------------------------


class Computed:
    """A Python function of parameters, evaluated lazily (live in ``serve()``, swept when baked).

    Create it with :func:`computed`.

    Parameters
    ----------
    func : callable or None
        The function (``None`` for a computed value loaded from JSON: its function is not data).
    params : dict[str, Param]
        Function argument name -> bound parameter.
    constants : dict[str, Any], optional
        Function argument name -> fixed value.
    id : str, optional
        The ``$live.id`` written to the document. Default: assigned when the document is built
        (``live-1``, ``live-2``, ... in document order).
    """

    def __init__(
        self,
        func: Callable[..., Any] | None,
        params: dict[str, Param],
        constants: dict[str, Any] | None = None,
        id: str | None = None,
    ) -> None:
        if id is not None and (not isinstance(id, str) or not re.match(ID_PATTERN, id)):
            raise ValueError(f"Computed id must match {ID_PATTERN}; got {id!r}")
        self.func = func
        self.params = dict(params)
        self.constants = dict(constants or {})
        self.id = id

    @property
    def param_names(self) -> list[str]:
        """Names of the bound parameters, in argument order, without repeats."""
        names: list[str] = []
        for p in self.params.values():
            if p.name not in names:
                names.append(p.name)
        return names

    def arguments(self, values: dict[str, Any] | None = None) -> dict[str, Any]:
        """The keyword arguments of the call for parameter values by name (missing: ``param.value``)."""
        values = values or {}
        kwargs = dict(self.constants)
        for arg, p in self.params.items():
            kwargs[arg] = p.check_value(values[p.name]) if p.name in values else p.value
        return kwargs

    def call_key(self, values: dict[str, Any] | None = None) -> tuple:
        """Identifies one call: the same function with the same arguments has the same key.

        Two ``computed(f, w=w)`` used in two places are one call per parameter value when baked or
        served (the result is converted separately for each place).
        """

        def frozen(value: Any) -> Any:
            try:
                hash(value)
                return value
            except TypeError:
                return ("id", id(value))  # an array or a list given as a constant: the same object

        kwargs = self.arguments(values)
        return (self.func, tuple(sorted((k, frozen(v)) for k, v in kwargs.items())))

    def evaluate(self, values: dict[str, Any] | None = None) -> Any:
        """Call the function with parameter values given by parameter name (missing ones use ``param.value``)."""
        if self.func is None:
            raise RuntimeError("this computed value was loaded from JSON; its Python function is not available")
        return self.func(**self.arguments(values))

    def __call__(self, **values: Any) -> Any:
        return self.evaluate(values)

    def __repr__(self) -> str:
        name = getattr(self.func, "__name__", None)
        return f"Computed({name}, params={self.param_names})"


def computed(func: Callable[..., Any], **arguments: Any) -> Computed:
    """Bind a function's arguments to parameters (and constants) without calling it.

    Parameters
    ----------
    func : callable
        Function returning a value for the element it is given to (geometry for a Viewer,
        series for a Plot, a string for a Text, ...).
    **arguments
        Argument name -> :class:`Param` (dynamic) or any other value (constant). Every argument
        without a default must be bound.

    Returns
    -------
    Computed

    Examples
    --------
    >>> rise = Slider("rise", 0.5, 2.0, value=1.0)
    >>> c = computed(lambda rise, n: rise * n, rise=rise, n=10)
    >>> c(rise=2.0)
    20.0
    """
    if not callable(func):
        raise TypeError(f"computed() needs a function; got {func!r}")
    try:
        signature = inspect.signature(func)
    except (TypeError, ValueError):  # pragma: no cover - builtins without signature
        signature = None
    fname = getattr(func, "__name__", "func")
    if signature is not None:
        names = list(signature.parameters)
        var_kw = any(p.kind is inspect.Parameter.VAR_KEYWORD for p in signature.parameters.values())
        for key in arguments:
            if key not in signature.parameters and not var_kw:
                raise TypeError(f"{fname}() has no argument {key!r}; its arguments: {', '.join(names)}")
        missing = [
            n
            for n, p in signature.parameters.items()
            if p.default is inspect.Parameter.empty
            and p.kind in (inspect.Parameter.POSITIONAL_OR_KEYWORD, inspect.Parameter.KEYWORD_ONLY)
            and n not in arguments
        ]
        if missing:
            raise TypeError(f"computed({fname}): bind every argument without a default; missing: {', '.join(missing)}")
    params = {k: v for k, v in arguments.items() if isinstance(v, Param)}
    if not params:
        raise TypeError(f"computed({fname}): bind at least one argument to a Param (Slider, Toggle, Select, Time)")
    constants = {k: v for k, v in arguments.items() if not isinstance(v, Param)}
    return Computed(func, params, constants)


class LiveBinding:
    """One ``$live`` value of a document: a :class:`Computed` plus how its result is converted.

    The live server (WP6) evaluates bindings; baking (WP2) sweeps them over a grid. Bindings are
    collected while a document is built: ``Deck.document().live``.

    Parameters
    ----------
    id : str
        The ``$live.id`` in the document.
    computed : Computed
        The function and its bound params.
    convert : callable, optional
        Maps the function's result to the Python-side wire value (for example raw geometry to a
        list of scene objects for a Viewer). Default: the result itself.
    """

    def __init__(self, id: str, computed: Computed, convert: Callable[[Any], Any] | None = None) -> None:
        self.id = id
        self.computed = computed
        self.convert = convert

    @property
    def param_names(self) -> list[str]:
        """Names of the params the value depends on (the ``$live.params`` list)."""
        return self.computed.param_names

    def evaluate(self, values: dict[str, Any] | None = None, calls: dict | None = None) -> Any:
        """Result converted to the Python-side wire value (numpy arrays not yet stored).

        ``calls`` (optional) maps :meth:`Computed.call_key` to results already computed: bindings
        of the same function and arguments then call it once.
        """
        if calls is None or self.computed.func is None:
            result = self.computed.evaluate(values)
        else:
            key = self.computed.call_key(values)
            if key not in calls:
                calls[key] = self.computed.evaluate(values)
            result = calls[key]
        return self.convert(result) if self.convert is not None else result

    def encode(self, values: dict[str, Any] | None, store: BufferStore, calls: dict | None = None) -> Any:
        """Result as a JSON value whose arrays are ``$ref`` ids added to ``store``.

        Parameters
        ----------
        values : dict
            Param name -> value (missing params use their initial value).
        store : BufferStore
            Receives the arrays of the result.

        Returns
        -------
        Any
            Plain JSON (dicts, lists, numbers, strings, ``{"$ref": id}``).
        """
        from .document import Encoder

        return Encoder(store).value(self.evaluate(values, calls))

    def __repr__(self) -> str:
        return f"LiveBinding({self.id!r}, {self.computed!r})"
