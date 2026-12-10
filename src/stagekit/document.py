"""The document model: Deck, Slide, Step, Patch, the Element base class; JSON in and out.

A :class:`Deck` holds slides; a :class:`Slide` holds one tree of elements (its ``root`` is a
:class:`~stagekit.Column`) and a list of :class:`Step` s. Building the document walks the tree once:
names are assigned, params are collected, numpy arrays go to a
:class:`~stagekit.scene.buffers.BufferStore`, computed values become ``$live`` bindings.

The wire format is described in ``docs/contract.md`` and ``schema/document.schema.json``.
"""

from __future__ import annotations

import json
import math
import re
from collections.abc import Callable
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from typing import ClassVar
from typing import NamedTuple

import numpy as np

from ._contract import DEFAULT_EASE
from ._contract import DEFAULT_SIZE
from ._contract import DEFAULT_STEP_DURATION
from ._contract import DOCUMENT_VERSION
from ._contract import EASES
from ._contract import EFFECT_SIDES
from ._contract import EMPHASIS_EFFECTS
from ._contract import ENTER_EFFECTS
from ._contract import MODES
from ._contract import NAME_PATTERN
from ._contract import REQUIRED
from ._contract import SIDES
from ._contract import TRANSITIONS
from ._contract import TRIGGERS
from ._contract import Field
from ._contract import check
from ._contract import nullable
from ._contract import ref
from .params import Computed
from .params import LiveBinding
from .params import Param
from .params import Track
from .params import param_from_wire
from .scene.buffers import BufferStore
from .theme import Theme
from .theme import as_theme

__all__ = [
    "Element",
    "Patch",
    "Effect",
    "Step",
    "Slide",
    "Deck",
    "App",
    "Document",
    "Encoder",
    "Decoder",
    "COMMON_FIELDS",
    "check_name",
    "slide_stops",
    "last_stop",
    "stop_steps",
    "stop_schedule",
    "schedule_conflicts",
    "presence_problems",
    "hidden_elements",
]


def check_name(name: Any, what: str = "name") -> str:
    """Return ``name`` if it is a valid element / slide name, else raise ``ValueError``.

    Names start with a letter or underscore and hold letters, digits, ``_`` and ``-`` (no dots:
    a dot separates element and prop in step keys).

    Examples
    --------
    >>> check_name("mech")
    'mech'
    """
    if not isinstance(name, str) or not re.match(NAME_PATTERN, name):
        raise ValueError(f"{what} must match {NAME_PATTERN} (letters, digits, '_', '-'; no dots); got {name!r}")
    return name


def _box(value: Any) -> Any:
    if value is None or isinstance(value, (str, dict)):
        return value
    try:
        items = list(value)
    except TypeError:
        return value
    try:
        return [float(v) for v in items]
    except (TypeError, ValueError):
        return value


COMMON_FIELDS: tuple[Field, ...] = (
    Field(
        "visible",
        {"type": "boolean"},
        True,
        doc="Drawn or not (a hidden element keeps its layout space).",
        dynamic=True,
        settable=True,
        tween="switch",
    ),
    Field(
        "opacity",
        {"type": "number", "minimum": 0, "maximum": 1},
        1.0,
        doc="0..1.",
        dynamic=True,
        settable=True,
        tween="number",
    ),
    Field(
        "at",
        nullable(ref("Box")),
        None,
        doc="[x, y, w, h] on the logical canvas: taken out of the layout and placed there; null = layout.",
        dynamic=True,
        settable=True,
        tween="numbers",
        normalize=_box,
    ),
)


def is_dynamic(value: Any) -> bool:
    """True for Python values that become a dynamic value on the wire (array, Param, Track, Computed)."""
    return isinstance(value, (np.ndarray, Param, Track, Computed))


def plain(value: Any) -> Any:
    """Convert numpy scalars and arrays, tuples and sets to plain JSON-like Python values (recursively).

    Examples
    --------
    >>> plain((np.float32(1.5), [np.int64(2)]))
    [1.5, [2]]
    """
    if isinstance(value, np.ndarray):
        return value.tolist()
    if isinstance(value, np.bool_):
        return bool(value)
    if isinstance(value, np.integer):
        return int(value)
    if isinstance(value, np.floating):
        return float(value)
    if isinstance(value, (list, tuple)):
        return [plain(v) for v in value]
    if isinstance(value, dict):
        return {k: plain(v) for k, v in value.items()}
    return value


# ----------------------------------------------------------------------------------------------
# elements, patches, steps
# ----------------------------------------------------------------------------------------------


def unknown_keyword(owner: str, key: str, valid: Any, what: str = "keyword", listed: str = "valid") -> str:
    """The message for a misspelled keyword or prop: the valid names and the closest one.

    Examples
    --------
    >>> unknown_keyword("Equation()", "fokus", ["latex", "focus", "colors"])
    "Equation() has no keyword 'fokus' (did you mean 'focus'?); valid keywords: latex, focus, colors"
    """
    import difflib

    valid = list(valid)
    close = difflib.get_close_matches(key, valid, n=1, cutoff=0.6)
    hint = f" (did you mean {close[0]!r}?)" if close else ""
    return f"{owner} has no {what} {key!r}{hint}; {listed} {what}s: {', '.join(valid) or 'none'}"


def check_keywords(cls: type) -> None:
    """Make ``cls.__init__`` refuse unknown keyword arguments with :func:`unknown_keyword`'s message.

    Python's own error names neither the valid keywords nor the closest one. Applied to every
    element class (and :class:`~stagekit.Series`); the signature seen by ``inspect`` is unchanged.
    """
    import functools
    import inspect

    init = cls.__dict__.get("__init__")
    if init is None or getattr(init, "_checks_keywords", False):
        return
    parameters = list(inspect.signature(init).parameters.values())[1:]
    if any(p.kind is inspect.Parameter.VAR_KEYWORD for p in parameters):
        return
    names = [p.name for p in parameters if p.kind in (p.POSITIONAL_OR_KEYWORD, p.KEYWORD_ONLY)]

    @functools.wraps(init)
    def checked(self: Any, *args: Any, **kwargs: Any) -> None:
        for key in kwargs:
            if key not in names:
                raise TypeError(unknown_keyword(f"{cls.__name__}()", key, names))
        init(self, *args, **kwargs)

    checked._checks_keywords = True  # type: ignore[attr-defined]
    cls.__init__ = checked  # type: ignore[misc]


