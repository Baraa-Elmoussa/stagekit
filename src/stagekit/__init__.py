"""stagekit: Python data and geometry as interactive web presentations.

Everything public is importable from here::

    from stagekit import Deck, Text, Viewer, Plot, Slider, Time, Track, computed

Display options of scene objects (:func:`styled`, :func:`arrows`, :func:`label`), new geometry types
(:func:`register_converter`), the headless tools (:func:`check`, :func:`shot`, :func:`sheet`) and the
exports (:func:`pdf`, :func:`video`, :func:`pptx`) are here too; the submodules hold the plumbing.
"""

from __future__ import annotations

__version__ = "0.2.0"

from ._contract import DOCUMENT_VERSION
from ._contract import VIEWS
from .document import App
from .document import Deck
from .document import Document
from .document import Effect
from .document import Element
from .document import Patch
from .document import Slide
from .document import Step
from .elements import Arrow
from .elements import Box
from .elements import Brace
from .elements import Callout
from .elements import Code
from .elements import Column
from .elements import Connector
from .elements import Controls
from .elements import Custom
from .elements import Ellipse
from .elements import Equation
from .elements import Grid
from .elements import Highlight
from .elements import Image
from .elements import Line
from .elements import Plot
from .elements import Polygon
from .elements import Row
from .elements import Series
from .elements import Shape
from .elements import Stack
from .elements import Svg
from .elements import Table
from .elements import Text
from .elements import Video
from .elements import Viewer
from .export.check import check
from .export.html import show
from .export.pdf import pdf
from .export.pptx import pptx
from .export.shot import sheet
from .export.shot import shot
from .export.video import video
from .params import Computed
from .params import LiveBinding
from .params import Param
from .params import Select
from .params import Slider
from .params import Time
from .params import Toggle
from .params import Track
from .params import computed
from .scene.convert import arrows
from .scene.convert import label
from .scene.convert import register_converter
from .scene.convert import styled
from .theme import Theme
from .validate import document_schema
from .validate import validate_document

__all__ = [
    "__version__",
    "DOCUMENT_VERSION",
    "VIEWS",
    "App",
    "Deck",
    "Document",
    "Element",
    "Patch",
    "Effect",
    "Slide",
    "Step",
    "Code",
    "Column",
    "Connector",
    "Controls",
    "Custom",
    "Equation",
    "Grid",
    "Image",
    "Plot",
    "Row",
    "Series",
    "Stack",
    "Svg",
    "Table",
    "Text",
    "Video",
    "Viewer",
    "Shape",
    "Box",
    "Ellipse",
    "Brace",
    "Line",
    "Arrow",
    "Polygon",
    "Callout",
    "Highlight",
    "show",
    "check",
    "shot",
    "sheet",
    "pdf",
    "video",
    "pptx",
    "Computed",
    "LiveBinding",
    "Param",
    "Select",
    "Slider",
    "Time",
    "Toggle",
    "Track",
    "computed",
    "styled",
    "arrows",
    "label",
    "register_converter",
    "Theme",
    "document_schema",
    "validate_document",
]
