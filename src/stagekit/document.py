"""The document model: Deck, Slide, Step, Patch, the Element base class; JSON in and out.

A :class:`Deck` holds slides; a :class:`Slide` holds one tree of elements (its ``root`` is a
:class:`~stagekit.Column`) and a list of :class:`Step` s. Building the document walks the tree once:
names are assigned, params are collected, numpy arrays go to a
:class:`~stagekit.scene.buffers.BufferStore`, computed values become ``$live`` bindings.

The wire format is described in ``docs/contract.md`` and ``schema/document.schema.json``.
"""

from __future__ import annotations

import json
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
from ._contract import MODES
from ._contract import NAME_PATTERN
from ._contract import REQUIRED
from ._contract import TRANSITIONS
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
    "Step",
    "Slide",
    "Deck",
    "App",
    "Document",
    "Encoder",
    "Decoder",
    "COMMON_FIELDS",
    "check_name",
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
        settable = self.settable_fields()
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

    def check_patch_value(self, f: Field, value: Any) -> Any:
        """Validate a value set by a step (subclasses may accept partial values, e.g. a camera)."""
        return self.check_literal(f, value)

    def complete_patch_value(self, prop: str, previous: Any, value: Any) -> Any:
        """The complete state value after a patch (default: the patch value itself)."""
        return value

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


class Step:
    """One click of a slide: patches applied together, tweened over ``duration`` seconds.

    Create steps with :meth:`Slide.step`.

    Parameters
    ----------
    patches : list of Patch
        Element and param patches, in order.
    duration : float, optional
        Seconds.
    ease : {"linear", "in", "out", "inOut"}, optional
        Easing curve.
    """

    def __init__(self, patches: list[Patch], duration: float = DEFAULT_STEP_DURATION, ease: str = DEFAULT_EASE) -> None:
        if ease not in EASES:
            raise ValueError(f"step ease must be one of {', '.join(repr(e) for e in EASES)}; got {ease!r}")
        if isinstance(duration, bool) or not isinstance(duration, (int, float)) or not duration >= 0:
            raise ValueError(f"step duration must be a number of seconds >= 0; got {duration!r}")
        if not patches:
            raise ValueError("a step needs at least one patch or param value")
        self.patches = list(patches)
        self.duration = float(duration)
        self.ease = ease
        keys: set[tuple[int, str]] = set()
        for patch in self.patches:
            for prop in patch.props:
                key = (id(patch.target), prop)
                if key in keys:
                    raise ValueError(f"a step sets {patch!r} prop {prop!r} twice")
                keys.add(key)

    def __repr__(self) -> str:
        return f"Step({self.patches}, duration={self.duration}, ease={self.ease!r})"


# ----------------------------------------------------------------------------------------------
# slides and decks
# ----------------------------------------------------------------------------------------------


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

    Examples
    --------
    >>> from stagekit import Deck, Text
    >>> deck = Deck("Talk")
    >>> s = deck.slide("Intro")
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
        **params: Any,
    ) -> Step:
        """Add a step: element patches and param values applied together.

        Parameters
        ----------
        *patches : Patch
            From :meth:`Element.set` and :meth:`Param.set <stagekit.params.Param.set>`.
        duration : float, optional
            Seconds of the tween.
        ease : {"linear", "in", "out", "inOut"}, optional
            Easing curve.
        **params
            Param name -> target value (the param must already be used in the deck; otherwise
            pass ``param.set(value)``).

        Returns
        -------
        Step

        Examples
        --------
        >>> from stagekit import Deck, Controls, Time
        >>> t = Time("increment", frames=121)
        >>> s = Deck().slide()
        >>> _ = s.add(Controls(t))
        >>> step = s.step(increment=t.end, duration=3)
        """
        items = list(patches)
        for patch in items:
            if not isinstance(patch, Patch):
                raise TypeError(
                    f"Slide.step takes patches (element.set(...), param.set(...)) and param=value keywords; "
                    f"got {type(patch).__name__}"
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
        step = Step(items, duration=duration, ease=ease)
        self.steps.append(step)
        return step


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
        samples or the sample values, as for :meth:`save`. Used by ``save()`` and by the commands
        ``build``, ``check``, ``shot`` and ``sheet`` whenever they are given no bake of their own;
        ``serve()`` ignores it (live values are computed live).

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
    ) -> None:
        if not isinstance(title, str):
            raise TypeError(f"Deck title must be a string; got {title!r}")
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

    # -- content ----------------------------------------------------------------------------------

    def slide(
        self,
        title: str = "",
        notes: str = "",
        transition: str = "fade",
        name: str | None = None,
        params: dict | None = None,
    ) -> Slide:
        """Create a slide at the end of the deck and return it (see :class:`Slide` for the parameters)."""
        return self.add(Slide(title=title, notes=notes, transition=transition, name=name, params=params))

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
            for patch in step.patches:
                target = patch.target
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
            steps.append({"set": values, "duration": step.duration, "ease": step.ease})
        return {
            "name": name,
            "title": slide.title,
            "notes": slide.notes,
            "transition": slide.transition,
            "params": entry,
            "root": root,
            "steps": steps,
        }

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
        Deck.__init__(deck, data["title"], Theme.__from_data__(data["theme"]), tuple(data["size"]))
        for entry in data["slides"]:
            slide = Slide(
                title=entry["title"],
                notes=entry["notes"],
                transition=entry["transition"],
                name=entry["name"],
                params={params[k]: v for k, v in entry["params"].items()},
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
                slide.steps.append(Step(patches, duration=step["duration"], ease=step["ease"]))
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
