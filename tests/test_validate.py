import copy
import json

import pytest

from stagekit import Code
from stagekit import Column
from stagekit import Connector
from stagekit import Controls
from stagekit import Deck
from stagekit import Equation
from stagekit import Plot
from stagekit import Row
from stagekit import Slider
from stagekit import Svg
from stagekit import Text
from stagekit import Theme
from stagekit import Time
from stagekit import Video
from stagekit import Viewer
from stagekit import validate_document
from stagekit.elements import equation_terms

SQUARE = ([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], [[0, 1, 2, 3]])


# -- construction-time errors list the valid choices ---------------------------------------------


def test_unknown_prop_lists_props():
    with pytest.raises(TypeError, match=r"has no prop 'colour' \(did you mean 'color'\?\); settable props: text, size"):
        Text("x").set(colour="#ff0000")


def test_misspelled_constructor_keyword_lists_keywords_and_closest():
    import inspect

    import stagekit as sk

    with pytest.raises(TypeError, match=r"Equation\(\) has no keyword 'fokus' \(did you mean 'focus'\?\); valid"):
        sk.Equation(r"{{H}}", fokus="H")
    with pytest.raises(TypeError, match=r"Text\(\) has no keyword 'alignn' .*valid keywords: text, format, size"):
        Text("x", alignn="left")
    with pytest.raises(TypeError, match=r"Series\(\) has no keyword 'lable' \(did you mean 'label'\?\)"):
        sk.Series([0, 1], [0, 1], lable="H")
    for cls in (sk.Viewer, sk.Plot, sk.Row, sk.Controls, sk.Custom, sk.Series):  # every class is checked
        with pytest.raises(TypeError, match="has no keyword 'zzz'"):
            cls(zzz=1)
    assert "focus" in inspect.signature(sk.Equation).parameters  # the signature is unchanged


def test_bad_enum_lists_choices():
    with pytest.raises(ValueError, match='must be one of "left", "center", "right"'):
        Text("x", align="middle")


def test_unsettable_prop_lists_settable_props():
    with pytest.raises(ValueError, match="cannot be set by a step; settable props: text, size"):
        Text("x").set(format="plain")


def test_dynamic_value_on_static_prop():
    t = Time("t", frames=2)
    with pytest.raises(TypeError, match="cannot be bound to a Time; props that accept dynamic values: text, visible"):
        Text("x", align=t)


def test_unknown_view_lists_views():
    with pytest.raises(ValueError, match="unknown view 'isometric'; valid views: iso, front, back, left, right, top"):
        Viewer(SQUARE, view="isometric")


def test_unknown_camera_key():
    with pytest.raises(ValueError, match="valid keys: target, zoom, azimuth, elevation"):
        Viewer(SQUARE).set(camera={"distance": 3})


def test_unknown_param_in_step_lists_params():
    deck = Deck()
    s = deck.slide()
    t = Time("increment", frames=3)
    s.add(Controls(t))
    with pytest.raises(ValueError, match="unknown param 'incremnet'.*known params: increment"):
        s.step(incremnet=2)
    with pytest.raises(ValueError, match=r"in \[0, 2\]"):
        s.step(increment=5)


def test_duplicate_name_on_slide():
    s = Deck().slide()
    s.add(Text("a", name="x"))
    with pytest.raises(ValueError, match="duplicate name 'x'"):
        s.add(Code("b", name="x"))
    assert len(s.root.children) == 1


def test_same_element_twice_on_slide():
    s = Deck().slide()
    a = Text("a")
    with pytest.raises(ValueError, match="added twice"):
        s.add(Row(a, a))


def test_duplicate_param_names():
    deck = Deck()
    deck.slide().add(Controls(Slider("rise", 0, 1)), Controls(Slider("rise", 0, 2)))
    with pytest.raises(ValueError, match="two different params are named 'rise'"):
        deck.document()


def test_equation_terms_checked():
    assert equation_terms(r"{{H}} = {{w:\frac{a}{b}}} + {{H}}") == ["H", "w"]
    with pytest.raises(ValueError, match="unknown term 'X'; terms: H, w"):
        Equation("{{H}} = {{w}}").set(focus="X")
    with pytest.raises(ValueError, match="not closed"):
        equation_terms("{{H:\\frac{a}{b}")


