"""Welding, edge classification and triangulation of polygon meshes (stagekit.scene.edges)."""

import time

import numpy as np
import pytest

from stagekit.scene import classify_edges
from stagekit.scene import mesh_arrays
from stagekit.scene import polygon_edges
from stagekit.scene import triangulate
from stagekit.scene import weld_vertices

CUBE_V = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]]
CUBE_F = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]]
CUBE_EDGES = sorted([(0, 1), (1, 2), (2, 3), (0, 3), (4, 5), (5, 6), (6, 7), (4, 7), (0, 4), (1, 5), (2, 6), (3, 7)])

# an L-shaped prism; the loop starts next to the reflex corner so a fan from the first corner would be wrong
ELL = [(2, 1), (1, 1), (1, 2), (0, 2), (0, 0), (2, 0)]


def ell_prism():
    vertices = [[x, y, 0.0] for x, y in ELL] + [[x, y, 1.0] for x, y in ELL]
    n = len(ELL)
    faces = [list(range(n))[::-1], [n + i for i in range(n)]]
    faces += [[i, (i + 1) % n, n + (i + 1) % n, n + i] for i in range(n)]
    return vertices, faces


def pairs(array):
    return sorted(map(tuple, np.asarray(array).tolist()))


def triangle_areas(vertices, triangles, normals=None):
    v = np.asarray(vertices, dtype=float)
    t = np.asarray(triangles, dtype=np.int64)
    cross = np.cross(v[t[:, 1]] - v[t[:, 0]], v[t[:, 2]] - v[t[:, 0]])
    return 0.5 * np.linalg.norm(cross, axis=1), cross


def test_cube_edges_and_triangles():
    m = mesh_arrays(CUBE_V, CUBE_F)
    assert pairs(m["edges"]) == CUBE_EDGES
    assert pairs(m["mesh_edges"]) == CUBE_EDGES
    assert m["triangles"].shape == (12, 3) and m["triangles"].dtype == np.uint32
    assert m["triangle_faces"].tolist() == [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5]
    # convex faces are fans from their first corner (as WP1 did): fixtures stay the same
    assert m["triangles"][:2].tolist() == [[0, 3, 2], [0, 2, 1]]
    assert m["positions"].dtype == np.float32 and m["edges"].dtype == np.uint32


def test_l_prism_concave_faces():
    vertices, faces = ell_prism()
    m = mesh_arrays(vertices, faces)
    n = len(ELL)
    expected = sorted(
        [tuple(sorted((i, (i + 1) % n))) for i in range(n)]
        + [tuple(sorted((n + i, n + (i + 1) % n))) for i in range(n)]
        + [(i, n + i) for i in range(n)]
    )
    assert pairs(m["edges"]) == expected  # every edge is a 90 degree crease, the reflex one too
    assert pairs(m["mesh_edges"]) == expected
    triangles, tri_faces = m["triangles"], m["triangle_faces"]
    assert len(triangles) == 4 + 4 + 2 * n
    areas, cross = triangle_areas(vertices, triangles)
    for face in (0, 1):  # the L faces: area 3, every triangle facing the same way, none outside the L
        mine = tri_faces == face
        assert np.isclose(areas[mine].sum(), 3.0)
        normal = np.array([0, 0, -1.0 if face == 0 else 1.0])
        assert np.all(cross[mine] @ normal > 0)
    assert np.isclose(areas.sum(), 2 * 3.0 + 8.0)
    # no triangulation diagonal is an edge
    tri_edges = {tuple(sorted(e)) for t in triangles.tolist() for e in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0]))}
    assert set(pairs(m["edges"])) <= tri_edges


def test_triangulated_cube_has_12_edges_not_18():
    faces = []
    for a, b, c, d in CUBE_F:
        faces += [[a, b, c], [a, c, d]]
    edges, mesh_edges = classify_edges(CUBE_V, faces)
    assert pairs(edges) == CUBE_EDGES
    assert len(mesh_edges) == 18


