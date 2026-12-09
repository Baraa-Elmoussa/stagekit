"""COMPAS geometry to scene objects (compas is installed in the project's .venv)."""

import numpy as np
import pytest

compas = pytest.importorskip("compas")

import compas.geometry as cg  # noqa: E402
from compas.colors import Color  # noqa: E402
from compas.datastructures import Mesh  # noqa: E402

import stagekit as sk  # noqa: E402
from stagekit.scene import converter_for  # noqa: E402
from stagekit.scene import styled  # noqa: E402
from stagekit.scene import to_scene_objects  # noqa: E402
from stagekit.scene.convert import COMPAS_REGISTERED  # noqa: E402


def one(item, **options):
    (obj,) = to_scene_objects([item], **options)
    return obj


def test_compas_types_are_registered():
    assert COMPAS_REGISTERED
    for item in (cg.Box(1, 1, 1), Mesh.from_polyhedron(6), cg.Frame.worldXY(), cg.Point(0, 0, 0)):
        assert converter_for(item) is not None


def test_mesh_and_polyhedron():
    cube = one(Mesh.from_polyhedron(6))
    assert cube["kind"] == "mesh" and cube["name"] == "mesh0"
    assert cube["positions"].shape == (8, 3) and cube["triangles"].shape == (12, 3) and len(cube["edges"]) == 12
    dodecahedron = one(cg.Polyhedron.from_platonicsolid(12))
    assert dodecahedron["name"] == "polyhedron0"
    assert len(dodecahedron["edges"]) == 30 and len(dodecahedron["triangles"]) == 36
    assert set(dodecahedron["triangle_faces"].tolist()) == set(range(12))


def test_shapes():
    box = one(cg.Box(1, 2, 3))
    assert box["name"] == "box0" and len(box["edges"]) == 12
    np.testing.assert_allclose(np.ptp(box["positions"], axis=0), [1, 2, 3])
    # smooth surfaces draw no lines; cylinder and cone rims are creases
    assert len(one(styled(cg.Sphere(1.0), resolution=16))["edges"]) == 0
    assert len(one(styled(cg.Cylinder(1.0, 2.0), resolution=16))["edges"]) == 32
    for shape in (cg.Cone(1.0, 2.0), cg.Capsule(0.5, 2.0), cg.Torus(2.0, 0.5)):
        mesh = one(styled(shape, resolution=12))
        assert mesh["kind"] == "mesh" and len(mesh["triangles"]) > 0
    coarse, fine = one(styled(cg.Sphere(1.0), resolution=8)), one(styled(cg.Sphere(1.0), resolution=(16, 12)))
    assert len(coarse["positions"]) < len(fine["positions"])


def test_curves_points_vectors_frames():
    line = one(cg.Line([0, 0, 0], [1, 0, 0]))
    assert line["kind"] == "lines" and line["segments"].tolist() == [[0, 1]]
    polyline = one(cg.Polyline([[0, 0, 0], [1, 0, 0], [1, 1, 0]]))
    assert polyline["segments"].tolist() == [[0, 1], [1, 2]]
    lines = one([cg.Line([0, 0, 0], [1, 0, 0]), cg.Line([0, 0, 0], [0, 1, 0])])
    assert lines["kind"] == "lines" and lines["segments"].shape == (2, 2)
    assert one(cg.Point(1, 2, 3))["positions"].tolist() == [[1, 2, 3]]
    cloud = one([cg.Point(1, 2, 3), cg.Point(0, 0, 0)])  # a list of points is one points object
    assert cloud["kind"] == "points" and cloud["positions"].shape == (2, 3)
    assert one(cg.Pointcloud([[0, 0, 0], [1, 1, 1], [2, 2, 2]]))["positions"].shape == (3, 3)
    arrow = one((cg.Point(0, 0, 0), cg.Vector(0, 0, 2)))
    assert arrow["kind"] == "arrows" and arrow["vectors"].tolist() == [[0, 0, 2]]
    pairs = one([(cg.Point(0, 0, 0), cg.Vector(0, 0, 1)), (cg.Point(1, 0, 0), cg.Vector(1, 0, 0))])
    assert pairs["kind"] == "arrows" and pairs["origins"].shape == (2, 3)
    with pytest.raises(TypeError, match="needs an origin"):
        to_scene_objects([cg.Vector(1, 0, 0)])
    frame = one(
        cg.Frame([1, 2, 3], [0, 1, 0], [-1, 0, 0]),
    )
    assert frame["kind"] == "arrows" and frame["name"] == "frame0"
    np.testing.assert_allclose(frame["origins"], [[1, 2, 3]] * 3)
    np.testing.assert_allclose(frame["vectors"], [[0, 1, 0], [-1, 0, 0], [0, 0, 1]], atol=1e-7)