class Element:
    """Base class of every element (a node of a slide's tree).

    Subclasses set ``type`` (the wire ``type``), ``fields`` (their own props; the common props
    ``visible``, ``opacity`` and ``at`` are added) and ``container`` (whether they hold children).
    Construction validates every prop and fills in defaults; errors list the valid choices.

    Parameters
    ----------
    children : sequence of Element, optional
        Child elements (containers only).
    name : str, optional
        Unique name on the slide. Default: generated when the document is built
        (``"<type>-<n>"``, unique in the document).
    **props
        Prop values.
    """

    type: ClassVar[str] = ""
    fields: ClassVar[tuple[Field, ...]] = ()
    container: ClassVar[bool] = False

    def __init_subclass__(cls, **kwargs: Any) -> None:
        super().__init_subclass__(**kwargs)
        check_keywords(cls)

    def __init__(self, *children: Element, name: str | None = None, **props: Any) -> None:
        self.name = None if name is None else check_name(name, f"{type(self).__name__} name")
        if children and not self.container:
            raise TypeError(f"{type(self).__name__} takes no children")
        self.children: list[Element] = []
        for child in children:
            if not isinstance(child, Element):
                raise TypeError(
                    f"{type(self).__name__} children must be elements (Text, Viewer, Row, ...); "
                    f"got {type(child).__name__}"
                )
            self.children.append(child)
        fields = self.all_fields()
        for key in props:
            if key not in fields:
                raise TypeError(unknown_keyword(type(self).__name__, key, fields, "prop"))
        self.props: dict[str, Any] = {}
        for f in fields.values():
            value = props.get(f.name, f.default)
            if value is REQUIRED:
                raise TypeError(f"{type(self).__name__}: prop {f.name!r} is required")
            self.props[f.name] = self.check_prop(f, value)

    # -- fields -----------------------------------------------------------------------------------

    @classmethod
    def all_fields(cls) -> dict[str, Field]:
        """Own fields followed by the common fields, by name."""
        out = {f.name: f for f in cls.fields}
        for f in COMMON_FIELDS:
            out.setdefault(f.name, f)
        return out

    @classmethod
    def settable_fields(cls) -> dict[str, Field]:
        """Fields a step may set."""
        return {k: f for k, f in cls.all_fields().items() if f.settable}

    def _label(self) -> str:
        return f"{type(self).__name__}({self.name!r})" if self.name else type(self).__name__

    def check_prop(self, f: Field, value: Any) -> Any:
        """Validate one prop value (literal or dynamic) and return it normalised."""
        if is_dynamic(value):
            if not f.dynamic:
                dynamic = [k for k, g in self.all_fields().items() if g.dynamic]
                raise TypeError(
                    f"{self._label()}: prop {f.name!r} cannot be bound to a {type(value).__name__}; "
                    f"props that accept dynamic values: {', '.join(dynamic) or 'none'}"
                )
            return value
        return self.check_literal(f, value)

    def check_literal(self, f: Field, value: Any) -> Any:
        """Validate a literal prop value against the field schema and return it normalised."""
        if f.normalize is not None:
            value = f.normalize(value)
        value = plain(value)
        errors = check(f.schema, value, f"{self._label()} prop {f.name!r}")
        if errors:
            raise ValueError(errors[0])
        return value

    # -- steps ------------------------------------------------------------------------------------

    def set(self, **props: Any) -> Patch:
        """A patch for :meth:`Slide.step` that sets props of this element.

        Parameters
        ----------
        **props
            Settable prop -> literal value.

        Returns
        -------
        Patch

        Examples
        --------
        >>> from stagekit import Equation
        >>> eq = Equation(r"{{H}} = {{w}} L", name="eq")
        >>> eq.set(focus="H").props
        {'focus': 'H'}
        """
        if not props:
            raise TypeError(f"{self._label()}.set() needs at least one prop")
        fields = self.all_fields()
        settable = self.own_settable_fields()
        checked = {}
        for key, value in props.items():
            if key not in fields:
                raise TypeError(unknown_keyword(self._label(), key, settable, "prop", "settable"))
            if key not in settable:
                raise ValueError(
                    f"{self._label()}: prop {key!r} cannot be set by a step; settable props: {', '.join(settable)}"
                )
            if is_dynamic(value):
                raise TypeError(
                    f"{self._label()}: a step sets literal values; got a {type(value).__name__} for {key!r}"
                )
            checked[key] = self.check_patch_value(settable[key], value)
        return Patch(self, checked)

    def own_settable_fields(self) -> dict[str, Field]:
        """Fields a step may set on this element (a Shape: only those of its kind)."""
        return self.settable_fields()

    def check_patch_value(self, f: Field, value: Any) -> Any:
        """Validate a value set by a step (subclasses may accept partial values, e.g. a camera)."""
        return self.check_literal(f, value)

    def complete_patch_value(self, prop: str, previous: Any, value: Any) -> Any:
        """The complete state value after a patch (default: the patch value itself)."""
        return value

    # -- effects ----------------------------------------------------------------------------------

    def enter(self, effect: str = "fade", side: str | None = None) -> Effect:
        """An effect for :meth:`Slide.step` that brings this element in.

        An element whose first enter or exit on a slide is an enter is hidden on that slide until
        the step that enters it (no ``visible=False`` needed). Going back plays the effect
        backwards, which hides the element again.

        Parameters
        ----------
        effect : {"fade", "fly", "zoom", "wipe"}, optional
            ``fade``: opacity 0 to 1; ``fly``: moves in from outside the canvas; ``zoom``: grows
            from its centre while fading in; ``wipe``: the visible part grows from one side.
        side : {"left", "right", "top", "bottom"}, optional
            ``fly``: the side it comes from (default ``"bottom"``); ``wipe``: the side the visible
            part grows from (default ``"left"``). Other effects take no side.

        Returns
        -------
        Effect

        Examples
        --------
        >>> from stagekit import Deck, Text
        >>> s = Deck().slide("Effects")
        >>> note = Text("Comes in later", name="note")
        >>> _ = s.add(note)
        >>> step = s.step(note.enter("fly", side="left"), duration=0.8)
        >>> step.effects[0].side
        'left'
        """
        return Effect(self, "enter", effect, side)

    def exit(self, effect: str = "fade", side: str | None = None) -> Effect:
        """An effect for :meth:`Slide.step` that takes this element out: its :meth:`enter` played backwards.

        The element stays hidden on the slide after the step (until an enter). An element whose
        first enter or exit on a slide is an exit is shown from the start.

        Parameters
        ----------
        effect : {"fade", "fly", "zoom", "wipe"}, optional
            As for :meth:`enter`, backwards.
        side : {"left", "right", "top", "bottom"}, optional
            ``fly``: the side it leaves by (default ``"bottom"``); ``wipe``: the side the visible
            part shrinks to (default ``"left"``).

        Returns
        -------
        Effect

        Examples
        --------
        >>> from stagekit import Deck, Text
        >>> s = Deck().slide("Effects")
        >>> old = Text("Goes away", name="old")
        >>> _ = s.add(old)
        >>> _ = s.step(old.exit("wipe", side="right"))
        """
        return Effect(self, "exit", effect, side)

    def emphasize(self, effect: str = "pulse") -> Effect:
        """An effect for :meth:`Slide.step` that draws attention to this element without changing the state.

        Parameters
        ----------
        effect : {"pulse", "flash"}, optional
            ``pulse``: grows to 1.1 times its size about its centre and back; ``flash``: fades out
            and back in once.

        Returns
        -------
        Effect

        Examples
        --------
        >>> from stagekit import Deck, Equation
        >>> s = Deck().slide("Effects")
        >>> eq = Equation(r"{{H}} = {{w}} L", name="eq")
        >>> _ = s.add(eq)
        >>> _ = s.step(eq.emphasize("pulse"), duration=0.5)
        """
        return Effect(self, "emphasis", effect)

    # -- tree -------------------------------------------------------------------------------------

    def walk(self) -> Iterator[Element]:
        """This element and its descendants, depth first, in document order."""
        yield self
        for child in self.children:
            yield from child.walk()

    def params(self) -> list[Param]:
        """Params this element (not its children) refers to."""
        found: list[Param] = []
        _collect_params(self.props, found)
        return found

    # -- wire -------------------------------------------------------------------------------------

    def converter(self, prop: str) -> Callable[[Any], Any] | None:
        """How a computed result of ``prop`` becomes its wire value (default: unchanged)."""
        return None

    def wire_props(self, encoder: Encoder) -> dict:
        """The ``props`` object of this element's node."""
        return {key: encoder.value(value, convert=self.converter(key)) for key, value in self.props.items()}

    def to_node(self, encoder: Encoder) -> dict:
        """This element as a document node."""
        return {
            "type": self.type,
            "name": encoder.element_name(self),
            "props": self.wire_props(encoder),
            "children": [child.to_node(encoder) for child in self.children],
        }

    @classmethod
    def props_from_wire(cls, props: dict, decoder: Decoder) -> dict:
        """Python-side prop values from a node's props (default: decode dynamic values)."""
        return {key: decoder.value(value) for key, value in props.items()}

    @classmethod
    def from_node(cls, node: dict, decoder: Decoder) -> Element:
        """Rebuild an element (and its children) from a document node."""
        element_cls = ELEMENT_TYPES.get(node["type"])
        if element_cls is None:
            raise ValueError(f"unknown element type {node['type']!r}; valid types: {', '.join(ELEMENT_TYPES)}")
        element = element_cls.__new__(element_cls)
        element.name = node["name"]
        element.props = element_cls.props_from_wire(dict(node["props"]), decoder)
        element.children = [Element.from_node(child, decoder) for child in node.get("children", [])]
        element.after_from_wire()
        return element

    def after_from_wire(self) -> None:
        """Hook run after :meth:`from_node` filled ``name``, ``props`` and ``children``."""

    @property
    def __data__(self) -> dict:
        """A self-contained fragment: ``{"node", "params", "buffers"}`` (buffers base64)."""
        store = BufferStore()
        encoder = Encoder(store)
        encoder.assign_names([self])
        node = self.to_node(encoder)
        return {
            "node": node,
            "params": {name: p.to_wire() for name, p in encoder.params.items()},
            "buffers": store.to_json(),
        }

    @classmethod
    def __from_data__(cls, data: dict) -> Element:
        store = BufferStore.from_json(data.get("buffers", {}))
        params = {name: param_from_wire(name, entry) for name, entry in data.get("params", {}).items()}
        return Element.from_node(data["node"], Decoder(params, store))

    def __repr__(self) -> str:
        return self._label()

    def _repr_html_(self) -> str:
        """Notebook display (WP6): the element alone in an :class:`App`, as an iframe of the static export."""
        from .export.html import notebook_html

        return notebook_html(self)


# filled by stagekit.elements: wire type -> class
ELEMENT_TYPES: dict[str, type[Element]] = {}


def register_element(cls: type[Element]) -> type[Element]:
    """Class decorator: register an element class under its wire ``type``."""
    ELEMENT_TYPES[cls.type] = cls
    return cls


def _collect_params(value: Any, found: list[Param]) -> None:
    if isinstance(value, Param):
        if not any(p is value for p in found):
            found.append(value)
    elif isinstance(value, Track):
        _collect_params(value.param, found)
        if isinstance(value.values, list):
            _collect_params(value.values, found)
    elif isinstance(value, Computed):
        for p in value.params.values():
            _collect_params(p, found)
    elif isinstance(value, dict):
        for v in value.values():
            _collect_params(v, found)
    elif isinstance(value, (list, tuple)):
        for v in value:
            _collect_params(v, found)
    elif hasattr(value, "params") and callable(value.params) and not isinstance(value, type):
        # Series and other small holders expose params()
        for p in value.params():
            _collect_params(p, found)


class Patch:
    """What one step changes on one target: element props, or a param's value.

    Create patches with :meth:`Element.set` and :meth:`Param.set
    <stagekit.params.Param.set>`, and pass them to :meth:`Slide.step`.

    Parameters
    ----------
    target : Element or Param
        What is changed.
    props : dict
        Element prop -> value, or ``{"value": v}`` for a param.
    """

    def __init__(self, target: Element | Param, props: dict[str, Any]) -> None:
        if not isinstance(target, (Element, Param)):
            raise TypeError(f"Patch target must be an Element or a Param; got {type(target).__name__}")
        self.target = target
        self.props = dict(props)

    def __repr__(self) -> str:
        name = self.target.name if isinstance(self.target, Param) else self.target._label()
        return f"Patch({name}, {self.props})"


def _moves_canvas_content(element: Element) -> Element | None:
    """A descendant placed in canvas coordinates (``at`` or a canvas shape), or None."""
    for child in element.walk():
        if child is element:
            continue
        if child.props.get("at") is not None or getattr(child, "on_canvas", False):
            return child
    return None


def _transition_seconds(transition: str, tokens: dict) -> float:
    """Seconds a slide transition plays: ``none`` 0, ``morph`` theme morph-duration, else transition-duration."""
    if transition == "none":
        return 0.0
    return float(tokens["morph-duration"] if transition == "morph" else tokens["transition-duration"])