def test_misc_construction_errors():
    with pytest.raises(ValueError, match="cues"):
        Video("clip.mp4", embed=False, cues=[0, 2], cue=2)
    with pytest.raises(ValueError, match="weights has 1 entries for 2 children"):
        Row(Text("a"), Text("b"), weights=[1])
    with pytest.raises(ValueError, match="unknown theme token 'accentt'"):
        Theme(accentt="#000000")
    with pytest.raises(ValueError, match="'none', 'fade', 'slide', 'morph'"):
        Deck().slide(transition="dissolve")
    with pytest.raises(ValueError, match="'linear', 'in', 'out', 'inOut'"):
        s = Deck().slide()
        s.add(Text("a", name="a"))
        s.step(s["a"].set(opacity=0.5), ease="bounce")
    with pytest.raises(ValueError, match="no dots"):
        Text("x", name="has.dot")
    with pytest.raises(TypeError, match="Viewer shows geometry"):
        Viewer(Text("x"))
    with pytest.raises(ValueError, match="cursor_series 'nope'"):
        Plot(([0, 1], [0, 1]), cursor=Time("t", frames=2), cursor_series="nope")


def test_step_on_element_of_other_slide():
    deck = Deck()
    a = Text("a", name="a")
    deck.slide().add(a)
    other = deck.slide()
    other.add(Text("b"))
    other.step(a.set(opacity=0.5))
    with pytest.raises(ValueError, match="not on this slide"):
        deck.document()


def test_connector_to_missing_element():
    deck = Deck()
    deck.slide().add(Text("a", name="a"), Connector("a", "ghost"))
    with pytest.raises(ValueError, match="no element 'ghost' on this slide"):
        deck.document()


# -- validate_document on wire documents ----------------------------------------------------------


def base_document():
    t = Time("t", frames=3)
    deck = Deck()
    s = deck.slide()
    s.add(Column(Text("a", name="a"), Svg("<svg></svg>", name="fig")), Controls(t))
    s.step(s["a"].set(opacity=0.5), t=2)
    return deck.document().to_dict()


def test_valid_document_has_no_problems():
    assert validate_document(base_document()) == []


@pytest.mark.parametrize(
    "mutate, message",
    [
        (lambda d: d.update(stagekit=2), "document.stagekit: must be 1"),
        (lambda d: d["slides"][0]["steps"][0]["set"].update({"a.format": "plain"}), "prop 'format' is not settable"),
        (lambda d: d["slides"][0]["steps"][0]["set"].update({"ghost.opacity": 0.5}), "no element 'ghost'"),
        (lambda d: d["slides"][0]["steps"][0]["set"].update({"speed": 1}), "unknown param 'speed'"),
        (lambda d: d["slides"][0]["steps"][0]["set"].update({"t": 7}), r"in \[0, 2\]"),
        (lambda d: d["slides"][0]["root"]["children"][0]["props"].update(gap="wide"), "gap: expected number or null"),
        (lambda d: d["slides"][0]["root"]["children"][0]["props"].update(colour=1), "unknown key 'colour'"),
        (lambda d: d["slides"][0]["root"]["children"][0]["children"][0].update(type="txt"), "must be one of"),
        (lambda d: d["slides"][0]["root"]["children"][1]["props"].update(params=["speed"]), "unknown param 'speed'"),
        (
            lambda d: d["slides"][0]["root"]["children"][0]["children"][0]["props"].update(text={"$param": "u"}),
            "unknown param 'u'",
        ),
        (
            lambda d: d["slides"][0]["root"]["children"][0]["children"][0]["props"].update(text={"$ref": "b0"}),
            "unknown buffer 'b0'",
        ),
        (lambda d: d["slides"].append(copy.deepcopy(d["slides"][0])), "duplicate slide names"),
    ],
)
def test_document_problems(mutate, message):
    data = base_document()
    mutate(data)
    problems = validate_document(data)
    assert problems, "expected a problem"
    assert any(__import__("re").search(message, p) for p in problems), problems


def test_from_json_rejects_invalid_document():
    data = base_document()
    data["slides"][0]["transition"] = "dissolve"
    with pytest.raises(ValueError, match="transition"):
        Deck.from_jsonstring(json.dumps(data))


def test_a_step_styling_an_unknown_object_is_an_error():
    import stagekit as sk

    triangle = ([[0, 0, 0], [1, 0, 0], [0, 1, 0]], [[0, 1, 2]])
    deck = sk.Deck()
    viewer = sk.Viewer(sk.styled(triangle, name="roof"), name="v")
    deck.slide().add(viewer).step(viewer.set(styles={"rof": {"color": "#ff0000"}}))
    with pytest.raises(ValueError, match=r"steps\[0\]\.set\['v\.styles'\]: unknown object 'rof'; objects: roof"):
        deck.document()
    ok = sk.Deck()
    ok.slide().add(viewer).step(viewer.set(styles={"roof": {"color": "#ff0000"}}))
    ok.document()
