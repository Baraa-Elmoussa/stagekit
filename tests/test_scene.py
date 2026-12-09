"""Conversion of plain Python objects to scene objects (stagekit.scene.convert), rigid bodies, styles."""

import json
import subprocess
import sys
import time

import numpy as np
import pytest

import stagekit as sk
from conftest import ROOT
from make_fixtures import box
from make_fixtures import rotation_about_axis
from stagekit.scene import arrows
from stagekit.scene import label_object
from stagekit.scene import mesh_object
from stagekit.scene import points_object
from stagekit.scene import register_converter
from stagekit.scene import styled
from stagekit.scene import to_scene_objects
from stagekit.scene.convert import _CONVERTERS

SQUARE = ([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], [[0, 1, 2, 3]])


def test_vertices_faces_tuple_becomes_mesh():
    (mesh,) = to_scene_objects([SQUARE])
    assert mesh["kind"] == "mesh" and mesh["name"] == "mesh0"
    assert mesh["positions"].dtype == np.float32 and mesh["positions"].shape == (4, 3)
    assert mesh["triangles"].dtype == np.uint32 and mesh["triangles"].shape == (2, 3)
    assert mesh["triangle_faces"].tolist() == [0, 0]
    # every boundary edge, never the diagonal
    assert sorted(map(tuple, mesh["edges"].tolist())) == [(0, 1), (0, 3), (1, 2), (2, 3)]
    assert mesh["mesh_edges"] is None
    assert to_scene_objects(SQUARE)[0]["kind"] == "mesh"  # a bare tuple is one item
    (all_edges,) = to_scene_objects([SQUARE], mesh_edges=True)
    assert all_edges["mesh_edges"].shape == (4, 2)


def test_points_and_lists_and_names():
    objects = to_scene_objects([np.zeros((3, 3)), [SQUARE, SQUARE]], prefix="d0-")
    assert [o["name"] for o in objects] == ["d0-points0", "d0-mesh0", "d0-mesh1"]


def test_arrays_and_nested_lists():
    segments = to_scene_objects([np.zeros((4, 2, 3))])[0]
    assert segments["kind"] == "lines" and segments["segments"].shape == (4, 2)
    assert to_scene_objects([[0.0, 1.0, 2.0]])[0]["positions"].tolist() == [[0, 1, 2]]
    assert to_scene_objects([[[0, 0, 0], [1, 1, 1]]])[0]["kind"] == "points"
    assert to_scene_objects([[[[0, 0, 0], [1, 1, 1]]]])[0]["kind"] == "lines"
    with pytest.raises(TypeError, match=r"shape \[4, 4\]"):
        to_scene_objects([np.eye(4)])


def test_dicts_name_objects():
    objects = to_scene_objects([{"slab": SQUARE, "supports": np.zeros((2, 3)), "blocks": [SQUARE, SQUARE]}])
    assert [o["name"] for o in objects] == ["slab", "supports", "blocks-mesh0", "blocks-mesh1"]
    with pytest.raises(ValueError, match="dict key"):
        to_scene_objects([{"a.b": SQUARE}])
    # a generated name never takes a name the user gave elsewhere
    objects = to_scene_objects([SQUARE, {"mesh0": SQUARE}])
    assert [o["name"] for o in objects] == ["mesh1", "mesh0"]
    with pytest.raises(ValueError, match="duplicated"):
        to_scene_objects([{"a": SQUARE}, styled(SQUARE, name="a")])


def test_styled_options():
    (mesh,) = to_scene_objects(
        [styled(SQUARE, name="slab", color=(1.0, 0.5, 0.0), opacity=0.4, visible=False, edges=False, mesh_edges=True)]
    )
    assert (mesh["name"], mesh["color"], mesh["opacity"], mesh["visible"]) == ("slab", "#ff8000", 0.4, False)
    assert mesh["edges"] is None and mesh["mesh_edges"].shape == (4, 2)
    (line,) = to_scene_objects([styled(np.zeros((2, 2, 3)), width=3, dashed=True, color="#123456")])
    assert (line["width"], line["dashed"], line["color"]) == (3.0, True, "#123456")
    (dots,) = to_scene_objects([styled(np.zeros((2, 3)), size=10, colors=[(1.0, 0, 0), (0, 0, 1.0)])])
    assert dots["size"] == 10 and dots["colors"].tolist() == [[255, 0, 0], [0, 0, 255]]
    restyled = to_scene_objects([styled(points_object("p", [[0, 0, 0]]), name="q", opacity=0.5)])[0]
    assert restyled["name"] == "q" and restyled["opacity"] == 0.5
    assert styled(styled(SQUARE, color="#ff0000"), name="x").options == {"color": "#ff0000", "name": "x"}
    with pytest.raises(TypeError, match="valid options"):
        styled(SQUARE, colour="#ff0000")
    with pytest.raises(ValueError, match="name"):
        styled(SQUARE, name="a b")


