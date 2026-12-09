"""Baking $live values into $tracks (stagekit.export.bake)."""

import json

import numpy as np
import pytest
from jsonschema import Draft202012Validator

import make_fixtures
import stagekit as sk
from stagekit import validate_document
from stagekit.export.bake import bake
from stagekit.export.bake import bake_document
from stagekit.export.bake import sample_values
from stagekit.scene import BufferStore

VALIDATOR = Draft202012Validator(sk.document_schema())


# ----------------------------------------------------------------------------------------------
# a Python model of the browser's resolution (docs/contract.md section 2), to check baked values
# ----------------------------------------------------------------------------------------------


def resolve(value, coords, store):
    """Deep-resolve a wire value at param coordinates (``step`` and ``linear`` only)."""
    if isinstance(value, list):
        return [resolve(v, coords, store) for v in value]
    if not isinstance(value, dict):
        return value
    if set(value) == {"$ref"}:
        return np.asarray(store.get(value["$ref"]))
    if set(value) == {"$track"}:
        body = value["$track"]
        at, x = body["at"], coords[body["param"]]
        if x <= at[0]:
            i, u = 0, 0.0
        elif x >= at[-1]:
            i, u = len(at) - 1, 0.0
        else:
            i = int(np.searchsorted(at, x, side="right") - 1)
            u = (x - at[i]) / (at[i + 1] - at[i])
        values = body["values"]
        if isinstance(values, dict):
            data = np.asarray(store.get(values["$ref"]))
            a, b = data[i], data[min(i + 1, len(data) - 1)]
        else:
            a = resolve(values[i], coords, store)
            b = resolve(values[min(i + 1, len(values) - 1)], coords, store)
        if u == 0 or body["interp"] == "step":
            return a
        if isinstance(a, list):
            return [p * (1 - u) + q * u for p, q in zip(a, b)]
        return a * (1 - u) + b * u
    return {k: resolve(v, coords, store) for k, v in value.items()}


def node(data, name):
    stack = [s["root"] for s in data["slides"]]
    while stack:
        n = stack.pop()
        if n["name"] == name:
            return n
        stack.extend(n["children"])
    raise KeyError(name)


def check_valid(document):
    data = document.to_dict()
    errors = list(VALIDATOR.iter_errors(data))
    assert not errors, errors[0].message
    assert validate_document(data) == []
    assert "$live" not in json.dumps(data)
    return data


# ----------------------------------------------------------------------------------------------
# functions to bake
# ----------------------------------------------------------------------------------------------


def arch(rise, n=6):
    return make_fixtures._arch(rise, n)


def collapsing(count):
    """A topology change: the number of blocks follows the slider."""
    return [make_fixtures.box((1.1 * i, 0, 0)) for i in range(int(count))]


def test_sample_values():
    rise = sk.Slider("rise", 0.5, 2.0)
    assert sample_values(rise, 31)[0][7] == 0.85  # rounded: no 0.8500000000000001
    assert sample_values(rise, [2.0, 0.5, 1.0, 1.0]) == ([0.5, 1.0, 2.0], [0.5, 1.0, 2.0])
    assert sample_values(rise, 1) == ([0.5], [0.5])
    t = sk.Time("t", frames=5)
    assert sample_values(t) == ([0, 1, 2, 3, 4], [0.0, 1.0, 2.0, 3.0, 4.0])
    assert sample_values(t, 3)[0] == [0.0, 2.0, 4.0]
    assert sample_values(sk.Toggle("on")) == ([False, True], [0.0, 1.0])
    assert sample_values(sk.Select("mode", ["b", "a", "c"]), ["c", "b"]) == (["b", "c"], [0.0, 2.0])
    with pytest.raises(ValueError, match=r"bake=\{'rise': 31\}"):
        sample_values(rise)
    with pytest.raises(ValueError, match=r"\[0.5, 2.0\]"):
        sample_values(rise, [3.0])
    with pytest.raises(ValueError, match="list of values"):
        sample_values(sk.Select("mode", ["a", "b"]), 2)


