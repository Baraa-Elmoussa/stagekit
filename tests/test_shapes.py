"""Shapes (docs/contract.md section 6): the wire element ``shape``, ``Shape`` and its flat helpers."""

import copy

import numpy as np
import pytest

import stagekit as sk
from stagekit import validate_document
from stagekit.catalog import api_entry
from stagekit.catalog import api_text
from stagekit.elements import SHAPE_PROPS
from stagekit.elements import shape_problems


def _node(deck, name, slide=0):
    stack = [deck.document().data["slides"][slide]["root"]]
    while stack:
        node = stack.pop()
        if node["name"] == name:
            return node
        stack.extend(node["children"])
    raise KeyError(name)


# -- helpers and defaults ------------------------------------------------------------------------


@pytest.mark.parametrize(
    "make, kind",
    [
        (lambda: sk.Box("a"), "rect"),
        (lambda: sk.Ellipse("a"), "ellipse"),
        (lambda: sk.Brace("a"), "brace"),
        (lambda: sk.Line([(0, 0), (1, 1)]), "line"),
        (lambda: sk.Arrow([(0, 0), (1, 1)]), "arrow"),
        (lambda: sk.Polygon([(0, 0), (1, 0), (0, 1)]), "polygon"),
        (lambda: sk.Callout("a", target=(10, 10), at=(0, 0, 100, 50)), "callout"),
        (lambda: sk.Highlight("x"), "highlight"),
    ],
)
def test_every_helper_makes_its_kind(make, kind):
    shape = make()
    assert isinstance(shape, sk.Shape) and shape.type == "shape" and shape.props["kind"] == kind
    assert shape.on_canvas == (kind in ("line", "arrow", "polygon", "callout", "highlight"))
    assert set(shape.props) == set(sk.Shape.all_fields())  # every prop on the wire


def test_defaults_come_from_the_theme_and_the_kind():
    arrow, line = sk.Arrow([(0, 0), (10, 0)]), sk.Line([(0, 0), (10, 0)])
    assert arrow.props["head"] == "end" and line.props["head"] == "none"
    assert sk.Shape("arrow", points=[(0, 0), (1, 1)]).props["head"] == "end"
    for key in ("fill", "stroke", "stroke_width", "size", "color", "at"):
        assert arrow.props[key] is None
    assert arrow.props["progress"] == 1.0 and arrow.props["rotation"] == 0.0 and arrow.props["pad"] == 8.0


def test_points_are_flat_canvas_coordinates():
    expected = [100.0, 700.0, 400.0, 500.0]
    assert sk.Line([(100, 700), (400, 500)]).props["points"] == expected
    assert sk.Line(np.array([[100, 700], [400, 500]])).props["points"] == expected
    assert sk.Line([100, 700, 400, 500]).props["points"] == expected
    with pytest.raises(ValueError, match=r"Line: a line needs at least 2 points; got 1"):
        sk.Line([(0, 0)])
    with pytest.raises(ValueError, match=r"points must be \[x, y\] pairs; got 3 numbers"):
        sk.Line([0, 0, 1])
    with pytest.raises(ValueError, match="a polygon needs at least 3 points; got 2"):
        sk.Polygon([(0, 0), (1, 1)])
    with pytest.raises(ValueError, match=r"\[x, y\] pairs .* shape \[2, 3\]"):
        sk.Line([(0, 0, 0), (1, 1, 1)])


def test_points_track_and_computed_are_flattened():
    t = sk.Time("t", frames=3)
    values = np.arange(3 * 2 * 2, dtype=float).reshape(3, 2, 2)
    arrow = sk.Arrow(sk.Track(t, values), name="a")
    assert arrow.props["points"].values.shape == (3, 4)
    deck = sk.Deck()
    deck.slide().add(arrow)
    points = _node(deck, "a")["props"]["points"]
    assert "$track" in points and points["$track"]["interp"] == "linear"
    stepped = sk.Line(sk.Track(t, [[(0, 0), (1, 1)], [(0, 0), (2, 2)], [(0, 0), (3, 3)]], interp="step"))
    assert stepped.props["points"].values[2] == [0.0, 0.0, 3.0, 3.0]
    rise = sk.Slider("rise", 0.0, 1.0)
    curve = sk.Line(sk.computed(lambda rise: [(0, 0), (100, 100 * rise)], rise=rise))
    assert curve.converter("points")([(0, 0), (1, 2)]) == [0.0, 0.0, 1.0, 2.0]
    with pytest.raises(TypeError, match="points cannot be bound to a single Param"):
        sk.Line(rise)