def test_duplicated_vertices_are_welded():
    vertices, faces = [], []
    for face in CUBE_F:  # a polygon soup: every face has its own four vertices
        faces.append(list(range(len(vertices), len(vertices) + 4)))
        vertices += [CUBE_V[i] for i in face]
    noisy = np.asarray(vertices, dtype=float) + np.random.default_rng(1).normal(scale=1e-12, size=(24, 3))
    m = mesh_arrays(noisy, faces)
    assert len(m["positions"]) == 24  # the output still indexes the vertices as given
    assert len(m["edges"]) == 12 and len(m["mesh_edges"]) == 12
    weld = weld_vertices(noisy)
    assert len(set(weld.tolist())) == 8
    assert set(m["edges"].reshape(-1).tolist()) <= set(weld.tolist())


def test_weld_tolerance():
    assert weld_vertices([[0, 0, 0], [1e-9, 0, 0], [1, 0, 0]]).tolist() == [0, 0, 2]
    assert weld_vertices([[0, 0, 0], [1e-3, 0, 0], [1, 0, 0]]).tolist() == [0, 1, 2]
    assert weld_vertices([[0, 0, 0], [1e-3, 0, 0]], tol=1e-2).tolist() == [0, 0]
    # two points closer than tol on either side of a grid line still weld (two shifted grids)
    assert weld_vertices([[0.4999999, 0, 0], [0.5000001, 0, 0]], tol=1e-3).tolist() == [0, 0]
    with pytest.raises(ValueError, match="tolerance"):
        weld_vertices([[0, 0, 0]], tol=0)


def test_coplanar_fan_draws_only_its_boundary():
    angles = np.linspace(0, 2 * np.pi, 7)[:-1]
    vertices = [[0, 0, 0]] + [[np.cos(a), np.sin(a), 0] for a in angles]
    faces = [[0, 1 + i, 1 + (i + 1) % 6] for i in range(6)]
    edges, mesh_edges = classify_edges(vertices, faces, feature_angle=0.0)
    assert pairs(edges) == sorted(tuple(sorted((1 + i, 1 + (i + 1) % 6))) for i in range(6))
    assert len(mesh_edges) == 12


def test_inconsistent_orientation_is_not_a_crease():
    vertices = [[0, 0, 0], [1, 0, 0], [2, 0, 0], [0, 1, 0], [1, 1, 0], [2, 1, 0]]
    faces = [[0, 1, 4, 3], [1, 2, 5, 4][::-1]]  # the second face is flipped
    edges, mesh_edges = classify_edges(vertices, faces)
    assert (1, 4) not in pairs(edges) and len(edges) == 6 and len(mesh_edges) == 7


def test_feature_angle():
    fold = [
        [0, 0, 0],
        [1, 0, 0],
        [1, 1, 0],
        [0, 1, 0],
        [0, 1 + np.cos(0.35), np.sin(0.35)],
        [1, 1 + np.cos(0.35), np.sin(0.35)],
    ]
    faces = [[0, 1, 2, 3], [3, 2, 5, 4]]  # folded by 0.35 rad = 20 degrees
    assert len(classify_edges(fold, faces)[0]) == 6  # not a crease at 30 degrees
    assert len(classify_edges(fold, faces, feature_angle=10)[0]) == 7


def test_non_manifold_edge_is_drawn():
    vertices = [[0, 0, 0], [1, 0, 0], [0.5, 1, 0], [0.5, -1, 0], [0.5, 0, 1]]
    faces = [[0, 1, 2], [1, 0, 3], [0, 1, 4]]  # three faces share (0, 1); two of them are coplanar
    assert (0, 1) in pairs(classify_edges(vertices, faces)[0])