def test_slider_function_bakes_to_a_positions_track():
    document = make_fixtures.live().document()
    baked = bake_document(document, {"rise": 31})
    data = check_valid(baked)
    objects = node(data, "arch")["props"]["objects"]
    assert [o["name"] for o in objects] == [f"d0-mesh{i}" for i in range(6)]  # spliced in place of the $live
    moving = objects[1]["positions"]["$track"]
    assert moving["param"] == "rise" and moving["interp"] == "linear" and len(moving["at"]) == 31
    assert data["buffers"][moving["values"]["$ref"]]["shape"] == [31, 8, 3]
    assert objects[0]["positions"].keys() == {"$ref"}  # the block at the springing does not move
    # topology is written once: every block shares one triangles buffer and one edges buffer
    assert len({o["triangles"]["$ref"] for o in objects}) == 1 and len({o["edges"]["$ref"] for o in objects}) == 1
    # at a sample the baked geometry is the function's; between samples it interpolates
    for rise in (0.5, 0.85, 2.0):
        got = resolve(objects, {"rise": rise}, baked.buffers)
        want = [o["positions"] for o in sk.scene.to_scene_objects(arch(rise), prefix="d0-")]
        for g, w in zip(got, want):
            np.testing.assert_allclose(g["positions"], w, atol=1e-6)
    mid = resolve(objects[3]["positions"], {"rise": 0.875}, baked.buffers)
    ends = [resolve(objects[3]["positions"], {"rise": r}, baked.buffers) for r in (0.85, 0.9)]
    np.testing.assert_allclose(mid, (ends[0] + ends[1]) / 2, atol=1e-6)
    # the plot's series and the caption bake too
    (series,) = node(data, "thrust")["props"]["series"]
    assert series["x"].keys() == {"$ref"} and series["y"]["$track"]["interp"] == "linear"
    caption = node(data, "caption")["props"]["text"]["$track"]
    assert caption["interp"] == "step" and caption["values"][0] == "rise = 0.50 m"
    assert baked.live == {} and set(data["buffers"]) == set(baked.buffers.ids())


def test_baked_document_round_trips():
    data = bake_document(make_fixtures.live().document(), {"rise": 5}).to_dict()
    assert sk.Deck.from_jsonstring(json.dumps(data)).__data__ == data


def test_baked_document_with_changing_shapes_round_trips():
    """Issue 7: arrays that change shape between samples bake to step tracks that Deck.from_json reads back."""
    n = sk.Slider("n", 2, 5, value=3, step=1)
    app = sk.App(
        sk.Viewer(sk.computed(lambda n: np.array([[i, 0.0, 0.0] for i in range(int(n))]), n=n), name="cloud"),
        sk.Plot(sk.computed(lambda n: sk.Series(np.arange(int(n)), np.arange(int(n)) ** 2), n=n), name="curve"),
        controls=[n],
    )
    data = check_valid(bake_document(app.document(), {"n": 4}))
    (item,) = node(data, "cloud")["props"]["objects"]
    assert item["$track"]["interp"] == "step"
    deck = sk.Deck.from_jsonstring(json.dumps(data))
    assert deck.__data__ == data
    assert sk.Deck.__from_data__(deck.__data__).__data__ == data


def test_tracks_of_arrays_of_different_shapes():
    n = sk.Slider("n", 0, 1)
    ragged = [np.zeros((2, 3)), np.zeros((4, 3))]
    track = sk.Track(n, ragged, interp="step")
    assert isinstance(track.values, list) and track.sample(1.0).shape == (4, 3)
    with pytest.raises(ValueError, match="interp='step'"):
        sk.Track(n, ragged)
    assert sk.Track(n, [np.zeros(3), np.ones(3)]).values.shape == (2, 3)  # one shape: stacked


def test_topology_change_steps_over_object_lists():
    count = sk.Slider("count", 1, 3, step=1)
    app = sk.App(sk.Viewer(sk.computed(collapsing, count=count), name="v"), controls=[count])
    data = check_valid(bake_document(app.document(), {"count": 3}))
    (item,) = node(data, "v")["props"]["objects"]
    track = item["$track"]
    assert track["interp"] == "step" and [len(v) for v in track["values"]] == [1, 2, 3]


def test_prop_values_bake_linear_or_step():
    level = sk.Slider("level", 0.0, 1.0)
    app = sk.App(
        sk.Text("fading", opacity=sk.computed(lambda level: level, level=level), name="fading"),
        sk.Text(sk.computed(lambda level: "high" if level > 0.5 else "low", level=level), name="word"),
        sk.Text("x", visible=sk.computed(lambda level: level < 0.5, level=level), name="flag"),
    )
    data = check_valid(bake_document(app.document(), {"level": [0.0, 0.25, 1.0]}))
    opacity = node(data, "fading")["props"]["opacity"]["$track"]
    assert opacity["interp"] == "linear" and opacity["values"] == [0.0, 0.25, 1.0]
    assert node(data, "word")["props"]["text"]["$track"]["interp"] == "step"
    assert node(data, "flag")["props"]["visible"]["$track"]["values"] == [True, True, False]