def _canvas_shape_in(container: Element) -> Element | None:
    """A canvas shape (line, arrow, polygon, callout, highlight) among the descendants of ``container``, or None."""
    for child in container.walk():
        if child is not container and getattr(child, "on_canvas", False):
            return child
    return None


def _placed_container_problem(container: Element) -> str | None:
    """The message refusing a container placed with ``at`` that holds a canvas shape, or None."""
    if not container.children:
        return None
    shape = _canvas_shape_in(container)
    if shape is None:
        return None
    return (
        f"{shape._label()} is a canvas shape (drawn in canvas coordinates wherever it is added) inside "
        f"{container._label()}, which is placed with at=: it would be offset by the container's box and "
        f"clipped to it; add it to the slide itself (slide.add(...)), not to the container"
    )


class Effect(Patch):
    """An effect of a step on one element: an enter, an exit or an emphasis.

    Create effects with :meth:`Element.enter`, :meth:`Element.exit` and :meth:`Element.emphasize`
    and pass them to :meth:`Slide.step` with the patches. An effect plays over its step's
    ``duration`` with its ``ease`` and animates only the element's wrapper (``transform``,
    ``opacity``, ``clip-path``); going back plays it backwards.

    Parameters
    ----------
    target : Element
        The element (not a Connector).
    kind : {"enter", "exit", "emphasis"}
        What the effect does to the element's presence: shows it, hides it, or neither.
    effect : {"fade", "fly", "zoom", "wipe", "pulse", "flash"}
        ``fade``, ``fly``, ``zoom``, ``wipe`` for enter and exit; ``pulse``, ``flash`` for emphasis.
    side : {"left", "right", "top", "bottom"}, optional
        For ``fly`` (default ``"bottom"``) and ``wipe`` (default ``"left"``) only.

    Examples
    --------
    >>> from stagekit import Text
    >>> Effect(Text("a", name="a"), "enter", "wipe").side
    'left'
    """

    def __init__(self, target: Element, kind: str, effect: str, side: str | None = None) -> None:
        if not isinstance(target, Element):
            raise TypeError(f"an effect's target must be an element; got {type(target).__name__}")
        if target.type == "connector":
            raise TypeError(
                f"{target._label()}: a Connector takes no effects (it is drawn over the slide); give it "
                "opacity=0 and a step connector.set(opacity=1), or draw an Arrow shape and give that effects"
            )
        choices = {"enter": ENTER_EFFECTS, "exit": ENTER_EFFECTS, "emphasis": EMPHASIS_EFFECTS}
        if kind not in choices:
            raise ValueError(f"effect kind must be one of 'enter', 'exit', 'emphasis'; got {kind!r}")
        if effect not in choices[kind]:
            what = "emphasize" if kind == "emphasis" else kind
            raise ValueError(
                f"{target._label()}.{what}(): unknown effect {effect!r}; valid effects: {', '.join(choices[kind])}"
            )
        if effect in EFFECT_SIDES:
            side = EFFECT_SIDES[effect] if side is None else side
            if side not in SIDES:
                raise ValueError(f"{target._label()}: {effect} side must be one of {', '.join(SIDES)}; got {side!r}")
        elif side is not None:
            raise ValueError(
                f"{target._label()}: effect {effect!r} takes no side (only {', '.join(EFFECT_SIDES)} do); got {side!r}"
            )
        if effect in ("fly", "zoom", "pulse") and target.container:
            inner = _moves_canvas_content(target)
            if inner is not None:
                raise ValueError(
                    f"{target._label()}: a {effect} would move {inner._label()}, which is placed in canvas "
                    "coordinates (at=, or a line, arrow, polygon, callout or highlight); give the effect to the "
                    "children instead, or use fade or wipe"
                )
        super().__init__(target, {})
        self.kind = kind
        self.effect = effect
        self.side = side

    def __repr__(self) -> str:
        side = f", side={self.side!r}" if self.side else ""
        return f"Effect({self.target._label()}, {self.kind!r}, {self.effect!r}{side})"


class Step:
    """One step of a slide: patches and effects applied together, tweened over ``duration`` seconds.

    Create steps with :meth:`Slide.step`. A ``click`` step starts a new stop (a click of the
    presenter); ``with`` and ``after`` steps belong to the stop of the click step before them and
    play by themselves.

    Parameters
    ----------
    patches : list of Patch or Effect
        Element and param patches and element effects, in order.
    duration : float, optional
        Seconds.
    ease : {"linear", "in", "out", "inOut"}, optional
        Easing curve.
    trigger : {"click", "with", "after"}, optional
        ``click``: waits for the next click; ``with``: starts when the previous step starts;
        ``after``: starts when the previous step ends.
    delay : float, optional
        Seconds added to the start (after the click, or after the start or end of the previous step).
    """

    def __init__(
        self,
        patches: list[Patch],
        duration: float = DEFAULT_STEP_DURATION,
        ease: str = DEFAULT_EASE,
        trigger: str = "click",
        delay: float = 0.0,
    ) -> None:
        if ease not in EASES:
            raise ValueError(f"step ease must be one of {', '.join(repr(e) for e in EASES)}; got {ease!r}")
        if isinstance(duration, bool) or not isinstance(duration, (int, float)) or not duration >= 0:
            raise ValueError(f"step duration must be a number of seconds >= 0; got {duration!r}")
        if trigger not in TRIGGERS:
            raise ValueError(f"step trigger must be one of {', '.join(repr(t) for t in TRIGGERS)}; got {trigger!r}")
        if isinstance(delay, bool) or not isinstance(delay, (int, float)) or not 0 <= delay < float("inf"):
            raise ValueError(f"step delay must be a number of seconds >= 0; got {delay!r}")
        if not patches:
            raise ValueError("a step needs at least one patch, effect or param value")
        self.patches = list(patches)
        self.duration = float(duration)
        self.ease = ease
        self.trigger = trigger
        self.delay = float(delay)
        keys: set[tuple[int, str]] = set()
        for patch in self.patches:
            props = ["$effect"] if isinstance(patch, Effect) else list(patch.props)
            for prop in props:
                key = (id(patch.target), prop)
                if key in keys:
                    if prop == "$effect":
                        raise ValueError(f"a step gives {patch.target._label()} two effects; use two steps")
                    raise ValueError(f"a step sets {patch!r} prop {prop!r} twice")
                keys.add(key)

    @property
    def effects(self) -> list[Effect]:
        """The effects of the step, in order."""
        return [p for p in self.patches if isinstance(p, Effect)]

    def __repr__(self) -> str:
        timing = "" if self.trigger == "click" else f", trigger={self.trigger!r}"
        timing += f", delay={self.delay}" if self.delay else ""
        return f"Step({self.patches}, duration={self.duration}, ease={self.ease!r}{timing})"


# ----------------------------------------------------------------------------------------------
# stops, schedules and presence (docs/contract.md section 5)
# ----------------------------------------------------------------------------------------------

_EPSILON = 1e-9


def _steps_of(slide: Any) -> list:
    return slide.steps if isinstance(slide, Slide) else slide["steps"]


def _timing(step: Any) -> tuple[str, float, float]:
    """``(trigger, delay, duration)`` of a Step or a wire step."""
    if isinstance(step, Step):
        return step.trigger, step.delay, step.duration
    return step.get("trigger", "click"), float(step.get("delay", 0.0)), float(step["duration"])


def slide_stops(slide: Slide | dict) -> list[list[int]]:
    """The stops of a slide: for each stop, the 0-based indices of its steps.

    A stop is a ``click`` step and the ``with`` / ``after`` steps that follow it. Steps before the
    first click step form stop 0 (empty when the first step is a click step), which plays when the
    slide is entered forward. Stop 0 always exists, so a slide has ``len(stops)`` positions,
    ``0 .. len(stops) - 1``. Every position in stagekit (the URL hash, the notes window, ``shot
    --step``, ``sheet``, ``check``, print) counts stops; a slide whose steps are all ``click`` steps
    has one stop per step, as in version 0.1.

    Parameters
    ----------
    slide : Slide or dict
        A slide, or a slide of a document (its ``steps`` read ``trigger``, default ``"click"``).

    Returns
    -------
    list of list of int

    Examples
    --------
    >>> after, click, with_ = {"duration": 1, "trigger": "after"}, {"duration": 1}, {"duration": 1, "trigger": "with"}
    >>> slide_stops({"steps": [after, click, with_]})
    [[0], [1, 2]]
    >>> slide_stops({"steps": [{"duration": 1}, {"duration": 1}]})
    [[], [0], [1]]
    """
    stops: list[list[int]] = [[]]
    for index, step in enumerate(_steps_of(slide)):
        if _timing(step)[0] == "click":
            stops.append([index])
        else:
            stops[-1].append(index)
    return stops


def last_stop(slide: Slide | dict) -> int:
    """The last position of a slide: its number of click steps (``len(steps)`` when every step is a click step).

    Examples
    --------
    >>> last_stop({"steps": [{"duration": 1}, {"duration": 1, "trigger": "with"}]})
    1
    """
    return len(slide_stops(slide)) - 1


def stop_steps(slide: Slide | dict, stop: int) -> int:
    """How many steps are applied at position ``stop`` (the state of the slide is ``state(stop_steps)``).

    Examples
    --------
    >>> stop_steps({"steps": [{"duration": 1, "trigger": "with"}, {"duration": 1}, {"duration": 1}]}, 1)
    2
    """
    stops = slide_stops(slide)
    if isinstance(stop, bool) or not isinstance(stop, int) or not 0 <= stop < len(stops):
        raise ValueError(f"stop must be 0..{len(stops) - 1}; got {stop!r}")
    return sum(len(s) for s in stops[: stop + 1])


