"""Every fixture is valid (jsonschema and the cross-reference checks), round-trips, and is up to date."""

import base64
import json

import numpy as np
import pytest
from jsonschema import Draft202012Validator

import make_fixtures
from conftest import FIXTURES
from stagekit import Deck
from stagekit import document_schema
from stagekit import validate_document

VALIDATOR = Draft202012Validator(document_schema())


def test_fixture_set_is_complete():
    names = {p.stem for p in FIXTURES.glob("*.json")}
    assert names == set(make_fixtures.DOCUMENTS)
    from stagekit.elements import ELEMENT_CLASSES

    types = set()
    for name in names:
        data = json.loads((FIXTURES / f"{name}.json").read_text())
        for slide in data["slides"]:
            stack = [slide["root"]]
            while stack:
                node = stack.pop()
                types.add(node["type"])
                stack.extend(node["children"])
    assert types == {cls.type for cls in ELEMENT_CLASSES}


def test_fixtures_are_up_to_date():
    for name, data in make_fixtures.build_documents().items():
        on_disk = (FIXTURES / f"{name}.json").read_text()
        assert on_disk == make_fixtures.text_of(data), f"{name}: run .venv/bin/python tests/make_fixtures.py"
    frame, expected = make_fixtures.build_frame()
    assert (FIXTURES / "frames" / "update.bin").read_bytes() == frame
    assert json.loads((FIXTURES / "frames" / "update.json").read_text()) == expected
    for path, text in (
        (make_fixtures.TIMELINE_CASES, make_fixtures.text_of(make_fixtures.build_timeline_cases())),
        # the rehearsal example is exactly what the presenter view writes (JSON.stringify(t, null, 1))
        (make_fixtures.TIMINGS, make_fixtures.timings_text(make_fixtures.build_timings())),
    ):
        assert path.read_text() == text, f"{path.name}: run .venv/bin/python tests/make_fixtures.py"


def test_fixture_matches_schema(fixture_document):
    name, data = fixture_document
    errors = sorted(VALIDATOR.iter_errors(data), key=lambda e: list(e.path))
    assert not errors, f"{name}: {errors[0].message} at {list(errors[0].path)}"


def test_fixture_passes_cross_reference_checks(fixture_document):
    name, data = fixture_document
    assert validate_document(data) == []


def test_fixture_round_trips(fixture_document):
    name, data = fixture_document
    deck = Deck.from_jsonstring(json.dumps(data))
    assert deck.__data__ == data


@pytest.mark.parametrize(
    "path, value",
    [
        (["title"], 3),
        (["size"], [1600]),
        (["theme", "tokens", "fg"], "black"),
        (["slides", 0, "transition"], "dissolve"),
        (["slides", 0, "root", "type"], "box"),
        (["slides", 0, "root", "props", "gap"], -1),
    ],
)
def test_both_validators_reject(path, value):
    data = json.loads((FIXTURES / "element_text.json").read_text())
    target = data
    for key in path[:-1]:
        target = target[key]
    target[path[-1]] = value
    assert list(VALIDATOR.iter_errors(data)), "jsonschema accepted an invalid document"
    assert validate_document(data), "validate_document accepted an invalid document"


def _sample_nested(track, values, buffers):
    """Sample a (possibly nested) $track at param values: step / linear, list samples resolved deeply."""
    body = track["$track"]
    at = np.asarray(body["at"], dtype=float)
    x = values[body["param"]]
    i = int(np.clip(np.searchsorted(at, x, side="right") - 1, 0, len(at) - 1))
    u = 0.0 if i + 1 >= len(at) else (x - at[i]) / (at[i + 1] - at[i])
    if isinstance(body["values"], list):
        return _sample_nested(body["values"][i], values, buffers)  # nested: a step track over list samples
    entry = buffers[body["values"]["$ref"]]
    data = np.frombuffer(base64.b64decode(entry["data"]), dtype=entry["dtype"]).reshape(entry["shape"])
    if u == 0 or body["interp"] == "step":
        return data[i]
    return (1 - u) * data[i] + u * data[i + 1]


def test_two_param_bake_fixture_holds_nested_tracks():
    data = json.loads((FIXTURES / "baked_two_params.json").read_text())
    nodes = []
    stack = [data["slides"][0]["root"]]
    while stack:
        node = stack.pop()
        nodes.append(node)
        stack.extend(node["children"])
    plot = next(n for n in nodes if n["type"] == "plot")
    viewer = next(n for n in nodes if n["type"] == "viewer")
    y = plot["props"]["series"][0]["y"]
    positions = viewer["props"]["objects"][0]["positions"]
    for track in (y, positions):
        outer = track["$track"]
        assert outer["param"] == "a" and outer["interp"] == "step" and len(outer["values"]) == 3
        assert all(inner["$track"]["param"] == "b" for inner in outer["values"])
    for a, b in [(0.5, 0.5), (1.0, 0.25), (0.0, 0.75)]:
        values = {"a": a, "b": b}
        assert _sample_nested(y, values, data["buffers"]) == pytest.approx(a * np.linspace(0, 1, 5) + b)
        z = _sample_nested(positions, values, data["buffers"])[:, 2]
        assert sorted(z) == pytest.approx(sorted([0, 0, a, b]))