def test_time_select_toggle_bake_every_value():
    t = sk.Time("t", frames=4)
    mode = sk.Select("mode", ["a", "b", "c"])
    hide = sk.Toggle("hide")
    app = sk.App(
        sk.Text(sk.computed(lambda t: f"frame {t}", t=t), name="frame"),
        sk.Text(sk.computed(lambda mode: mode.upper(), mode=mode), name="mode"),
        sk.Text(sk.computed(lambda hide: str(hide), hide=hide), name="hide"),
    )
    calls = []
    data = check_valid(bake_document(app.document(), progress=lambda done, total: calls.append((done, total))))
    assert node(data, "frame")["props"]["text"]["$track"]["at"] == [0.0, 1.0, 2.0, 3.0]
    assert node(data, "mode")["props"]["text"]["$track"]["values"] == ["A", "B", "C"]
    assert node(data, "hide")["props"]["text"]["$track"]["values"] == ["False", "True"]
    assert calls[-1] == (9, 9) and [c[0] for c in calls] == list(range(1, 10))


def test_two_params_nest_tracks():
    rise = sk.Slider("rise", 0.5, 2.0)
    n = sk.Select("n", [4, 6])
    app = sk.App(
        sk.Viewer(sk.computed(arch, rise=rise, n=n), name="v"),
        sk.Text(sk.computed(lambda rise, n: rise * n, rise=rise, n=n), name="product"),
    )
    baked = bake_document(app.document(), {"rise": 4})
    data = check_valid(baked)
    product = node(data, "product")["props"]["text"]["$track"]
    assert product["param"] == "n" and product["interp"] == "step"  # the select steps, the slider interpolates
    assert all(v["$track"]["param"] == "rise" and v["$track"]["interp"] == "linear" for v in product["values"])
    assert resolve(node(data, "product")["props"]["text"], {"rise": 0.75, "n": 0.0}, baked.buffers) == 3.0
    assert resolve(node(data, "product")["props"]["text"], {"rise": 1.0, "n": 1.0}, baked.buffers) == 6.0
    (item,) = node(data, "v")["props"]["objects"]  # the block count changes with n: one dynamic item
    for value, option in ((0.5, 0), (2.0, 1), (1.0, 1)):
        got = resolve(item, {"rise": value, "n": float(option)}, baked.buffers)
        want = sk.scene.to_scene_objects(arch(value, [4, 6][option]), prefix="d0-")
        assert len(got) == len(want)
        for g, w in zip(got, want):
            np.testing.assert_allclose(g["positions"], w["positions"], atol=1e-6)
    # the same structure along both params: objects are spliced, with nested tracks in their fields
    app = sk.App(sk.Viewer(sk.computed(lambda rise, n: arch(rise * n / 6), rise=rise, n=n), name="w"))
    baked = bake_document(app.document(), {"rise": 3})
    objects = node(check_valid(baked), "w")["props"]["objects"]
    outer = objects[2]["positions"]["$track"]
    assert len(objects) == 6 and outer["param"] == "n" and outer["values"][0]["$track"]["param"] == "rise"
    got = resolve(objects[2]["positions"], {"rise": 1.25, "n": 0.0}, baked.buffers)
    np.testing.assert_allclose(got, sk.scene.to_scene_objects(arch(1.25 * 4 / 6))[2]["positions"], atol=1e-6)
    data = baked.to_dict()
    assert sk.Deck.from_jsonstring(json.dumps(data)).__data__ == data  # nested tracks round-trip


def test_params_held_at_one_value_and_errors():
    a, b, c = (sk.Slider(name, 0.0, 1.0) for name in "abc")

    def three(a, b, c):
        return a + b + c

    app = sk.App(sk.Text(sk.computed(three, a=a, b=b, c=c), name="sum"))
    with pytest.raises(ValueError, match=r"three\(\) \(live-1\) depends on 3 swept params \(a, b, c\)"):
        bake_document(app.document(), {"a": 2, "b": 2, "c": 2})
    data = check_valid(bake_document(app.document(), {"a": 2, "b": 2, "c": [0.5]}))
    assert node(data, "sum")["props"]["text"]["$track"]["values"][1]["$track"]["values"] == [1.5, 2.5]
    with pytest.raises(ValueError, match=r"needed by three\(\)"):
        bake_document(app.document(), {"a": 2})
    with pytest.raises(ValueError, match="unknown params"):
        bake_document(app.document(), {"d": 2, "a": 2, "b": 2, "c": 2})

    def broken(a):
        raise ZeroDivisionError("boom")

    app = sk.App(sk.Text(sk.computed(broken, a=a)))
    with pytest.raises(RuntimeError, match=r"broken\(\) \(live-1\) failed at a=0.0: ZeroDivisionError: boom"):
        bake_document(app.document(), {"a": 2})