def stop_schedule(steps: list) -> list[tuple[float, float]]:
    """Start and end of each step of one stop, in seconds from the start of the stop.

    The first step starts at its ``delay``; a ``with`` step starts ``delay`` after the start of the
    step before it, an ``after`` step ``delay`` after its end. The stop's duration is the largest
    end (0 for an empty stop).

    Parameters
    ----------
    steps : list
        The steps of one stop, in order: Steps, wire steps, or ``(trigger, delay, duration)`` tuples.

    Returns
    -------
    list of (float, float)

    Examples
    --------
    >>> stop_schedule([("click", 0.0, 1.0), ("with", 0.5, 1.0), ("after", 0.0, 2.0)])
    [(0.0, 1.0), (0.5, 1.5), (1.5, 3.5)]
    """
    out: list[tuple[float, float]] = []
    for step in steps:
        trigger, delay, duration = step if isinstance(step, tuple) else _timing(step)
        if not out:
            start = delay
        elif trigger == "with":
            start = out[-1][0] + delay
        else:
            start = out[-1][1] + delay
        out.append((start, start + duration))
    return out


def schedule_conflicts(schedule: list[tuple[float, float]], keys: list[list]) -> list[tuple[int, int, Any]]:
    """Pairs of steps of one stop that tween the same key at overlapping times.

    Two steps conflict on a key both set (a param, an element prop, or an element's effect) when
    they start at the same time or their intervals overlap by more than an instant. A step that
    starts exactly when the other ends does not conflict.

    Returns
    -------
    list of (int, int, key)
        ``(earlier step, later step, key)`` with step indices into ``schedule``.

    Examples
    --------
    >>> schedule_conflicts([(0.0, 1.0), (0.5, 1.5), (1.5, 2.0)], [["x"], ["x"], ["x"]])
    [(0, 1, 'x')]
    """
    out = []
    for b in range(len(schedule)):
        for a in range(b):
            (sa, ea), (sb, eb) = schedule[a], schedule[b]
            if abs(sa - sb) < _EPSILON or (sa < eb - _EPSILON and sb < ea - _EPSILON):
                out.extend((a, b, key) for key in keys[b] if key in keys[a])
    return out


def hidden_elements(slide: dict, steps: int) -> list[str]:
    """Names of the elements of a document slide that effects hide after ``steps`` steps (``state(steps)``).

    An element is hidden before its first effect when that effect (emphases aside) is an enter;
    each enter shows it and each exit hides it. Elements without effects are never hidden by
    effects (their ``visible`` prop is separate).

    Examples
    --------
    >>> slide = {"steps": [{"duration": 1, "effects": [{"element": "a", "kind": "enter"}]}]}
    >>> hidden_elements(slide, 0), hidden_elements(slide, 1)
    (['a'], [])
    """
    kinds: dict[str, list[str]] = {}
    for step in slide["steps"]:
        for effect in step.get("effects", []):
            kinds.setdefault(effect["element"], []).append(effect["kind"])
    hidden = {}
    for name, sequence in kinds.items():
        first = next((k for k in sequence if k != "emphasis"), None)
        hidden[name] = first == "enter"
    for step in slide["steps"][:steps]:
        for effect in step.get("effects", []):
            if effect["kind"] != "emphasis":
                hidden[effect["element"]] = effect["kind"] == "exit"
    return [name for name, value in hidden.items() if value]


def presence_problems(effects: list[tuple[int, str]], label: str) -> list[str]:
    """Problems of one element's effects on one slide, given as ``(step number, kind)`` in step order.

    The element is hidden before its first effect when that effect (ignoring emphases) is an enter,
    else shown; an enter shows it, an exit hides it. Entering a shown element, exiting a hidden
    one, and emphasizing a hidden one are problems.

    Examples
    --------
    >>> presence_problems([(1, "enter"), (2, "emphasis"), (3, "exit")], "Text('a')")
    []
    >>> presence_problems([(1, "emphasis"), (2, "enter")], "Text('a')")[0].split(";")[0]
    "step 1 emphasizes Text('a'), which is hidden then (before its first enter, in step 2)"
    """
    first = next(((number, kind) for number, kind in effects if kind != "emphasis"), None)
    shown = first is None or first[1] != "enter"
    why = "shown from the start (its first enter or exit is an exit)" if shown else ""
    last: int | None = None
    problems = []
    for number, kind in effects:
        if last is not None:
            hidden_why = f"exited in step {last}"
        else:  # hidden from the start: the first enter or exit is an enter
            hidden_why = f"before its first enter, in step {first[0] if first else '?'}"
        if kind == "enter":
            if shown:
                reason = f"entered in step {last}" if last is not None else why
                problems.append(f"step {number} enters {label}, which is already shown ({reason}); exit it first")
            shown, last = True, number
        elif kind == "exit":
            if not shown:
                problems.append(f"step {number} exits {label}, which is hidden then ({hidden_why}); enter it first")
            shown, last = False, number
        elif not shown:
            problems.append(
                f"step {number} emphasizes {label}, which is hidden then ({hidden_why}); emphasize it after it entered"
            )
    return problems


# ----------------------------------------------------------------------------------------------
# slides and decks
# ----------------------------------------------------------------------------------------------


def _seconds(value: Any, what: str, zero: bool) -> float | None:
    """None, or a finite number of seconds (>= 0 when ``zero``, else > 0) as a float."""
    if value is None:
        return None
    ok = isinstance(value, (int, float, np.integer, np.floating)) and not isinstance(value, (bool, np.bool_))
    if not ok or not (float(value) >= 0 if zero else float(value) > 0) or float(value) == float("inf"):
        raise ValueError(f"{what} must be a number of seconds {'>= 0' if zero else '> 0'} or None; got {value!r}")
    return float(value)