def test_scalars_and_colors():
    vertices, faces = box()
    per_vertex = to_scene_objects([styled((vertices, faces), scalars=np.arange(8.0), colormap="diverging")])[0]
    assert per_vertex["scalars"]["on"] == "vertex" and per_vertex["scalars"]["range"] == [0.0, 7.0]
    assert per_vertex["scalars"]["colormap"] == "diverging"
    per_face = to_scene_objects([styled((vertices, faces), scalars={"values": np.ones(6), "range": [0, 2]})])[0]
    assert per_face["scalars"]["on"] == "face" and per_face["scalars"]["range"] == [0.0, 2.0]
    flat = to_scene_objects([styled((vertices, faces), scalars=np.ones(8))])[0]
    assert flat["scalars"]["range"] == [0.5, 1.5]  # a constant field still has a range
    hexes = to_scene_objects([styled((vertices, faces), colors=["#ff0000"] * 6)])[0]
    assert hexes["colors"]["on"] == "face" and hexes["colors"]["values"].dtype == np.uint8
    with pytest.raises(ValueError, match="one per vertex"):
        to_scene_objects([styled((vertices, faces), scalars=np.ones(5))])
    tri = ([[0, 0, 0], [1, 0, 0], [0, 1, 0]], [[0, 1, 2], [0, 2, 1]])  # 3 vertices, 2 faces: fine
    assert to_scene_objects([styled(tri, scalars=[1, 2])])[0]["scalars"]["on"] == "face"
    square3 = ([[0, 0, 0], [1, 0, 0], [0, 1, 0]], [[0, 1, 2], [0, 2, 1], [1, 2, 0]])
    with pytest.raises(ValueError, match="on='vertex'"):
        to_scene_objects([styled(square3, scalars=[1, 2, 3])])
    t = sk.Time("t", frames=2)
    track = to_scene_objects([styled((vertices, faces), scalars=sk.Track(t, np.array([np.zeros(8), np.arange(8.0)])))])
    assert isinstance(track[0]["scalars"]["values"], sk.Track)
    assert track[0]["scalars"]["range"] == [0.0, 7.0]  # over every sample: the colours do not jump


def test_deforming_mesh():
    vertices, faces = box()
    t = sk.Time("t", frames=3)
    positions = np.stack([np.asarray(vertices) * s for s in (1.0, 1.5, 2.0)])
    (mesh,) = to_scene_objects([(sk.Track(t, positions), faces)])
    assert isinstance(mesh["positions"], sk.Track) and mesh["positions"].values.dtype == np.float32
    assert len(mesh["edges"]) == 12
    (again,) = to_scene_objects([styled((vertices, faces), positions=sk.Track(t, positions))])
    assert again["positions"].values.shape == (3, 8, 3)
    with pytest.raises(ValueError, match=r"\[S, 8, 3\]"):
        to_scene_objects([styled((vertices, faces), positions=sk.Track(t, positions[:, :4]))])


def test_arrows_helper():
    (a,) = to_scene_objects([arrows([0, 0, 0], [[0, 0, 1], [1, 0, 0]], scale=2, name="loads", color="#d55e00")])
    assert a["name"] == "loads" and a["origins"].tolist() == [[0, 0, 0], [0, 0, 0]] and a["scale"] == 2.0
    t = sk.Time("t", frames=2)
    (b,) = to_scene_objects([arrows([[0, 0, 0]], sk.Track(t, np.zeros((2, 1, 3))))])
    assert isinstance(b["vectors"], sk.Track)


def test_bodies_container():
    poses = np.tile(np.eye(4), (2, 1, 1))
    (bodies,) = to_scene_objects([[SQUARE, SQUARE]], poses=poses)
    assert bodies["kind"] == "bodies" and [b["name"] for b in bodies["bodies"]] == ["body0", "body1"]
    assert bodies["poses"].shape == (2, 4, 4)
    with pytest.raises(ValueError, match=r"\[3, 4, 4\]"):
        to_scene_objects([[SQUARE, SQUARE, SQUARE]], poses=poses)