def test_computed_poses_bake_to_a_screw_track():
    angle = sk.Slider("angle", 0.0, 0.5)
    blocks = [make_fixtures.box((0, 0, 0)), make_fixtures.box((2, 0, 0))]

    def poses(angle):
        return [make_fixtures.rotation_about_axis((1, 0, 0), (0, 1, 0), angle), np.eye(4)]

    app = sk.App(sk.Viewer(blocks, poses=sk.computed(poses, angle=angle), scale=2, name="v"))
    baked = bake_document(app.document(), {"angle": 3})
    data = check_valid(baked)
    (bodies,) = node(data, "v")["props"]["objects"]
    track = bodies["poses"]["$track"]
    assert track["interp"] == "screw" and data["buffers"][track["values"]["$ref"]]["shape"] == [3, 2, 4, 4]
    last = np.asarray(baked.buffers.get(track["values"]["$ref"]))[-1, 0]
    np.testing.assert_allclose(last, make_fixtures.rotation_about_axis((1, 0, 0), (0, 1, 0), 1.0), atol=1e-6)


def test_bake_one_binding_and_constant_results():
    rise = sk.Slider("rise", 0.0, 1.0)
    binding = sk.LiveBinding("x", sk.computed(lambda rise: np.ones(3), rise=rise))
    store = BufferStore()
    assert bake(binding, {"rise": 4}, store).keys() == {"$ref"}  # the same every time: no track
    series = sk.LiveBinding("s", sk.computed(lambda rise: [[0.0, 1.0], [rise, rise]], rise=rise), convert=lambda r: r)
    with pytest.raises(ValueError, match="context"):
        bake(series, {"rise": 2}, store, context="nowhere")
    plain = make_fixtures.element_text().document()
    assert bake_document(plain).data == plain.data


def test_literal_and_computed_series_get_different_names():
    r = sk.Slider("r", 0.0, 1.0, value=0.5)
    plot = sk.Plot(([0, 1], [0, 1]), sk.computed(lambda r: ([0, 1], [0, r]), r=r), name="p", cursor=r)
    baked = bake_document(sk.App(plot, controls=[r]).document(), {"r": 3})
    node = baked.data["slides"][0]["root"]["children"][0]["children"][0]["children"][0]
    assert [s["name"] for s in node["props"]["series"]] == ["series-1", "d1-series-1"]


def test_cursor_series_may_name_a_computed_series():
    r = sk.Slider("r", 0.0, 1.0, value=0.5)

    def curve(r):
        return sk.Series([0, 1], [0, r], name="M")

    app = sk.App(sk.Plot(sk.computed(curve, r=r), cursor=r, cursor_series="M", name="p"), controls=[r])
    baked = bake_document(app.document(), {"r": 3})  # the name is known (and checked) once baked
    node = baked.data["slides"][0]["root"]["children"][0]["children"][0]["children"][0]
    assert node["props"]["cursor"]["series"] == "M"
    wrong = sk.App(sk.Plot(sk.computed(curve, r=r), cursor=r, cursor_series="N", name="p"), controls=[r])
    with pytest.raises(ValueError, match=r"unknown series 'N'; series: M; .*'d<i>-series-<n>'"):
        bake_document(wrong.document(), {"r": 3})
    with pytest.raises(ValueError, match=r"cursor_series 'N' is not a series name; names: series-1; .*d<i>-series"):
        sk.Plot(([0, 1], [0, 1]), cursor=r, cursor_series="N")  # literal series only: an error at once


def test_the_same_function_and_arguments_are_computed_once():
    calls = []

    def deformed(w):
        calls.append(w)
        return ([[0, 0, 0], [1, 0, 0], [0, 1, w]], [[0, 1, 2]])

    w = sk.Slider("w", 0.0, 1.0, value=0.5)
    deck = sk.Deck()
    deck.slide().add(sk.Viewer(sk.computed(deformed, w=w), name="a"), sk.Viewer(sk.computed(deformed, w=w), name="b"))
    document = deck.document()
    assert len(document.live) == 2  # two places, two converted values ...
    bake_document(document, {"w": 5})
    assert sorted(calls) == [0.0, 0.25, 0.5, 0.75, 1.0]  # ... one call per value