class Slide:
    """One slide: a title, notes, a tree of elements and steps.

    Create slides with :meth:`Deck.slide`.

    Parameters
    ----------
    title : str, optional
        Shown at the top of the slide; empty = no title bar.
    notes : str, optional
        Speaker notes (Markdown).
    transition : {"none", "fade", "slide", "morph"}, optional
        How the deck enters this slide (from either direction).
    name : str, optional
        Slide name (default ``slide-<n>``). Usable in the URL hash.
    params : dict, optional
        Param (or param name) -> value set when the slide is entered, before its steps.
    advance : float, optional
        Seconds after the slide's last stop has finished playing (or after arriving on it) at which
        the deck goes on to the next slide by itself; default: wait for a click.
    time : float, optional
        Planned seconds on this slide; the presenter view compares the time spent with it.

    Examples
    --------
    >>> from stagekit import Deck, Text
    >>> deck = Deck("Talk")
    >>> s = deck.slide("Intro", time=60)
    >>> _ = s.add(Text("Hello", name="hello"))
    >>> _ = s.step(s["hello"].set(opacity=0.5))
    """

    def __init__(
        self,
        title: str = "",
        notes: str = "",
        transition: str = "fade",
        name: str | None = None,
        params: dict | None = None,
        advance: float | None = None,
        time: float | None = None,
    ) -> None:
        from .elements import Column

        if not isinstance(title, str):
            raise TypeError(f"slide title must be a string; got {title!r}")
        if not isinstance(notes, str):
            raise TypeError(f"slide notes must be a string; got {notes!r}")
        if transition not in TRANSITIONS:
            raise ValueError(
                f"slide transition must be one of {', '.join(repr(t) for t in TRANSITIONS)}; got {transition!r}"
            )
        self.title = title
        self.notes = notes
        self.transition = transition
        self.advance = _seconds(advance, "slide advance", zero=True)
        self.time = _seconds(time, "slide time", zero=False)
        self.name = None if name is None else check_name(name, "slide name")
        self.root: Element = Column()
        self.steps: list[Step] = []
        self.deck: Deck | None = None
        self.params: dict[Param | str, Any] = {}
        for key, value in (params or {}).items():
            if isinstance(key, Param):
                self.params[key] = key.check_value(value)
            elif isinstance(key, str):
                self.params[key] = plain(value)
            else:
                raise TypeError(f"slide params keys must be Params or param names; got {key!r}")

    # -- content ----------------------------------------------------------------------------------

    def add(self, *elements: Element) -> Slide:
        """Append elements to the slide's root column and return the slide."""
        for element in elements:
            if not isinstance(element, Element):
                raise TypeError(f"Slide.add takes elements (Text, Viewer, Row, ...); got {type(element).__name__}")
        for element in elements:
            for inner in element.walk():
                if inner.props.get("at") is not None:
                    problem = _placed_container_problem(inner)
                    if problem:
                        raise ValueError(problem)
        self.root.children.extend(elements)
        try:
            self.check_names()
        except ValueError:
            del self.root.children[len(self.root.children) - len(elements) :]
            raise
        return self

    def elements(self) -> Iterator[Element]:
        """Every element of the slide (root included), depth first."""
        return self.root.walk()

    def check_names(self) -> None:
        """Raise ``ValueError`` if an element appears twice or two elements share a name."""
        seen: dict[int, Element] = {}
        names: dict[str, Element] = {}
        for element in self.elements():
            if id(element) in seen:
                raise ValueError(f"{element._label()} is added twice to slide {self._label()}")
            seen[id(element)] = element
            if element.name is not None:
                other = names.get(element.name)
                if other is not None:
                    raise ValueError(
                        f"duplicate name {element.name!r} on slide {self._label()}: {other._label()} and "
                        f"{type(element).__name__}; names must be unique on a slide"
                    )
                names[element.name] = element

    def __getitem__(self, name: str) -> Element:
        """The element named ``name`` on this slide."""
        for element in self.elements():
            if element.name == name:
                return element
        names = [e.name for e in self.elements() if e.name]
        raise KeyError(
            f"no element named {name!r} on slide {self._label()}; named elements: {', '.join(names) or 'none'}"
        )

    def _label(self) -> str:
        return repr(self.name or self.title or "untitled")

    # -- steps ------------------------------------------------------------------------------------

    def known_params(self) -> dict[str, Param]:
        """Params reachable from this slide's deck (or this slide when it has no deck), by name."""
        slides = self.deck.slides if self.deck is not None else [self]
        return _params_of(slides)

    def step(
        self,
        *patches: Patch,
        duration: float = DEFAULT_STEP_DURATION,
        ease: str = DEFAULT_EASE,
        trigger: str = "click",
        delay: float = 0.0,
        **params: Any,
    ) -> Step:
        """Add a step: element patches, element effects and param values applied together.

        A ``click`` step waits for the presenter's click and starts a new stop; ``with`` and
        ``after`` steps join the stop of the click step before them and play by themselves (steps
        before the first click step play when the slide is entered forward). Going back plays the
        whole stop backwards.

        Parameters
        ----------
        *patches : Patch or Effect
            From :meth:`Element.set`, :meth:`Param.set <stagekit.params.Param.set>`,
            :meth:`Element.enter`, :meth:`Element.exit` and :meth:`Element.emphasize`.
        duration : float, optional
            Seconds of the tween.
        ease : {"linear", "in", "out", "inOut"}, optional
            Easing curve.
        trigger : {"click", "with", "after"}, optional
            ``click``: starts on the next click; ``with``: together with the previous step;
            ``after``: when the previous step has ended.
        delay : float, optional
            Seconds to wait before starting (after the click, or after the previous step started
            or ended).
        **params
            Param name -> target value (the param must already be used in the deck; otherwise
            pass ``param.set(value)``).

        Returns
        -------
        Step

        Examples
        --------
        >>> from stagekit import Deck, Controls, Text, Time
        >>> t = Time("increment", frames=121)
        >>> s = Deck().slide()
        >>> note = Text("Watch the hinge", name="note")
        >>> _ = s.add(Controls(t), note)
        >>> step = s.step(increment=t.end, duration=3)
        >>> step = s.step(note.enter("fade"), trigger="with", delay=1.0)
        """
        items = list(patches)
        for patch in items:
            if not isinstance(patch, Patch):
                raise TypeError(
                    f"Slide.step takes patches (element.set(...), param.set(...)), effects (element.enter(...), "
                    f"element.exit(...), element.emphasize(...)) and param=value keywords; got {type(patch).__name__}"
                )
        if params:
            known = self.known_params()
            for name, value in params.items():
                param = known.get(name)
                if param is None:
                    raise ValueError(
                        f"unknown param {name!r} in step of slide {self._label()}; known params: "
                        f"{', '.join(known) or 'none'} (or pass a Param patch: param.set(value))"
                    )
                items.append(param.set(value))
        for patch in items:
            if (
                isinstance(patch.target, Element)
                and not isinstance(patch, Effect)
                and patch.props.get("at") is not None
            ):
                problem = _placed_container_problem(patch.target)
                if problem:
                    raise ValueError(problem)
        step = Step(items, duration=duration, ease=ease, trigger=trigger, delay=delay)
        problems = self._check_steps([*self.steps, step])
        if problems:
            raise ValueError(problems[0])
        self.steps.append(step)
        return step

    def _check_steps(self, steps: list[Step]) -> list[str]:
        """Problems of effects (presence) and of overlapping steps in one stop, for these steps."""
        problems: list[str] = []
        sequences: dict[int, list[tuple[int, str]]] = {}
        targets: dict[int, Element] = {}
        for number, step in enumerate(steps, start=1):
            for effect in step.effects:
                sequences.setdefault(id(effect.target), []).append((number, effect.kind))
                targets[id(effect.target)] = effect.target
        for key, sequence in sequences.items():
            problems += presence_problems(sequence, targets[key]._label())
        stops = slide_stops({"steps": steps})
        for stop in stops:
            schedule = stop_schedule([steps[i] for i in stop])
            keys: list[list] = []
            labels: dict[Any, str] = {}
            for i in stop:
                step_keys = []
                for patch in steps[i].patches:
                    target = patch.target
                    if isinstance(patch, Effect):
                        key = (id(target), "$effect")
                        labels[key] = f"an effect of {target._label()}"
                    elif isinstance(target, Param):
                        key = ("param", target.name)
                        labels[key] = f"param {target.name!r}"
                    else:
                        for prop in patch.props:
                            key = (id(target), prop)
                            labels[key] = f"{target._label()} prop {prop!r}"
                            step_keys.append(key)
                        continue
                    step_keys.append(key)
                keys.append(step_keys)
            for a, b, key in schedule_conflicts(schedule, keys):
                (sa, ea), (sb, eb) = schedule[a], schedule[b]
                problems.append(
                    f"steps {stop[a] + 1} and {stop[b] + 1} of slide {self._label()} both play {labels[key]} at "
                    f"overlapping times ({sa:g}-{ea:g} s and {sb:g}-{eb:g} s from the start of their stop); "
                    f"give step {stop[b] + 1} trigger='after' or a delay of at least "
                    f"{steps[stop[b]].delay + ea - sb:g} s"
                )
        return problems


def _params_of(slides: list[Slide]) -> dict[str, Param]:
    found: list[Param] = []
    for slide in slides:
        for key in slide.params:
            if isinstance(key, Param):
                _collect_params(key, found)
        for element in slide.elements():
            for p in element.params():
                _collect_params(p, found)
        for step in slide.steps:
            for patch in step.patches:
                if isinstance(patch.target, Param):
                    _collect_params(patch.target, found)
    out: dict[str, Param] = {}
    for p in found:
        out.setdefault(p.name, p)
    return out


class Document(NamedTuple):
    """A built document: the JSON data, its buffers, and its live bindings.

    Attributes
    ----------
    data : dict
        The document. Its ``buffers`` entries hold ``dtype`` and ``shape`` only; use
        :meth:`to_dict` for the complete document.
    buffers : BufferStore
        The arrays referenced by ``{"$ref": id}``.
    live : dict[str, LiveBinding]
        ``$live`` id -> binding (the Python function behind it).
    bake : dict or None
        The deck's default bake grid (``Deck(bake=...)``): used by ``save``, ``build``, ``check``,
        ``shot`` and ``sheet`` when they are given none. Not part of the JSON document.
    """

    data: dict
    buffers: BufferStore
    live: dict[str, LiveBinding]
    bake: dict | None = None

    def to_dict(self, buffers: str = "base64", url_prefix: str = "") -> dict:
        """The complete document.

        Parameters
        ----------
        buffers : {"base64", "url"}, optional
            Embed buffer bytes, or reference sidecar files ``<url_prefix><id>.bin``.
        url_prefix : str, optional
            Prefix of sidecar URLs.
        """
        data = dict(self.data)
        data["buffers"] = self.buffers.to_json(mode=buffers, url_prefix=url_prefix, ids=list(self.data["buffers"]))
        return data


class Encoder:
    """Turns Python values into wire values while a document is built.

    Parameters
    ----------
    store : BufferStore
        Receives every numpy array (written as ``{"$ref": id}``).
    """

    def __init__(self, store: BufferStore) -> None:
        self.store = store
        self.params: dict[str, Param] = {}
        self.live: dict[str, LiveBinding] = {}
        self.names: dict[int, str] = {}
        self._live_ids: dict[int, str] = {}
        self._keep: list[Any] = []

    # -- names ------------------------------------------------------------------------------------

    def assign_names(self, roots: list[Element], slides: list[Slide] | None = None) -> None:
        """Give every element of the trees a name: its own, or ``"<type>-<n>"`` unique in the document."""
        elements: list[Element] = []
        seen: set[int] = set()
        for root in roots:
            for element in root.walk():
                if id(element) not in seen:
                    seen.add(id(element))
                    elements.append(element)
        taken = {e.name for e in elements if e.name is not None}
        counts: dict[str, int] = {}
        for element in elements:
            self._keep.append(element)
            if element.name is not None:
                self.names[id(element)] = element.name
                continue
            n = counts.get(element.type, 0)
            while True:
                n += 1
                candidate = f"{element.type}-{n}"
                if candidate not in taken:
                    break
            counts[element.type] = n
            taken.add(candidate)
            self.names[id(element)] = candidate

    def element_name(self, element: Element | str) -> str:
        """The wire name of an element (a string passes through)."""
        if isinstance(element, str):
            return element
        try:
            return self.names[id(element)]
        except KeyError:
            raise ValueError(f"{element._label()} is referenced but not on any slide of the document") from None

    # -- params -----------------------------------------------------------------------------------

    def param(self, param: Param) -> str:
        """Register a param and return its name. Two different params may not share a name."""
        other = self.params.get(param.name)
        if other is None:
            self.params[param.name] = param
        elif other is not param and other.to_wire() != param.to_wire():
            raise ValueError(
                f"two different params are named {param.name!r}: {other!r} and {param!r}; param names must be unique"
            )
        return param.name

    # -- values -----------------------------------------------------------------------------------

    def value(self, value: Any, convert: Callable[[Any], Any] | None = None) -> Any:
        """The wire form of a Python value.

        numpy arrays -> ``{"$ref"}``; Param -> ``{"$param"}``; Track -> ``{"$track"}``;
        Computed -> ``{"$live"}`` (registered with ``convert`` applied to its results; Track samples
        given as a list are converted with ``convert`` too); dicts and lists recursively; numpy
        scalars to Python numbers. Non-finite floats are an error.
        """
        if isinstance(value, np.ndarray):
            return {"$ref": self.store.add(value)}
        if isinstance(value, Param):
            return {"$param": self.param(value)}
        if isinstance(value, Track):
            return {"$track": self.track(value, convert)}
        if isinstance(value, Computed):
            return {"$live": {"id": self.live_binding(value, convert), "params": value.param_names}}
        if isinstance(value, dict):
            return {str(k): self.value(v) for k, v in value.items()}
        if isinstance(value, (list, tuple)):
            return [self.value(v) for v in value]
        if isinstance(value, (np.bool_, bool)):
            return bool(value)
        if isinstance(value, (np.integer, int)):
            return int(value)
        if isinstance(value, (np.floating, float)):
            value = float(value)
            if value != value or value in (float("inf"), float("-inf")):
                raise ValueError("non-finite number (NaN or infinity) cannot be written to the document")
            return value
        if value is None or isinstance(value, str):
            return value
        if isinstance(value, Element):
            raise TypeError(f"{value._label()} is an element; elements go in the tree, not in props")
        raise TypeError(f"cannot write a {type(value).__name__} to the document: {value!r}")

    def track(self, track: Track, convert: Callable[[Any], Any] | None = None) -> dict:
        """The body of a ``$track``."""
        if isinstance(track.values, np.ndarray):
            values: Any = self.value(track.values)
        else:
            values = [self.value(convert(v) if convert is not None else v) for v in track.values]
        return {
            "param": self.param(track.param),
            "at": [float(a) for a in track.at],
            "values": values,
            "interp": track.interp,
        }

    def live_binding(self, computed: Computed, convert: Callable[[Any], Any] | None = None) -> str:
        """Register a computed value and return its ``$live`` id."""
        key = id(computed)
        if key in self._live_ids:
            return self._live_ids[key]
        for p in computed.params.values():
            self.param(p)
        if computed.id is not None:
            if computed.id in self.live:
                raise ValueError(f"two computed values share the id {computed.id!r}")
            live_id = computed.id
        else:
            n = len(self.live)
            while True:
                n += 1
                live_id = f"live-{n}"
                if live_id not in self.live:
                    break
        self._live_ids[key] = live_id
        self._keep.append(computed)
        self.live[live_id] = LiveBinding(live_id, computed, convert)
        return live_id