def test_degenerate_faces_are_skipped():
    vertices = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [2, 0, 0], [3, 0, 0]]
    faces = [[], [0, 1], [0, 0, 1], [0, 1, 4], [0, 1, 2, 2, 3], [0, 0, 0]]  # empty, 2 corners, repeats, collinear
    m = mesh_arrays(vertices, faces)
    assert set(m["triangle_faces"].tolist()) == {4}  # only the square (with a repeated corner) remains
    assert len(m["triangles"]) == 2 and pairs(m["edges"]) == [(0, 1), (0, 3), (1, 2), (2, 3)]
    empty = mesh_arrays(vertices, [])
    assert empty["triangles"].shape == (0, 3) and empty["edges"].shape == (0, 2)
    assert mesh_arrays(np.zeros((0, 3)), [])["positions"].shape == (0, 3)


def test_bad_input_says_what_is_wrong():
    with pytest.raises(ValueError, match=r"face 1 refers to vertex 7, but there are 4 vertices"):
        mesh_arrays(CUBE_V[:4], [[0, 1, 2], [0, 2, 7]])
    with pytest.raises(ValueError, match=r"\[V, 3\]"):
        mesh_arrays([[0, 0], [1, 0], [1, 1]], [[0, 1, 2]])


@pytest.mark.parametrize("name", ["star", "comb", "collinear"])
def test_ear_clipping(name):
    if name == "star":
        angles = np.linspace(0, 2 * np.pi, 11)[:-1]
        radii = np.where(np.arange(10) % 2 == 0, 2.0, 0.7)
        xy = np.stack([radii * np.cos(angles), radii * np.sin(angles)], axis=1)
    elif name == "comb":
        xy = [(0, 0), (5, 0), (5, 3), (4, 3), (4, 1), (3, 1), (3, 3), (2, 3), (2, 1), (1, 1), (1, 3), (0, 3)]
    else:
        xy = [(0, 0), (1, 0), (2, 0), (2, 1), (1, 1), (1, 2), (0.5, 2), (0, 2), (0, 1)]
    xy = np.asarray(xy, dtype=float)
    area = 0.5 * np.sum(xy[:, 0] * np.roll(xy[:, 1], -1) - np.roll(xy[:, 0], -1) * xy[:, 1])
    # tilt the polygon out of the xy-plane: triangulation happens in the face's own plane
    rotation = np.array([[1, 0, 0], [0, np.cos(0.7), -np.sin(0.7)], [0, np.sin(0.7), np.cos(0.7)]])
    vertices = np.column_stack([xy, np.zeros(len(xy))]) @ rotation.T
    triangles, faces = triangulate(vertices, [list(range(len(xy)))])
    areas, cross = triangle_areas(vertices, triangles)
    assert len(triangles) == len(xy) - 2
    assert np.isclose(areas.sum(), area)
    assert np.all(cross @ (rotation @ [0, 0, 1]) > -1e-12)


def test_polygon_edges():
    assert polygon_edges([[0, 1, 2, 3], [3, 2, 4]]).tolist() == [[0, 1], [0, 3], [1, 2], [2, 3], [2, 4], [3, 4]]
    assert polygon_edges([]).shape == (0, 2)


def test_100k_faces_in_about_a_second():
    n = 317
    x, y = np.meshgrid(np.linspace(0, 10, n), np.linspace(0, 10, n), indexing="ij")
    vertices = np.stack([x.ravel(), y.ravel(), (np.sin(x) * np.cos(y)).ravel()], axis=1)
    i = np.arange(n - 1)
    a = (i[:, None] * n + i[None, :]).ravel()
    faces = np.stack([a, a + n, a + n + 1, a + 1], axis=1).tolist()  # lists, as COMPAS gives them
    assert len(faces) > 99_000
    start = time.perf_counter()
    m = mesh_arrays(vertices, faces)
    elapsed = time.perf_counter() - start
    assert len(m["triangles"]) == 2 * len(faces)
    assert elapsed < 1.5, f"{elapsed:.2f} s"