def test_named_bodies_and_pose_dicts():
    blocks = {"left": box((0, 0, 0)), "right": box((2, 0, 0))}
    lift = np.eye(4)
    lift[2, 3] = 1.0
    (bodies,) = to_scene_objects([blocks], poses={"right": lift})
    assert [b["name"] for b in bodies["bodies"]] == ["left", "right"]
    assert bodies["poses"][0].tolist() == np.eye(4).tolist() and bodies["poses"][1, 2, 3] == 1.0
    (container,) = to_scene_objects(
        [styled(list(blocks.values()), name="blocks", color="#888888")], poses=np.eye(4)[None].repeat(2, 0)
    )
    assert container["name"] == "blocks" and container["color"] == "#888888"
    with pytest.raises(ValueError, match="wrap them in a Track"):
        to_scene_objects([list(blocks.values())], poses=np.tile(np.eye(4), (3, 2, 1, 1)))
    with pytest.raises(TypeError, match="static"):
        to_scene_objects(
            [[SQUARE, sk.Track(sk.Time("t", frames=1), [SQUARE[0]], interp="step")]], poses=np.eye(4)[None].repeat(2, 0)
        )
    with pytest.raises(ValueError, match="needs poses"):
        to_scene_objects([SQUARE], scale=10)


def test_scale_magnifies_poses():
    tilt = rotation_about_axis((1, 0, 0), (0, 1, 0), 0.01)
    (bodies,) = to_scene_objects([[box()]], poses=tilt[None], scale=20)
    np.testing.assert_allclose(bodies["poses"][0], rotation_about_axis((1, 0, 0), (0, 1, 0), 0.2), atol=1e-6)
    t = sk.Time("t", frames=2)
    track = sk.Track(t, np.stack([np.eye(4)[None], tilt[None]]), interp="screw")
    (moving,) = to_scene_objects([[box()]], poses=track, scale=20)
    assert moving["poses"] is not track and moving["poses"].param is t and moving["poses"].interp == "screw"
    np.testing.assert_allclose(moving["poses"].values[1, 0], bodies["poses"][0], atol=1e-6)
    (same,) = to_scene_objects([[box()]], poses=sk.Track(t, track.values.astype(np.float32), interp="screw"))
    assert isinstance(same["poses"], sk.Track)
    # computed poses are normalised and magnified when evaluated
    angle = sk.Slider("angle", 0.0, 0.1)
    live = sk.computed(lambda angle: [rotation_about_axis((1, 0, 0), (0, 1, 0), angle)], angle=angle)
    (dynamic,) = to_scene_objects([[box()]], poses=live, scale=10)
    assert isinstance(dynamic["poses"], sk.Computed) and dynamic["poses"].param_names == ["angle"]
    np.testing.assert_allclose(
        dynamic["poses"].evaluate({"angle": 0.01})[0], rotation_about_axis((1, 0, 0), (0, 1, 0), 0.1), atol=1e-6
    )


def test_register_converter():
    class Dot:
        pass

    register_converter(Dot, lambda item, name, **options: [points_object(name, [[0, 0, 0]])])
    try:
        (obj,) = to_scene_objects([Dot()])
        assert obj["kind"] == "points" and obj["name"] == "dot0"
        (styled_dot,) = to_scene_objects([styled(Dot(), name="d", color="#ff0000")])
        assert styled_dot["name"] == "d" and styled_dot["color"] == "#ff0000"
    finally:
        _CONVERTERS.pop()
    with pytest.raises(TypeError, match="cannot show"):
        to_scene_objects([object()])


def test_mesh_object_checks():
    with pytest.raises(ValueError, match="shape"):
        mesh_object("m", [[0, 0]], [[0, 1, 2]])
    with pytest.raises(ValueError, match="index a vertex"):
        mesh_object("m", [[0, 0, 0]], [[0, 1, 2]])
    with pytest.raises(ValueError, match="triangle_faces"):
        mesh_object("m", np.zeros((3, 3)), [[0, 1, 2]], colors={"on": "face", "values": [[1, 2, 3]]})


def test_works_without_compas():
    code = (
        "import sys; sys.modules['compas'] = None\n"
        "import numpy as np\n"
        "from stagekit.scene import to_scene_objects, styled, arrows\n"
        "from stagekit.scene.convert import COMPAS_REGISTERED\n"
        "assert not COMPAS_REGISTERED\n"
        "sq = ([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], [[0, 1, 2, 3]])\n"
        "objs = to_scene_objects([sq, np.zeros((2, 3)), {'a': np.zeros((1, 2, 3))}, arrows([0, 0, 0], [0, 0, 1])])\n"
        "print([o['kind'] for o in objs])\n"
    )
    result = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, cwd=ROOT, check=False)
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == "['mesh', 'points', 'lines', 'arrows']"