class Decoder:
    """Turns wire values back into Python values (inverse of :class:`Encoder`).

    Parameters
    ----------
    params : dict[str, Param]
        The document's params by name.
    store : BufferStore
        The document's buffers.
    """

    def __init__(self, params: dict[str, Param], store: BufferStore) -> None:
        self.params = params
        self.store = store
        self._live: dict[str, Computed] = {}

    def param(self, name: str) -> Param:
        """The param named ``name``."""
        try:
            return self.params[name]
        except KeyError:
            raise ValueError(f"unknown param {name!r}; params: {', '.join(self.params) or 'none'}") from None

    def value(self, value: Any) -> Any:
        """The Python form of a wire value."""
        if isinstance(value, dict):
            if len(value) == 1:
                key = next(iter(value))
                if key == "$ref":
                    return self.store.get(value["$ref"])
                if key == "$param":
                    return self.param(value["$param"])
                if key == "$track":
                    body = value["$track"]
                    values = body["values"]
                    values = self.value(values) if isinstance(values, dict) else [self.value(v) for v in values]
                    at = body["at"]
                    at = self.value(at) if isinstance(at, dict) else at
                    return Track(self.param(body["param"]), values, at=at, interp=body["interp"])
                if key == "$live":
                    body = value["$live"]
                    if body["id"] not in self._live:
                        params = {name: self.param(name) for name in body["params"]}
                        self._live[body["id"]] = Computed(None, params, id=body["id"])
                    return self._live[body["id"]]
            return {k: self.value(v) for k, v in value.items()}
        if isinstance(value, list):
            return [self.value(v) for v in value]
        return value


def _bake_grid(bake: Any) -> dict | None:
    """A bake grid with param names as keys (Params accepted), checked for its shape only."""
    if bake is None:
        return None
    if not isinstance(bake, dict):
        raise TypeError(f"bake must be a dict: param name -> number of samples or sample values; got {bake!r}")
    out: dict[str, Any] = {}
    for key, value in bake.items():
        name = key.name if isinstance(key, Param) else key
        if not isinstance(name, str):
            raise TypeError(f"bake keys must be param names or Params; got {key!r}")
        if not (isinstance(value, (int, list, tuple)) and not isinstance(value, bool)):
            raise TypeError(f"bake[{name!r}] must be a number of samples or a list of values; got {value!r}")
        out[name] = list(value) if isinstance(value, tuple) else value
    return out


