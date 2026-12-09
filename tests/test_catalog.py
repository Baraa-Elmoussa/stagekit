"""Catalog (WP6): api() covers every public name with a summary; schema() is the document schema."""

import inspect

import pytest

import stagekit
from stagekit.catalog import api
from stagekit.catalog import api_entry
from stagekit.catalog import api_lines
from stagekit.catalog import api_text
from stagekit.catalog import schema
from stagekit.validate import document_schema


def test_api_covers_all():
    entries = api()
    assert [e["name"] for e in entries] == list(stagekit.__all__)
    assert len(api_lines()) == len(stagekit.__all__)


@pytest.mark.parametrize("name", stagekit.__all__)
def test_every_public_name_has_a_docstring_summary(name):
    """Fails when a public name has no docstring summary (constants are described in the catalog)."""
    entry = api_entry(name)
    assert entry["summary"], f"stagekit.{name} has no docstring summary"
    obj = getattr(stagekit, name)
    if inspect.isclass(obj) or inspect.isroutine(obj):
        assert obj.__doc__ and obj.__doc__.strip(), f"stagekit.{name} has no docstring of its own"


def test_parameters_come_from_the_specs():
    text = api_entry("Text")
    align = next(p for p in text["parameters"] if p["name"] == "align")
    assert align["choices"] == ["left", "center", "right"] and align["default"] == "left"
    assert align["required"] is False
    body = next(p for p in text["parameters"] if p["name"] == "text")
    assert body["required"] is True and "Param, Track or computed" in body["type"]
    slider = api_entry("Slider")
    names = [p["name"] for p in slider["parameters"]]
    assert names[:3] == ["name", "min", "max"]
    viewer = api_entry("Viewer")
    projection = next(p for p in viewer["parameters"] if p["name"] == "projection")
    assert projection["choices"] == ["orthographic", "perspective"]
    assert viewer["parameters"][0]["name"] == "*objects" and viewer["parameters"][0]["choices"] is None
    step = api_entry("Step")
    ease = next(p for p in step["parameters"] if p["name"] == "ease")
    assert ease["choices"] == ["linear", "in", "out", "inOut"]  # from the numpydoc set syntax
    assert any(m["name"] == "save" for m in api_entry("Deck")["methods"])
    assert api_entry("Deck")["example"].startswith(">>>")


def test_constants_and_errors():
    views = api_entry("VIEWS")
    assert views["kind"] == "constant" and views["value"]["top"] == [-90.0, 90.0]
    with pytest.raises(KeyError, match="did you mean Slider"):
        api_entry("Slidr")
    assert "choices" in api_text("Code")


def test_schema_is_the_document_schema():
    assert schema() == document_schema()


def test_user_facing_helpers_are_top_level():
    """What a script needs is importable from ``stagekit`` and described by the catalog."""
    import stagekit.export
    import stagekit.scene

    for name in ("styled", "arrows", "label", "register_converter", "check", "shot", "sheet"):
        assert name in stagekit.__all__
        entry = api_entry(name)
        assert entry["kind"] == "function" and entry["summary"]
    assert stagekit.styled is stagekit.scene.styled and stagekit.arrows is stagekit.scene.arrows
    assert stagekit.sheet is stagekit.export.sheet and stagekit.check is stagekit.export.check
    options = next(p for p in api_entry("styled")["parameters"] if p["name"] == "**options")
    assert "edge_color" in options["description"] and "mesh_edges" in options["description"]


def test_style_options_are_described():
    from stagekit.scene import STYLE_OPTIONS

    styled = {o["name"]: o["description"] for o in api_entry("styled")["options"]}
    assert styled == STYLE_OPTIONS
    arrows = {o["name"] for o in api_entry("arrows")["options"]}
    assert {"width", "head_size", "scale"} <= arrows and "scalars" not in arrows
    assert {o["name"] for o in api_entry("label")["options"]} == {"name", "color", "opacity", "visible"}
    text = api_text("arrows")
    assert "head_size : Arrows: head length in logical px." in text


def test_every_type_named_by_the_api_resolves():
    """Types in parameter lists (Camera, Cursor, ObjectStyle, Anchor, BufferStore, Styled) and Class.method."""
    import re

    camera = api_text("Viewer")
    assert "Camera fields:" in camera and "zoom : number" in camera and "azimuth" in camera
    assert api_entry("Cursor")["kind"] == "type" and {f["name"] for f in api_entry("Cursor")["fields"]} == {
        "param",
        "x",
        "series",
    }
    for name in ("Camera", "ObjectStyle", "Anchor", "BufferStore", "Styled"):
        api_entry(name)
    for entry in api():
        texts = [entry.get("signature", "")] + [p["type"] or "" for p in entry.get("parameters", [])]
        texts += [m.get("signature", "") for m in entry.get("methods", [])]
        for word in set(re.findall(r"\b[A-Z][A-Za-z]+\b", " ".join(texts))):
            if word in ("Any", "None", "True", "False", "Path", "Iterator"):
                continue  # Python's own
            api_entry(word)  # raises when a name is not resolvable
    step = api_entry("Slide.step")
    assert step["kind"] == "method" and step["signature"].startswith("Slide.step(*patches")
    assert any(p["name"] == "duration" for p in step["parameters"])


def test_unknown_name_error_quotes_the_name():
    from stagekit.__main__ import main

    with pytest.raises(KeyError) as info:
        api_entry("Slide.stpe")
    assert info.value.args[0].startswith("'Slide.stpe' is not a public stagekit name")
    assert main(["api", "Nope"]) == 1


def test_document_fields_have_types_and_descriptions():
    entry = api_entry("Document")
    params = {p["name"]: p for p in entry["parameters"]}
    assert params["data"]["type"] == "dict" and params["buffers"]["type"] == "BufferStore"
    assert all(p["description"] for p in params.values())
    assert "ForwardRef" not in api_text("Document")


def test_variadic_and_common_parameters_are_described():
    for name in ("Row", "Column", "Grid", "Stack", "Controls"):
        params = {p["name"]: p for p in api_entry(name)["parameters"]}
        variadic = "*params" if name == "Controls" else "*children"
        assert params[variadic]["description"], name
        assert params["name"]["description"].startswith("Unique name on the slide"), name