def test_concave_polygon_is_filled():
    polygon = cg.Polygon([[0, 0, 0], [2, 0, 0], [2, 1, 0], [1, 1, 0], [1, 2, 0], [0, 2, 0]])
    mesh = one(polygon)
    v, t = mesh["positions"].astype(float), mesh["triangles"].astype(int)
    area = 0.5 * np.linalg.norm(np.cross(v[t[:, 1]] - v[t[:, 0]], v[t[:, 2]] - v[t[:, 0]]), axis=1).sum()
    assert np.isclose(area, 3.0) and len(mesh["edges"]) == 6


def test_model_with_elements():
    class Element:
        def __init__(self, geometry, use_model=True):
            self.modelgeometry = geometry if use_model else None
            self.geometry = geometry

    class Model:
        def __init__(self, elements):
            self._elements = elements

        def elements(self):
            return iter(self._elements)

    model = Model([Element(cg.Box(1, 1, 1)), Element(Mesh.from_polyhedron(4), use_model=False)])
    objects = to_scene_objects([model])
    assert [o["name"] for o in objects] == ["element0", "element1"]
    assert [len(o["triangles"]) for o in objects] == [12, 4]
    named = to_scene_objects([styled(model, name="vault")])
    assert [o["name"] for o in named] == ["vault-element0", "vault-element1"]


def test_styled_compas_objects():
    mesh = one(styled(Mesh.from_polyhedron(6), name="cube", color=Color(1.0, 0.5, 0.0), mesh_edges=True, opacity=0.5))
    assert mesh["name"] == "cube" and mesh["color"] == "#ff8000" and mesh["opacity"] == 0.5
    assert len(mesh["mesh_edges"]) == 12
    faces = one(styled(cg.Box(1, 1, 1), colors=[Color.red()] * 6))
    assert faces["colors"]["on"] == "face" and faces["colors"]["values"].tolist()[0] == [255, 0, 0]


def test_compas_poses_in_a_viewer():
    blocks = [cg.Box(1, 1, 1), cg.Box(1, 1, 1)]
    frames = [cg.Frame([0, 0, 0.5], [1, 0, 0], [0, 1, 0]), cg.Frame([2, 0, 0.5], [0, 1, 0], [-1, 0, 0])]
    (bodies,) = to_scene_objects([blocks], poses=[cg.Transformation.from_frame(frames[0]), frames[1]])
    assert bodies["poses"].shape == (2, 4, 4) and bodies["poses"].dtype == np.float32
    np.testing.assert_allclose(bodies["poses"][1, :3, 3], [2, 0, 0.5])
    deck = sk.Deck("compas")
    deck.slide().add(sk.Viewer(Mesh.from_polyhedron(6), cg.Frame.worldXY(), blocks[0], name="v"))
    assert deck.document().data["slides"][0]["root"]["children"][0]["type"] == "viewer"


def test_viewer_takes_compas_frames_as_poses():
    frames = [cg.Frame([0, 0, 0.5], [1, 0, 0], [0, 1, 0]), cg.Frame([2, 0, 0.5], [0, 1, 0], [-1, 0, 0])]
    viewer = sk.Viewer([cg.Box(1, 1, 1), cg.Box(1, 1, 1)], poses=frames, scale=2.0, name="v")
    (bodies,) = viewer.scene_objects()
    # magnified screw: twice the 90 degree turn about the axis through (1, 1), twice the 0.5 slide along it
    np.testing.assert_allclose(bodies["poses"][1, :3, 3], [2, 2, 1], atol=1e-6)