class Deck:
    """A presentation: slides, params, a theme, on a fixed logical canvas.

    Parameters
    ----------
    title : str, optional
        Document title (the browser tab).
    theme : str or Theme or dict, optional
        ``"light"`` (default), ``"dark"``, a :class:`~stagekit.Theme`, or ``{"base": ..., **tokens}``.
    size : tuple of int, optional
        Logical canvas ``(width, height)`` in px; the runtime scales it to the window.
    bake : dict, optional
        The default bake grid of the deck's computed values: param name (or Param) -> number of
        samples or the sample values, as for :meth:`save`. Used by ``save()``, by the commands
        ``build``, ``check``, ``shot`` and ``sheet`` and by the exports ``pdf``, ``video`` and ``pptx``
        (commands and functions) whenever they are given no bake of their own; ``serve()`` ignores
        it (live values are computed live).
    loop : bool, optional
        After the last slide comes the first (and before the first, the last): with slides that
        ``advance`` by themselves, the deck runs forever.

    Examples
    --------
    >>> from stagekit import Deck, Text
    >>> deck = Deck("Talk", theme="dark")
    >>> _ = deck.slide("Intro").add(Text("Hello"))
    >>> deck.document().data["slides"][0]["root"]["children"][0]["type"]
    'text'
    """

    mode: ClassVar[str] = "deck"

    def __init__(
        self,
        title: str = "",
        theme: str | Theme | dict | None = None,
        size: tuple[int, int] = DEFAULT_SIZE,
        bake: dict | None = None,
        loop: bool = False,
    ) -> None:
        if not isinstance(title, str):
            raise TypeError(f"Deck title must be a string; got {title!r}")
        if not isinstance(loop, bool):
            raise TypeError(f"Deck loop must be True or False; got {loop!r}")
        if self.mode not in MODES:  # pragma: no cover - subclass misuse
            raise ValueError(f"mode must be one of {MODES}")
        self.title = title
        self.theme = as_theme(theme)
        size = tuple(plain(list(size)))
        if len(size) != 2 or not all(isinstance(n, int) and not isinstance(n, bool) and n > 0 for n in size):
            raise ValueError(f"Deck size must be (width, height) in positive integer px; got {size!r}")
        self.size: tuple[int, int] = (int(size[0]), int(size[1]))
        self.slides: list[Slide] = []
        self.bake = _bake_grid(bake)
        self.loop = loop

    # -- content ----------------------------------------------------------------------------------

    def slide(
        self,
        title: str = "",
        notes: str = "",
        transition: str = "fade",
        name: str | None = None,
        params: dict | None = None,
        advance: float | None = None,
        time: float | None = None,
    ) -> Slide:
        """Create a slide at the end of the deck and return it (see :class:`Slide` for the parameters)."""
        return self.add(
            Slide(title=title, notes=notes, transition=transition, name=name, params=params, advance=advance, time=time)
        )

    def add(self, slide: Slide) -> Slide:
        """Append an existing slide and return it."""
        if not isinstance(slide, Slide):
            raise TypeError(f"Deck.add takes a Slide; got {type(slide).__name__}")
        if slide.deck is not None and slide.deck is not self:
            raise ValueError("this slide already belongs to another deck")
        if slide.name is not None and any(s.name == slide.name for s in self.slides):
            names = [s.name for s in self.slides if s.name]
            raise ValueError(f"duplicate slide name {slide.name!r}; slide names: {', '.join(names)}")
        slide.deck = self
        self.slides.append(slide)
        return slide

    @property
    def params(self) -> dict[str, Param]:
        """Every param used in the deck, by name."""
        return _params_of(self.slides)

    # -- rehearsal --------------------------------------------------------------------------------

    def apply_timings(self, timings: dict | str | Path, advance: bool = False) -> Deck:
        """Apply the times of a rehearsal (from the presenter view) to the slides; return the deck.

        The presenter view's rehearsal measures, for every slide, the seconds spent at each of its
        positions: from the moment the deck arrived at the position (a click, or the slide coming
        on) to the moment it left it, summed over visits. It gives them as JSON (and as a call of
        this method), which is what ``timings`` holds::

            {"stagekit": "timings", "version": 1, "title": "Talk",
             "slides": [{"name": "slide-1", "seconds": 23.4, "stops": [5.0, 12.4, 6.0]}, ...]}

        ``stops[p]`` is the time at position ``p`` (``0 .. N``) and ``seconds`` their sum; when they
        disagree by more than the rounding of the stops (0.05 s each) the stops win. Slides are
        matched by name: a slide given no ``name`` is ``slide-<n>`` (its 1-based place in the deck),
        whatever ``Slide.name`` says in Python (``None``). A name the deck does not have, a slide
        whose number of stops is not the deck's, or another ``stagekit`` / ``version`` raises
        ``ValueError``.

        Without ``advance``: every slide with time spent on it gets ``time`` = that time (the plan the
        presenter view measures the talk against); slides not in ``timings``, or not visited
        (0 s), keep their ``time``. A file covering part of the deck is fine.

        With ``advance=True`` the deck also plays by itself at the rehearsed pace, and every slide
        must have been rehearsed (``ValueError`` naming those missing or not visited). On each slide
        every click step becomes an ``after`` step (the slide then has one stop) whose ``delay``
        (added to its own) makes it start when it was clicked in the rehearsal, and the slide's
        ``advance`` is set (an existing one is overwritten) to the time left after its last stop.
        With ``R[p]`` the rehearsed time at position ``p``, ``T[p]`` the duration of stop ``p``,
        ``L[p]`` the end of its last step (in list order), and ``X`` the slide's transition
        (``none``: 0, ``morph``: theme ``morph-duration``, else ``transition-duration``) for stop 0
        of every slide but the first: a position's time starts when the deck arrives there, but
        stop 0 of a slide entered from the one before starts when its transition has ended, so the
        transition is subtracted; the first slide plays none (a page opened at the start of the
        deck enters it without one). Then the click step of stop ``p + 1`` gets
        ``delay += max(0, max(R[p] - X0, T[p]) - L[p])`` (``X0`` = ``X`` for ``p = 0``, else 0:
        never before stop ``p`` has finished), and ``advance = max(0, R[N] - X0 - T[N])``. When
        a click step then starts at the same time as a step of the stop before on the same key (a
        switch at the end of a stop, for example), its delay is raised by the smallest amount the
        overlap rule accepts (whole milliseconds; the order of the steps is kept). Delays and
        ``advance`` are rounded to 0.001 s.

        Parameters
        ----------
        timings : dict or path
            The rehearsal JSON (above; ``docs/contract.md`` section 10), or the path of a file
            holding it (the presenter view's **Save timings.json**).
        advance : bool, optional
            Also make the deck play by itself at the rehearsed pace.

        Returns
        -------
        Deck
            This deck, changed in place.

        Examples
        --------
        >>> from stagekit import Deck, Text
        >>> deck = Deck("Talk")
        >>> s = deck.slide("Intro")
        >>> note = Text("later", name="note")
        >>> _ = s.add(note)
        >>> _ = s.step(note.enter("fade"), duration=0.5)
        >>> timings = {"slides": [{"name": "slide-1", "seconds": 12.5, "stops": [10.0, 2.5]}]}
        >>> _ = deck.apply_timings(timings, advance=True)
        >>> s.time, s.steps[0].trigger, s.steps[0].delay, s.advance
        (12.5, 'after', 10.0, 2.0)
        """
        if isinstance(timings, (str, Path)):
            timings = json.loads(Path(timings).read_text(encoding="utf-8"))
        if not isinstance(timings, dict) or not isinstance(timings.get("slides"), list):
            raise TypeError("timings must be the rehearsal JSON of the presenter view: a dict with a 'slides' list")
        if timings.get("stagekit", "timings") != "timings" or timings.get("version", 1) != 1:
            raise ValueError(
                f"timings: not rehearsal timings version 1 (stagekit={timings.get('stagekit')!r}, "
                f"version={timings.get('version')!r})"
            )
        names = self._slide_names()
        by_name = dict(zip(names, self.slides))
        tokens = self.theme.tokens
        rehearsed: dict[str, list[float]] = {}
        for entry in timings["slides"]:
            if not isinstance(entry, dict) or not {"name", "seconds", "stops"} <= set(entry):
                raise ValueError(f"timings: each slide needs name, seconds and stops; got {entry!r}")
            slide = by_name.get(entry["name"])
            if slide is None:
                raise ValueError(
                    f"timings: no slide named {entry['name']!r} in the deck; slides: {', '.join(names)} "
                    "(rehearse again after renaming or reordering slides)"
                )
            stops = [float(x) for x in entry["stops"]]
            if len(stops) != len(slide_stops(slide)):
                raise ValueError(
                    f"timings: slide {entry['name']!r} has {len(slide_stops(slide))} stops in the deck but "
                    f"{len(stops)} in the timings; rehearse again"
                )
            if not all(math.isfinite(x) and x >= 0 for x in [*stops, float(entry["seconds"])]):
                raise ValueError(f"timings: slide {entry['name']!r}: seconds and stops must be finite and >= 0")
            rehearsed[entry["name"]] = stops
        if advance:
            missing = [
                name + ("" if name not in rehearsed else " (not visited)")
                for name in names
                if sum(rehearsed.get(name, [0.0])) <= 0
            ]
            if missing:
                raise ValueError(
                    f"timings: advance=True needs the rehearsed time of every slide; missing: {', '.join(missing)} "
                    "(rehearse the whole talk, or apply_timings(timings) without advance to plan times only)"
                )
        for entry in timings["slides"]:
            slide = by_name[entry["name"]]
            stops = rehearsed[entry["name"]]
            seconds = float(entry["seconds"])
            total = sum(stops)
            if abs(seconds - total) > 0.05 * len(stops) + 1e-9:
                seconds = round(total, 3)  # the stops win
            if seconds <= 0:
                continue  # not visited during the rehearsal
            slide.time = seconds
            if advance:
                first = slide is self.slides[0]
                self._self_running(slide, stops, 0.0 if first else _transition_seconds(slide.transition, tokens))
        return self

    @staticmethod
    def _self_running(slide: Slide, rehearsed: list[float], transition: float) -> None:
        """Make one slide play by itself at a rehearsed pace (see :meth:`apply_timings`)."""
        stops = slide_stops(slide)
        pauses = []
        for p, stop in enumerate(stops):
            schedule = stop_schedule([slide.steps[i] for i in stop])
            last_end = schedule[-1][1] if schedule else 0.0
            total = max((end for _, end in schedule), default=0.0)
            pauses.append((rehearsed[p] - (transition if p == 0 else 0.0), last_end, total))
        for p, stop in enumerate(stops[1:]):
            spent, last_end, total = pauses[p]
            click = slide.steps[stop[0]]
            click.trigger = "after"
            # never before the stop has finished playing (two steps would then overlap)
            click.delay = round(click.delay + max(0.0, max(spent, total) - last_end), 3)
            # the merged stop: a step that now starts with a step before it on the same key moves on
            while slide._check_steps(slide.steps):
                click.delay = round(click.delay + 0.001, 3)
        spent, _, total = pauses[-1]
        slide.advance = round(max(0.0, spent - total), 3)

    # -- building ---------------------------------------------------------------------------------

    def document(self) -> Document:
        """Build the document: names, params, buffers and live bindings.

        Returns
        -------
        Document
            ``(data, buffers, live)``. Raises ``ValueError`` listing every problem found.
        """
        if not self.slides:
            raise ValueError("the deck has no slides; add one with deck.slide()")
        store = BufferStore()
        encoder = Encoder(store)
        for slide in self.slides:
            slide.check_names()
        encoder.assign_names([s.root for s in self.slides])
        slide_names = self._slide_names()
        slides = [self._slide_wire(slide, slide_names[i], encoder) for i, slide in enumerate(self.slides)]
        data = {
            "stagekit": DOCUMENT_VERSION,
            "title": self.title,
            "mode": self.mode,
            "size": list(self.size),
            "theme": self.theme.to_wire(),
            "params": {name: p.to_wire() for name, p in encoder.params.items()},
            "buffers": {key: store.descriptor(key) for key in store.ids()},
            "slides": slides,
        }
        if self.loop:
            data["loop"] = True  # 0.2 fields are written only when they differ from their default
        document = Document(data, store, dict(encoder.live), self.bake)
        from .validate import validate_document

        problems = validate_document(document.to_dict(buffers="url"), buffers=store)
        if problems:
            raise ValueError("invalid document:\n  " + "\n  ".join(problems))
        return document

    def _slide_names(self) -> list[str]:
        taken = {s.name for s in self.slides if s.name}
        names = []
        n = 0
        for slide in self.slides:
            if slide.name is not None:
                names.append(slide.name)
                continue
            while True:
                n += 1
                candidate = f"slide-{n}"
                if candidate not in taken:
                    break
            taken.add(candidate)
            names.append(candidate)
        return names

    def _slide_wire(self, slide: Slide, name: str, encoder: Encoder) -> dict:
        root = slide.root.to_node(encoder)
        on_slide = {id(e) for e in slide.elements()}
        entry: dict[str, Any] = {}
        for key, value in slide.params.items():
            if isinstance(key, str):
                if key not in encoder.params:
                    known = ", ".join(encoder.params) or "none"
                    raise ValueError(f"slide {slide._label()} params: unknown param {key!r}; known params: {known}")
                entry[key] = encoder.params[key].check_value(value)
            else:
                entry[encoder.param(key)] = value
        state: dict[tuple[int, str], Any] = {}
        steps = []
        for k, step in enumerate(slide.steps, start=1):
            values: dict[str, Any] = {}
            effects: list[dict] = []
            for patch in step.patches:
                target = patch.target
                if isinstance(patch, Effect):
                    if id(target) not in on_slide:
                        raise ValueError(
                            f"step {k} of slide {slide._label()} gives an effect to {target._label()}, which is not "
                            "on this slide"
                        )
                    effects.append(
                        {
                            "element": encoder.element_name(target),
                            "kind": patch.kind,
                            "effect": patch.effect,
                            "side": patch.side,
                        }
                    )
                    continue
                if isinstance(target, Param):
                    values[encoder.param(target)] = target.check_value(patch.props["value"])
                    continue
                if id(target) not in on_slide:
                    raise ValueError(
                        f"step {k} of slide {slide._label()} sets {target._label()}, which is not on this slide"
                    )
                element_name = encoder.element_name(target)
                for prop, value in patch.props.items():
                    previous = state.get((id(target), prop), target.props.get(prop))
                    complete = target.complete_patch_value(prop, previous, value)
                    state[(id(target), prop)] = complete
                    values[f"{element_name}.{prop}"] = encoder.value(complete)
            wire: dict[str, Any] = {"set": values, "duration": step.duration, "ease": step.ease}
            # 0.2 fields are written only when they differ from their default (0.1 documents stay the same)
            if step.trigger != "click":
                wire["trigger"] = step.trigger
            if step.delay:
                wire["delay"] = step.delay
            if effects:
                wire["effects"] = effects
            steps.append(wire)
        out = {
            "name": name,
            "title": slide.title,
            "notes": slide.notes,
            "transition": slide.transition,
            "params": entry,
            "root": root,
            "steps": steps,
        }
        if slide.advance is not None:
            out["advance"] = slide.advance
        if slide.time is not None:
            out["time"] = slide.time
        return out

    # -- JSON -------------------------------------------------------------------------------------

    @property
    def __data__(self) -> dict:
        return self.document().to_dict()

    @classmethod
    def __from_data__(cls, data: dict) -> Deck:
        from .validate import validate_document

        problems = validate_document(data)
        if problems:
            raise ValueError("invalid document:\n  " + "\n  ".join(problems))
        store = BufferStore.from_json(data["buffers"])
        params = {name: param_from_wire(name, entry) for name, entry in data["params"].items()}
        decoder = Decoder(params, store)
        deck_cls = App if data["mode"] == "app" else Deck
        deck = deck_cls.__new__(deck_cls)
        Deck.__init__(
            deck, data["title"], Theme.__from_data__(data["theme"]), tuple(data["size"]), loop=data.get("loop", False)
        )
        for entry in data["slides"]:
            slide = Slide(
                title=entry["title"],
                notes=entry["notes"],
                transition=entry["transition"],
                name=entry["name"],
                params={params[k]: v for k, v in entry["params"].items()},
                advance=entry.get("advance"),
                time=entry.get("time"),
            )
            slide.root = Element.from_node(entry["root"], decoder)
            by_name = {e.name: e for e in slide.elements()}
            for step in entry["steps"]:
                patches: list[Patch] = []
                element_props: dict[str, dict[str, Any]] = {}
                for key, value in step["set"].items():
                    if "." in key:
                        element, prop = key.split(".", 1)
                        element_props.setdefault(element, {})[prop] = decoder.value(value)
                    else:
                        patches.append(Patch(params[key], {"value": value}))
                for element, props in element_props.items():
                    patches.append(Patch(by_name[element], props))
                for effect in step.get("effects", []):
                    patches.append(Effect(by_name[effect["element"]], effect["kind"], effect["effect"], effect["side"]))
                slide.steps.append(
                    Step(
                        patches,
                        duration=step["duration"],
                        ease=step["ease"],
                        trigger=step.get("trigger", "click"),
                        delay=step.get("delay", 0.0),
                    )
                )
            deck.add(slide)
        if isinstance(deck, App):
            deck._slide = deck.slides[0]
        return deck

    def to_jsonstring(self, pretty: bool = False) -> str:
        """The complete document as a JSON string (buffers base64-embedded)."""
        return json.dumps(self.__data__, indent=2 if pretty else None, separators=None if pretty else (",", ":"))

    def to_json(self, filepath: str | Path | None = None, pretty: bool = False) -> str:
        """The complete document as JSON; also written to ``filepath`` when given.

        Parameters
        ----------
        filepath : path, optional
            File to write.
        pretty : bool, optional
            Indent the JSON.

        Returns
        -------
        str
        """
        text = self.to_jsonstring(pretty=pretty)
        if filepath is not None:
            Path(filepath).write_text(text, encoding="utf-8")
        return text

    @classmethod
    def from_jsonstring(cls, text: str) -> Deck:
        """Rebuild a deck from a JSON document string."""
        return cls.__from_data__(json.loads(text))

    @classmethod
    def from_json(cls, filepath: str | Path) -> Deck:
        """Rebuild a deck from a JSON document file."""
        return cls.from_jsonstring(Path(filepath).read_text(encoding="utf-8"))

    # -- output (WP6) -----------------------------------------------------------------------------

    def save(
        self, path: str | Path, *, bake: dict[str, int | list[float]] | None = None, single_file: bool = True
    ) -> Path:
        """Write a static page (no Python at view time) and print its path and size.

        Parameters
        ----------
        path : path
            The ``.html`` file to write (``single_file=True``) or the folder (``single_file=False``).
        bake : dict, optional
            Param name -> number of samples (or the sample values) to sweep every ``$live``
            value over; the results become ``$track`` s. Default: the deck's own ``bake``. Required
            (here or on the deck) when the deck has ``$live`` values (the error names them).
        single_file : bool, optional
            One self-contained file with the runtime, the document, base64 buffers and local
            images and videos inlined (default); or a folder with ``index.html``, ``runtime/``,
            ``buffers/<id>.bin`` and ``media/``, opened through any HTTP server
            (``python -m http.server -d <folder>``).

        Returns
        -------
        Path
            The written file (``<folder>/index.html`` for a folder).

        Examples
        --------
        >>> from stagekit import Deck, Text
        >>> deck = Deck("Talk")
        >>> _ = deck.slide("Intro").add(Text("Hello"))
        >>> deck.save("talk.html")  # doctest: +SKIP
        stagekit: wrote talk.html (459.6 KB)
        """
        from .server.script import is_loading_script
        from .server.script import skipped

        if is_loading_script():
            skipped(f"save({str(path)!r})")
            return Path(path)
        from .export.html import save_html

        return save_html(self, path, bake=bake, single_file=single_file)

    def serve(
        self,
        *,
        host: str = "127.0.0.1",
        port: int | None = None,
        open: bool = True,
        reload: bool = True,
        background: bool | None = None,
        allowed_hosts: Any = None,
    ) -> Any:
        """Serve the deck live: ``$live`` values are computed by this Python process.

        Blocks until Ctrl-C, except in a notebook (or with ``background=True``), where the server
        runs in a thread and the returned server's ``stop()`` ends it.

        Parameters
        ----------
        host : str, optional
            Address to listen on.
        port : int, optional
            Port; default: the first free one of 8000-8019 (else any free port).
        open : bool, optional
            Open the page in the default browser.
        reload : bool, optional
            When the deck is a global of the running script (``python deck.py``), re-run the
            script and reload the page when it or a module it imports from its folder changes.
        background : bool, optional
            Run in a background thread; default: only when an event loop is already running.
        allowed_hosts : sequence of str, optional
            More host names the server answers to (``"*.domain"`` patterns, ``"*"`` for any); it
            always answers to ``localhost``, ``*.localhost``, ``127.0.0.1``, ``::1`` and ``host``.
            Other ``Host`` headers and WebSockets opened by pages of other origins are refused.

        Returns
        -------
        stagekit.server.app.LiveServer
            The server (already stopped when the call blocked).

        Examples
        --------
        >>> from stagekit import App, Slider, Text, computed
        >>> rise = Slider("rise", 0.5, 2.0, value=1.0)
        >>> app = App(Text(computed(lambda rise: f"{rise:.2f} m", rise=rise)), controls=[rise])
        >>> app.serve()  # doctest: +SKIP
        stagekit: serving '' at http://127.0.0.1:8000/ (Ctrl-C to stop)
        """
        from .server.script import is_loading_script
        from .server.script import main_script_of
        from .server.script import skipped

        if is_loading_script():
            skipped("serve()")
            return None
        from .server.app import LiveServer

        script = main_script_of(self) if reload else None
        server = LiveServer(
            self,
            script=None if script is None else script[0],
            object=None if script is None else script[1],
            host=host,
            port=port,
            reload=script is not None,
            allowed_hosts=allowed_hosts,
        )
        if background is None:
            import asyncio

            try:
                asyncio.get_running_loop()
                background = True
            except RuntimeError:
                background = False
        if background:
            return server.start(open=open)
        server.run(open=open)
        return server

    def _repr_html_(self) -> str:
        """Notebook display: an iframe of the static export (``$live`` values baked on a small grid)."""
        from .export.html import notebook_html

        return notebook_html(self)

    def __repr__(self) -> str:
        return f"{type(self).__name__}({self.title!r}, slides={len(self.slides)})"