def test_visual_props_take_params_and_tracks():
    level = sk.Slider("level", 0.0, 1.0, value=0.5)
    line = sk.Line([(0, 0), (100, 0)], progress=level, stroke=sk.Track(level, ["#000000", "#ff0000"]), name="l")
    deck = sk.Deck()
    deck.slide().add(line)
    props = _node(deck, "l")["props"]
    assert props["progress"] == {"$param": "level"} and "$track" in props["stroke"]
    with pytest.raises(TypeError, match="cannot be bound"):
        sk.Line([(0, 0), (1, 1)], head=level)


# -- errors in the style of the others -----------------------------------------------------------


def test_unknown_kind_lists_the_kinds():
    with pytest.raises(ValueError, match="Shape kind must be one of 'rect', 'ellipse', 'brace', 'line'"):
        sk.Shape("circle")


def test_props_of_another_kind_are_refused():
    with pytest.raises(ValueError, match=r"Line: 'radius' does not apply to a line; props of a line: points, stroke"):
        sk.Shape("line", points=[(0, 0), (1, 1)], radius=4)
    with pytest.raises(ValueError, match=r"'points' does not apply to a rect"):
        sk.Shape("rect", points=[(0, 0), (1, 1)])
    with pytest.raises(ValueError, match=r"'at' does not apply to an arrow"):
        sk.Shape("arrow", points=[(0, 0), (1, 1)], at=(0, 0, 10, 10))
    with pytest.raises(ValueError, match=r"'target' does not apply to a highlight"):
        sk.Shape("highlight", around="x", target=(1, 1))
    with pytest.raises(TypeError, match=r"Box\(\) has no keyword 'points'"):
        sk.Box(points=[(0, 0), (1, 1)])
    with pytest.raises(TypeError, match=r"Arrow\(\) has no keyword 'heads' \(did you mean 'head'\?\)"):
        sk.Arrow([(0, 0), (1, 1)], heads="both")


def test_bad_choices_list_the_valid_ones():
    with pytest.raises(ValueError, match='must be one of "end", "start", "both", "none"'):
        sk.Arrow([(0, 0), (1, 1)], head="tip")
    with pytest.raises(ValueError, match='must be one of "down", "up", "left", "right"'):
        sk.Brace(direction="north")
    with pytest.raises(ValueError, match="must be <= 1"):
        sk.Box(progress=1.5)


def test_callout_and_highlight_need_their_anchor():
    with pytest.raises(ValueError, match=r"a callout needs at=\[x, y, w, h\]"):
        sk.Callout("note", target=(10, 20))
    with pytest.raises(ValueError, match="a highlight needs around="):
        sk.Highlight(None)
    with pytest.raises(ValueError, match="Highlight around: unknown key 'parts'; valid keys: element, part"):
        sk.Highlight({"element": "x", "parts": "a"})
    with pytest.raises(ValueError, match="Callout target element must match"):
        sk.Callout("note", target="no.dots", at=(0, 0, 10, 10))


def test_callout_targets():
    eq = sk.Equation(r"{{H}} = {{w}} L", name="eq")
    assert sk.Callout("n", target=(12, 34), at=(0, 0, 9, 9)).props["target"] == [12.0, 34.0]
    assert sk.Callout("n", target=np.array([1, 2]), at=(0, 0, 9, 9)).props["target"] == [1.0, 2.0]
    by_part = sk.Callout("n", target=(eq, "H"), at=(0, 0, 9, 9)).props["target"]
    assert by_part["element"] is eq and by_part["part"] == "H" and by_part["side"] == "auto"
    assert sk.Callout("n", target="eq", at=(0, 0, 9, 9)).props["target"]["element"] == "eq"


