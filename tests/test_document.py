import json

import numpy as np
import pytest

import stagekit as sk
from stagekit import App
from stagekit import Code
from stagekit import Column
from stagekit import Controls
from stagekit import Deck
from stagekit import Equation
from stagekit import Plot
from stagekit import Row
from stagekit import Slider
from stagekit import Text
from stagekit import Time
from stagekit import Track
from stagekit import Viewer
from stagekit import computed

SQUARE = ([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], [[0, 1, 2, 3]])


def design_example():
    """The deck of DESIGN.md section 8."""
    deck = Deck("Title", theme="light")
    s = deck.slide("Collapse mechanism", notes="...")
    poses = np.tile(np.eye(4), (5, 2, 1, 1))
    t = Time("increment", frames=len(poses), fps=12)
    mech = Viewer([SQUARE, SQUARE], poses=Track(t, poses, interp="screw"), view="front", name="mech")
    eq = Equation(r"{{H}} = \frac{ {{w}} L^2 }{ 8 {{f}} }", name="eq")
    curve = (np.arange(5.0), np.arange(5.0) ** 2)
    s.add(Row(mech, Column(eq, Plot(curve, cursor=t))), Controls(t))
    s.step(eq.set(focus="H"))
    s.step(mech.set(camera={"zoom": 2.5, "target": [0.5, 0.5, 0]}), duration=1.5)
    s.step(increment=t.end, duration=3)
    return deck


def test_design_example_builds():
    doc = design_example().document()
    data = doc.data
    assert data["stagekit"] == 1 and data["mode"] == "deck"
    assert list(data["params"]) == ["increment"]
    slide = data["slides"][0]
    steps = slide["steps"]
    assert steps[0]["set"] == {"eq.focus": "H"}
    assert steps[1]["set"]["mech.camera"] == {
        "target": [0.5, 0.5, 0.0],
        "zoom": 2.5,
        "azimuth": -90.0,
        "elevation": 0.0,
    }
    assert steps[2] == {"set": {"increment": 4}, "duration": 3.0, "ease": "inOut"}
    viewer = slide["root"]["children"][0]["children"][0]
    bodies = viewer["props"]["objects"][0]
    assert bodies["kind"] == "bodies" and len(bodies["bodies"]) == 2
    poses = bodies["poses"]["$track"]
    assert poses["interp"] == "screw" and poses["param"] == "increment"
    assert data["buffers"][poses["values"]["$ref"]] == {"dtype": "float32", "shape": [5, 2, 4, 4]}


def test_round_trip_design_example():
    deck = design_example()
    text = deck.to_jsonstring()
    again = Deck.from_jsonstring(text)
    assert again.to_jsonstring() == text
    assert json.loads(text) == Deck.__from_data__(deck.__data__).__data__


def test_round_trip_through_file(tmp_path):
    deck = design_example()
    path = tmp_path / "talk.json"
    text = deck.to_json(path, pretty=True)
    assert path.read_text() == text
    assert Deck.from_json(path).to_jsonstring() == deck.to_jsonstring()


def test_auto_names_are_unique_and_deterministic():
    deck = Deck()
    shared = Text("same object on two slides")
    deck.slide().add(Text("a"), Text("b", name="text-2"), shared)
    deck.slide().add(Text("c"), shared)
    data = deck.document().data
    first = [c["name"] for c in data["slides"][0]["root"]["children"]]
    second = [c["name"] for c in data["slides"][1]["root"]["children"]]
    assert first == ["text-1", "text-2", "text-3"]
    assert second == ["text-4", "text-3"]
    assert [s["name"] for s in data["slides"]] == ["slide-1", "slide-2"]
    assert deck.document().data == data


def test_app_layout():
    rise = Slider("rise", 0.5, 2.0, value=1.0)
    app = App(Text(rise), controls=[rise], title="app")
    data = app.document().data
    assert data["mode"] == "app" and len(data["slides"]) == 1
    row = data["slides"][0]["root"]["children"][0]
    assert row["type"] == "row" and row["props"]["weights"] == [3.0, 1.0]
    assert row["children"][1] == {
        "type": "controls",
        "name": "controls",
        "props": {"params": ["rise"], "direction": "column", "visible": True, "opacity": 1.0, "at": None},
        "children": [],
    }
    again = Deck.from_jsonstring(app.to_jsonstring())
    assert isinstance(again, App) and again.to_jsonstring() == app.to_jsonstring()


def test_live_values_are_collected():
    rise = Slider("rise", 0.5, 2.0, value=1.0)
    caption = computed(lambda rise: f"{rise:.1f}", rise=rise)
    deck = Deck()
    deck.slide().add(Text(caption, name="a"), Text(caption, name="b"), Viewer(computed(lambda rise: SQUARE, rise=rise)))
    doc = deck.document()
    assert list(doc.live) == ["live-1", "live-2"]
    texts = doc.data["slides"][0]["root"]["children"]
    assert texts[0]["props"]["text"] == texts[1]["props"]["text"] == {"$live": {"id": "live-1", "params": ["rise"]}}
    assert doc.live["live-1"].evaluate({"rise": 1.25}) == "1.2"
    store = sk.scene.BufferStore()
    meshes = doc.live["live-2"].encode({"rise": 1.0}, store)
    assert meshes[0]["kind"] == "mesh" and meshes[0]["name"] == "d0-mesh0"
    assert meshes[0]["positions"]["$ref"] in store
    # a $live comes back as a Computed without its function and is written identically
    again = Deck.from_jsonstring(deck.to_jsonstring())
    assert again.to_jsonstring() == deck.to_jsonstring()


def test_document_buffers_and_to_dict():
    deck = Deck()
    deck.slide().add(Viewer(SQUARE, SQUARE))
    doc = deck.document()
    assert all(set(entry) == {"dtype", "shape"} for entry in doc.data["buffers"].values())
    full = doc.to_dict()
    assert all("data" in entry for entry in full["buffers"].values())
    urls = doc.to_dict(buffers="url", url_prefix="talk_files/")
    assert all(entry["url"].startswith("talk_files/b") for entry in urls["buffers"].values())
    # equal arrays are stored once
    assert len(doc.data["buffers"]) == 4


def test_element_data_round_trip():
    t = Time("t", frames=3)
    plot = Plot((np.arange(3.0), np.arange(3.0)), cursor=t, cursor_x=Track(t, [0.0, 1.0, 2.0]), name="p")
    data = plot.__data__
    assert set(data) == {"node", "params", "buffers"}
    again = sk.Element.__from_data__(data)
    assert again.__data__ == data
    code = Code("x = 1", highlight=1, name="c")
    assert sk.Element.__from_data__(code.__data__).__data__ == code.__data__


def test_slide_params_and_unknown_slide_param():
    t = Time("t", frames=5)
    deck = Deck()
    s = deck.slide(params={t: 2})
    s.add(Controls(t))
    assert deck.document().data["slides"][0]["params"] == {"t": 2}
    deck2 = Deck()
    deck2.slide(params={"nope": 1}).add(Text("x"))
    with pytest.raises(ValueError, match="unknown param 'nope'"):
        deck2.document()


def test_app_names_the_names_it_reserves():
    import stagekit as sk

    r = sk.Slider("r", 0, 1)
    for name in ("main", "controls", "app"):
        with pytest.raises(ValueError, match="App reserves the element names 'main', 'controls' and 'app'"):
            sk.App(sk.Column(sk.Text("x", name=name)), controls=[r])
    sk.App(sk.Text("x", name="mains"), controls=[r]).document()