class App(Deck):
    """A one-slide deck with an app layout: a main area plus a control panel.

    Parameters
    ----------
    *elements : Element
        Content of the main area, stacked in a column.
    controls : sequence of Param, optional
        Params shown in the control panel on the right (one quarter of the width).
    title : str, optional
        Document title.
    theme : str or Theme or dict, optional
        See :class:`Deck`.
    size : tuple of int, optional
        Logical canvas size.
    bake : dict, optional
        The default bake grid (see :class:`Deck`), e.g. ``{"rise": 29}``.

    Notes
    -----
    The element names ``main`` (the main column), ``controls`` (the control panel) and ``app``
    (the row holding both) are taken by the app's own layout.

    Examples
    --------
    >>> from stagekit import App, Slider, Text
    >>> rise = Slider("rise", 0.5, 2.0, value=1.0)
    >>> app = App(Text(rise), controls=[rise])
    >>> app.document().data["mode"]
    'app'
    """

    mode = "app"

    def __init__(
        self,
        *elements: Element,
        controls: list[Param] | tuple[Param, ...] = (),
        title: str = "",
        theme: str | Theme | dict | None = None,
        size: tuple[int, int] = DEFAULT_SIZE,
        bake: dict | None = None,
    ) -> None:
        from .elements import Column
        from .elements import Controls
        from .elements import Row

        super().__init__(title, theme, size, bake)
        reserved = {"main": "its main column", "controls": "its control panel", "app": "the row holding both"}
        for element in elements:
            for e in element.walk() if isinstance(element, Element) else ():
                if e.name in reserved:
                    raise ValueError(
                        f"{e._label()}: App reserves the element names 'main', 'controls' and 'app' "
                        f"({e.name!r} is {reserved[e.name]}); give this element another name"
                    )
        main = Column(*elements, name="main")
        content: Element = main
        if controls:
            content = Row(main, Controls(*controls, name="controls"), weights=[3, 1], name="app")
        self._slide = self.slide(transition="none", name="app")
        self._slide.add(content)

    @property
    def main(self) -> Slide:
        """The app's single slide."""
        return self._slide