def test_steps_set_only_props_of_the_kind():
    arrow = sk.Arrow([(0, 0), (1, 1)], name="a")
    assert arrow.set(progress=1, points=[(0, 0), (5, 5)]).props == {"progress": 1.0, "points": [0.0, 0.0, 5.0, 5.0]}
    with pytest.raises(ValueError, match=r"Arrow\('a'\): 'radius' does not apply to an arrow; settable props"):
        arrow.set(radius=2)
    with pytest.raises(ValueError, match="cannot be set by a step"):
        arrow.set(kind="line")
    with pytest.raises(ValueError, match="an arrow needs at least 2 points; got 1"):
        arrow.set(points=[(0, 0)])
    callout = sk.Callout("n", target=(1, 1), at=(0, 0, 9, 9), name="c")
    with pytest.raises(ValueError, match="a callout keeps a box"):
        callout.set(at=None)
    assert callout.set(at=[1, 2, 3, 4]).props == {"at": [1.0, 2.0, 3.0, 4.0]}


# -- the document --------------------------------------------------------------------------------


def test_shapes_in_a_document_round_trip():
    deck = sk.Deck("shapes")
    s = deck.slide()
    code = sk.Code("a = 1\nb = 2", name="src")
    s.add(
        code,
        sk.Highlight((code, 2), name="hl"),
        sk.Callout("note", target=code, at=(900, 100, 300, 80), name="c"),
        sk.Box("x", at=(10, 10, 100, 100), name="b"),
    )
    s.step(s["b"].set(fill="#ff0000"), s["hl"].set(pad=12))
    data = deck.document().to_dict()
    assert validate_document(data) == []
    hl = _node(deck, "hl")["props"]
    assert hl["around"] == {"element": "src", "part": "2", "point": None, "side": "auto"}
    assert _node(deck, "c")["props"]["target"]["element"] == "src"
    again = sk.Deck.from_jsonstring(deck.to_jsonstring())
    assert again.__data__ == data
    assert again.slides[0]["hl"]._label() == "Highlight('hl')"


def test_anchors_must_be_on_the_slide():
    deck = sk.Deck()
    deck.slide().add(sk.Text("elsewhere", name="other"))
    deck.slide().add(sk.Highlight("other", name="hl"))
    with pytest.raises(ValueError, match=r"props.around: no element 'other' on this slide"):
        deck.document()


def test_validator_checks_shapes_on_the_wire():
    deck = sk.Deck()
    s = deck.slide()
    s.add(sk.Arrow([(0, 0), (100, 0)], name="a"), sk.Box("b", name="b"))
    s.step(s["a"].set(progress=0.5))
    data = deck.document().to_dict()
    nodes = data["slides"][0]["root"]["children"]
    bad = copy.deepcopy(data)
    bad["slides"][0]["root"]["children"][0]["props"]["radius"] = 3.0
    assert any("'radius' does not apply to an arrow" in p for p in validate_document(bad))
    bad = copy.deepcopy(data)
    bad["slides"][0]["root"]["children"][0]["props"]["points"] = [0, 0, 1, 1, 2]
    assert any("points must be [x, y] pairs" in p for p in validate_document(bad))
    bad = copy.deepcopy(data)
    bad["slides"][0]["steps"][0]["set"] = {"a.radius": 2.0}
    assert any("shape prop 'radius' is not settable" in p for p in validate_document(bad))
    bad = copy.deepcopy(data)
    bad["slides"][0]["steps"][0]["set"] = {"b.points": [0, 0, 1, 1]}
    assert any("'points' is not settable" in p for p in validate_document(bad))
    assert nodes[1]["props"]["kind"] == "rect"