def test_viewer_document_with_labels_and_styles():
    deck = sk.Deck("scene")
    label = label_object("tag", [0, 0, 1], "top")
    viewer = sk.Viewer(
        {"slab": SQUARE}, label, arrows([0, 0, 0], [0, 0, 1], name="load"), styles={"slab": {"opacity": 0.5}}
    )
    deck.slide().add(viewer)
    props = deck.document().data["slides"][0]["root"]["children"][0]["props"]
    assert [o["name"] for o in props["objects"]] == ["slab", "tag", "load"]


def test_200_bodies_120_samples_convert_and_serialise_fast():
    n, samples = 200, 120
    blocks = [box((1.1 * (i % 20), 1.1 * (i // 20), 0.0), (1.0, 1.0, 2.0)) for i in range(n)]
    angles = np.linspace(0, 0.02, samples)
    poses = np.empty((samples, n, 4, 4))
    for i in range(n):
        hinge = (1.1 * (i % 20) + 1.0, 0.0, 0.0)
        for k, angle in enumerate(angles):
            poses[k, i] = rotation_about_axis(hinge, (0, 1, 0), angle)
    t = sk.Time("increment", frames=samples, fps=24)
    start = time.perf_counter()
    deck = sk.Deck("bodies")
    deck.slide().add(sk.Viewer(blocks, poses=sk.Track(t, poses, interp="screw"), scale=10, name="mech"), sk.Controls(t))
    text = json.dumps(deck.document().to_dict())
    elapsed = time.perf_counter() - start
    data = json.loads(text)
    (bodies,) = data["slides"][0]["root"]["children"][0]["props"]["objects"]
    assert len(bodies["bodies"]) == n and bodies["poses"]["$track"]["interp"] == "screw"
    assert data["buffers"][bodies["poses"]["$track"]["values"]["$ref"]]["shape"] == [samples, n, 4, 4]
    assert elapsed < 1.0, f"{elapsed:.2f} s"


def test_styled_dynamic_items():
    rise = sk.Slider("rise", 0.5, 2.0)
    t = sk.Time("t", frames=2)
    viewer = sk.Viewer(
        styled(sk.computed(make_fixtures_arch, rise=rise), name="arch", color="#888888"),
        styled(sk.Track(t, [SQUARE, box()], interp="step"), opacity=0.5),
        styled(SQUARE, positions=sk.Track(t, np.zeros((2, 4, 3)))),
        name="v",
    )
    assert {p.name for p in viewer.params()} == {"rise", "t"}  # params inside styled items are found
    deck = sk.Deck("styled")
    deck.slide().add(viewer)
    document = deck.document()
    (binding,) = document.live.values()
    blocks = binding.evaluate({"rise": 1.0})
    assert [b["name"] for b in blocks][:2] == ["arch-mesh0", "arch-mesh1"] and blocks[0]["color"] == "#888888"
    track = document.data["slides"][0]["root"]["children"][0]["props"]["objects"][1]["$track"]
    assert [sample[0]["opacity"] for sample in track["values"]] == [0.5, 0.5]


def test_viewer_takes_pose_dicts_and_lists():
    blocks = {"a": box(), "b": box((2, 0, 0))}
    lift = np.eye(4)
    lift[2, 3] = 1.0
    deck = sk.Deck("poses")
    deck.slide().add(
        sk.Viewer(blocks, poses={"b": lift}, name="v1"),
        sk.Viewer(list(blocks.values()), poses=[np.eye(4), lift.tolist()], name="v2"),
    )
    slide = deck.document().data["slides"][0]["root"]["children"]
    assert [b["name"] for b in slide[0]["props"]["objects"][0]["bodies"]] == ["a", "b"]
    with pytest.raises(ValueError, match="rigid"):
        sk.Viewer(list(blocks.values()), poses=[np.eye(4), np.diag([2.0, 1, 1, 1])])


def make_fixtures_arch(rise):
    import make_fixtures

    return make_fixtures._arch(rise)


def test_arrows_and_series_check_their_lengths():
    import stagekit as sk

    t = sk.Time("t", frames=2)
    with pytest.raises(
        ValueError, match="arrows: origins and vectors must have the same length; got origins 3, vectors 2"
    ):
        sk.arrows(np.zeros((3, 3)), np.ones((2, 3)))
    with pytest.raises(ValueError, match="origins 3, vectors 2"):
        sk.arrows(np.zeros((3, 3)), sk.Track(t, np.ones((2, 2, 3))))
    with pytest.raises(ValueError, match="Series: x and y must have the same length; got x 3, y 5"):
        sk.Series([0, 1, 2], sk.Track(t, np.zeros((2, 5))))
    sk.arrows([0, 0, 0], [[1, 0, 0], [0, 1, 0]])  # one shared origin is still fine
    sk.Series([0, 1, 2], sk.Track(t, np.zeros((2, 3))))
