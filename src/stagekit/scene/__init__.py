"""Scene objects for the Viewer: conversion, edges, buffers, poses.

The seam between the document model (WP1) and geometry (WP2): a Viewer stores what it was given
and, when the document is built, calls :func:`to_scene_objects` once; every array reaches the wire
through :class:`BufferStore`. WP1 owns ``objects.py`` (the wire shapes) and ``buffers.py``; WP2
owns ``convert.py``, ``edges.py`` and ``poses.py``.
"""

from .buffers import BufferStore
from .buffers import buffer_id
from .buffers import wire_array
from .convert import STYLE_OPTIONS
from .convert import Styled
from .convert import arrows
from .convert import converter_for
from .convert import label
from .convert import register_converter
from .convert import styled
from .convert import to_scene_objects
from .edges import classify_edges
from .edges import mesh_arrays
from .edges import polygon_edges
from .edges import triangulate
from .edges import weld_vertices
from .objects import SCENE_KINDS
from .objects import arrows_object
from .objects import bodies_object
from .objects import is_scene_object
from .objects import label_object
from .objects import lines_object
from .objects import mesh_object
from .objects import points_object
from .objects import scene_defs
from .poses import frame_matrix
from .poses import magnify
from .poses import poses_array
from .poses import scale_poses
from .poses import screw_interpolate
from .poses import screw_parameters

__all__ = [
    "BufferStore",
    "buffer_id",
    "wire_array",
    "to_scene_objects",
    "register_converter",
    "converter_for",
    "styled",
    "Styled",
    "arrows",
    "label",
    "STYLE_OPTIONS",
    "classify_edges",
    "polygon_edges",
    "triangulate",
    "weld_vertices",
    "mesh_arrays",
    "SCENE_KINDS",
    "mesh_object",
    "lines_object",
    "points_object",
    "arrows_object",
    "label_object",
    "bodies_object",
    "is_scene_object",
    "scene_defs",
    "poses_array",
    "frame_matrix",
    "screw_parameters",
    "screw_interpolate",
    "magnify",
    "scale_poses",
]