def test_a_canvas_shape_in_a_container_placed_with_at_is_refused():
    """Canvas shapes are in canvas coordinates wherever they are added: in an `at` container they would be offset."""
    arrow = sk.Arrow([(100, 100), (700, 100)], name="arr")
    col = sk.Column(sk.Text("column", name="t"), arrow, at=[400, 400, 600, 300], name="col")
    deck = sk.Deck()
    s = deck.slide()
    with pytest.raises(
        ValueError,
        match=r"Arrow\('arr'\) is a canvas shape.*inside Column\('col'\), which is placed with at=.*"
        r"add it to the slide itself",
    ):
        s.add(col)
    assert s.root.children == []  # nothing was added
    # deeper, and a callout or highlight too
    hl = sk.Highlight("t2", name="hl")
    with pytest.raises(ValueError, match=r"Highlight\('hl'\) is a canvas shape"):
        s.add(sk.Row(sk.Column(sk.Text("x", name="t2"), hl), at=[0, 0, 800, 400], name="row"))
    # a container placed in the layout, or a box kind in an at container, is fine
    ok = deck.slide()
    ok.add(sk.Column(sk.Text("a", name="a"), sk.Arrow([(0, 0), (9, 9)], name="b")))
    ok.add(sk.Column(sk.Box("box", name="box"), at=[0, 0, 400, 200], name="c2"))
    deck.document()
    # a step that places a container holding a canvas shape
    later = sk.Column(sk.Text("y", name="y"), sk.Line([(0, 0), (9, 9)], name="ln"), name="later")
    third = deck.slide()
    third.add(later)
    with pytest.raises(ValueError, match=r"Line\('ln'\) is a canvas shape.*Column\('later'\)"):
        third.step(later.set(at=[0, 0, 800, 400]))


def test_validator_refuses_a_canvas_shape_in_an_at_container():
    deck = sk.Deck()
    s = deck.slide()
    s.add(sk.Column(sk.Text("c", name="t"), sk.Arrow([(0, 0), (9, 9)], name="arr"), name="col"))
    data = deck.document().to_dict()
    assert validate_document(data) == []
    bad = copy.deepcopy(data)
    bad["slides"][0]["root"]["children"][0]["props"]["at"] = [400, 400, 600, 300]
    assert any(
        "canvas shape 'arr' is inside 'col', which is placed with at" in p and "add it to the slide itself" in p
        for p in validate_document(bad)
    )
    bad = copy.deepcopy(data)
    bad["slides"][0]["steps"] = [{"set": {"col.at": [0, 0, 100, 100]}, "duration": 0.5, "ease": "inOut"}]
    assert any("canvas shape 'arr' is inside 'col'" in p for p in validate_document(bad))


def test_shape_problems_lists_the_props_of_the_kind():
    assert shape_problems({"kind": "rect", "text": "x", "radius": 4}) == []
    problems = shape_problems({"kind": "highlight", "around": None, "rotation": 15.0})
    assert problems[0].startswith("Shape: 'rotation' does not apply to a highlight; props of a highlight: fill")
    assert "a highlight needs around=" in problems[1]
    assert set(SHAPE_PROPS) == {"rect", "ellipse", "brace", "line", "arrow", "polygon", "callout", "highlight"}


def test_at_is_settable_and_bindable_on_every_element():
    t = sk.Time("t", frames=2)
    for cls in (sk.Text, sk.Code):
        field = cls.all_fields()["at"]
        assert field.settable and field.dynamic and field.tween == "numbers"
    moving = sk.Text("moves", at=sk.Track(t, [[0, 0, 100, 50], [200, 0, 100, 50]]), name="m")
    deck = sk.Deck()
    s = deck.slide()
    s.add(moving, sk.Controls(t))
    assert "$track" in _node(deck, "m")["props"]["at"]
    s.step(moving.set(at=[0, 0, 10, 10]))
    with pytest.raises(ValueError, match="bound to a dynamic value; steps set literal props only"):
        deck.document()


# -- catalog -------------------------------------------------------------------------------------


def test_api_describes_shapes():
    for name in ("Shape", "Box", "Ellipse", "Brace", "Line", "Arrow", "Polygon", "Callout", "Highlight"):
        entry = api_entry(name)
        assert entry["kind"] == "class" and entry["summary"] and entry["example"], name
        assert entry["element_type"] == "shape"
    shape = {p["name"]: p for p in api_entry("Shape")["parameters"]}
    assert shape["kind"]["choices"] == ["rect", "ellipse", "brace", "line", "arrow", "polygon", "callout", "highlight"]
    assert shape["head"]["choices"] == ["end", "start", "both", "none"]
    arrow = {p["name"]: p for p in api_entry("Arrow")["parameters"]}
    assert arrow["head"]["default"] == "end" and arrow["points"]["type"].startswith("list of (x, y) in canvas px")
    text = api_text("Callout")
    assert "Anchor fields:" in text and "Example:" in text
    assert any(m["name"] == "enter" for m in api_entry("Box")["methods"])
